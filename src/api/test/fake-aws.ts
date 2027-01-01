import { createHash } from 'node:crypto'

/**
 * An in-memory stand-in for STS, S3, DynamoDB and KMS. The session's sub limits
 * what each client may touch, as the IAM and key policies do. It models those
 * policies; only the live smoke script tests the real ones.
 */
export const ROLE = 'data-role'
export const KEYS: Record<string, string> = { alice: 'key-alice', bob: 'key-bob' }

/** Invited slots (#234): their keys open only to a session tagged with the slot. */
export const SLOTS: Record<string, string> = { 'user-3': 'key-user-3', 'user-4': 'key-user-4' }

const token = (claims: object) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`
export const idToken = (sub: string) => token({ sub })
export const invitedToken = (sub: string, slot: unknown) =>
  token({ sub, 'https://aws.amazon.com/tags/principal_tags/openchat_slot': slot })

const named = (name: string) => Object.assign(new Error(`${name}: very-private-content`), { name })

type Input = Record<string, never>
type Item = Record<string, { S?: string; N?: string; B?: Uint8Array; BOOL?: boolean }>

export function fakeAws() {
  const items = new Map<string, Item>()
  const objects = new Map<string, { id: string; body: string; keyId: string }[]>()
  const calls: string[] = []
  // The key each tagged session may use, by sub.
  const tagged = new Map<string, string>()
  const state = { policies: [] as (string | undefined)[], fail: undefined as string | undefined, next: 0, beforeUpdate: undefined as (() => void) | undefined, retryUpdate: false, stsError: undefined as Error | undefined, before: undefined as ((op: string) => Promise<void>) | undefined }

  const hit = (name: string) => {
    calls.push(name)
    if (state.fail === name) throw named('InternalError')
  }

  const sts = {
    send: async (command: { input: { WebIdentityToken: string; RoleArn: string; Policy?: string } }) => {
      hit('AssumeRoleWithWebIdentity')
      state.policies.push(command.input.Policy)
      if (state.stsError) throw state.stsError
      const claims = JSON.parse(Buffer.from(command.input.WebIdentityToken.split('.')[1], 'base64url').toString())
      const sub = claims.sub
      const slot = claims['https://aws.amazon.com/tags/principal_tags/openchat_slot']
      const invited = !Object.hasOwn(KEYS, sub) && typeof slot === 'string' && Object.hasOwn(SLOTS, slot)
      if (command.input.RoleArn !== ROLE || (!Object.hasOwn(KEYS, sub) && !invited)) throw named('AccessDenied')
      if (invited) tagged.set(sub, SLOTS[slot])
      return { Credentials: { AccessKeyId: sub, SecretAccessKey: 'x', SessionToken: 'x' } }
    },
  }

  const clients = ({ accessKeyId: sub }: { accessKeyId: string }) => {
    const ownItem = (value: { S?: string }) => {
      if (value.S !== sub) throw named('AccessDenied')
    }
    const ownObject = (key: string) => {
      if (!key.startsWith(`users/${sub}/`)) throw named('AccessDenied')
    }
    const ownKey = (keyId: string) => {
      if (keyId !== (KEYS[sub] ?? tagged.get(sub))) throw named('AccessDenied')
    }

    const dynamo = {
      send: async (command: { constructor: { name: string }; input: Input }) => {
        const op = command.constructor.name.replace('Command', '')
        await state.before?.(op)
        hit(op)
        const input = command.input as unknown as {
          Key: { sub: { S: string }; id: { S: string } }
          Item: Item
          ExpressionAttributeValues: Item
        }
        if (op === 'Query') {
          ownItem(input.ExpressionAttributeValues[':sub'])
          const prefix = (input.ExpressionAttributeValues[':memory'] ?? input.ExpressionAttributeValues[':project'])?.S ?? ''
          return { Items: [...items.values()].filter((item) => item.sub.S === sub && item.id.S!.startsWith(prefix)) }
        }
        if (op === 'UpdateItem') state.beforeUpdate?.()
        const key = op === 'PutItem' ? input.Item : input.Key
        ownItem(key.sub)
        const at = `${key.sub.S}/${key.id.S}`
        const existing = items.get(at)
        if (op === 'GetItem') return { Item: existing && { ...existing } }
        if (op === 'DeleteItem') items.delete(at)
        if (op === 'PutItem') {
          const seen = input.ExpressionAttributeValues?.[':seen']
          const conditional = 'ConditionExpression' in command.input
          if (seen ? existing?.updatedAt.S !== seen.S : conditional && existing) throw named('ConditionalCheckFailedException')
          items.set(at, { ...input.Item })
        }
        if (op === 'UpdateItem') {
          const values = input.ExpressionAttributeValues
          // A delete's mark creates the entry if there is none.
          if (values[':moved']) {
            // A move between projects (#297).
            const gone = !existing || ['deleting', 'deleted'].includes(existing.state.S!)
            if (gone) throw named('ConditionalCheckFailedException')
            const next: Item = { ...existing, moved: values[':moved'] }
            delete next.project
            items.set(at, { ...next, ...(values[':project'] && { project: values[':project'] }) })
          } else if (values[':old'] && !values[':next']) {
            // The sealed field rewritten: a title set (#56), or archived (#61).
            const same = existing?.sealed && Buffer.from(existing.sealed.B!).equals(Buffer.from(values[':old'].B!))
            if (!same || existing.version.N !== values[':expected'].N || existing.state.S !== values[':saved'].S) {
              throw named('ConditionalCheckFailedException')
            }
            items.set(at, { ...existing, sealed: values[':sealed'], ...(values[':named'] && { named: values[':named'] }) })
          } else if (!values[':next']) {
            const stub = { sub: key.sub, id: key.id, version: values[':zero'], createdAt: values[':at'], updatedAt: values[':at'] }
            items.set(at, { ...(existing ?? stub), state: values[':deleting'] })
          } else {
            const { ConditionExpression } = command.input as { ConditionExpression?: string }
            const blocked = [':deleting', ':deleted']
              .filter((name) => ConditionExpression?.includes(`#state <> ${name}`))
              .map((name) => values[name].S)
            const old = values[':old']?.B
            const sealedMoved = old
              ? !existing?.sealed || !Buffer.from(existing.sealed.B!).equals(Buffer.from(old))
              : ConditionExpression?.includes('attribute_not_exists(#sealed)') && existing?.sealed
            if (!existing || existing.version.N !== values[':expected'].N || blocked.includes(existing.state.S) || sealedMoved) {
              throw named('ConditionalCheckFailedException')
            }
            items.set(at, {
              ...existing,
              version: values[':next'],
              state: values[':saved'],
              updatedAt: values[':updated'],
              sealed: values[':sealed'],
            })
            // Applied, but the reply was lost and the SDK's retry is refused.
            if (state.retryUpdate) throw named('ConditionalCheckFailedException')
          }
        }
        return {}
      },
    }

    const s3 = {
      send: async (command: { constructor: { name: string }; input: Input }) => {
        const op = command.constructor.name.replace('Command', '')
        await state.before?.(op)
        hit(op)
        const input = command.input as unknown as {
          Key: string
          Prefix: string
          Body: string
          SSEKMSKeyId: string
          VersionId: string
          Delete: { Objects: { Key: string; VersionId: string }[] }
        }
        const drop = (key: string, version: string) => {
          ownObject(key)
          const left = (objects.get(key) ?? []).filter((v) => v.id !== version)
          if (left.length) objects.set(key, left)
          else objects.delete(key)
        }
        if (op === 'ListObjectVersions') {
          ownObject(input.Prefix)
          const found = [...objects].filter(([key]) => key.startsWith(input.Prefix))
          return { Versions: found.flatMap(([Key, versions]) => versions.map((v) => ({ Key, VersionId: v.id }))) }
        }
        if (op === 'DeleteObjects') {
          for (const object of input.Delete.Objects) drop(object.Key, object.VersionId)
          return {}
        }
        ownObject(input.Key)
        if (op === 'DeleteObject') drop(input.Key, input.VersionId)
        if (op === 'PutObject') {
          ownKey(input.SSEKMSKeyId)
          const id = `v${++state.next}`
          objects.set(input.Key, [...(objects.get(input.Key) ?? []), { id, body: input.Body, keyId: input.SSEKMSKeyId }])
          return { VersionId: id }
        }
        if (op === 'GetObject') {
          const version = objects.get(input.Key)?.find((v) => v.id === input.VersionId)
          if (!version) throw named('NoSuchVersion')
          ownKey(version.keyId)
          return { Body: { transformToString: async () => version.body } }
        }
        return {}
      },
    }

    const kms = {
      send: async (command: { constructor: { name: string }; input: Input }) => {
        const op = command.constructor.name.replace('Command', '')
        hit(op)
        const input = command.input as unknown as {
          KeyId: string
          Plaintext: Uint8Array
          CiphertextBlob: Uint8Array
          EncryptionContext: Record<string, string>
        }
        ownKey(input.KeyId)
        const tag = createHash('sha256').update(JSON.stringify([input.KeyId, input.EncryptionContext])).digest('hex')
        if (op === 'Encrypt') {
          return { CiphertextBlob: Buffer.from(JSON.stringify([tag, Buffer.from(input.Plaintext).toString('base64')])) }
        }
        const [sealedTag, data] = JSON.parse(Buffer.from(input.CiphertextBlob).toString())
        if (sealedTag !== tag) throw named('InvalidCiphertextException')
        return { Plaintext: Buffer.from(data, 'base64') }
      },
    }

    return { s3, dynamo, kms } as never
  }

  return { sts: sts as never, clients, items, objects, calls, state }
}
