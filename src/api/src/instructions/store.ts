/**
 * One user's custom instructions (#285): a single item in the conversations
 * table, with the text and the on/off switch encrypted with that user's key. A
 * save overwrites the item and the table keeps no history. Nothing is logged.
 *
 * It is signed as a memory is (memory/sign.ts), under a label of its own, so
 * only what this server saved is sent to a model.
 */
import { DeleteItemCommand, GetItemCommand, PutItemCommand, type DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { DecryptCommand, EncryptCommand, type KMSClient } from '@aws-sdk/client-kms'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { canonical } from '../chat/approval'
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
  enabled: boolean
  updatedAt: string
  /** False if this server did not sign the record as it now is. Never sent to a model. */
  verified: boolean
}

const itemKey = (store: InstructionStore) => ({ sub: { S: store.sub }, id: { S: ID } })
const context = (store: InstructionStore) => ({ app: 'openchat', sub: store.sub, id: ID })

const mac = (store: InstructionStore, updatedAt: string, sealed: Uint8Array) => {
  if (!store.signingKey) throw new Error('not configured')
  return createHmac('sha256', store.signingKey)
    .update(canonical(['instructions', 1, store.sub, updatedAt, Buffer.from(sealed).toString('base64')]))
    .digest('base64url')
}

async function find(store: InstructionStore) {
  const { Item } = await store.dynamo.send(
    new GetItemCommand({ TableName: store.table, Key: itemKey(store), ConsistentRead: true }),
  )
  if (!Item) return null
  const updatedAt = Item.updatedAt?.S ?? ''
  const sealed = Item.sealed?.B
  const signature = Item.mac?.S
  const verified =
    sealed !== undefined &&
    signature !== undefined &&
    /^[A-Za-z0-9_-]{43}$/.test(signature) &&
    timingSafeEqual(Buffer.from(signature), Buffer.from(mac(store, updatedAt, sealed)))
  return { updatedAt, sealed, verified }
}

/** Null if it cannot be decrypted or is not in the shape a save writes. */
async function open(store: InstructionStore, sealed: Uint8Array | undefined) {
  if (!sealed) return null
  try {
    const { Plaintext } = await store.kms.send(
      new DecryptCommand({ KeyId: store.keyArn, CiphertextBlob: sealed, EncryptionContext: context(store) }),
    )
    const { text, enabled } = JSON.parse(Buffer.from(Plaintext!).toString('utf8')) as Record<string, unknown>
    return typeof text === 'string' && typeof enabled === 'boolean' ? { text, enabled } : null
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
    updatedAt: found.updatedAt,
    verified: found.verified,
  }
}

/**
 * What a model may be given: nothing if there are none or they are off.
 * Nothing unsigned or altered is even decrypted.
 */
export async function recall(store: InstructionStore): Promise<{ text?: string; unreadable: boolean }> {
  const found = await find(store)
  if (!found?.verified) return { unreadable: false }
  const opened = await open(store, found.sealed)
  if (!opened) return { unreadable: true }
  // A limit lowered since it was saved still holds.
  if (!opened.enabled || opened.text.length > store.maxChars) return { unreadable: false }
  return { text: opened.text, unreadable: false }
}

/** `seen` is the updatedAt the caller last read, and absent for the first save. */
export async function save(
  store: InstructionStore,
  { text, enabled }: { text: string; enabled: boolean },
  seen?: string,
): Promise<Instructions> {
  const updatedAt = store.now().toISOString()
  const { CiphertextBlob: sealed } = await store.kms.send(
    new EncryptCommand({
      KeyId: store.keyArn,
      Plaintext: Buffer.from(JSON.stringify({ text, enabled })),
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
          mac: { S: mac(store, updatedAt, sealed!) },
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
  return { text, enabled, updatedAt, verified: true }
}

/** Needs no KMS, so it works with a disabled key, and for any record. Safe to repeat. */
export async function remove(store: InstructionStore): Promise<void> {
  await store.dynamo.send(new DeleteItemCommand({ TableName: store.table, Key: itemKey(store) }))
}
