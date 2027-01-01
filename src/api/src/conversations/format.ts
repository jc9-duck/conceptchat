/**
 * The saved message format (#59, #150): ordered typed parts, optional lineage,
 * and what each reply used. Schema 3 adds tool parts, and is written only for a
 * conversation that has one, so that a rollback affects no other. Schema 4
 * (#242) adds web searches, which keep their source links and no snippet, and
 * is likewise written only for a conversation with a search. Schema 1,
 * `{ role, content }`, is still read, and upgraded in memory only: stored
 * versions are never rewritten. Schema 5 (#60) adds `earlier` to a user message
 * that was edited, and is written only for a conversation with one.
 *
 * Everything under `reply`, and every tool part, comes back from the browser. It
 * is for display only, and must never feed a cap, a bill or a permission.
 */
import catalog from '../../../../config/models.json'
import {
  MAX_CALLS,
  MAX_INPUT_BYTES,
  MAX_RESULT_BYTES,
  MAX_SOURCES,
  MAX_TITLE_CHARS,
  jsonBytes,
  resultBytes,
} from '../chat/tool-steps'
import { SEARCH_SERVER_ID, SERVER_ID } from '../tools/config'
import { SEARCH_TOOL_NAME, sourceUrl } from '../tools/web-search'

export const SCHEMA = 2
export const TOOL_SCHEMA = 3
export const SEARCH_SCHEMA = 4
export const EDIT_SCHEMA = 5
/** A little over what chat lets one reply's results reach (tool-steps.ts). */
export const MAX_SAVED_RESULTS_BYTES = 25 * 1024
export const MAX_REFUSED_CHARS = 1_000
export const MAX_USER_CHARS = 4_000
export const MAX_ASSISTANT_CHARS = 64_000
export const MAX_PARTS = 16
export const MAX_ATTEMPT = 1_000
/** Far above what chat can report today. Refuses nonsense, not large replies. */
export const MAX_TOKENS = 1_000_000

/** The most the deployment's memory limit may be set to (infra/dev/variables.tf). */
export const MAX_SAVED_MEMORIES = 50

export const STATUSES = ['complete', 'stopped', 'failed'] as const
/** Every effort level a model has had. A test keeps the configured ones within these. */
export const EFFORTS = ['none', 'low', 'medium', 'high']

export interface TextPart {
  type: 'text'
  text: string
}

/** One tool call of a reply, and what came of it. In order with the text. */
export interface ToolPart {
  type: 'tool'
  server: string
  tool: string
  input: Record<string, unknown>
  status: (typeof TOOL_STATUSES)[number]
  result: string
  truncated?: true
  /** Why it was not run. */
  refused?: string
  /** On a web search only, always: the links it used. Its `result` is empty. */
  sources?: SavedSource[]
}

export interface SavedSource {
  url: string
  title: string
}

/** Another type is refused until it is designed. */
export type Part = TextPart | ToolPart

export const TOOL_STATUSES = ['ran', 'denied', 'failed'] as const

export interface ReplyRecord {
  status: (typeof STATUSES)[number]
  model: string
  effort?: string
  /** Absent when the counts never arrived. */
  usage?: { inputTokens: number; outputTokens: number }
  /** How many memories the model was given (#165). */
  memories?: number
}

export interface Message {
  id?: string
  role: 'user' | 'assistant'
  parts: Part[]
  /** The id of an earlier message in this conversation. */
  parentMessageId?: string
  /** Which try at a reply, or which version of an edited message, this is. */
  attempt?: { number: number }
  /** Assistant only. Absent on a reply saved as schema 1. */
  reply?: ReplyRecord
  /**
   * On an edited user message (#60): its other versions, each with everything
   * that followed it. The list this message is in is the version last shown.
   */
  earlier?: Message[][]
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export const hasOnly = (value: Record<string, unknown>, keys: string[]) =>
  Object.keys(value).every((key) => keys.includes(key))

export const isUuid = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)

