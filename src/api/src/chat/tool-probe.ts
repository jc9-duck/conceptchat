/**
 * Asks a model to use a made-up tool through ConverseStream, with the settings
 * chat sends (#150). Three calls for each model and effort level: the model asks
 * for the tool, it answers from a made-up result, and it leaves the tool alone
 * on a question that does not need it. Nothing is ever executed. Used by the
 * owner's script (src/tool-probe.ts) and by the model check (models/check.ts);
 * chat has no tools yet.
 */
import {
  ConverseStreamCommand,
  type BedrockRuntimeClient,
  type ContentBlock,
  type ConverseStreamOutput,
  type Message,
  type ToolConfiguration,
} from '@aws-sdk/client-bedrock-runtime'
import type { Choice } from './catalog'
import { toFailure, type Failure } from './model'

export const TOOL_NAME = 'get_stock_count'
export const TOOL_QUESTION = 'How many units of item AB-1234 are in the north warehouse?'
export const PLAIN_QUESTION = 'What is 2 plus 3? Reply with just the number.'
/** Made up, and not a number a model would guess. */
export const TOOL_ANSWER = 7391

export const TOOL_CONFIG: ToolConfiguration = {
  tools: [
    {
      toolSpec: {
        name: TOOL_NAME,
        description: 'Looks up how many units of one item are in stock in one warehouse.',
        inputSchema: {
          json: {
            type: 'object',
            properties: {
              item: { type: 'string', description: 'The item code' },
              warehouse: { type: 'string', enum: ['north', 'south'] },
            },
            required: ['item', 'warehouse'],
          },
        },
      },
    },
  ],
}

/** The tool question, its answer, and the plain question; one more if reasoning is refused. */
export const CALLS_PER_CHOICE = 3
export const MAX_CALLS_PER_CHOICE = 4

/**
 * Generous for the two short questions, the tool and a short call and result.
 * Bedrock's own tool instructions count as input and are not published.
 */
export const INPUT_TOKENS_PER_CALL = 1_500

export type Verdict = 'pass' | 'partial' | 'fail' | 'untested'

export interface ToolResult {
  choice: Choice
  verdict: Verdict
  /** Both steps worked. A `partial` can still be usable: it has notes, not problems. */
  usable: boolean
  reasons: string[]
  calls: number
  inputTokens: number
  outputTokens: number
  /** AWS's own error. For the person running the probe: never log it in chat. */
  detail?: string
}

type Client = Pick<BedrockRuntimeClient, 'send'>

interface Call {
  toolUseId: string
  name: string
  /** The model's JSON, as text: it may not parse. */
  input: string
}

interface Reply {
  text: string
  calls: Call[]
  /** The reply as it goes back to the model, reasoning included. */
  content: ContentBlock[]
  stopReason: string
}

interface Block {
  text: string
  reasoning: string
  signature: string
  redacted?: Uint8Array
  tool?: Call
}

/** Puts a streamed reply back together, one content block at a time. */
async function collect(stream: AsyncIterable<ConverseStreamOutput>, result: ToolResult): Promise<Reply> {
  const blocks = new Map<number, Block>()
  const at = (index = 0) => {
    const block = blocks.get(index) ?? { text: '', reasoning: '', signature: '' }
    blocks.set(index, block)
    return block
  }
  let stopReason: string | undefined
  for await (const event of stream) {
    const error = Object.entries(event).find(([name]) => name.endsWith('Exception'))
    if (error) throw Object.assign(new Error((error[1] as Error).message), { name: error[0] })

    const start = event.contentBlockStart
    if (start?.start?.toolUse) {
      const { toolUseId = '', name = '' } = start.start.toolUse
      at(start.contentBlockIndex).tool = { toolUseId, name, input: '' }
    }
    const delta = event.contentBlockDelta?.delta
    if (delta) {
      const block = at(event.contentBlockDelta?.contentBlockIndex)
      if (delta.text) block.text += delta.text
      if (delta.toolUse && block.tool) block.tool.input += delta.toolUse.input ?? ''
      if (delta.reasoningContent?.text) block.reasoning += delta.reasoningContent.text
      if (delta.reasoningContent?.signature) block.signature += delta.reasoningContent.signature
      if (delta.reasoningContent?.redactedContent) block.redacted = delta.reasoningContent.redactedContent
    }
    stopReason ??= event.messageStop?.stopReason
    result.inputTokens += event.metadata?.usage?.inputTokens ?? 0
    result.outputTokens += event.metadata?.usage?.outputTokens ?? 0
  }
  if (!stopReason) throw Object.assign(new Error('no stop reason'), { name: 'ModelStreamErrorException' })

  const reply: Reply = { text: '', calls: [], content: [], stopReason }
  for (const [, block] of [...blocks].sort(([a], [b]) => a - b)) {
    if (block.tool) {
      reply.calls.push(block.tool)
      const { toolUseId, name, input } = block.tool
      reply.content.push({ toolUse: { toolUseId, name, input: parse(input) ?? {} } })
    } else if (block.redacted) {
      reply.content.push({ reasoningContent: { redactedContent: block.redacted } })
    } else if (block.reasoning) {
      const signature = block.signature || undefined
      reply.content.push({ reasoningContent: { reasoningText: { text: block.reasoning, signature } } })
    } else if (block.text.trim()) {
      reply.text += block.text
      reply.content.push({ text: block.text })
    }
  }
  return reply
}

