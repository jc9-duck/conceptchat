import type { APIGatewayProxyEvent } from 'aws-lambda'
import { afterEach, beforeEach, expect, test, vi, type Mock } from 'vitest'
import { sign, verify, type Signed } from '../src/chat/approval'
import { handleChat, type Deps } from '../src/chat/handle'
import { readRequest } from '../src/chat/limits'
import { jsonBytes, MAX_RESULT_BYTES, type Call, type Step } from '../src/chat/tool-steps'
import { TOOL_TEST_VERSION, type Status } from '../src/models/status'
import { allowedTools, cut, toCall } from '../src/tools/chat-tools'
import { SERVERS } from '../src/tools/config'
import { IDS, passed } from './offered'
import { isBudget } from './fake-budget'

const NOW = new Date('2026-12-28T12:00:00Z')
const KEY = 'k'.repeat(64)
const SEARCH = 'aws-docs___aws___search_documentation'
const READ = 'aws-docs___aws___read_documentation'
const env = {
  CLIENT_ID: 'web-client',
  CHAT_ENABLED: 'true',
  MAX_OUTPUT_TOKENS: '1024',
  DAILY_LIMIT: '100',
  MONTHLY_LIMIT: '2000',
  USAGE_TABLE: 'usage',
  BUDGET_TABLE: 'budget',
  TESTER_BUDGET_USD: '5',
  // Usage records have their own tests (audit.test.ts).
  AUDIT_MODE: 'strict',
  STATUS_TABLE: 'status',
}
const tested: Status = {
  ...passed,
  choices: passed.choices.map((choice) => ({ ...choice, toolTest: { version: TOOL_TEST_VERSION, passed: true } })),
}

const delta = (text: string) => ({ contentBlockDelta: { delta: { text }, contentBlockIndex: 0 } })
const stop = (stopReason: string) => ({ messageStop: { stopReason } })
/** The model asking for tools, each one's arguments in two pieces. */
const asking = (...calls: [name: string, input: string][]) => [
  ...calls.flatMap(([name, input], index) => [
    { contentBlockStart: { start: { toolUse: { toolUseId: `call-${index}`, name } }, contentBlockIndex: index + 1 } },
    { contentBlockDelta: { delta: { toolUse: { input: input.slice(0, 5) } }, contentBlockIndex: index + 1 } },
    { contentBlockDelta: { delta: { toolUse: { input: input.slice(5) } }, contentBlockIndex: index + 1 } },
  ]),
  stop('tool_use'),
]
const search = (phrase = 'very-private-query') => [SEARCH, JSON.stringify({ search_phrase: phrase })] as [string, string]

interface Setup {
  body: object
  events?: unknown[]
  status?: Status
  toolResult?: () => Promise<object>
  off?: boolean
  sub?: string
  now?: Date
}

async function run(setup: Setup) {
  const chunks: string[] = []
  let status = 0
  const counted = vi.fn()
  const model: Mock<(command: { input: Record<string, unknown> }) => Promise<object>> = vi.fn(async () => ({
    stream: (async function* () {
      yield* (setup.events ?? [delta('Hel'), stop('end_turn')]) as never[]
    })(),
  }))
  const request: Mock<NonNullable<Deps['tools']>['request']> = vi.fn(async () => ({
    result: (setup.toolResult ? await setup.toolResult() : { content: [{ type: 'text', text: 'very-private-result' }] }) as Record<
      string,
      unknown
    >,
    bytes: 0,
  }))
  const claims = { sub: setup.sub ?? 'user-1', client_id: 'web-client', token_use: 'access' }
  await handleChat(
    {
      body: JSON.stringify(setup.body),
      isBase64Encoded: false,
      stageVariables: {},
      requestContext: { authorizer: { claims } },
    } as unknown as APIGatewayProxyEvent,
    {
      bedrock: { send: model } as unknown as Deps['bedrock'],
      dynamo: {
        send: async (command: { constructor: { name: string } }) => {
          if (isBudget(command)) return {}
          if (command.constructor.name === 'GetItemCommand') {
            return { Item: { status: { S: JSON.stringify(setup.status ?? tested) } } }
          }
          counted()
          return {}
        },
      } as unknown as Deps['dynamo'],
      open: (code) => {
        status = code
        return { write: (chunk) => void chunks.push(chunk), end: () => {} }
      },
      env,
      now: () => setup.now ?? NOW,
      budgetMs: 100_000,
      ...(!setup.off && { tools: { request, servers: SERVERS, signingKey: KEY } }),
    },
  )
  const lines = chunks.join('').split('\n').filter(Boolean).map((line) => JSON.parse(line))
  return { status, lines, model, request, counted }
}

