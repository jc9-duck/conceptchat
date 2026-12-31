/**
 * Chat with tools (#150): the messages for the model, and running the calls the
 * user decided on. Arguments and results are never logged.
 */
import type { Message } from '@aws-sdk/client-bedrock-runtime'
import { listed, namedHosts } from '../tools/blocked'
import { allowedTools, cut, inputProblem, runTool, type Allowed } from '../tools/chat-tools'
import { gatewayName, SEARCH_SERVER_ID } from '../tools/config'
import type { DomainCheck } from '../tools/domain-check'
import type { GatewayRequest } from '../tools/gateway'
import { MAX_SEARCH_RESPONSE_BYTES, MIN_SEARCH_ROOM, searchHosts, searchOutput } from '../tools/web-search'
import { MAX_RESULT_BYTES, MAX_RESULTS_BYTES, resultBytes, type Call, type Result, type Step, type ToolRun } from './tool-steps'
import type { Reservation } from './usage'

/** Left of the request for the model to answer in. No call starts inside it. */
export const MODEL_RESERVE_MS = 30_000

export { allowedTools }

/** What the model is told after Don't allow. It otherwise tends to ask again. */
const DENIED =
  'The user did not approve this call, so it was not run. Do not ask to use a tool again in this reply. ' +
  'Answer from what you know, say that you did not look it up, and do not present links as checked.'

/** The steps as Bedrock expects them: what the model asked, then each result. */
export function stepMessages(steps: Step[]): Message[] {
  return steps.flatMap(({ text, calls, results }): Message[] => [
    {
      role: 'assistant',
      content: [
        ...(text.trim() ? [{ text }] : []),
        ...calls.map(({ id, server, tool, input }) => ({
          toolUse: { toolUseId: id, name: gatewayName(server, tool), input: input as never },
        })),
      ],
    },
    {
      role: 'user',
      content: results!.map(({ id, text }) => ({
        toolResult: { toolUseId: id, content: [{ text: text || '(no text)' }] },
      })),
    },
  ])
}

export interface RunDeps {
  request: GatewayRequest
  tools: Map<string, Allowed>
  /** Milliseconds left of the request. */
  leftMs(): number
  /** Counts one search against its caps. Without it no search is run. */
  countSearch?: () => Promise<Reservation>
  /** Checks the sites of a search's results. Without it, no source is marked checked. */
  checkDomains?: DomainCheck
  /** The deployer's list (#262): a query that names one is not sent. */
  blockedDomains?: readonly string[]
  /** Told just before a call is sent, so that usage records it (#254). */
  sent?: (search: boolean) => void
}

/** What became of one call. `sized` means the text and sources already fit. */
type Outcome = Pick<Result, 'status' | 'text' | 'sources' | 'limit' | 'dropped'> & { sized?: { truncated: boolean } }

const SEARCH_FAILED: Outcome = { status: 'failed', text: 'The search failed.' }

/**
 * One approved search (#242). Counted just before it is sent. Nothing of the
 * query, the results, or an error is logged: a fixed code only.
 */
async function runSearch(
  { request, countSearch, checkDomains, sent }: RunDeps,
  allowed: Allowed,
  input: Call['input'],
  seconds: number,
  room: number,
): Promise<Outcome> {
  // Not sent, so nothing leaves and nothing is billed.
  if (room < MIN_SEARCH_ROOM) return { status: 'failed', text: 'Not run: there is no room left for more results.' }
  let reservation: Reservation
  try {
    if (!countSearch) throw new Error('not configured')
    reservation = await countSearch()
  } catch {
    console.warn('search_failed: count')
    return SEARCH_FAILED
  }
  if (reservation === 'day_limit') {
    console.warn('search_refused: day_limit')
    return { status: 'failed', text: 'Not run: today\'s search limit is reached.', limit: 'day' }
  }
  if (reservation === 'month_limit') {
    console.warn('search_refused: month_limit')
    return { status: 'failed', text: 'Not run: this month\'s search limit is reached.', limit: 'month' }
  }
  if (reservation !== 'ok') {
    console.warn('search_failed: count')
    return SEARCH_FAILED
  }
  try {
    sent?.(true)
    const { ok, text } = await runTool(request, allowed, input, seconds, MAX_SEARCH_RESPONSE_BYTES)
    // An error's text is AWS's: it goes nowhere.
    const count = Number(allowed.tool.fixedArguments?.maxResults)
    // Before the model or the user sees a result. Host names from results only.
    const verdicts = ok ? await checkDomains?.(searchHosts(text, count)) : undefined
    const output = ok ? searchOutput(text, count, room, verdicts) : null
    if (!output) {
      console.warn('search_failed: reply')
      return SEARCH_FAILED
    }
    const { truncated, ...found } = output
    return { status: 'ran', ...found, sized: { truncated } }
  } catch {
    console.warn('search_failed: call')
    return SEARCH_FAILED
  }
}

/** Runs the approved calls of the last step, one at a time, reporting each. */
export async function runCalls(
  { steps, decisions }: ToolRun,
  deps: RunDeps,
  report: (result: Result & { truncated: boolean }) => void,
): Promise<Step[]> {
  const { request, tools, leftMs } = deps
  const earlier = steps.slice(0, -1)
  const waiting = steps.at(-1)!
  let used = earlier.flatMap((step) => step.results!).reduce((sum, result) => sum + resultBytes(result), 0)

  const run = async (call: Call, room: number): Promise<Outcome> => {
    if (call.refused !== undefined) return { status: 'failed', text: `Not run: ${call.refused}.` }
    if (decisions[call.id] !== 'approve') {
      return { status: 'denied', text: DENIED }
    }
    const allowed = tools.get(gatewayName(call.server, call.tool))
    // Checked again: the list may have changed since the user was asked.
    if (!allowed || inputProblem(allowed.tool.inputSchema, call.input)) {
      return { status: 'failed', text: 'Not run: this tool call is no longer allowed.' }
    }
    const seconds = Math.floor((leftMs() - MODEL_RESERVE_MS) / 1000)
    if (seconds < 1) return { status: 'failed', text: 'Not run: there was no time left.' }
    // Again, in case the list changed since the user was asked.
    if (call.server === SEARCH_SERVER_ID && listed(namedHosts(String(call.input.query)), deps.blockedDomains ?? [])) {
      return { status: 'failed', text: 'Not run: this site is not allowed.' }
    }
    if (call.server === SEARCH_SERVER_ID) return runSearch(deps, allowed, call.input, seconds, room)
    try {
      deps.sent?.(false)
      const { ok, text } = await runTool(request, allowed, call.input, seconds)
      return { status: ok ? 'ran' : 'failed', text }
    } catch {
      console.warn('tool_failed: call')
      return { status: 'failed', text: 'The tool call failed.' }
    }
  }

  const results: Result[] = []
  for (const call of waiting.calls) {
    const room = Math.max(2, Math.min(MAX_RESULT_BYTES, MAX_RESULTS_BYTES - used))
    const { sized, text, ...outcome } = await run(call, room)
    // A search's text is already fitted around its sources: cutting it again could cut an address.
    const fitted = sized ? { text, truncated: sized.truncated } : cut(text, room)
    const result = { id: call.id, ...outcome, text: fitted.text }
    used += resultBytes(result)
    results.push(result)
    report({ ...result, truncated: fitted.truncated })
  }
  return [...earlier, { ...waiting, results }]
}
