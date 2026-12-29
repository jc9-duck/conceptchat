/**
 * One user's memories (#165): an item each in the conversations table, under a
 * `memory#` sort key, with the text encrypted with that user's key. An edit
 * overwrites the item and the table keeps no history, so a delete removes every
 * stored copy. Text is never logged.
 */
import {
  DeleteItemCommand,
  PutItemCommand,
  QueryCommand,
  GetItemCommand,
  type AttributeValue,
  type DynamoDBClient,
} from '@aws-sdk/client-dynamodb'
import { DecryptCommand, EncryptCommand, type KMSClient } from '@aws-sdk/client-kms'
import { Refused } from '../session'
import { signMemory, verifyMemory } from './sign'

export const PREFIX = 'memory#'

/** One user's session, and only that: IAM and the key policy refuse anything else. */
export interface MemoryStore {
  dynamo: Pick<DynamoDBClient, 'send'>
  kms: Pick<KMSClient, 'send'>
  table: string
  keyArn: string
  sub: string
  signingKey: string
  maxMemories: number
  maxChars: number
  now: () => Date
}

export interface Memory {
  id: string
  createdAt: string
  updatedAt: string
  /** Null if it cannot be decrypted, such as with a disabled key. */
  text: string | null
  /** False if this server did not sign the record as it now is. Never sent to a model. */
  verified: boolean
}

interface Item {
  id: string
  createdAt: string
  updatedAt: string
  sealed?: Uint8Array
  verified: boolean
}

const itemKey = (store: MemoryStore, id: string) => ({ sub: { S: store.sub }, id: { S: PREFIX + id } })
const context = (store: MemoryStore, id: string) => ({ app: 'openchat', sub: store.sub, id: PREFIX + id })

/** Reads any item, however it was written: one written outside the app may lack or mistype anything. */
function toItem(store: MemoryStore, item: Record<string, AttributeValue>): Item {
  const key = item.id!.S!
  const createdAt = item.createdAt?.S ?? ''
  const updatedAt = item.updatedAt?.S ?? ''
  const sealed = item.sealed?.B
  const verified =
    sealed !== undefined &&
    verifyMemory(store.signingKey, item.mac?.S, { sub: store.sub, id: key, createdAt, updatedAt, sealed })
  return { id: key.slice(PREFIX.length), createdAt, updatedAt, sealed, verified }
}

async function allItems(store: MemoryStore): Promise<Item[]> {
  const items: Item[] = []
  let start: Record<string, AttributeValue> | undefined
  do {
    const page = await store.dynamo.send(
      new QueryCommand({
        TableName: store.table,
        KeyConditionExpression: '#sub = :sub AND begins_with(#id, :memory)',
        ExpressionAttributeNames: { '#sub': 'sub', '#id': 'id' },
        ExpressionAttributeValues: { ':sub': { S: store.sub }, ':memory': { S: PREFIX } },
        ConsistentRead: true,
        ExclusiveStartKey: start,
      }),
    )
    items.push(...(page.Items ?? []).map((item) => toItem(store, item)))
    start = page.LastEvaluatedKey
  } while (start)
  return items.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
}

async function textOf(store: MemoryStore, { id, sealed }: Item): Promise<string | null> {
  if (!sealed) return null
  try {
    const { Plaintext } = await store.kms.send(
      new DecryptCommand({ KeyId: store.keyArn, CiphertextBlob: sealed, EncryptionContext: context(store, id) }),
    )
    return Buffer.from(Plaintext!).toString('utf8')
  } catch {
    return null
  }
}

const toMemory = ({ id, createdAt, updatedAt, verified }: Item, text: string | null): Memory => ({
  id,
  createdAt,
  updatedAt,
  text,
  verified,
})

/** Which items a model is given: the oldest signed ones, up to the limit. */
const inUse = (store: MemoryStore, items: Item[]) => items.filter((item) => item.verified).slice(0, store.maxMemories)

/**
 * Every record, oldest first. A record that does not verify is listed so that it
 * can be seen and deleted; only so many of those are decrypted.
 */
export async function list(store: MemoryStore): Promise<Memory[]> {
  const items = await allItems(store)
  const shown = new Set(inUse(store, items))
  let others = store.maxMemories
  return Promise.all(
    items.map(async (item) =>
      toMemory(item, shown.has(item) || (!item.verified && others-- > 0) ? await textOf(store, item) : null),
    ),
  )
}

/** What a model may be given. Nothing unsigned or altered is even decrypted. */
export async function recall(store: MemoryStore): Promise<{ texts: string[]; unreadable: boolean }> {
  const found = await Promise.all(inUse(store, await allItems(store)).map((item) => textOf(store, item)))
  // A limit lowered since it was saved still holds.
  const texts = found.filter((text): text is string => text !== null && text.length <= store.maxChars)
  return { texts, unreadable: found.includes(null) }
}

async function write(store: MemoryStore, id: string, text: string, createdAt: string, seen?: string): Promise<Memory> {
  const updatedAt = store.now().toISOString()
  const { CiphertextBlob: sealed } = await store.kms.send(
    new EncryptCommand({ KeyId: store.keyArn, Plaintext: Buffer.from(text), EncryptionContext: context(store, id) }),
  )
  const signed = { sub: store.sub, id: PREFIX + id, createdAt, updatedAt, sealed: sealed! }
  try {
    await store.dynamo.send(
      new PutItemCommand({
        TableName: store.table,
        Item: {
          ...itemKey(store, id),
          createdAt: { S: createdAt },
          updatedAt: { S: updatedAt },
          sealed: { B: sealed! },
          mac: { S: signMemory(store.signingKey, signed) },
        },
        // A new one must not replace another; an edit must not bring back or
        // overwrite what was changed elsewhere.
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
  return { id, createdAt, updatedAt, text, verified: true }
}

export async function add(store: MemoryStore, id: string, text: string): Promise<Memory> {
  // Two adds at once can pass this together; only the limit is ever sent.
  if ((await allItems(store)).length >= store.maxMemories) throw new Refused(409, 'limit_reached')
  return write(store, id, text, store.now().toISOString())
}

export async function edit(store: MemoryStore, id: string, text: string, seen: string): Promise<Memory> {
  const { Item } = await store.dynamo.send(
    new GetItemCommand({ TableName: store.table, Key: itemKey(store, id), ConsistentRead: true }),
  )
  if (!Item) throw new Refused(404, 'not_found')
  const current = toItem(store, Item)
  // Editing would sign it. A record from outside the app can only be deleted.
  if (!current.verified) throw new Refused(409, 'not_verified')
  return write(store, id, text, current.createdAt, seen)
}

/** Needs no KMS, so it works with a disabled key, and for any record. Safe to repeat. */
export async function remove(store: MemoryStore, id: string): Promise<void> {
  await store.dynamo.send(new DeleteItemCommand({ TableName: store.table, Key: itemKey(store, id) }))
}

export async function removeAll(store: MemoryStore): Promise<void> {
  for (const { id } of await allItems(store)) await remove(store, id)
  if ((await allItems(store)).length) throw new Refused(502, 'delete_incomplete')
}