const isWhole = (value: unknown, min: number, max: number): value is number =>
  Number.isSafeInteger(value) && (value as number) >= min && (value as number) <= max

export const textOf = (message: Message) => message.parts.map((part) => (part.type === 'text' ? part.text : '')).join('')

/**
 * A model in an approved family: models come and go, and a saved reply must
 * outlive its model. So this is wider than what chat accepts, and calls nothing.
 */
const isKnownModel = (id: unknown): id is string =>
  typeof id === 'string' &&
  /^[a-z0-9][a-z0-9.:-]{0,99}$/.test(id) &&
  catalog.discovery.families.some(({ prefix }) => id.startsWith(prefix))

/** Links and titles only. An address with anything else in it is refused, not trimmed. */
function readSources(value: unknown): SavedSource[] | null {
  if (!Array.isArray(value) || value.length > MAX_SOURCES) return null
  const sources: SavedSource[] = []
  for (const source of value) {
    if (!isRecord(source) || !hasOnly(source, ['url', 'title'])) return null
    const { url, title } = source
    if (typeof url !== 'string' || sourceUrl(url) === null) return null
    if (typeof title !== 'string' || title.length > MAX_TITLE_CHARS) return null
    sources.push({ url, title })
  }
  return jsonBytes(sources) > MAX_RESULT_BYTES ? null : sources
}

function readToolPart(value: Record<string, unknown>): ToolPart | null {
  if (!hasOnly(value, ['type', 'server', 'tool', 'input', 'status', 'result', 'truncated', 'refused', 'sources'])) return null
  const { server, tool, input, result, truncated, refused } = value
  const status = TOOL_STATUSES.find((known) => known === value.status)
  if (!status || typeof server !== 'string' || server.length > 64 || !SERVER_ID.test(server)) return null
  if (typeof tool !== 'string' || !/^[\w-]{1,64}$/.test(tool)) return null
  if (!isRecord(input) || jsonBytes(input) > MAX_INPUT_BYTES) return null
  if (typeof result !== 'string' || jsonBytes(result) > MAX_RESULT_BYTES) return null
  if (truncated !== undefined && truncated !== true) return null
  if (refused !== undefined && (typeof refused !== 'string' || refused.length > MAX_REFUSED_CHARS)) return null
  // A search keeps no snippet (AWS's terms), and must say what its sources were, if none.
  let sources: SavedSource[] | undefined
  if (server === SEARCH_SERVER_ID) {
    const read = readSources(value.sources)
    if (tool !== SEARCH_TOOL_NAME || result !== '' || !read) return null
    sources = read
  } else if (value.sources !== undefined) {
    return null
  }
  return {
    type: 'tool',
    server,
    tool,
    input,
    status,
    result,
    ...(truncated && { truncated }),
    ...(refused !== undefined && { refused }),
    ...(sources && { sources }),
  }
}

/** Text parts, and for a reply also tool parts. A message needs something to show. */
function readParts(value: unknown, max: number, tools: boolean): Part[] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_PARTS) return null
  const parts: Part[] = []
  let length = 0
  let calls = 0
  let savedBytes = 0
  for (const part of value) {
    if (!isRecord(part)) return null
    if (part.type === 'tool') {
      const call = tools ? readToolPart(part) : null
      if (!call) return null
      calls++
      savedBytes += resultBytes({ text: call.result, sources: call.sources })
      parts.push(call)
      continue
    }
    const { type, text } = part
    if (!hasOnly(part, ['type', 'text']) || type !== 'text' || typeof text !== 'string' || text === '') return null
    length += text.length
    parts.push({ type, text })
  }
  if (length > max || calls > MAX_CALLS || savedBytes > MAX_SAVED_RESULTS_BYTES) return null
  return calls > 0 || textOf({ role: 'user', parts }).trim() !== '' ? parts : null
}