function parse(json: string): Record<string, string> | undefined {
  try {
    const value: unknown = JSON.parse(json)
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, string>)
      : undefined
  } catch {
    return undefined
  }
}

/** Null if the input is what the question asks for and fits the schema. */
export function inputProblem(json: string): string | null {
  const input = parse(json)
  if (!input) return 'the tool input was not a JSON object'
  const { item, warehouse, ...rest } = input
  if (typeof item !== 'string' || item.toUpperCase() !== 'AB-1234') return 'the tool input had the wrong or no item'
  if (warehouse !== 'north') return 'the tool input had the wrong or no warehouse'
  return Object.keys(rest).length ? 'the tool input had fields the tool does not have' : null
}

const TRANSIENT: Failure[] = ['throttled', 'timeout', 'unavailable', 'broken']

export interface ProbeOptions {
  /**
   * Send what the chat tool loop will send: the model's reasoning is left out,
   * and a tool result is text.
   */
  asChat?: boolean
}

export async function probeTools(
  client: Client,
  choice: Choice,
  maxTokens: number,
  timeoutMs: number | (() => number),
  { asChat = false }: ProbeOptions = {},
): Promise<ToolResult> {
  const result: ToolResult = {
    choice,
    verdict: 'fail',
    usable: false,
    reasons: [],
    calls: 0,
    inputTokens: 0,
    outputTokens: 0,
  }

  const ask = async (messages: Message[]) => {
    result.calls += 1
    const abortSignal = AbortSignal.timeout(typeof timeoutMs === 'function' ? timeoutMs() : timeoutMs)
    try {
      // What chat sends (model.ts), plus the tool.
      const response = await client.send(
        new ConverseStreamCommand({
          modelId: choice.modelId,
          messages,
          inferenceConfig: { maxTokens },
          additionalModelRequestFields: choice.requestFields,
          toolConfig: TOOL_CONFIG,
        }),
        { abortSignal },
      )
      if (!response.stream) throw Object.assign(new Error('no stream'), { name: 'ModelStreamErrorException' })
      return await collect(response.stream, result)
    } catch (error) {
      const { name, message } = error as Error
      result.detail = `${name}: ${message}`
      throw abortSignal.aborted ? Object.assign(new Error(message), { name: 'TimeoutError' }) : error
    }
  }
  const user = (text: string): Message => ({ role: 'user', content: [{ text }] })

  /** Asks for the tool, then answers from its result. Returns why that failed, or null. */
  const roundTrip = async (): Promise<string | null> => {
    const question = user(TOOL_QUESTION)
    const first = await ask([question])
    if (first.stopReason === 'max_tokens') return 'used the whole output limit before asking for the tool'
    if (first.calls.length === 0) {
      return first.text.includes(TOOL_NAME) ? 'wrote the tool call as text' : 'answered without asking for the tool'
    }
    if (first.stopReason !== 'tool_use') return `asked for the tool but stopped with ${first.stopReason}`
    for (const call of first.calls) {
      if (call.name !== TOOL_NAME) return 'asked for a tool that does not exist'
      const problem = inputProblem(call.input)
      if (problem) return problem
    }
    if (first.calls.length > 1) result.reasons.push(`asked for the tool ${first.calls.length} times at once`)

    // No `status`: AWS documents it for Amazon Nova and Claude only.
    const results: Message = {
      role: 'user',
      content: first.calls.map(({ toolUseId }) => ({
        toolResult: {
          toolUseId,
          content: [asChat ? { text: JSON.stringify({ units: TOOL_ANSWER }) } : { json: { units: TOOL_ANSWER } }],
        },
      })),
    }
    const answerWith = (content: ContentBlock[]) => ask([question, { role: 'assistant', content }, results])
    let answer: Reply
    try {
      answer = await answerWith(asChat ? first.content.filter((block) => !block.reasoningContent) : first.content)
    } catch (error) {
      const without = first.content.filter((block) => !block.reasoningContent)
      const refused = (error as Error).name === 'ValidationException'
      if (asChat || !refused || without.length === first.content.length) throw error
      answer = await answerWith(without)
      result.detail = undefined
      result.reasons.push('refused its own reasoning sent back with the tool result; worked without it')
    }
    if (answer.calls.length) return 'asked for the tool again instead of answering'
    if (answer.stopReason !== 'end_turn') return `the final answer stopped with ${answer.stopReason}`
    return answer.text.replace(/[,\s]/g, '').includes(String(TOOL_ANSWER)) ? null : 'the final answer did not use the result'
  }

  /** Returns why the plain question went wrong, or null. */
  const leftAlone = async (): Promise<string | null> => {
    const reply = await ask([user(PLAIN_QUESTION)])
    if (reply.calls.length) return 'called the tool on a question that does not need it'
    if (reply.text.includes(TOOL_NAME)) return 'wrote a tool call as text on a question that does not need it'
    return reply.text.includes('5') ? null : 'did not answer the question that needs no tool'
  }

  /** A throttle or timeout says nothing about tools. */
  let untested = false
  const attempt = async (step: string, run: () => Promise<string | null>) => {
    try {
      const problem = await run()
      if (problem) result.reasons.push(problem)
      return problem === null
    } catch (error) {
      const failure = toFailure(error)
      if (TRANSIENT.includes(failure)) untested = true
      result.reasons.push(`${step}: ${TRANSIENT.includes(failure) ? failure : 'the request was refused or failed'}`)
      return false
    }
  }

  const worked = await attempt('tool question', roundTrip)
  // Without a working round trip the model gets no tools, so do not pay for more.
  if (!worked) {
    result.verdict = untested ? 'untested' : 'fail'
    return result
  }
  result.usable = await attempt('plain question', leftAlone)
  result.verdict = untested ? 'untested' : result.reasons.length ? 'partial' : 'pass'
  return result
}

