import { createHash } from 'node:crypto'
import {
  GetItemCommand,
  PutItemCommand,
  QueryCommand,
  UpdateItemCommand,
  type AttributeValue,
  type DynamoDBClient,
} from '@aws-sdk/client-dynamodb'
import { DecryptCommand, EncryptCommand, type KMSClient } from '@aws-sdk/client-kms'
import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectVersionsCommand,
  PutObjectCommand,
  type S3Client,
} from '@aws-sdk/client-s3'
import { PREFIX as PROJECT_PREFIX } from '../projects/store'
import { Refused } from '../session'
import { isUuid, messagesOf, schemaFor, type Message } from './format'
import { titleOf, type Limits, type SaveRequest } from './limits'

/**
 * One user's saved conversations. Every client here holds credentials for that
 * user's session only, so IAM and the key policy refuse anything outside it.
 *
 * DynamoDB holds one entry per conversation, S3 one object whose versions are
 * its saves. The entry's `sealed` field, encrypted with the user's key, names
 * the current version and its hash, so a swapped document is refused.
 *
 * A deleted conversation leaves its entry as a marker, so that its ID is never
 * saved again (#214).
 */
export interface Store {
  s3: Pick<S3Client, 'send'>
  dynamo: Pick<DynamoDBClient, 'send'>
  kms: Pick<KMSClient, 'send'>
  bucket: string
  table: string
  keyArn: string
  sub: string
  limits: Limits
  now: () => Date
}

export { Refused }

interface Sealed {
  version: number
  title: string
  objectVersion: string
  sha256: string
  /** Put away by the user (#61). Sealed, so the table does not show it. A save leaves it out. */
  archived?: true
}

interface Entry {
  id: string
  version: number
  state: 'new' | 'saved' | 'deleting' | 'deleted'
  createdAt: string
  updatedAt: string
  sealed?: Uint8Array
  /** The project it is in (#284). A random ID, which may name none. */
  project?: string
  /** Moved into or out of a project at some time (#297). */
  moved?: true
  /** Its title was set, by the user or generated (#56), so a save keeps it. */
  named?: 'manual' | 'generated'
}

export interface Summary {
  id: string
  title: string | null
  version: number
  state: 'saved' | 'incomplete' | 'deleting'
  createdAt: string
  updatedAt: string
  projectId?: string
  /** Replies may have followed a project it is no longer in, so their links are not live. */
  moved?: true
  /** On the list only (#61). */
  archived?: true
}

export type Conversation = Summary & { messages: Message[] }

const objectKey = (store: Store, id: string) => `users/${store.sub}/${id}.json`
const itemKey = (store: Pick<Store, 'sub'>, id: string) => ({ sub: { S: store.sub }, id: { S: id } })
const context = (store: Store, id: string) => ({ app: 'openchat', sub: store.sub, id })
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')
const isConditionFailure = (error: unknown) => (error as Error)?.name === 'ConditionalCheckFailedException'

function toEntry(item: Record<string, AttributeValue>): Entry {
  return {
    id: item.id.S!,
    version: Number(item.version.N),
    state: item.state.S as Entry['state'],
    createdAt: item.createdAt.S!,
    updatedAt: item.updatedAt.S!,
    sealed: item.sealed?.B,
    project: item.project?.S,
    ...(item.moved && { moved: true as const }),
    ...(item.named && { named: item.named.S as Entry['named'] }),
  }
}

/** A marker holds no date. The previous code reads one from every entry, so a rollback needs the field. */
const NO_DATE = new Date(0).toISOString()

const summary = (entry: Entry & { state: Exclude<Entry['state'], 'deleted'> }, title: string | null): Summary => ({
  id: entry.id,
  title,
  version: entry.version,
  state: entry.state === 'new' ? 'incomplete' : entry.state,
  createdAt: entry.createdAt,
  updatedAt: entry.updatedAt,
  ...(entry.project && { projectId: entry.project }),
  ...(entry.moved && { moved: true }),
})

async function getEntry(store: Pick<Store, 'dynamo' | 'table' | 'sub'>, id: string): Promise<Entry | null> {
  const { Item } = await store.dynamo.send(
    new GetItemCommand({ TableName: store.table, Key: itemKey(store, id), ConsistentRead: true }),
  )
  return Item ? toEntry(Item) : null
}

