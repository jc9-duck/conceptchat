/**
 * Chat with tools (#150): the messages for the model, and running the calls the
 * user decided on. Arguments and results are never logged.
 */
import type { Message } from '@aws-sdk/client-bedrock-runtime'
import { allowedTools, cut, inputProblem, runTool, type Allowed } from '../tools/chat-tools'
import { gatewayName } from '../tools/config'
import type { GatewayRequest } from '../tools/gateway'
import { jsonBytes, MAX_RESULT_BYTES, MAX_RESULTS_BYTES, type Call, type Result, type Step, type ToolRun } from './tool-steps'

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
}

/** Runs the approved calls of the last step, one at a time, reporting each. */
export async function runCalls(
  { steps, decisions }: ToolRun,
  { request, tools, leftMs }: RunDeps,
  report: (result: Result & { truncated: boolean }) => void,
): Promise<Step[]> {
  const earlier = steps.slice(0, -1)
  const waiting = steps.at(-1)!
  let used = earlier.flatMap((step) => step.results!).reduce((sum, result) => sum + jsonBytes(result.text), 0)

  const run = async (call: Call): Promise<{ status: Result['status']; text: string }> => {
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
    try {
      const { ok, text } = await runTool(request, allowed, call.input, seconds)
      return { status: ok ? 'ran' : 'failed', text }
    } catch {
      console.warn('tool_failed: call')
      return { status: 'failed', text: 'The tool call failed.' }
    }
  }

  const results: Result[] = []
  for (const call of waiting.calls) {
    const { status, text } = await run(call)
    const room = Math.max(2, Math.min(MAX_RESULT_BYTES, MAX_RESULTS_BYTES - used))
    const sized = cut(text, room)
    used += jsonBytes(sized.text)
    const result = { id: call.id, status, text: sized.text }
    results.push(result)
    report({ ...result, truncated: sized.truncated })
  }
  return [...earlier, { ...waiting, results }]
}