const messages = [{ role: 'user', content: 'very-private-prompt' }]
const on = { messages, tools: ['aws-docs'] }
const event = (lines: { type: string }[], type: string) => lines.find((line) => line.type === type) as never

/** The first request, and what the browser then holds. */
async function firstStep(events = [delta('Looking.'), ...asking(search())]) {
  const { lines } = await run({ body: on, events })
  const { calls, state } = event(lines, 'tool_calls') as { calls: Call[]; state: string }
  return { calls, state, steps: [{ text: 'Looking.', calls }] as Step[] }
}
const approve = (calls: Call[], choice = 'approve') =>
  Object.fromEntries(calls.filter((call) => !call.refused).map((call) => [call.id, choice]))

const logged: unknown[][] = []
beforeEach(() => {
  logged.length = 0
  for (const method of ['log', 'warn', 'error'] as const) {
    vi.spyOn(console, method).mockImplementation((...args) => void logged.push(args))
  }
})
afterEach(() => {
  expect(JSON.stringify(logged)).not.toMatch(/very-private|user-1/)
  vi.restoreAllMocks()
})

test('the model asks, the user approves, the call runs and the model answers', async () => {
  const first = await run({ body: on, events: [delta('Looking.'), ...asking(search())] })
  expect(first.request).not.toHaveBeenCalled()
  expect(first.lines.map((line) => line.type)).toEqual(['delta', 'tool_calls', 'done'])
  expect(first.lines.at(-1)).toMatchObject({ stopReason: 'tool_use' })
  const { calls, state } = event(first.lines, 'tool_calls') as { calls: Call[]; state: string }
  expect(calls).toEqual([
    { id: 'call-0', server: 'aws-docs', tool: 'aws___search_documentation', input: { search_phrase: 'very-private-query' } },
  ])
  const sent = first.model.mock.calls[0]![0].input as { toolConfig: { tools: { toolSpec: { name: string } }[] } }
  expect(sent.toolConfig.tools.map((tool) => tool.toolSpec.name)).toEqual([SEARCH, READ])

  const toolRun = { steps: [{ text: 'Looking.', calls }], decisions: approve(calls), state }
  const second = await run({ body: { ...on, toolRun } })
  // The fixed argument is added here; the model never sets it.
  expect(second.request.mock.calls[0]![1]).toEqual({
    name: SEARCH,
    arguments: { search_phrase: 'very-private-query', limit: 3 },
  })
  expect(second.lines).toEqual([
    { type: 'tool_result', id: 'call-0', status: 'ran', text: 'very-private-result', truncated: false },
    { type: 'delta', text: 'Hel' },
    { type: 'done', stopReason: 'end_turn' },
  ])
  expect(second.counted).toHaveBeenCalledOnce()
  expect((second.model.mock.calls[0]![0].input as { messages: unknown[] }).messages).toHaveLength(3)
})

test('a denied call is not run, and the model is told', async () => {
  const { calls, state, steps } = await firstStep()
  const result = await run({ body: { ...on, toolRun: { steps, decisions: approve(calls, 'deny'), state } } })
  expect(result.request).not.toHaveBeenCalled()
  expect(result.lines[0]).toMatchObject({ type: 'tool_result', status: 'denied' })
})

