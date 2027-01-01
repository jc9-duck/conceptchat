/**
 * One user's custom instructions (#285): a single item in the conversations
 * table, with the text, "About you" and reply style (#298) and the on/off switch
 * encrypted with that user's key. A save overwrites the item and the table keeps
 * no history. Nothing is logged.
 *
 * It is signed (memory/sign.ts), so only what this server saved is sent to a
 * model.
 */
import { DeleteItemCommand, GetItemCommand, PutItemCommand, type DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { DecryptCommand, EncryptCommand, type KMSClient } from '@aws-sdk/client-kms'
import { isStyle, type Own } from '../chat/instructions'
import { signInstructions, verifyInstructions } from '../memory/sign'
import { Refused } from '../session'

/** The whole sort key: no conversation ID, memory or project can be this. */
export const ID = 'instructions'

/** One user's session, and only that: IAM and the key policy refuse anything else. */
export interface InstructionStore {
  dynamo: Pick<DynamoDBClient, 'send'>
  kms: Pick<KMSClient, 'send'>
  table: string
  keyArn: string
  sub: string
  signingKey: string
  maxChars: number
  now: () => Date
}

export interface Instructions {
  /** Null if it cannot be decrypted, such as with a disabled key. */
  text: string | null
  about: string
  style: Own['style']
  enabled: boolean
  updatedAt: string
  /** False if this server did not sign the record as it now is. Never sent to a model. */
  verified: boolean
}

const itemKey = (store: Pick<InstructionStore, 'sub'>) => ({ sub: { S: store.sub }, id: { S: ID } })
const context = (store: Pick<InstructionStore, 'sub'>) => ({ app: 'openchat', sub: store.sub, id: ID })

/** What is signed. A save replaces the item, so there is no date of creation to keep. */
const signed = (store: Pick<InstructionStore, 'sub'>, updatedAt: string, sealed: Uint8Array) => ({
  sub: store.sub,
  id: ID,
  createdAt: '',
  updatedAt,
  sealed,
})

async function find(store: Omit<InstructionStore, 'now' | 'maxChars'>) {
  const { Item } = await store.dynamo.send(
    new GetItemCommand({ TableName: store.table, Key: itemKey(store), ConsistentRead: true }),
  )
  if (!Item) return null
  const updatedAt = Item.updatedAt?.S ?? ''
  const sealed = Item.sealed?.B
  const verified =
    sealed !== undefined && verifyInstructions(store.signingKey, Item.mac?.S, signed(store, updatedAt, sealed))
  return { updatedAt, sealed, verified }
}

/**
 * Null if it cannot be decrypted or is not in the shape a save writes. A record
 * from before #298 has no `about` or `style`, and a style a later version added
 * counts as none.
 */
async function open(store: Pick<InstructionStore, 'kms' | 'keyArn' | 'sub'>, sealed: Uint8Array | undefined) {
  if (!sealed) return null
  try {
    const { Plaintext } = await store.kms.send(
      new DecryptCommand({ KeyId: store.keyArn, CiphertextBlob: sealed, EncryptionContext: context(store) }),
    )
    const { text, enabled, about, style } = JSON.parse(Buffer.from(Plaintext!).toString('utf8')) as Record<string, unknown>
    if (typeof text !== 'string' || typeof enabled !== 'boolean') return null
    return {
      text,
      enabled,
      about: typeof about === 'string' ? about : '',
      style: isStyle(style) ? style : ('' as const),
    }
  } catch {
    return null
  }
}

/** What the user sees, whether or not it verifies. */
export async function read(store: InstructionStore): Promise<Instructions | null> {
  const found = await find(store)
  if (!found) return null
  const opened = await open(store, found.sealed)
  return {
    text: opened?.text ?? null,
    enabled: opened?.enabled ?? false,
    about: opened?.about ?? '',
    style: opened?.style ?? '',
    updatedAt: found.updatedAt,
    verified: found.verified,
  }
}

/**
 * What a model may be given: nothing if there are none or they are off.
 * Nothing unsigned or altered is even decrypted.
 */
export async function recall(store: Omit<InstructionStore, 'now'>): Promise<{ own?: Own; unreadable: boolean }> {
  const found = await find(store)
  if (!found?.verified) return { unreadable: false }
  const opened = await open(store, found.sealed)
  if (!opened) return { unreadable: true }
  // A limit lowered since it was saved still holds.
  const { enabled, ...own } = opened
  if (!enabled || own.text.length + own.about.length > store.maxChars) return { unreadable: false }
  return { own, unreadable: false }
}

/**
 * What a tab loaded before #298 leaves out of a change, from the saved record.
 * Only a verified one is read: nothing else may be signed again.
 */
async function kept(store: InstructionStore): Promise<Pick<Own, 'about' | 'style'>> {
  const found = await find(store)
  if (!found?.verified) return { about: '', style: '' }
  const opened = await open(store, found.sealed)
  // Saving over it would lose what cannot be read.
  if (!opened) throw new Refused(503, 'unavailable')
  return { about: opened.about, style: opened.style }
}

/** `seen` is the updatedAt the caller last read, and absent for the first save. */
export async function save(
  store: InstructionStore,
  fields: { text: string; enabled: boolean; about?: string; style?: Own['style'] },
  seen?: string,
): Promise<Instructions> {
  const { text, enabled } = fields
  // The write below fails if the record changes after this read.
  const before =
    seen !== undefined && (fields.about === undefined || fields.style === undefined) ? await kept(store) : undefined
  const about = fields.about ?? before?.about ?? ''
  const style = fields.style ?? before?.style ?? ''
  if (text.length + about.length > store.maxChars) throw new Refused(400, 'invalid_request')
  const updatedAt = store.now().toISOString()
  const { CiphertextBlob: sealed } = await store.kms.send(
    new EncryptCommand({
      KeyId: store.keyArn,
      Plaintext: Buffer.from(JSON.stringify({ text, enabled, about, style })),
      EncryptionContext: context(store),
    }),
  )
  try {
    await store.dynamo.send(
      new PutItemCommand({
        TableName: store.table,
        Item: {
          ...itemKey(store),
          // An earlier version of this app reads every item that is not a memory
          // as a conversation. This makes it read this one as a deleted one,
          // which it skips, so that rolling back does not break the saved list.
          state: { S: 'deleted' },
          updatedAt: { S: updatedAt },
          sealed: { B: sealed! },
          mac: { S: signInstructions(store.signingKey, signed(store, updatedAt, sealed!)) },
        },
        ...(seen === undefined
          ? { ConditionExpression: 'attribute_not_exists(#id)', ExpressionAttributeNames: { '#id': 'id' } }
          : {
              ConditionExpression: '#updated = :seen',
              ExpressionAttributeNames: { '#updated': 'updatedAt' },
              ExpressionAttributeValues: { ':seen': { S: seen } },
            }),
      }),
    )
  } catch (error) {
    if ((error as Error)?.name === 'ConditionalCheckFailedException') throw new Refused(409, 'version_conflict')
    throw error
  }
  return { text, enabled, about, style, updatedAt, verified: true }
}

/** Needs no KMS, so it works with a disabled key, and for any record. Safe to repeat. */
export async function remove(store: InstructionStore): Promise<void> {
  await store.dynamo.send(new DeleteItemCommand({ TableName: store.table, Key: itemKey(store) }))
}