type Live = Entry & { state: Exclude<Entry['state'], 'deleted'> }

/** The entry of a conversation that has not been deleted. */
function live(entry: Entry | null): Live {
  if (!entry || entry.state === 'deleted') throw new Refused(404, 'not_found')
  return entry as Live
}

/** Every conversation not deleted. `deleted`, if given, collects the IDs of those that were. */
async function allEntries(store: Store, deleted?: Set<string>): Promise<Live[]> {
  const entries: Live[] = []
  let start: Record<string, AttributeValue> | undefined
  do {
    const page = await store.dynamo.send(
      new QueryCommand({
        TableName: store.table,
        KeyConditionExpression: '#sub = :sub',
        ExpressionAttributeNames: { '#sub': 'sub' },
        ExpressionAttributeValues: { ':sub': { S: store.sub } },
        ConsistentRead: true,
        ExclusiveStartKey: start,
      }),
    )
    // Other items share the table and are not conversations, nor are deleted ones.
    for (const item of page.Items ?? []) {
      // A conversation's ID is always a UUID; the other items' are not.
      if (!isUuid(item.id.S)) continue
      if (item.state.S === 'deleted') deleted?.add(item.id.S!)
      else entries.push(toEntry(item) as Live)
    }
    start = page.LastEvaluatedKey
  } while (start)
  return entries
}

async function unseal(store: Store, entry: Entry): Promise<Sealed> {
  const { Plaintext } = await store.kms.send(
    new DecryptCommand({ KeyId: store.keyArn, CiphertextBlob: entry.sealed, EncryptionContext: context(store, entry.id) }),
  )
  const sealed = JSON.parse(Buffer.from(Plaintext!).toString('utf8')) as Sealed
  // An older sealed field copied onto a newer entry is refused.
  if (sealed.version !== entry.version) throw new Refused(500, 'integrity_failed')
  return sealed
}

type ObjectVersion = { Key: string; VersionId: string }

/** Every version and delete marker of the objects whose key starts with `prefix`. */
async function versionsUnder(store: Store, prefix: string): Promise<ObjectVersion[]> {
  const found: ObjectVersion[] = []
  let keyMarker: string | undefined
  let versionMarker: string | undefined
  do {
    const page = await store.s3.send(
      new ListObjectVersionsCommand({ Bucket: store.bucket, Prefix: prefix, KeyMarker: keyMarker, VersionIdMarker: versionMarker }),
    )
    for (const item of [...(page.Versions ?? []), ...(page.DeleteMarkers ?? [])]) {
      found.push({ Key: item.Key!, VersionId: item.VersionId! })
    }
    keyMarker = page.IsTruncated ? page.NextKeyMarker : undefined
    versionMarker = page.IsTruncated ? page.NextVersionIdMarker : undefined
  } while (keyMarker)
  return found
}

async function versionsOf(store: Store, id: string): Promise<ObjectVersion[]> {
  const key = objectKey(store, id)
  return (await versionsUnder(store, key)).filter((version) => version.Key === key)
}

async function erase(store: Store, versions: ObjectVersion[]): Promise<void> {
  for (let at = 0; at < versions.length; at += 1000) {
    const result = await store.s3.send(
      new DeleteObjectsCommand({
        Bucket: store.bucket,
        BypassGovernanceRetention: true,
        Delete: { Quiet: true, Objects: versions.slice(at, at + 1000) },
      }),
    )
    if (result.Errors?.length) throw new Error('delete_failed')
  }
}

/**
 * Removes what a save that raced a delete left behind (#180). A deleted ID is
 * never saved again, so anything still stored under one is unwanted. A failure
 * is left for the next list.
 */
async function sweep(store: Store, deleted: Set<string>): Promise<void> {
  try {
    const unwanted = new Set([...deleted].map((id) => objectKey(store, id)))
    const stored = await versionsUnder(store, `users/${store.sub}/`)
    await erase(store, stored.filter((version) => unwanted.has(version.Key)))
  } catch {
    console.warn('conversations: orphan_version')
  }
}

/**
 * Newest first. A title that cannot be decrypted, such as with a disabled key,
 * is null, and whether that one is archived is then not known.
 */
