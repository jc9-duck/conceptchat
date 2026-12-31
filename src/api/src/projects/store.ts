/**
 * One user's projects (#284): an item each in the conversations table, under a
 * `project#` sort key, with the name and instructions encrypted with that user's
 * key and the record signed, as memories are (memory/sign.ts). No history, so a
 * delete removes every stored copy. Neither is ever logged.
 *
 * A chat names its project on its own entry (conversations/store.ts). Deleting a
 * project rewrites no chat: an ID that names no project means none.
 */
import {
  DeleteItemCommand,
  GetItemCommand,
  PutItemCommand,
  QueryCommand,
  type AttributeValue,
  type DynamoDBClient,
} from '@aws-sdk/client-dynamodb'
import { DecryptCommand, EncryptCommand, type KMSClient } from '@aws-sdk/client-kms'
import { signProject, verifyProject } from '../memory/sign'
import { Refused } from '../session'

export const PREFIX = 'project#'

/** One user's session, and only that: IAM and the key policy refuse anything else. */
export interface ProjectStore {
  dynamo: Pick<DynamoDBClient, 'send'>
  kms: Pick<KMSClient, 'send'>
  table: string
  keyArn: string
  sub: string
  signingKey: string
  maxProjects: number
  maxChars: number
  now: () => Date
}

/** What reading one takes: chat has no more. */
export type ReadStore = Pick<ProjectStore, 'dynamo' | 'kms' | 'table' | 'keyArn' | 'sub' | 'signingKey' | 'maxChars'>

export interface Project {
  id: string
  createdAt: string
  updatedAt: string
  /** Null if the record is not verified or cannot be decrypted. */
  name: string | null
  instructions: string | null
  /** False if this server did not sign the record as it now is. Never sent to a model. */
  verified: boolean
}

const itemKey = (store: ReadStore, id: string) => ({ sub: { S: store.sub }, id: { S: PREFIX + id } })
const context = (store: ReadStore, id: string) => ({ app: 'openchat', sub: store.sub, id: PREFIX + id })

/** Reads any item, however it was written. Nothing unsigned or altered is decrypted. */
async function toProject(store: ReadStore, item: Record<string, AttributeValue>): Promise<Project> {
  const key = item.id!.S!
  const createdAt = item.createdAt?.S ?? ''
  const updatedAt = item.updatedAt?.S ?? ''
  const sealed = item.sealed?.B
  const verified =
    sealed !== undefined &&
    verifyProject(store.signingKey, item.mac?.S, { sub: store.sub, id: key, createdAt, updatedAt, sealed })
  const project = { id: key.slice(PREFIX.length), createdAt, updatedAt, name: null, instructions: null, verified }
  if (!verified) return project
  try {
    const { Plaintext } = await store.kms.send(
      new DecryptCommand({ KeyId: store.keyArn, CiphertextBlob: sealed, EncryptionContext: context(store, project.id) }),
    )
    const { name, instructions } = JSON.parse(Buffer.from(Plaintext!).toString('utf8')) as { name: string; instructions: string }
    return { ...project, name, instructions }
  } catch {
    return project
  }
}

async function allItems(store: ProjectStore): Promise<Record<string, AttributeValue>[]> {
  const items: Record<string, AttributeValue>[] = []
  let start: Record<string, AttributeValue> | undefined
  do {
    const page = await store.dynamo.send(
      new QueryCommand({
        TableName: store.table,
        KeyConditionExpression: '#sub = :sub AND begins_with(#id, :project)',
        ExpressionAttributeNames: { '#sub': 'sub', '#id': 'id' },
        ExpressionAttributeValues: { ':sub': { S: store.sub }, ':project': { S: PREFIX } },
        ConsistentRead: true,
        ExclusiveStartKey: start,
      }),
    )
    items.push(...(page.Items ?? []))
    start = page.LastEvaluatedKey
  } while (start)
  return items
}

/** Every project, oldest first. */
export async function list(store: ProjectStore): Promise<Project[]> {
  const items = await allItems(store)
  const projects: Project[] = []
  // A few at a time: each is one KMS request.
  for (let at = 0; at < items.length; at += 10) {
    projects.push(...(await Promise.all(items.slice(at, at + 10).map((item) => toProject(store, item)))))
  }
  return projects.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
}

async function get(store: ReadStore, id: string): Promise<Project | null> {
  const { Item } = await store.dynamo.send(
    new GetItemCommand({ TableName: store.table, Key: itemKey(store, id), ConsistentRead: true }),
  )
  return Item ? toProject(store, Item) : null
}

/**
 * The instructions a model may be given: '' for a project without any, and null
 * if there is no such project or they cannot be used.
 */
export async function instructionsOf(store: ReadStore, id: string): Promise<string | null> {
  const project = await get(store, id)
  const text = project?.instructions
  // A limit lowered since it was saved still holds.
  return typeof text === 'string' && text.length <= store.maxChars ? text : null
}

async function write(
  store: ProjectStore,
  id: string,
  { name, instructions }: { name: string; instructions: string },
  createdAt: string,
  seen?: string,
): Promise<Project> {
  const updatedAt = store.now().toISOString()
  const { CiphertextBlob: sealed } = await store.kms.send(
    new EncryptCommand({
      KeyId: store.keyArn,
      Plaintext: Buffer.from(JSON.stringify({ name, instructions })),
      EncryptionContext: context(store, id),
    }),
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
          mac: { S: signProject(store.signingKey, signed) },
          // Code from before projects reads this as a deleted conversation and
          // skips it, so a rollback keeps the saved list working.
          state: { S: 'deleted' },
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
  return { id, createdAt, updatedAt, name, instructions, verified: true }
}

export async function add(store: ProjectStore, id: string, fields: { name: string; instructions: string }): Promise<Project> {
  // Two adds at once can pass this together, so the count can run slightly over.
  if ((await allItems(store)).length >= store.maxProjects) throw new Refused(409, 'limit_reached')
  return write(store, id, fields, store.now().toISOString())
}

export async function edit(
  store: ProjectStore,
  id: string,
  fields: { name: string; instructions: string },
  seen: string,
): Promise<Project> {
  const current = await get(store, id)
  if (!current) throw new Refused(404, 'not_found')
  // Editing would sign it. A record from outside the app can only be deleted.
  if (!current.verified) throw new Refused(409, 'not_verified')
  return write(store, id, fields, current.createdAt, seen)
}

/** Needs no KMS, so it works with a disabled key, and for any record. Safe to repeat. */
export async function remove(store: ProjectStore, id: string): Promise<void> {
  await store.dynamo.send(new DeleteItemCommand({ TableName: store.table, Key: itemKey(store, id) }))
}
