import { isRecord, MAX_SERVERS, readToolRun, type ToolRun } from './tool-steps'

/**
 * Limits on what the browser may send. They bound that part of one request's
 * input tokens, and so of its cost: a token is at least about one byte of text.
 * The server adds memory and new tool results on top (docs/cost.md).
 * The web client trims to the same numbers (src/web/src/chat/history.ts).
 */
export const MAX_BODY_BYTES = 32 * 1024
/** A request that continues a reply also carries its tool calls and results (#150). */
export const MAX_TOOL_BODY_BYTES = 64 * 1024
export const MAX_MESSAGES = 20
export const MAX_USER_CHARS = 4_000
export const MAX_ASSISTANT_CHARS = 20_000

export interface Turn {
  role: 'user' | 'assistant'
  content: string
}

export interface ChatRequest {
  turns: Turn[]
  model?: string
  effort?: string
  /** MCP servers turned on for this conversation. Empty means no tools. */
  servers: string[]
  toolRun?: ToolRun
  /** Use the caller's saved memories (#165). Their text is never sent by the browser. */
  memory: boolean
  /** The project the chat is in (#284). Its instructions are never sent by the browser. */
  project?: string
  /** Use the caller's saved custom instructions (#285). The browser never sends their text. */
  instructions: boolean
  /** Groups usage records (#254). A random ID, and nothing is trusted to it. */
  session?: string
  /** Whether Zero Data Retention is on, for the usage record only. */
  zdr?: boolean
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
/** Only this shape, so that nothing else can be put into a usage record. */
const SESSION = UUID

const hasOnly = (value: Record<string, unknown>, keys: string[]) => Object.keys(value).every((key) => keys.includes(key))

/**
 * The turns and the chosen model in a request body, or null if anything about it
 * is unexpected. A system prompt or token limit is refused. The model and effort
 * are only names here; catalog.ts decides whether they are offered. Turns start
 * and end with the user and alternate.
 */
export function readRequest(body: string | null, isBase64Encoded = false): ChatRequest | null {
  if (!body) return null
  const text = isBase64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body
  const size = Buffer.byteLength(text, 'utf8')
  if (size > MAX_TOOL_BODY_BYTES) return null

  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  if (!isRecord(parsed) || !hasOnly(parsed, ['messages', 'model', 'effort', 'tools', 'toolRun', 'memory', 'instructions', 'project', 'session', 'zdr'])) return null

  const { messages, model, effort, tools: servers = [], project, session, zdr } = parsed
  if (project !== undefined && (typeof project !== 'string' || !UUID.test(project))) return null
  if (session !== undefined && (typeof session !== 'string' || !SESSION.test(session))) return null
  if (zdr !== undefined && typeof zdr !== 'boolean') return null
  if (parsed.toolRun === undefined && size > MAX_BODY_BYTES) return null
  if (!Array.isArray(servers) || servers.length > MAX_SERVERS || new Set(servers).size !== servers.length) return null
  if (!servers.every((id): id is string => typeof id === 'string')) return null
  const toolRun = parsed.toolRun === undefined ? undefined : readToolRun(parsed.toolRun)
  if (toolRun === null || (toolRun && !servers.length)) return null
  if (model !== undefined && typeof model !== 'string') return null
  if (effort !== undefined && typeof effort !== 'string') return null
  if (parsed.memory !== undefined && typeof parsed.memory !== 'boolean') return null
  if (parsed.instructions !== undefined && typeof parsed.instructions !== 'boolean') return null
  if (!Array.isArray(messages) || messages.length > MAX_MESSAGES || messages.length % 2 !== 1) return null

  const turns: Turn[] = []
  for (const [index, message] of messages.entries()) {
    if (!isRecord(message) || !hasOnly(message, ['role', 'content'])) return null
    const role = index % 2 === 0 ? 'user' : 'assistant'
    const { content } = message
    const max = role === 'user' ? MAX_USER_CHARS : MAX_ASSISTANT_CHARS
    if (message.role !== role || typeof content !== 'string') return null
    if (content.trim() === '' || content.length > max) return null
    turns.push({ role, content })
  }
  return {
    turns,
    model,
    effort,
    servers,
    memory: parsed.memory === true,
    instructions: parsed.instructions === true,
    ...(toolRun && { toolRun }),
    ...(project !== undefined && { project }),
    ...(session !== undefined && { session }),
    ...(zdr !== undefined && { zdr }),
  }
}