export async function list(store: Store): Promise<Summary[]> {
  const deleted = new Set<string>()
  const entries = await allEntries(store, deleted)
  if (deleted.size) await sweep(store, deleted)
  const results: Summary[] = []
  // A few at a time: each title is one KMS request.
  for (let at = 0; at < entries.length; at += 10) {
    results.push(
      ...(await Promise.all(
        entries.slice(at, at + 10).map(async (entry) => {
          const sealed = entry.sealed ? await unseal(store, entry).catch(() => null) : null
          return { ...summary(entry, sealed?.title ?? null), ...(sealed?.archived && { archived: true as const }) }
        }),
      )),
    )
  }
  return results.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

export async function read(store: Store, id: string): Promise<Conversation> {
  const entry = live(await getEntry(store, id))
  if (entry.state === 'deleting') throw new Refused(409, 'delete_incomplete')
  if (!entry.sealed) return { ...summary(entry, null), messages: [] }

  const sealed = await unseal(store, entry)
  const { Body } = await store.s3.send(
    new GetObjectCommand({ Bucket: store.bucket, Key: objectKey(store, id), VersionId: sealed.objectVersion }),
  )
  const text = await Body!.transformToString('utf-8')
  if (sha256(text) !== sealed.sha256) throw new Refused(500, 'integrity_failed')
  // A schema from a later version is refused rather than shown in part.
  const messages = messagesOf(JSON.parse(text))
  if (!messages) throw new Refused(500, 'failed')
  return { ...summary(entry, sealed.title), messages }
}

async function seal(store: Store, id: string, sealed: Sealed): Promise<Uint8Array> {
  const { CiphertextBlob } = await store.kms.send(
    new EncryptCommand({
      KeyId: store.keyArn,
      Plaintext: Buffer.from(JSON.stringify(sealed)),
      EncryptionContext: context(store, id),
    }),
  )
  return CiphertextBlob!
}

/** Records a new conversation before any content is written, so none is ever unlisted. */
async function claim(store: Store, id: string, project?: string): Promise<Live> {
  const found = await getEntry(store, id)
  // A first save that did not finish may be retried. A deleted one may not.
  if (found) {
    const existing = live(found)
    if (existing.state === 'new') return existing
    throw new Refused(409, existing.state === 'deleting' ? 'delete_incomplete' : 'version_conflict')
  }

  // Two creates at once can pass this together, so the count can run slightly over.
  if ((await allEntries(store)).length >= store.limits.maxConversations) throw new Refused(409, 'limit_reached')

  const at = store.now().toISOString()
  const entry: Live = { id, version: 0, state: 'new', createdAt: at, updatedAt: at, ...(project && { project }) }
  try {
    await store.dynamo.send(
      new PutItemCommand({
        TableName: store.table,
        Item: {
          ...itemKey(store, id),
          version: { N: '0' },
          state: { S: 'new' },
          createdAt: { S: at },
          updatedAt: { S: at },
          ...(project && { project: { S: project } }),
        },
        ConditionExpression: 'attribute_not_exists(#id)',
        ExpressionAttributeNames: { '#id': 'id' },
      }),
    )
  } catch (error) {
    if (isConditionFailure(error)) throw new Refused(409, 'version_conflict')
    throw error
  }
  return entry
}

async function current(store: Store, id: string, version: number): Promise<Live> {
  // Deleted elsewhere: a stale device must not bring it back.
  const entry = live(await getEntry(store, id))
  if (entry.state === 'deleting') throw new Refused(409, 'delete_incomplete')
  if (entry.version !== version) throw new Refused(409, 'version_conflict')
  return entry
}

export async function save(store: Store, id: string, request: SaveRequest): Promise<Summary> {
  const entry = request.version === 0 ? await claim(store, id, request.projectId) : await current(store, id, request.version)
  if (entry.version >= store.limits.maxVersions) throw new Refused(409, 'limit_reached')

  const version = entry.version + 1
  const updatedAt = store.now().toISOString()
  const body = JSON.stringify({
    schema: schemaFor(request.messages),
    id,
    version,
    createdAt: entry.createdAt,
    updatedAt,
    messages: request.messages,
  })

  const put = await store.s3.send(
    new PutObjectCommand({
      Bucket: store.bucket,
      Key: objectKey(store, id),
      Body: body,
      ContentType: 'application/json',
      ServerSideEncryption: 'aws:kms',
      SSEKMSKeyId: store.keyArn,
    }),
  )
  const objectVersion = put.VersionId!
  const saved = (title: string) => summary({ ...entry, version, state: 'saved', updatedAt }, title)

  /** The entry this save replaces. A rename (#56) changes only its title. */
  let basis: Live = entry
  for (let attempt = 1; ; attempt++) {
    // A title that was set stays; any other is the start of the first message.
    const title = basis.named && basis.sealed ? (await unseal(store, basis)).title : titleOf(request.messages)
    const CiphertextBlob = await seal(store, id, { version, title, objectVersion, sha256: sha256(body) })

    try {
      await store.dynamo.send(
        new UpdateItemCommand({
          TableName: store.table,
          Key: itemKey(store, id),
          UpdateExpression: 'SET #version = :next, #state = :saved, #updated = :updated, #sealed = :sealed',
          // Refuses a conversation that was deleted or renamed while this save ran.
          ConditionExpression:
            '#version = :expected AND #state <> :deleting AND #state <> :deleted AND ' +
            (basis.sealed ? '#sealed = :old' : 'attribute_not_exists(#sealed)'),
          ExpressionAttributeNames: { '#version': 'version', '#state': 'state', '#updated': 'updatedAt', '#sealed': 'sealed' },
          ExpressionAttributeValues: {
            ':next': { N: String(version) },
            ':expected': { N: String(entry.version) },
            ':saved': { S: 'saved' },
            ':deleting': { S: 'deleting' },
            ':deleted': { S: 'deleted' },
            ':updated': { S: updatedAt },
            ':sealed': { B: CiphertextBlob },
            ...(basis.sealed && { ':old': { B: basis.sealed } }),
          },
        }),
      )
      return saved(title)
    } catch (error) {
      // Only a refused condition proves the entry does not point at this version.
      // After any other error it might, so the version stays until a delete.
      if (!isConditionFailure(error)) throw error
      const latest = await getEntry(store, id)
      // The SDK retries. If the first attempt landed, the retry is refused but the
      // entry already holds this save.
      if (latest?.sealed && Buffer.from(latest.sealed).equals(Buffer.from(CiphertextBlob))) return saved(title)
      // Renamed while this save ran: once more, with the new title.
      if (attempt === 1 && latest?.state === entry.state && latest.version === entry.version) {
        basis = latest as Live
        continue
      }
      await store.s3
        .send(
          new DeleteObjectCommand({
            Bucket: store.bucket,
            Key: objectKey(store, id),
            VersionId: objectVersion,
            BypassGovernanceRetention: true,
          }),
        )
        .catch(() => console.warn('conversations: orphan_version'))
      live(latest)
      throw new Refused(409, 'version_conflict')
    }
  }
}

/**
 * Rewrites the sealed field of a saved conversation. Its version and date stay,
 * so an open chat's next save is not refused. `change` returns what to write,
 * or null to leave the entry as it is. Returns what the entry then holds.
 */
async function reseal(
  store: Store,
  id: string,
  change: (entry: Live, sealed: Sealed) => Sealed | null,
  named?: Entry['named'],
): Promise<Sealed> {
  // Again if a save or another change got in between.
  for (let attempt = 1; attempt <= 3; attempt++) {
    const entry = live(await getEntry(store, id))
    if (entry.state === 'deleting') throw new Refused(409, 'delete_incomplete')
    if (!entry.sealed) throw new Refused(409, 'version_conflict')
    const sealed = await unseal(store, entry)
    const next = change(entry, sealed)
    if (!next) return sealed
    const CiphertextBlob = await seal(store, id, next)
    try {
      await store.dynamo.send(
        new UpdateItemCommand({
          TableName: store.table,
          Key: itemKey(store, id),
          UpdateExpression: named ? 'SET #sealed = :sealed, #named = :named' : 'SET #sealed = :sealed',
          ConditionExpression: '#version = :expected AND #state = :saved AND #sealed = :old',
          ExpressionAttributeNames: {
            '#version': 'version',
            '#state': 'state',
            '#sealed': 'sealed',
            ...(named && { '#named': 'named' }),
          },
          ExpressionAttributeValues: {
            ':expected': { N: String(entry.version) },
            ':saved': { S: 'saved' },
            ':old': { B: entry.sealed },
            ':sealed': { B: CiphertextBlob },
            ...(named && { ':named': { S: named } }),
          },
        }),
      )
      return next
    } catch (error) {
      if (!isConditionFailure(error)) throw error
    }
  }
  throw new Refused(409, 'version_conflict')
}

/**
 * Sets a saved conversation's title (#56). It is sealed with the user's key, as
 * every title is. A generated title never replaces one already set.
 */
export async function rename(
  store: Store,
  id: string,
  title: string,
  generated: boolean,
): Promise<{ id: string; title: string }> {
  const sealed = await reseal(
    store,
    id,
    (entry, sealed) => (generated && entry.named ? null : { ...sealed, title }),
    generated ? 'generated' : 'manual',
  )
  return { id, title: sealed.title }
}

/**
 * Archives a saved conversation, or restores it (#61). Its content is not read
 * or written. The next save of it restores it too.
 */
export async function archive(store: Store, id: string, archived: boolean): Promise<{ id: string; archived: boolean }> {
  await reseal(store, id, (_, { archived: was, ...sealed }) =>
    Boolean(was) === archived ? null : { ...sealed, ...(archived && { archived: true }) },
  )
  return { id, archived }
}

/**
 * Puts a saved conversation in a project, or in none (#297). One attribute of
 * its entry: no content is read or written, so it needs no KMS, and its version
 * and date stay.
 */
export async function move(
  store: Pick<Store, 'dynamo' | 'table' | 'sub'>,
  id: string,
  project: string | null,
): Promise<{ id: string; projectId?: string }> {
  if (project) {
    const { Item } = await store.dynamo.send(
      new GetItemCommand({ TableName: store.table, Key: itemKey(store, PROJECT_PREFIX + project), ConsistentRead: true }),
    )
    if (!Item) throw new Refused(404, 'project_not_found')
  }
  try {
    await store.dynamo.send(
      new UpdateItemCommand({
        TableName: store.table,
        Key: itemKey(store, id),
        UpdateExpression: project ? 'SET #moved = :moved, #project = :project' : 'SET #moved = :moved REMOVE #project',
        // Neither creates an entry nor touches one being or already deleted.
        ConditionExpression: 'attribute_exists(#id) AND #state <> :deleting AND #state <> :deleted',
        ExpressionAttributeNames: { '#id': 'id', '#state': 'state', '#moved': 'moved', '#project': 'project' },
        ExpressionAttributeValues: {
          ':moved': { BOOL: true },
          ':deleting': { S: 'deleting' },
          ':deleted': { S: 'deleted' },
          ...(project && { ':project': { S: project } }),
        },
      }),
    )
  } catch (error) {
    if (!isConditionFailure(error)) throw error
    // Says which: gone, or a delete that has not finished.
    live(await getEntry(store, id))
    throw new Refused(409, 'delete_incomplete')
  }
  return { id, ...(project && { projectId: project }) }
}

/**
 * Removes every version and leaves the marker. It needs no KMS, so it works with
 * a disabled key, and it sweeps even without an entry. Safe to repeat.
 */
export async function remove(store: Store, id: string): Promise<void> {
  try {
    // Blocks further saves before anything is removed, including a first save
    // that has not recorded the conversation yet.
    await store.dynamo.send(
      new UpdateItemCommand({
        TableName: store.table,
        Key: itemKey(store, id),
        UpdateExpression:
          'SET #state = :deleting, #version = if_not_exists(#version, :zero), ' +
          '#created = if_not_exists(#created, :at), #updated = if_not_exists(#updated, :at)',
        ExpressionAttributeNames: { '#state': 'state', '#version': 'version', '#created': 'createdAt', '#updated': 'updatedAt' },
        ExpressionAttributeValues: {
          ':deleting': { S: 'deleting' },
          ':zero': { N: '0' },
          ':at': { S: store.now().toISOString() },
        },
      }),
    )

    await erase(store, await versionsOf(store, id))
    if ((await versionsOf(store, id)).length) throw new Error('versions_remain')

    // Replaces the whole entry: the title, hash and dates go.
    await store.dynamo.send(
      new PutItemCommand({
        TableName: store.table,
        Item: {
          ...itemKey(store, id),
          state: { S: 'deleted' },
          version: { N: '0' },
          createdAt: { S: NO_DATE },
          updatedAt: { S: NO_DATE },
        },
      }),
    )
  } catch {
    throw new Refused(502, 'delete_incomplete')
  }
}
