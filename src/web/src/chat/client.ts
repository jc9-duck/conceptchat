// Sends one chat turn and reads the streamed reply: one JSON event per line.
// Only the codes below leave this file. Server, AWS, and model error text is
// never shown, and nothing is logged. A failed request is noted for the user's
// own report (diagnostics/log.ts).
import { recordFailure } from '../diagnostics/log'
import type { Choice } from './catalog'
import type { Turn } from './history'
import { readCalls, readResult, type ToolCall, type ToolResult, type ToolRun } from './tools'
import type { Tokens } from './usage'

/**
 * The reply must produce something this often, or it is abandoned. Nothing
 * arrives while a model reasons, so this is just over the chat function's
 * 180-second timeout (infra/dev/api.tf).
 */
const IDLE_TIMEOUT_MS = 185_000

export const NOTICES = {
  expired: 'Your sign-in has expired. Sign out, then sign in again.',
  throttled: 'Too many messages at once. Wait a few seconds and try again.',
  day_limit: "The demo's daily chat limit is reached. Try again tomorrow (UTC).",
  month_limit: "The demo's monthly chat limit is reached.",
  budget_used:
    'Not enough of your spending budget is left for this message. A new chat or a cheaper model costs less, and the person who invited you can add more.',
  disabled: 'Chat is turned off right now.',
  timeout: 'The reply took too long and was cut off. Try again.',
  model_unavailable: 'This model is unavailable. Pick another.',
  unavailable: 'The model is temporarily unavailable. Try again shortly.',
  broken: 'The connection broke before the reply finished.',
  network: "Couldn't reach the server. Check your connection and try again.",
  invalid_request: "That message couldn't be sent. Start a new chat and try again.",
  failed: 'Something went wrong. Try again.',
  not_configured: "Chat isn't set up in this build.",
  stopped: 'Stopped.',
  max_tokens: 'The reply reached its length limit.',
  tools_unavailable: 'This model cannot use tools right now. Turn them off, or pick another.',
  tool_limit: 'The reply reached its limit of 5 tool calls.',
  tool_refused: 'The model asked for a tool that is not available.',
  blocked_site: "That site isn't allowed here, so I didn't search for it.",
  approval_lost: 'The approval expired or no longer matches. Ask again.',
  no_room: 'The model used up its reply limit before answering. Try a lower effort or another model.',
  empty: 'The model finished without writing an answer. Try again, or try a lower effort or another model.',
}

export type Notice = keyof typeof NOTICES

const SERVER_CODES: readonly Notice[] = [
  'throttled',
  'day_limit',
  'month_limit',
  'budget_used',
  'disabled',
  'timeout',
  'model_unavailable',
  'unavailable',
  'broken',
  'invalid_request',
  'failed',
  'tools_unavailable',
]

const serverCode = (code: unknown, fallback: Notice): Notice =>
  SERVER_CODES.find((known) => known === code) ?? fallback

const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0

const tokensIn = (usage: unknown): Tokens | null => {
  const { inputTokens: input, outputTokens: output } = (usage ?? {}) as Record<string, unknown>
  return isCount(input) && isCount(output) ? { input, output } : null
}

const byStatus = (status: number): Notice => {
  if (status === 401 || status === 403) return 'expired'
  if (status === 429) return 'throttled'
  if (status === 504) return 'timeout'
  if (status === 503) return 'unavailable'
  return 'failed'
}

/**
 * Calls `onText` for each piece of the reply, and `onUsage` if the API reports
 * the token counts. Returns a notice about how it ended, or null for a normal
 * end. Aborting `signal` stops it.
 */
