import {
  ConverseStreamCommand,
  type BedrockRuntimeClient,
  type ConverseStreamMetadataEvent,
  type ConverseStreamCommandInput,
  type ConverseStreamOutput,
  type Message,
  type Tool,
} from '@aws-sdk/client-bedrock-runtime'
import type { Choice } from './catalog'
import type { Turn } from './limits'

/** Why a chat failed. These codes are all the browser and the logs ever see. */
export type Failure = 'throttled' | 'timeout' | 'model_unavailable' | 'unavailable' | 'broken' | 'failed'

export class ChatFailure extends Error {
  readonly code: Failure
  constructor(code: Failure) {
    super(code)
    this.code = code
  }
}

const BY_NAME: Record<string, Failure> = {
  throttlingexception: 'throttled',
  servicequotaexceededexception: 'throttled',
  modeltimeoutexception: 'timeout',
  timeouterror: 'timeout',
  aborterror: 'timeout',
  serviceunavailableexception: 'unavailable',
  modelnotreadyexception: 'unavailable',
  internalserverexception: 'unavailable',
  modelstreamerrorexception: 'broken',
}

/** Maps by the exception's name only. Its message can quote the request. */
export function toFailure(error: unknown): Failure {
  if (error instanceof ChatFailure) return error.code
  const name = (error as { name?: unknown } | null)?.name
  return (typeof name === 'string' && BY_NAME[name.toLowerCase()]) || 'failed'
}

/**
 * A refusal of the model request itself. Only here does "access denied" or "not
 * found" mean the model: from the usage table it would not. A ValidationException
 * is read for the two ways Bedrock reports a model it cannot serve.
 */
function toModelFailure(error: unknown): Failure {
  const { name, message } = (error ?? {}) as { name?: unknown; message?: unknown }
  if (name === 'AccessDeniedException' || name === 'ResourceNotFoundException') return 'model_unavailable'
  const notServed = /model identifier is invalid|on-demand throughput/i
  if (name === 'ValidationException' && typeof message === 'string' && notServed.test(message)) return 'model_unavailable'
  return toFailure(error)
}

const STREAM_ERRORS = [
  'internalServerException',
  'modelStreamErrorException',
  'throttlingException',
  'serviceUnavailableException',
  'validationException',
] as const

const refusesSystem = (error: unknown) => {
  const { name, message } = (error ?? {}) as { name?: unknown; message?: unknown }
  return name === 'ValidationException' && typeof message === 'string' && /system (message|prompt)/i.test(message)
}

/** What Bedrock says the request used. Sent to the browser, never logged. */
export interface Usage {
  inputTokens: number
  outputTokens: number
}

/** A tool the model asked for, with its arguments as the model wrote them. */
export interface Asked {
  id: string
  name: string
  input: string
}

export type ModelEvent =
  | { type: 'delta'; text: string }
  | { type: 'done'; stopReason: string; usage?: Usage; asked?: Asked[] }

/** Enough to see that arguments are too long, without keeping all of them. */
const MAX_ASKED_CHARS = 8 * 1024
const MAX_ASKED = 16

/**
 * Sends the turns to an offered model. Resolves once the model has
 * accepted the request, so a refusal can still set the HTTP status. Only text
 * and token counts are passed on: reasoning and anything unrecognized is
 * dropped. A stream that ends without a stop reason is a failure, not a short
 * reply.
 */
export async function startReply(
  client: Pick<BedrockRuntimeClient, 'send'>,
  turns: Turn[],
  maxTokens: number,
  abortSignal: AbortSignal,
  choice: Choice,
  /** With tools: what the model may ask for, and the reply's earlier steps. */
  withTools?: { tools: Tool[]; steps: Message[] },
  /** What the model is told about memory, with the user's own (#165). */
  system?: string,
  /** True if the request may go without it, should the model refuse it. */
  optional = false,
): Promise<AsyncGenerator<ModelEvent>> {
  const input: ConverseStreamCommandInput = {
    modelId: choice.modelId,
    messages: [
      ...turns.map((turn): Message => ({ role: turn.role, content: [{ text: turn.content }] })),
      ...(withTools?.steps ?? []),
    ],
    ...(withTools && { toolConfig: { tools: withTools.tools } }),
    inferenceConfig: { maxTokens },
    additionalModelRequestFields: choice.requestFields,
  }
  const send = (request: ConverseStreamCommandInput) =>
    client.send(new ConverseStreamCommand(request), { abortSignal })
  const sent = system ? send({ ...input, system: [{ text: system }] }) : send(input)
  const response = await sent
    .catch((error: unknown) => {
      // Some models take no system message. A refused request is not billed, so
      // the same text goes before the first message instead.
      if (!system) throw error
      if (!refusesSystem(error)) {
        // However a model words its refusal, a note alone never stops a reply.
        if (optional && (error as Error)?.name === 'ValidationException') return send(input)
        throw error
      }
      const [first, ...rest] = input.messages!
      return send({ ...input, messages: [{ ...first!, content: [{ text: system }, ...first!.content!] }, ...rest] })
    })
    .catch((error: unknown) => {
    // An abort can surface under other names; the caller reads the signal.
    throw abortSignal.aborted ? error : new ChatFailure(toModelFailure(error))
  })
  if (!response.stream) throw new ChatFailure('broken')
  return read(response.stream)
}

const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0

/** Cached input, should Bedrock report any, is input too. */
function toUsage(usage: ConverseStreamMetadataEvent['usage']): Usage | undefined {
  const { inputTokens, outputTokens, cacheReadInputTokens = 0, cacheWriteInputTokens = 0 } = usage ?? {}
  if (![inputTokens, outputTokens, cacheReadInputTokens, cacheWriteInputTokens].every(isCount)) return undefined
  return { inputTokens: inputTokens! + cacheReadInputTokens + cacheWriteInputTokens, outputTokens: outputTokens! }
}

/**
 * Bedrock reports usage after the stop reason, so `done` waits for it. Once the
 * reply has stopped it is complete: a failure after that only loses the counts.
 */
async function* read(stream: AsyncIterable<ConverseStreamOutput>): AsyncGenerator<ModelEvent> {
  let stopReason: string | undefined
  let usage: Usage | undefined
  const asked = new Map<number, Asked>()
  try {
    for await (const event of stream) {
      for (const name of STREAM_ERRORS) {
        if (event?.[name]) throw new ChatFailure(BY_NAME[name.toLowerCase()] ?? 'failed')
      }
      if (stopReason) {
        if (!event?.metadata) continue
        usage = toUsage(event.metadata.usage)
        break
      }
      const start = event?.contentBlockStart?.start?.toolUse
      if (start?.toolUseId && start.name && asked.size < MAX_ASKED) {
        asked.set(event.contentBlockStart!.contentBlockIndex!, { id: start.toolUseId, name: start.name, input: '' })
      }
      const piece = event?.contentBlockDelta?.delta?.toolUse?.input
      const call = piece ? asked.get(event.contentBlockDelta!.contentBlockIndex!) : undefined
      if (call && call.input.length <= MAX_ASKED_CHARS) call.input += piece
      const text = event?.contentBlockDelta?.delta?.text
      if (typeof text === 'string' && text !== '') yield { type: 'delta', text }
      stopReason = event?.messageStop?.stopReason
    }
  } catch (error) {
    if (!stopReason) throw error
  }
  if (!stopReason) throw new ChatFailure('broken')
  const calls = stopReason === 'tool_use' ? [...asked.values()] : []
  yield { type: 'done', stopReason, ...(usage && { usage }), ...(calls.length && { asked: calls }) }
}