test.each([
  ['a changed argument', { input: { search_phrase: 'something else' } }],
  ['another tool', { tool: 'aws___read_documentation' }],
])('refuses %s, running and counting nothing', async (_, change) => {
  const { calls, state } = await firstStep()
  const steps = [{ text: 'Looking.', calls: [{ ...calls[0]!, ...change }] }]
  const result = await run({ body: { ...on, toolRun: { steps, decisions: approve(calls), state } } })
  expect(result.status).toBe(400)
  expect(result.request).not.toHaveBeenCalled()
  expect(result.counted).not.toHaveBeenCalled()
  expect(result.model).not.toHaveBeenCalled()
})

test('refuses an approval that has expired, or is another user’s, or for another question', async () => {
  const { calls, state, steps } = await firstStep()
  const body = { ...on, toolRun: { steps, decisions: approve(calls), state } }
  const late = new Date(NOW.getTime() + 601_000)
  for (const setup of [
    { body, now: late },
    { body, sub: 'user-2' },
    { body: { ...body, messages: [{ role: 'user', content: 'changed' }] } },
    { body: { ...body, toolRun: { ...body.toolRun, state: `${state.slice(0, -1)}${state.endsWith('A') ? 'B' : 'A'}` } } },
  ]) {
    const result = await run(setup)
    expect(result.status).toBe(400)
    expect(result.request).not.toHaveBeenCalled()
  }
})

test.each([
  ['tools are off', { off: true }],
  ['the model has not passed the tool test', { status: passed }],
])('refuses tools while %s', async (_, setup) => {
  const result = await run({ body: on, ...setup })
  expect(result).toMatchObject({ status: 400, lines: [{ code: 'tools_unavailable' }] })
  expect(result.counted).not.toHaveBeenCalled()
})

test('refuses a server it does not know, and sends no tools unless asked', async () => {
  await expect(run({ body: { messages, tools: ['other'] } })).resolves.toMatchObject({ status: 400 })
  const plain = await run({ body: { messages }, events: asking(search()) })
  expect(plain.model.mock.calls[0]![0].input).not.toHaveProperty('toolConfig')
  expect(plain.lines).toEqual([{ type: 'done', stopReason: 'tool_use' }])
})

test('runs at most five calls in a reply', async () => {
  const six = Array.from({ length: 6 }, () => search())
  const { calls, state } = await firstStep(asking(...six))
  expect(calls).toHaveLength(5)
  const toolRun = { steps: [{ text: '', calls }], decisions: approve(calls), state }
  const again = await run({ body: { ...on, toolRun }, events: asking(search()) })
  expect(again.request).toHaveBeenCalledTimes(5)
  expect(again.lines.at(-1)).toMatchObject({ type: 'done', stopReason: 'tool_limit' })
  expect(event(again.lines, 'tool_calls')).toBeUndefined()
  // And a browser cannot send more than five back.
  const more = { ...toolRun, steps: [{ text: '', calls: [...calls, { ...calls[0]!, id: 'six' }] }] }
  expect(readRequest(JSON.stringify({ ...on, toolRun: more }))).toBeNull()
})

test.each([
  ['an argument that is not in the schema', SEARCH, '{"search_phrase":"a","limit":50}'],
  ['another site', READ, '{"requests":[{"url":"https://github.com/x"}]}'],
  ['arguments over 2 KB', SEARCH, JSON.stringify({ search_phrase: 'a'.repeat(3000) })],
  ['hidden characters', SEARCH, JSON.stringify({ search_phrase: 'a‮b' })],
  ['nonsense', SEARCH, '{"search'],
])('does not run a call with %s', async (_, name, input) => {
  const { calls, state } = await firstStep(asking([name, input]))
  expect(calls).toMatchObject([{ refused: expect.any(String) }])
  const toolRun = { steps: [{ text: '', calls }], decisions: {}, state }
  const result = await run({ body: { ...on, toolRun } })
  expect(result.request).not.toHaveBeenCalled()
  expect(result.lines[0]).toMatchObject({ type: 'tool_result', status: 'failed' })
})

