import { hasOnly, isUuid, readMessage, textOf, type Message } from './format'

/** What a saved conversation may hold. OpenTofu sets the counts and sizes; format.ts, the shape. */
export interface Limits {
  maxConversations: number
  maxMessages: number
  maxBytes: number
  /** Saves of one conversation. Each save keeps another object version. */
  maxVersions: number
}

export const TITLE_CHARS = 60

export interface SaveRequest {
  /** The version the caller last saw, or 0 for a new conversation. */
  version: number
  messages: Message[]
  /** The project the chat was started in (#284). Used by the first save only. */
  projectId?: string
}

// The browser chooses the ID. It is only ever used under the caller's own sub.
export const isConversationId = isUuid

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * A save request, or null if anything about it is unexpected. A user, key,
 * title, or timestamp in the body is refused, not ignored. Unlike a chat
 * request, turns need not alternate: a stopped reply can leave a gap.
 */
export function readSave(body: string | null, isBase64Encoded: boolean, limits: Limits): SaveRequest | null {
  if (!body) return null
  const text = isBase64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body
  if (Buffer.byteLength(text, 'utf8') > limits.maxBytes) return null

  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  if (!isRecord(parsed) || !hasOnly(parsed, ['version', 'messages', 'projectId'])) return null

  const { version, messages, projectId } = parsed
  if (projectId !== undefined && !isUuid(projectId)) return null
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 0) return null
  if (!Array.isArray(messages) || messages.length < 1 || messages.length > limits.maxMessages) return null

  const clean: Message[] = []
  const ids = new Set<string>()
  for (const value of messages) {
    const message = readMessage(value, ids)
    if (!message || (clean.length === 0 && message.role !== 'user')) return null
    if (message.id) ids.add(message.id)
    clean.push(message)
  }
  return { version, messages: clean, ...(projectId !== undefined && { projectId }) }
}

/**
 * A request to move a saved conversation into a project, or with null out of
 * one (#297): that field and nothing else, so that it is never taken for a save.
 */
export function readMove(body: string | null, isBase64Encoded: boolean): { projectId: string | null } | null {
  if (!body || body.length > 200) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(isBase64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body)
  } catch {
    return null
  }
  if (!isRecord(parsed) || !hasOnly(parsed, ['projectId'])) return null
  const { projectId } = parsed
  return projectId === null || isUuid(projectId) ? { projectId } : null
}

/** A request to archive a saved conversation, or restore it (#61): that field and nothing else. */
export function readArchive(body: string | null, isBase64Encoded: boolean): { archived: boolean } | null {
  if (!body || body.length > 200) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(isBase64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body)
  } catch {
    return null
  }
  if (!isRecord(parsed) || !hasOnly(parsed, ['archived'])) return null
  const { archived } = parsed
  return typeof archived === 'boolean' ? { archived } : null
}

/** One line, with no control or hidden characters. */
export const cleanTitle = (text: string) =>
  text
    .replace(/\s+/g, ' ')
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .trim()

/**
 * A request to set a saved conversation's title (#56): by the user (`title`), or
 * the generated one (`generatedTitle`), which never replaces a title already set.
 * That field and nothing else, as for a move.
 */
export function readRename(body: string | null, isBase64Encoded: boolean): { title: string; generated: boolean } | null {
  if (!body || body.length > 2_000) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(isBase64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body)
  } catch {
    return null
  }
  const generated = isRecord(parsed) && 'generatedTitle' in parsed
  const key = generated ? 'generatedTitle' : 'title'
  if (!isRecord(parsed) || !hasOnly(parsed, [key]) || typeof parsed[key] !== 'string') return null
  const title = cleanTitle(parsed[key])
  return title && Array.from(title).length <= TITLE_CHARS ? { title, generated } : null
}

/** The start of the first message, on one line. Splits no surrogate pair. */
export const titleOf = (messages: Message[]) =>
  Array.from(textOf(messages[0]).replace(/\s+/g, ' ').trim()).slice(0, TITLE_CHARS).join('')
