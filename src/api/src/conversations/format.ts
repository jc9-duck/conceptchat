/**
 * The saved message format, schema 2 (#59): ordered typed parts, optional
 * lineage, and what each reply used. Schema 1, `{ role, content }`, is still
 * read, and upgraded in memory only: stored versions are never rewritten.
 *
 * Everything under `reply` comes back from the browser. It is for display only,
 * and must never feed a cap or a bill.
 */
import catalog from '../../../../config/models.json'

export const SCHEMA = 2
export const MAX_USER_CHARS = 4_000
export const MAX_ASSISTANT_CHARS = 64_000
export const MAX_PARTS = 16
export const MAX_ATTEMPT = 1_000
/** Far above what chat can report today. Refuses nonsense, not large replies. */
export const MAX_TOKENS = 1_000_000

export const STATUSES = ['complete', 'stopped', 'failed'] as const
/** Every effort level a model has had. A test keeps the catalog within these. */
export const EFFORTS = ['none', 'low', 'medium', 'high']

/** Text only. Another type is refused until it is designed. */
export interface Part {
  type: 'text'
  text: string
}

export interface ReplyRecord {
  status: (typeof STATUSES)[number]
  model: string
  effort?: string
  /** Absent when the counts never arrived. */
  usage?: { inputTokens: number; outputTokens: number }
}

export interface Message {
  id?: string
  role: 'user' | 'assistant'
  parts: Part[]
  /** The id of an earlier message in this conversation. */
  parentMessageId?: string
  /** Which try at a reply this is. Assistant only. */
  attempt?: { number: number }
  /** Assistant only. Absent on a reply saved as schema 1. */
  reply?: ReplyRecord
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export const hasOnly = (value: Record<string, unknown>, keys: string[]) =>
  Object.keys(value).every((key) => keys.includes(key))

export const isUuid = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)

const isWhole = (value: unknown, min: number, max: number): value is number =>
  Number.isSafeInteger(value) && (value as number) >= min && (value as number) <= max

export const textOf = (message: Message) => message.parts.map((part) => part.text).join('')

/**
 * A catalog model, or one in an approved family: discovered models (#162) come
 * and go, and a saved reply must outlive its model. So this is wider than what
 * chat accepts, and calls nothing.
 */
const isKnownModel = (id: unknown): id is string =>
  typeof id === 'string' &&
  /^[a-z0-9][a-z0-9.:-]{0,99}$/.test(id) &&
  (catalog.models.some((model) => model.id === id) ||
    catalog.discovery.families.some(({ prefix }) => id.startsWith(prefix)))

function readParts(value: unknown, max: number): Part[] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_PARTS) return null
  const parts: Part[] = []
  let length = 0
  for (const part of value) {
    if (!isRecord(part) || !hasOnly(part, ['type', 'text'])) return null
    const { type, text } = part
    if (type !== 'text' || typeof text !== 'string' || text === '') return null
    length += text.length
    parts.push({ type, text })
  }
  return length <= max && parts.some((part) => part.text.trim() !== '') ? parts : null
}

function readReply(value: unknown): ReplyRecord | null {
  if (!isRecord(value) || !hasOnly(value, ['status', 'model', 'effort', 'usage'])) return null
  const { model, effort, usage } = value
  const status = STATUSES.find((known) => known === value.status)
  if (!status || !isKnownModel(model)) return null
  if (effort !== undefined && (typeof effort !== 'string' || !EFFORTS.includes(effort))) return null

  const reply: ReplyRecord = { status, model, ...(effort !== undefined && { effort }) }
  if (usage === undefined) return reply
  if (!isRecord(usage) || !hasOnly(usage, ['inputTokens', 'outputTokens'])) return null
  const { inputTokens, outputTokens } = usage
  if (!isWhole(inputTokens, 0, MAX_TOKENS) || !isWhole(outputTokens, 0, MAX_TOKENS)) return null
  return { ...reply, usage: { inputTokens, outputTokens } }
}

/**
 * One message of a save request, rebuilt from known fields, or null if anything
 * about it is unexpected. `content` is the schema 1 form, still accepted from a
 * tab loaded before this format. `earlier` holds the ids before this one.
 */
export function readMessage(value: unknown, earlier: Set<string>): Message | null {
  if (!isRecord(value) || !hasOnly(value, ['id', 'role', 'parts', 'content', 'parentMessageId', 'attempt', 'reply'])) return null
  const { id, role, content, parentMessageId, attempt, reply } = value
  if (role !== 'user' && role !== 'assistant') return null
  if (content !== undefined && value.parts !== undefined) return null
  const max = role === 'user' ? MAX_USER_CHARS : MAX_ASSISTANT_CHARS
  const parts = readParts(content === undefined ? value.parts : [{ type: 'text', text: content }], max)
  if (!parts) return null

  const message: Message = { role, parts }
  if (id !== undefined) {
    if (!isUuid(id) || earlier.has(id)) return null
    message.id = id
  }
  if (parentMessageId !== undefined) {
    if (typeof parentMessageId !== 'string' || !earlier.has(parentMessageId)) return null
    message.parentMessageId = parentMessageId
  }
  if (attempt !== undefined) {
    if (role !== 'assistant' || !isRecord(attempt) || !hasOnly(attempt, ['number'])) return null
    if (!isWhole(attempt.number, 1, MAX_ATTEMPT)) return null
    message.attempt = { number: attempt.number }
  }
  if (reply !== undefined) {
    const record = role === 'assistant' ? readReply(reply) : null
    if (!record) return null
    message.reply = record
  }
  return message
}

/** The messages of a stored document, or null for a format this code does not know. */
export function messagesOf(document: { schema?: unknown; messages?: unknown }): Message[] | null {
  if (document.schema === SCHEMA) return document.messages as Message[]
  if (document.schema !== 1) return null
  return (document.messages as { role: Message['role']; content: string }[]).map(({ role, content }) => ({
    role,
    parts: [{ type: 'text', text: content }],
  }))
}
