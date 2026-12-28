/**
 * Asks each model, at each effort level, for a few words, through the same call
 * chat makes. It passes only if the reply has text. Used by the owner's
 * script (src/probe.ts) and by the scheduled check (src/model-check.ts, #154).
 */
import type { BedrockRuntimeClient, ConverseStreamOutput } from '@aws-sdk/client-bedrock-runtime'
import catalog from '../../../../config/models.json'
import { allChoices, type Choice } from './catalog'
import { startReply, toFailure, type Failure } from './model'

export const PROBE_PROMPT = 'say hello in 5 words'

export interface ProbeResult {
  choice: Choice
  ok: boolean
  text: string
  /** The model sent reasoning, which chat discards. */
  reasoned: boolean
  stopReason?: string
  /** 'no_text' when the model answered with nothing. */
  failure?: Failure | 'no_text'
  /** AWS's own error. For the person running the probe: never log it in chat. */
  detail?: string
}

type Client = Pick<BedrockRuntimeClient, 'send'>

export async function probeChoice(
  client: Client,
  choice: Choice,
  maxTokens: number,
  timeoutMs: number,
): Promise<ProbeResult> {
  const result: ProbeResult = { choice, ok: false, text: '', reasoned: false }
  const abortSignal = AbortSignal.timeout(timeoutMs)

  // Watches the stream on its way to chat's reader, which drops reasoning.
  async function* watch(stream: AsyncIterable<ConverseStreamOutput>) {
    for await (const event of stream) {
      if (event?.contentBlockDelta?.delta?.reasoningContent) result.reasoned = true
      yield event
    }
  }
  const watched = {
    send: async (...args: unknown[]) => {
      try {
        const response = await (client.send as (...a: unknown[]) => Promise<{ stream?: never }>).apply(client, args)
        return { ...response, stream: response.stream && watch(response.stream) }
      } catch (error) {
        const { name, message } = error as Error
        result.detail = `${name}: ${message}`
        throw error
      }
    },
  } as unknown as Client

  try {
    const turns = [{ role: 'user' as const, content: PROBE_PROMPT }]
    for await (const item of await startReply(watched, turns, maxTokens, abortSignal, choice)) {
      if (item.type === 'delta') result.text += item.text
      else result.stopReason = item.stopReason
    }
    result.ok = result.text.trim() !== ''
    if (!result.ok) result.failure = 'no_text'
  } catch (error) {
    result.failure = abortSignal.aborted ? 'timeout' : toFailure(error)
  }
  return result
}

/** Long enough for a short greeting. */
export const TEST_TIMEOUT_MS = 30_000

/**
 * A small token budget first. A model that reasons can spend all of it thinking,
 * so one that did is asked again with chat's limit before it is failed.
 */
export async function testChoice(
  client: Client,
  choice: Choice,
  maxTokens: number,
  timeoutMs: number,
): Promise<ProbeResult> {
  const small = Math.min(catalog.discovery.testTokens, maxTokens)
  const first = await probeChoice(client, choice, small, Math.min(TEST_TIMEOUT_MS, timeoutMs))
  const thinking = first.failure === 'no_text' && (first.reasoned || first.stopReason === 'max_tokens')
  return thinking ? probeChoice(client, choice, maxTokens, timeoutMs) : first
}

/**
 * One level at a time for each model, so that the probe does not throttle
 * itself, and the models side by side, so that a slow one does not hold up the
 * rest. The scheduled check relies on this to finish within Lambda's limit.
 */
export async function probeAll(
  client: Client,
  maxTokens: number,
  timeoutMs: number,
  report: (result: ProbeResult) => void = () => {},
  /** Discovered models, beyond the catalog's. */
  more: Choice[] = [],
): Promise<ProbeResult[]> {
  const byModel = new Map<string, Choice[]>()
  for (const choice of [...allChoices(), ...more]) byModel.set(choice.modelId, [...(byModel.get(choice.modelId) ?? []), choice])
  const results = await Promise.all(
    [...byModel.values()].map(async (choices) => {
      const tried: ProbeResult[] = []
      for (const choice of choices) {
        const result = await testChoice(client, choice, maxTokens, timeoutMs)
        report(result)
        tried.push(result)
      }
      return tried
    }),
  )
  return results.flat()
}
