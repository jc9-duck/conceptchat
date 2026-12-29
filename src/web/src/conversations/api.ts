// The saved-conversation routes (src/api/README.md#saved-conversations). A
// success is reported only when the API's own reply confirms it. Server error
// text is never carried, and nothing is logged.

/** The conversations function stops at 20 seconds. */
const TIMEOUT_MS = 30_000

const SERVER_CODES = [
  'saving_unavailable',
  'not_found',
  'version_conflict',
  'delete_incomplete',
  'limit_reached',
  'invalid_request',
  'unavailable',
  'integrity_failed',
] as const

export type Code = (typeof SERVER_CODES)[number] | 'unauthorized' | 'throttled' | 'network' | 'failed'

export type Result<T> = { ok: true; value: T } | { ok: false; code: Code }

/** One tool call of a reply, as saved (#150). */
export interface SavedToolPart {
  type: 'tool'
  server: string
  tool: string
  input: Record<string, unknown>
  status: 'ran' | 'denied' | 'failed'
  result: string
  truncated?: boolean
  refused?: string
}

export type SavedPart = { type: 'text'; text: string } | SavedToolPart

/** Saved format schema 2 and 3 (src/api/src/conversations/format.ts, which checks it). */
export interface SavedMessage {
  id?: string
  role: 'user' | 'assistant'
  parts: SavedPart[]
  parentMessageId?: string
  attempt?: { number: number }
  reply?: {
    status: 'complete' | 'stopped' | 'failed'
    model: string
    effort?: string
    usage?: { inputTokens: number; outputTokens: number }
  }
}

export const textOf = (message: SavedMessage) => message.parts.map((part) => (part.type === 'text' ? part.text : '')).join('')

const isPart = (part: Partial<SavedToolPart> | { type?: string; text?: unknown } | null, role: unknown) => {
  if (part?.type === 'text') return typeof (part as { text?: unknown }).text === 'string'
  if (part?.type !== 'tool' || role !== 'assistant') return false
  const { server, tool, input, status, result, refused } = part as Partial<SavedToolPart>
  return (
    [server, tool, result].every((value) => typeof value === 'string') &&
    typeof input === 'object' &&
    input !== null &&
    (status === 'ran' || status === 'denied' || status === 'failed') &&
    (refused === undefined || typeof refused === 'string')
  )
}

/** Refuses a shape this build cannot show, such as an unknown part. */
const isMessage = (value: unknown) => {
  const { role, parts } = (value ?? {}) as Partial<SavedMessage>
  return (
    (role === 'user' || role === 'assistant') &&
    Array.isArray(parts) &&
    parts.every((part) => isPart(part, role))
  )
}

export interface Summary {
  id: string
  title: string | null
  version: number
  state: 'saved' | 'incomplete' | 'deleting'
  updatedAt: string
}

export type ConversationsApi = ReturnType<typeof createConversationsApi>

type Body = Record<string, unknown> | null

export function createConversationsApi(
  apiUrl: string | null | undefined,
  getAccessToken: () => string | undefined,
  getIdToken: () => string | undefined,
) {
  async function call<T>(method: string, path: string, read: (body: Body) => T | null, body?: object): Promise<Result<T>> {
    if (!apiUrl) return { ok: false, code: 'saving_unavailable' }
    const access = getAccessToken()
    const id = getIdToken()
    if (!access || !id) return { ok: false, code: 'unauthorized' }

    let response: Response
    let reply: Body
    try {
      response = await fetch(`${apiUrl}/conversations${path}`, {
        method,
        headers: {
          authorization: `Bearer ${access}`,
          'x-id-token': id,
          ...(body && { 'content-type': 'application/json' }),
        },
        ...(body && { body: JSON.stringify(body) }),
        cache: 'no-store',
        credentials: 'omit',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
      reply = (await response.json().catch(() => null)) as Body
    } catch {
      return { ok: false, code: 'network' }
    }

    if (response.status === 401) return { ok: false, code: 'unauthorized' }
    if (response.status === 429) return { ok: false, code: 'throttled' }
    if (!response.ok) return { ok: false, code: SERVER_CODES.find((code) => code === reply?.code) ?? 'failed' }
    const value = read(reply)
    return value === null ? { ok: false, code: 'failed' } : { ok: true, value }
  }

  const version = (body: Body) => (typeof body?.version === 'number' ? { version: body.version } : null)

  return {
    list: () =>
      call('GET', '', (body) => (Array.isArray(body?.conversations) ? (body.conversations as Summary[]) : null)),
    read: (id: string) =>
      call('GET', `/${id}`, (body) =>
        typeof body?.version === 'number' && Array.isArray(body.messages) && body.messages.every(isMessage)
          ? { version: body.version, messages: body.messages as SavedMessage[] }
          : null,
      ),
    save: (id: string, expected: number, messages: SavedMessage[]) =>
      call('PUT', `/${id}`, version, { version: expected, messages }),
    remove: (id: string) => call('DELETE', `/${id}`, (body) => (body?.deleted === true ? true : null)),
  }
}
