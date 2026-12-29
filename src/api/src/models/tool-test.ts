/**
 * The model check's tool tests (#150), run in whatever time the ordinary check
 * leaves of the function's. A level there is no time for is tested by a later
 * check.
 */
import type { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime'
import type { Choice } from '../chat/catalog'
import { probeTools, type ToolResult } from '../chat/tool-probe'

/** The most one call gets. A level takes at most three. */
export const TOOL_CALL_TIMEOUT_MS = 60_000
/** Kept back to store the results. */
export const STORE_MARGIN_MS = 20_000
/** A level is not started with less than this to spend. */
export const MIN_START_MS = 20_000

/** One level at a time for each model, and the models side by side. */
export async function testTools(
  client: Pick<BedrockRuntimeClient, 'send'>,
  choices: Choice[],
  maxTokens: number,
  remainingMs: () => number,
  report: (result: ToolResult) => void = () => {},
): Promise<ToolResult[]> {
  const left = () => remainingMs() - STORE_MARGIN_MS
  const byModel = new Map<string, Choice[]>()
  for (const choice of choices) byModel.set(choice.modelId, [...(byModel.get(choice.modelId) ?? []), choice])
  const results = await Promise.all(
    [...byModel.values()].map(async (levels) => {
      const tried: ToolResult[] = []
      for (const choice of levels) {
        if (left() < MIN_START_MS) break
        const timeout = () => Math.max(1, Math.min(TOOL_CALL_TIMEOUT_MS, left()))
        const result = await probeTools(client, choice, maxTokens, timeout, { asChat: true })
        report(result)
        tried.push(result)
        // No tools for this model this time, so do not pay for its other levels.
        if (result.verdict !== 'untested' && !result.usable) break
      }
      return tried
    }),
  )
  return results.flat()
}