export async function streamReply(options: {
  apiUrl: string
  token: string | undefined
  turns: Turn[]
  choice: Choice
  signal: AbortSignal
  onText: (text: string) => void
  /** `costUsd` is the server's estimate, if it gave one. */
  onUsage: (tokens: Tokens, costUsd?: number) => void
  /** Groups this conversation's usage records (#254). */
  session?: string
  /** Whether Zero Data Retention is on, for the usage record. */
  zdr?: boolean
  /** MCP servers the user turned on. */
  tools?: string[]
  /** Present to continue a reply after the user decided. */
  toolRun?: ToolRun
  onToolCalls?: (calls: ToolCall[], state: string) => void
  onToolResult?: (result: ToolResult) => void
  /** The deployer's wording for a refused site (#262). */
  onBlocked?: (message: string) => void
  /**
   * Present to use saved memories (#165): it lets the server read them. Their
   * text is never sent from here.
   */
  memoryToken?: string
  /**
   * The chat's project (#284), with the token that lets the server read its
   * instructions. Their text is never sent from here.
   */
  project?: { id: string; token: string }
  onProject?: (applied: boolean) => void
  onMemory?: (count: number, unavailable: boolean) => void
  /** Present to use custom instructions (#285), as `memoryToken` is for memories. */
  instructionsToken?: string
  onInstructions?: (applied: boolean, unavailable: boolean) => void
}): Promise<Notice | null> {
  const { apiUrl, token, turns, choice, signal, onText, onUsage, tools, toolRun, onToolCalls, onToolResult, onBlocked, memoryToken, onMemory, instructionsToken, onInstructions, project, onProject, session, zdr } = options
  if (!token) return 'expired'
  const idToken = memoryToken ?? instructionsToken ?? project?.token

  const idle = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const alive = () => {
    clearTimeout(timer)
    timer = setTimeout(() => idle.abort(), IDLE_TIMEOUT_MS)
  }
  // Why a request or read failed, when we ended it ourselves.
  const ended = (otherwise: Notice): Notice => (signal.aborted ? 'stopped' : idle.signal.aborted ? 'timeout' : otherwise)

  let response: Response | undefined
  /** Stopping is the user's choice, not a failure. */
  const fail = (notice: Notice) => {
    if (notice !== 'stopped') recordFailure('POST', '/chat', notice, response)
    return notice
  }

  alive()
  const either = AbortSignal.any([signal, idle.signal])
  try {
    try {
      response = await fetch(`${apiUrl}/chat`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          ...(idToken && { 'x-id-token': idToken }),
        },
        body: JSON.stringify({
          messages: turns,
          ...choice,
          ...(session && { session }),
          ...(zdr !== undefined && { zdr }),
          ...(tools?.length && { tools }),
          ...(toolRun && { toolRun }),
          ...(memoryToken && { memory: true }),
          ...(project && { project: project.id }),
          ...(instructionsToken && { instructions: true }),
        }),
        // No cache mode: 'no-store' also stops the browser reusing the preflight.
        // The API's answers say no-store themselves.
        credentials: 'omit',
        signal: either,
      })
    } catch {
      return fail(ended('network'))
    }

    if (!response.ok) {
      // API Gateway's own refusals carry no code; the status decides.
      const body = (await response.json().catch(() => null)) as { code?: unknown } | null
      return fail(response.status === 401 ? 'expired' : serverCode(body?.code, byStatus(response.status)))
    }
    if (!response.body) return fail('broken')

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffered = ''
    let received = false
    // Ends a read that is waiting, so that stopping takes effect at once.
    const stop = () => void reader.cancel().catch(() => {})
    either.addEventListener('abort', stop)
    try {
      for (;;) {
        const { done, value } = await reader.read()
        // Stopped or idle, whatever the read returned.
        if (either.aborted || done) return fail(ended('broken'))
        alive()
        buffered += decoder.decode(value, { stream: true })
        const lines = buffered.split('\n')
        buffered = lines.pop() ?? ''
        for (const line of lines) {
          const event = JSON.parse(line) as Record<string, unknown>
          if (event.type === 'delta' && typeof event.text === 'string') {
            // Blank lines alone are not an answer.
            received ||= event.text.trim() !== ''
            onText(event.text)
          } else if (event.type === 'memory' && isCount(event.count)) {
            onMemory?.(event.count, event.unavailable === true)
          } else if (event.type === 'project') {
            onProject?.(event.applied === true)
          } else if (event.type === 'instructions') {
            onInstructions?.(event.applied === true, event.unavailable === true)
          } else if (event.type === 'tool_calls') {
            const calls = readCalls(event.calls)
            if (calls && typeof event.state === 'string') onToolCalls?.(calls, event.state)
          } else if (event.type === 'tool_result') {
            const result = readResult(event)
            if (result) onToolResult?.(result)
          } else if (event.type === 'done') {
            const tokens = tokensIn(event.usage)
            const cost = event.costUsd
            if (tokens) onUsage(tokens, typeof cost === 'number' && cost >= 0 ? cost : undefined)
            // Waiting for the user: not an empty reply.
            if (event.stopReason === 'tool_use') return null
            if (event.stopReason === 'blocked_site') {
              if (typeof event.message === 'string' && event.message) onBlocked?.(event.message)
              return 'blocked_site'
            }
            if (event.stopReason === 'tool_limit' || event.stopReason === 'tool_refused') return event.stopReason
            if (event.stopReason === 'max_tokens') return received ? 'max_tokens' : 'no_room'
            return received ? null : 'empty'
          } else if (event.type === 'error') {
            return fail(serverCode(event.code, 'failed'))
          }
        }
      }
    } catch {
      return fail(ended('broken'))
    } finally {
      either.removeEventListener('abort', stop)
      // Ends the request if it is still open.
      stop()
    }
  } finally {
    clearTimeout(timer)
  }
}
