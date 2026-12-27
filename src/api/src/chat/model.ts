import {
  ConverseStreamCommand,
  type BedrockRuntimeClient,
  type ConverseStreamCommandInput,
  type ConverseStreamOutput,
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

export type ModelEvent = { type: 'delta'; text: string } | { type: 'done'; stopReason: string }

/**
 * Sends the turns to a reviewed model. Resolves once the model has
 * accepted the request, so a refusal can still set the HTTP status. Only text
 * is passed on: reasoning and anything unrecognized is dropped. A stream that
 * ends without a stop reason is a failure, not a short reply.
 */
export async function startReply(
  client: Pick<BedrockRuntimeClient, 'send'>,
  turns: Turn[],
  maxTokens: number,
  abortSignal: AbortSignal,
  choice: Choice,
): Promise<AsyncGenerator<ModelEvent>> {
  const input: ConverseStreamCommandInput = {
    modelId: choice.modelId,
    messages: turns.map((turn) => ({ role: turn.role, content: [{ text: turn.content }] })),
    inferenceConfig: { maxTokens },
    additionalModelRequestFields: choice.requestFields,
  }
  const response = await client.send(new ConverseStreamCommand(input), { abortSignal }).catch((error: unknown) => {
    // An abort can surface under other names; the caller reads the signal.
    throw abortSignal.aborted ? error : new ChatFailure(toModelFailure(error))
  })
  if (!response.stream) throw new ChatFailure('broken')
  return read(response.stream)
}

async function* read(stream: AsyncIterable<ConverseStreamOutput>): AsyncGenerator<ModelEvent> {
  for await (const event of stream) {
    for (const name of STREAM_ERRORS) {
      if (event?.[name]) throw new ChatFailure(BY_NAME[name.toLowerCase()] ?? 'failed')
    }
    const text = event?.contentBlockDelta?.delta?.text
    if (typeof text === 'string' && text !== '') yield { type: 'delta', text }
    const stopReason = event?.messageStop?.stopReason
    if (stopReason) return yield { type: 'done', stopReason }
  }
  throw new ChatFailure('broken')
}
