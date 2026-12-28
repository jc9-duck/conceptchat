import { describe, expect, test } from 'vitest'
import { allChoices } from '../src/chat/catalog'
import {
  inputProblem,
  modelVerdict,
  probeAllTools,
  probeTools,
  PLAIN_QUESTION,
  TOOL_CONFIG,
  TOOL_NAME,
  TOOL_QUESTION,
} from '../src/chat/tool-probe'

const [choice] = allChoices()
const delta = (value: object, contentBlockIndex = 0) => ({ contentBlockDelta: { delta: value, contentBlockIndex } })
const stop = (stopReason = 'end_turn') => ({ messageStop: { stopReason } })
const usage = { metadata: { usage: { inputTokens: 10, outputTokens: 5 } } }

/** A tool call streamed in two pieces, after some reasoning. */
const call = (input = '{"item":"AB-1234","warehouse":"north"}', name = TOOL_NAME) => [
  delta({ reasoningContent: { text: 'hm' } }, 0),
  { contentBlockStart: { contentBlockIndex: 1, start: { toolUse: { toolUseId: 't1', name } } } },
  delta({ toolUse: { input: input.slice(0, 5) } }, 1),
  delta({ toolUse: { input: input.slice(5) } }, 1),
  stop('tool_use'),
  usage,
]
const say = (text: string) => [delta({ text }), stop(), usage]
const good = () => [call(), say('There are 7,391 units.'), say('5')]

/** Answers each call with the next script entry: events, or an error name to throw. */
const client = (script: (unknown[] | string)[], sent: { messages: unknown[] }[] = []) =>
  ({
    send: async (command: { input: { messages: unknown[] } }) => {
      sent.push(command.input)
      const next = script.shift()!
      if (typeof next === 'string') throw Object.assign(new Error('why'), { name: next })
      return {
        stream: (async function* () {
          yield* next
        })(),
      }
    },
  }) as never

const run = (script: (unknown[] | string)[], sent?: { messages: unknown[] }[]) =>
  probeTools(client(script, sent), choice, 4096, 1000)

test('passes a full round trip, with chat’s settings and the tool', async () => {
  const sent: { messages: unknown[] }[] = []
  const result = await run(good(), sent)

  expect(result).toMatchObject({ verdict: 'pass', reasons: [], calls: 3, inputTokens: 30, outputTokens: 15 })
  expect(sent[0]).toEqual({
    modelId: choice.modelId,
    messages: [{ role: 'user', content: [{ text: TOOL_QUESTION }] }],
    inferenceConfig: { maxTokens: 4096 },
    additionalModelRequestFields: choice.requestFields,
    toolConfig: TOOL_CONFIG,
  })
  expect(sent[1].messages.slice(1)).toEqual([
    {
      role: 'assistant',
      content: [
        { reasoningContent: { reasoningText: { text: 'hm' } } },
        { toolUse: { toolUseId: 't1', name: TOOL_NAME, input: { item: 'AB-1234', warehouse: 'north' } } },
      ],
    },
    { role: 'user', content: [{ toolResult: { toolUseId: 't1', content: [{ json: { units: 7391 } }] } }] },
  ])
  expect(sent[2].messages).toEqual([{ role: 'user', content: [{ text: PLAIN_QUESTION }] }])
})

describe('fails, without paying for the plain question', () => {
  test.each([
    ['no tool call', [say('About 12.')], 'answered without asking for the tool'],
    ['a call written as text', [say(`{"name":"${TOOL_NAME}"}`)], 'wrote the tool call as text'],
    ['the wrong input', [call('{"item":"AB-1234"}')], 'the tool input had the wrong or no warehouse'],
    ['another tool', [call('{}', 'other')], 'asked for a tool that does not exist'],
    ['an ignored result', [call(), say('I do not know.')], 'the final answer did not use the result'],
    ['a second request', [call(), call()], 'asked for the tool again instead of answering'],
    ['a refused request', ['ValidationException'], 'tool question: the request was refused or failed'],
  ])('%s', async (_, script, reason) => {
    const calls = script.length // run() consumes the script
    const result = await run(script)

    expect(result).toMatchObject({ verdict: 'fail', reasons: [reason], calls })
  })
})

describe('partial', () => {
  test('when the tool is called for a question that does not need it', async () => {
    const result = await run([call(), say('7391'), call()])

    expect(result).toMatchObject({ verdict: 'partial', reasons: ['called the tool on a question that does not need it'] })
  })

  test('when the result is only accepted without the reasoning', async () => {
    const sent: { messages: unknown[] }[] = []
    const result = await run([call(), 'ValidationException', say('7391'), say('5')], sent)

    expect(result).toMatchObject({ verdict: 'partial', calls: 4 })
    expect(result.detail).toBeUndefined()
    expect(JSON.stringify(sent[2].messages)).not.toContain('reasoningContent')
  })
})

test('a throttle is not a verdict about tools, before or during the stream', async () => {
  expect(await run(['ThrottlingException'])).toMatchObject({ verdict: 'untested', calls: 1 })
  expect(await run([[{ throttlingException: { message: 'slow' } }]])).toMatchObject({ verdict: 'untested' })
  expect(await run([call(), say('7391'), 'ThrottlingException'])).toMatchObject({ verdict: 'untested', calls: 3 })
})

test('checks the tool input', () => {
  expect(inputProblem('{"item":"ab-1234","warehouse":"north"}')).toBeNull()
  expect(inputProblem('{"item":"AB-1234","warehouse":"north","x":1}')).toMatch(/fields/)
  expect(inputProblem('{"item":')).toMatch(/JSON/)
})

test('sums up a model across its levels', async () => {
  const pass = await run(good())
  const fail = await run([say('12')])
  const untested = await run(['ThrottlingException'])

  expect(modelVerdict([pass, pass]).verdict).toBe('pass')
  expect(modelVerdict([fail, fail]).verdict).toBe('fail')
  expect(modelVerdict([pass, fail]).verdict).toBe('partial')
  expect(modelVerdict([pass, untested]).verdict).toBe('untested')
})

test('carries on to every level of every model after a failure', async () => {
  const choices = allChoices()
  const results = await probeAllTools(client(choices.map(() => 'ValidationException')), choices, 4096, 1000)

  expect([...results.values()].flat().map((result) => result.choice)).toEqual(choices)
})