/** A model's levels together. */
export function modelVerdict(results: ToolResult[]): { verdict: Verdict; reason: string } {
  const all = (verdict: Verdict) => results.every((result) => result.verdict === verdict)
  const bad = results.some((result) => result.verdict === 'fail' || result.verdict === 'partial')
  const verdict: Verdict = all('pass') ? 'pass' : all('fail') ? 'fail' : bad ? 'partial' : 'untested'
  const reason = results
    .filter((result) => result.reasons.length)
    .map((result) => `${result.choice.effort ?? 'no effort setting'}: ${result.reasons.join('; ')}`)
    .join(' | ')
  return { verdict, reason: reason || 'asked correctly, used the result, and left the tool alone when not needed' }
}

/** One level at a time for each model, and the models side by side, like the probe. */
export async function probeAllTools(
  client: Client,
  choices: Choice[],
  maxTokens: number,
  timeoutMs: number,
  report: (result: ToolResult) => void = () => {},
): Promise<Map<string, ToolResult[]>> {
  const byModel = new Map<string, Choice[]>()
  for (const choice of choices) byModel.set(choice.modelId, [...(byModel.get(choice.modelId) ?? []), choice])
  const results = await Promise.all(
    [...byModel].map(async ([modelId, levels]) => {
      const tried: ToolResult[] = []
      for (const choice of levels) {
        const result = await probeTools(client, choice, maxTokens, timeoutMs)
        report(result)
        tried.push(result)
      }
      return [modelId, tried] as const
    }),
  )
  return new Map(results)
}