test('keeps refused arguments only when they can safely be shown, and says what is allowed', () => {
  const tools = allowedTools(SERVERS, ['aws-docs'])
  const url = 'https://repost.aws/x'
  expect(toCall(tools, { id: 'a', name: READ, input: JSON.stringify({ requests: [{ url }] }) })).toMatchObject({
    input: { requests: [{ url }] },
    refused: 'input.requests[].url is not allowed (allowed: A page on docs.aws.amazon.com or aws.amazon.com)',
  })
  expect(toCall(tools, { id: 'a', name: SEARCH, input: JSON.stringify({ search_phrase: 'a\u202eb' }) })).toMatchObject({
    input: {},
  })
})

// Code points outside the text rules, and ordinary text that must stay within them.
const OUTSIDE = [0xfe00, 0xfe0f, 0xe0100, 0xe01ef, 0x3164, 0x115f, 0x1160, 0xffa0, 0x2800, 0x34f, 0x180b, 0x17b4, 0x16fe4, 0x13441, 0x1d159]
const ORDINARY = [
  'plain text, café, naïve',
  '\u2764\ufe0f \u263a\ufe0e \u00a9\ufe0f 1\ufe0f\u20e3 #\ufe0f\u20e3',
  '👍🏽 🇯🇵 😀',
  'العربية हिन्दी 中文 日本語 한국어 ไทย ខ្មែរ עִבְרִית ᠮᠣᠩᠭᠣᠯ',
  'non\u00a0breaking, ideographic\u3000space',
]
// A selector belongs to the one emoji before it.
const MISPLACED = ['a\ufe0f', '1\ufe0f', '\u2764\ufe0f\ufe0f', ' \ufe0e']

test('checks the text of arguments', () => {
  const tools = allowedTools(SERVERS, ['aws-docs'])
  const call = (phrase: string) => toCall(tools, { id: 'a', name: SEARCH, input: JSON.stringify({ search_phrase: phrase }) })
  for (const text of [...OUTSIDE.map((code) => `a${String.fromCodePoint(code)}`), ...MISPLACED]) {
    expect(call(text), JSON.stringify(text)).toMatchObject({ input: {}, refused: expect.any(String) })
  }
  for (const text of ORDINARY) {
    expect(call(text), JSON.stringify(text)).toEqual(expect.not.objectContaining({ refused: expect.anything() }))
  }
})

test('ends the reply when the model asks only for a tool that is not offered', async () => {
  const { lines } = await run({ body: on, events: asking(['aws-docs___aws___other', '{}']) })
  expect(lines).toEqual([{ type: 'done', stopReason: 'tool_refused' }])
})

test('a failed or oversized result is reported, cut', async () => {
  const { calls, state, steps } = await firstStep()
  const body = { ...on, toolRun: { steps, decisions: approve(calls), state } }
  const broken = await run({
    body,
    toolResult: async () => {
      throw new Error('very-private-detail')
    },
  })
  expect(broken.lines[0]).toMatchObject({ status: 'failed', text: 'The tool call failed.' })
  const huge = await run({ body, toolResult: async () => ({ content: [{ type: 'text', text: '"é'.repeat(9000) }] }) })
  expect(huge.lines[0]).toMatchObject({ truncated: true })
  expect(jsonBytes((huge.lines[0] as { text: string }).text)).toBeLessThanOrEqual(MAX_RESULT_BYTES)
})

test('a cut never splits a character, and a schema refusal keeps no arguments', () => {
  expect(cut('ab😀', 7).text).toBe('ab')
  const tools = allowedTools(SERVERS, ['aws-docs'])
  expect(toCall(tools, { id: 'a', name: SEARCH, input: '{}' })).toMatchObject({ input: {} })
  expect(allowedTools(SERVERS, [])).toEqual(new Map())
})

test('the signature does not depend on the order of keys', () => {
  const signed: Signed = { sub: 's', replyId: 'r', model: IDS[0]!, servers: ['b', 'a'], turns: [], steps: [] }
  const state = sign(KEY, signed, NOW)
  expect(verify(KEY, state, { steps: [], turns: [], servers: ['a', 'b'], model: IDS[0]!, sub: 's', replyId: 'r' }, NOW)).toBe(true)
  expect(verify('other', state, signed, NOW)).toBe(false)
})