function readReply(value: unknown): ReplyRecord | null {
  if (!isRecord(value) || !hasOnly(value, ['status', 'model', 'effort', 'usage', 'memories'])) return null
  const { model, effort, usage } = value
  const status = STATUSES.find((known) => known === value.status)
  if (!status || !isKnownModel(model)) return null
  if (effort !== undefined && (typeof effort !== 'string' || !EFFORTS.includes(effort))) return null

  const { memories } = value
  if (memories !== undefined && !isWhole(memories, 1, MAX_SAVED_MEMORIES)) return null

  const reply: ReplyRecord = {
    status,
    model,
    ...(effort !== undefined && { effort }),
    ...(memories !== undefined && { memories }),
  }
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
function readMessage(value: Record<string, unknown>, earlier: Set<string>): Message | null {
  if (!hasOnly(value, ['id', 'role', 'parts', 'content', 'parentMessageId', 'attempt', 'reply', 'earlier'])) return null
  const { id, role, content, parentMessageId, attempt, reply } = value
  if (role !== 'user' && role !== 'assistant') return null
  if (content !== undefined && value.parts !== undefined) return null
  const max = role === 'user' ? MAX_USER_CHARS : MAX_ASSISTANT_CHARS
  const parts = readParts(content === undefined ? value.parts : [{ type: 'text', text: content }], max, role === 'assistant')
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
    if (!isRecord(attempt) || !hasOnly(attempt, ['number'])) return null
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

/**
 * The messages of a save request, or null. At most `max` of them, counting every
 * version. Each list starts with the user's message, and an id is used once.
 */
export function readMessages(values: unknown, max: number): Message[] | null {
  const used = new Set<string>()
  let count = 0
  /** `before` holds the ids a parent may name. `version`: this list is in an `earlier`. */
  const readList = (list: unknown, before: Set<string>, version: boolean): Message[] | null => {
    if (!Array.isArray(list) || list.length < 1) return null
    const messages: Message[] = []
    for (const value of list) {
      if (++count > max || !isRecord(value)) return null
      const message = readMessage(value, before)
      if (!message || (messages.length === 0 && message.role !== 'user')) return null
      if (message.id && used.has(message.id)) return null
      if (message.id) used.add(message.id)
      const { earlier } = value
      if (earlier !== undefined) {
        // A version's first message has none: its siblings are all beside the one shown.
        if (message.role !== 'user' || (version && messages.length === 0)) return null
        if (!Array.isArray(earlier) || earlier.length < 1 || earlier.length >= MAX_ATTEMPT) return null
        message.earlier = []
        for (const other of earlier) {
          const read = readList(other, new Set(before), true)
          if (!read) return null
          message.earlier.push(read)
        }
      }
      if (message.id) before.add(message.id)
      messages.push(message)
    }
    return messages
  }
  return readList(values, new Set(), false)
}

/** Every message, those of earlier versions included. */
const everyMessage = (messages: Message[]): Message[] =>
  messages.flatMap((message) => [message, ...(message.earlier ?? []).flatMap(everyMessage)])

export const schemaFor = (messages: Message[]) => {
  const every = everyMessage(messages)
  if (every.some((message) => message.earlier)) return EDIT_SCHEMA
  const tools = every.flatMap((message) => message.parts).filter((part) => part.type === 'tool')
  if (tools.some((part) => part.server === SEARCH_SERVER_ID)) return SEARCH_SCHEMA
  return tools.length ? TOOL_SCHEMA : SCHEMA
}

/** The messages of a stored document, or null for a format this code does not know. */
export function messagesOf(document: { schema?: unknown; messages?: unknown }): Message[] | null {
  if ([SCHEMA, TOOL_SCHEMA, SEARCH_SCHEMA, EDIT_SCHEMA].includes(document.schema as number)) return document.messages as Message[]
  if (document.schema !== 1) return null
  return (document.messages as { role: Message['role']; content: string }[]).map(({ role, content }) => ({
    role,
    parts: [{ type: 'text', text: content }],
  }))
}
