import { readFileSync } from 'node:fs'
import type { APIGatewayProxyEvent } from 'aws-lambda'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { formatUsage, readUsage } from '../src/audit/report'
import { auditMode, costMicroUsd, SEARCH_MICRO_USD } from '../src/audit/record'
import { handleChat, type Deps } from '../src/chat/handle'
import { handleConversations } from '../src/conversations/handle'
import { TOOL_TEST_VERSION, type Status } from '../src/models/status'
import { SERVERS } from '../src/tools/config'
import { offeredServers } from '../src/tools/web-search'
import { fakeAws, idToken, KEYS, ROLE } from './fake-aws'
import { IDS, passed } from './offered'
import { isBudget } from './fake-budget'

const NOW = new Date('2026-12-30T12:00:00.000Z')
const SESSION = '12345678-1234-4123-8123-123456789012'
/** In every piece of content below. None of it may reach a record or a log. */
const SECRET = 'very-private'
const PRICE = { inputUsdPerMillion: 0.1, outputUsdPerMillion: 0.5 }
const data = {
  TABLE: 'data',
  TABLE_ARN: 'arn:table',
  DATA_ROLE_ARN: ROLE,
  USER_KEYS: JSON.stringify(KEYS),
  MAX_MEMORIES: '3',
  MAX_MEMORY_CHARS: '100',
  CLIENT_ID: 'web-client',
  MEMORY_SIGNING_KEY: 'm'.repeat(64),
}
const env: Record<string, string> = {
  ...data,
  CHAT_ENABLED: 'true',
  MAX_OUTPUT_TOKENS: '1024',
  DAILY_LIMIT: '100',
  MONTHLY_LIMIT: '2000',
  USAGE_TABLE: 'usage',
  BUDGET_TABLE: 'budget',
  TESTER_BUDGET_USD: '5',
  STATUS_TABLE: 'status',
  AUDIT_TABLE: 'audit',
  WEB_SEARCH_ENABLED: 'true',
  WEB_SEARCH_DAILY_LIMIT: '50',
  WEB_SEARCH_MONTHLY_LIMIT: '4000',
}
const tested: Status = {
  ...passed,
  choices: passed.choices.map((choice) => ({ ...choice, toolTest: { version: TOOL_TEST_VERSION, passed: true } })),
}

type Value = { S?: string; N?: string; BOOL?: boolean }
type Item = Record<string, Value>
interface Update {
  TableName: string
  Key: { sub: { S: string }; id: { S: string } }
  UpdateExpression: string
  ExpressionAttributeNames: Record<string, string>
  ExpressionAttributeValues: Record<string, Value>
}

/** The audit table: applies the SET and ADD that the code writes. */
function auditTable() {
  const items = new Map<string, Item>()
  const sent: string[] = []
  const apply = ({ Key, UpdateExpression, ExpressionAttributeNames: names, ExpressionAttributeValues: values }: Update) => {
    const at = `${Key.sub.S}/${Key.id.S}`
    const item: Item = items.get(at) ?? { sub: Key.sub, id: Key.id }
    const [, sets = '', adds = ''] = /^(?:SET (.*?))? ?(?:ADD (.*))?$/.exec(UpdateExpression)!
    for (const [, name, keep, value] of sets.matchAll(/(#\w+) = (if_not_exists\(#\w+, )?(:\w+)\)?/g)) {
      if (!keep || !item[names[name!]!]) item[names[name!]!] = values[value!]!
    }
    for (const [, name, value] of adds.matchAll(/(#\w+) (:\w+)/g)) {
      item[names[name!]!] = { N: String(Number(item[names[name!]!]?.N ?? 0) + Number(values[value!]!.N)) }
    }
    items.set(at, item)
  }
  return { items, sent, apply }
}

let table: ReturnType<typeof auditTable>
let logged: unknown[][]

beforeEach(() => {
  table = auditTable()
  logged = []
  for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, method).mockImplementation((...args) => void logged.push(args))
  }
})

afterEach(() => {
  expect(JSON.stringify(logged)).not.toMatch(/very-private|user-1|alice/)
  expect(table.sent.join()).not.toContain(SECRET)
  expect(JSON.stringify([...table.items.values()])).not.toContain(SECRET)
  vi.restoreAllMocks()
})

const delta = (text: string) => ({ contentBlockDelta: { delta: { text }, contentBlockIndex: 0 } })
const stop = (stopReason: string) => ({ messageStop: { stopReason } })
const counted = (inputTokens: number, outputTokens: number) => ({ metadata: { usage: { inputTokens, outputTokens } } })
const answer = [delta(`${SECRET}-reply`), stop('end_turn'), counted(1000, 200)]
const searchFor = [
  { contentBlockStart: { start: { toolUse: { toolUseId: 'call-0', name: 'web-search___WebSearch' } }, contentBlockIndex: 1 } },
  { contentBlockDelta: { delta: { toolUse: { input: JSON.stringify({ query: `${SECRET}-query` }) } }, contentBlockIndex: 1 } },
  stop('tool_use'),
  counted(300, 40),
]

interface Setup {
  body?: object
  sub?: string
  events?: unknown[]
  streamFailure?: Error
  modelFailure?: Error
  env?: Record<string, string>
  /** Fails the audit write with this number: 1 before the call, 2 after it. */
  failWrite?: number
  memory?: ReturnType<typeof fakeAws>
}

async function run(setup: Setup = {}) {
  const chunks: string[] = []
  let status = 0
  let writes = 0
  const order: string[] = []
  const model = vi.fn(async () => {
    order.push('model')
    if (setup.modelFailure) throw setup.modelFailure
    return {
      stream: (async function* () {
        yield* (setup.events ?? answer) as never[]
        if (setup.streamFailure) throw setup.streamFailure
      })(),
    }
  })
  const request = vi.fn(async () => {
    order.push('tool')
    const results = [{ url: 'https://example.com/', title: `${SECRET}-title`, text: `${SECRET}-snippet` }]
    return { result: { content: [{ type: 'text', text: JSON.stringify({ results }) }] }, bytes: 0 }
  })
  const sub = setup.sub ?? 'user-1'
  await handleChat(
    {
      body: JSON.stringify({ messages: [{ role: 'user', content: `${SECRET}-prompt` }], session: SESSION, zdr: true, ...setup.body }),
      isBase64Encoded: false,
      headers: setup.memory ? { 'x-id-token': idToken(sub) } : {},
      stageVariables: {},
      requestContext: { authorizer: { claims: { sub, client_id: 'web-client', token_use: 'access' } } },
    } as unknown as APIGatewayProxyEvent,
    {
      bedrock: { send: model } as unknown as Deps['bedrock'],
      dynamo: {
        send: async (command: { constructor: { name: string }; input: { TransactItems: { Update: Update }[] } }) => {
          if (command.constructor.name === 'GetItemCommand') return { Item: { status: { S: JSON.stringify(tested) } } }
          if (isBudget(command)) return {}
          const updates = command.input.TransactItems.map((item) => item.Update)
          if (updates[0]!.TableName !== 'audit') return {}
          order.push('audit')
          if (++writes === setup.failWrite) throw new Error(`${SECRET}-aws-error`)
          table.sent.push(JSON.stringify(command.input))
          updates.forEach(table.apply)
          return {}
        },
      } as unknown as Deps['dynamo'],
      open: (code) => {
        status = code
        return { write: (chunk) => void chunks.push(chunk), end: () => {} }
      },
      env: { ...env, ...setup.env },
      now: () => NOW,
      budgetMs: 100_000,
      ...(setup.memory && { memory: { sts: setup.memory.sts, clients: setup.memory.clients } }),
      tools: { request, servers: offeredServers(env, SERVERS), signingKey: 'k'.repeat(64) },
    },
  )
  const lines = chunks.join('').split('\n').filter(Boolean).map((line) => JSON.parse(line))
  return { status, lines, model, request, order, done: lines.find((line) => line.type === 'done') }
}

const records = (sub = 'user-1') =>
  [...table.items.values()].filter((item) => item.sub!.S === sub && item.id!.S!.startsWith('reply#'))
const total = (sub = 'user-1') => table.items.get(`${sub}/total`)!
const number = (item: Item, name: string) => Number(item[name]!.N)

/** A request whose search the user then approves. */
async function search() {
  const tools = { tools: ['web-search'] }
  const first = await run({ body: tools, events: searchFor })
  const { calls, state } = first.lines.find((line) => line.type === 'tool_calls')
  const toolRun = { steps: [{ text: '', calls }], decisions: { 'call-0': 'approve' }, state }
  return { first, body: { ...tools, toolRun } }
}

describe('a reply', () => {
  test('is recorded before the model is called, then at what Bedrock counted', async () => {
    const result = await run()

    expect(result.order).toEqual(['audit', 'model', 'audit'])
    expect(records()).toEqual([
      {
        sub: { S: 'user-1' },
        id: { S: expect.stringMatching(/^reply#[0-9a-f-]{36}$/) },
        at: { S: NOW.toISOString() },
        sessionId: { S: SESSION },
        model: { S: IDS[0] },
        zdr: { BOOL: true },
        tool: { BOOL: false },
        search: { BOOL: false },
        inputTokens: { N: '1000' },
        outputTokens: { N: '200' },
        costMicroUsd: { N: '200' },
        unknownRequests: { N: '0' },
        expiresAt: { N: String(NOW.getTime() / 1000 + 90 * 86_400) },
      },
    ])
    expect(total()).toEqual({
      sub: { S: 'user-1' },
      id: { S: 'total' },
      replies: { N: '1' },
      costMicroUsd: { N: '200' },
      inputTokens: { N: '1000' },
      outputTokens: { N: '200' },
      unknownRequests: { N: '0' },
    })
    // The browser is told the server's figure.
    expect(result.done.costUsd).toBe(0.0002)
  })

  test.each([
    ['a stream that breaks', { streamFailure: new Error(`${SECRET}-broken`), events: [delta('a')] }],
    ['a stream with no stop reason', { events: [delta('a')] }],
    ['a model that refuses', { modelFailure: Object.assign(new Error(SECRET), { name: 'ThrottlingException' }) }],
    ['a timeout', { modelFailure: Object.assign(new Error(SECRET), { name: 'TimeoutError' }) }],
    ['no token counts', { events: [delta('a'), stop('end_turn')] }],
  ])('with %s keeps the most it could cost, marked unknown', async (_, setup) => {
    await run(setup)

    const [record] = records()
    expect(number(record!, 'unknownRequests')).toBe(1)
    expect(number(record!, 'inputTokens')).toBe(0)
    // Every byte sent as a token, and the longest reply allowed.
    expect(number(record!, 'costMicroUsd')).toBeGreaterThan(costMicroUsd(PRICE, 0, 1024, 0))
    expect(number(total(), 'costMicroUsd')).toBe(number(record!, 'costMicroUsd'))
  })

  test('is not made for a request refused before any model', async () => {
    await run({ env: { DAILY_LIMIT: '0' } })
    await run({ body: { session: `${SECRET}-prompt` } })
    await run({ body: { model: 'nobody.nothing' } })

    expect(table.sent).toEqual([])
  })

  test('takes no session but a random ID, so none can carry text', async () => {
    for (const session of [`${SECRET} `, 'abc', 12]) {
      expect((await run({ body: { session } })).status).toBe(400)
    }
  })

  test('adds to the total of its own user only, over several replies', async () => {
    await run()
    await run()
    await run({ sub: 'user-2' })

    expect(records()).toHaveLength(2)
    expect(number(total(), 'replies')).toBe(2)
    expect(number(total(), 'costMicroUsd')).toBe(400)
    expect(number(total('user-2'), 'costMicroUsd')).toBe(200)
  })

  test('keeps records for the configured days', async () => {
    await run({ env: { AUDIT_RETENTION_DAYS: '7' } })

    expect(number(records()[0]!, 'expiresAt')).toBe(NOW.getTime() / 1000 + 7 * 86_400)
    expect(total()).not.toHaveProperty('expiresAt')
  })
})

describe('tools', () => {
  test('a reply waiting for approval is already recorded', async () => {
    const { first } = await search()

    expect(first.request).not.toHaveBeenCalled()
    expect(records()[0]).toMatchObject({ search: { BOOL: false }, costMicroUsd: { N: '50' } })
  })

  test('an approved search joins the same record, with its charge', async () => {
    const { body } = await search()
    const result = await run({ body })

    expect(result.order).toEqual(['audit', 'tool', 'model', 'audit'])
    expect(records()).toHaveLength(1)
    expect(records()[0]).toMatchObject({
      search: { BOOL: true },
      tool: { BOOL: false },
      inputTokens: { N: '1300' },
      outputTokens: { N: '240' },
      costMicroUsd: { N: String(50 + 200 + SEARCH_MICRO_USD) },
      unknownRequests: { N: '0' },
    })
    expect(number(total(), 'replies')).toBe(1)
    expect(result.done.costUsd).toBe((200 + SEARCH_MICRO_USD) / 1_000_000)
  })

  test('a search is still charged when the reply then fails', async () => {
    const { body } = await search()
    await run({ body, modelFailure: new Error(SECRET) })

    expect(records()[0]).toMatchObject({ search: { BOOL: true }, unknownRequests: { N: '1' } })
    expect(number(records()[0]!, 'costMicroUsd')).toBeGreaterThan(50 + SEARCH_MICRO_USD)
  })

  test('a search that is refused by its cap is not charged', async () => {
    const { body } = await search()
    await run({ body, env: { WEB_SEARCH_DAILY_LIMIT: '0' } })

    expect(records()[0]).toMatchObject({ search: { BOOL: false }, costMicroUsd: { N: '250' } })
  })
})

test('memory text reaches the model and never the record', async () => {
  const aws = fakeAws()
  const added = await handleConversations(
    {
      httpMethod: 'PUT',
      resource: '/memories/{id}',
      headers: { 'X-Id-Token': idToken('alice') },
      pathParameters: { id: SESSION },
      body: JSON.stringify({ text: `${SECRET}-memory` }),
      isBase64Encoded: false,
      requestContext: { authorizer: { claims: { sub: 'alice', client_id: 'web-client', token_use: 'access' } } },
    } as unknown as APIGatewayProxyEvent,
    { sts: aws.sts, clients: aws.clients, env: data, now: () => NOW },
  )
  expect(added.statusCode).toBe(200)

  const result = await run({ sub: 'alice', body: { memory: true }, memory: aws })

  expect(JSON.stringify(result.model.mock.calls)).toContain(`${SECRET}-memory`)
  expect(records('alice')).toHaveLength(1)
})

describe('when the record cannot be written', () => {
  test('before the call: the chat is refused, and no model or tool is called', async () => {
    const plain = await run({ failWrite: 1 })
    expect(plain.status).toBe(503)
    expect(plain.model).not.toHaveBeenCalled()

    const { body } = await search()
    const approved = await run({ body, failWrite: 1 })
    expect(approved.status).toBe(503)
    expect(approved.request).not.toHaveBeenCalled()
  })

  test('with no table configured: refused too', async () => {
    const result = await run({ env: { AUDIT_TABLE: '' } })
    expect(result.status).toBe(503)
    expect(result.model).not.toHaveBeenCalled()
  })

  test('after the call: the reply stands, and the record keeps the higher figure', async () => {
    const result = await run({ failWrite: 2 })

    expect(result.done).toBeDefined()
    expect(records()[0]).toMatchObject({ unknownRequests: { N: '1' } })
    expect(number(records()[0]!, 'costMicroUsd')).toBeGreaterThan(200)
    expect(logged).toEqual([['chat_audit: not_corrected']])
  })
})

test('strict mode writes nothing, and the user still sees the cost', async () => {
  const result = await run({ env: { AUDIT_MODE: 'strict', AUDIT_TABLE: '' } })

  expect(table.sent).toEqual([])
  expect(result.done.costUsd).toBe(0.0002)
})

test('the owner reads cost per user and per session, over every page', async () => {
  await run()
  await run()
  await run({ sub: 'user-2', body: { session: undefined }, events: [delta('a')] })
  const all = [...table.items.values()]
  const client = {
    send: async (command: { input: { ExclusiveStartKey?: { n: { N: string } } } }) => {
      const at = Number(command.input.ExclusiveStartKey?.n.N ?? 0)
      return { Items: [all[at]!], ...(at + 1 < all.length && { LastEvaluatedKey: { n: { N: String(at + 1) } } }) }
    },
  } as never

  const users = await readUsage(client, 'audit', NOW)
  const one = users.find((user) => user.sub === 'user-1')!
  expect(one.total).toMatchObject({ replies: 2, costMicroUsd: 400 })
  expect(one.sessions).toEqual([expect.objectContaining({ session: SESSION, replies: 2, costMicroUsd: 400 })])
  const report = formatUsage(users)
  expect(report).toContain('total: 2 replies, USD 0.000400')
  expect(report).toContain('session (none)')
  expect(report).toContain('1 requests counted at their maximum')

  // Records past their time are left out; the totals stay.
  const later = await readUsage(client, 'audit', new Date(NOW.getTime() + 91 * 86_400_000))
  expect(later.find((user) => user.sub === 'user-1')).toMatchObject({ sessions: [], total: { costMicroUsd: 400 } })
})

test('only the exact word turns records off', () => {
  expect(auditMode('strict')).toBe('strict')
  for (const other of [undefined, '', 'metadata', 'Strict', 'off']) expect(auditMode(other)).toBe('metadata')
})

test('a cost is rounded up, so it is never nothing', () => {
  expect(costMicroUsd(PRICE, 1, 0, 0)).toBe(1)
  expect(costMicroUsd({ inputUsdPerMillion: 0.07, outputUsdPerMillion: 0 }, 100, 0, 0)).toBe(7)
})

test('the chat function may only update the audit table, and not at all in strict mode', () => {
  const chat = readFileSync(new URL('../../../infra/dev/chat.tf', import.meta.url), 'utf8')
  expect(chat).toMatch(
    /var\.usage_audit_mode == "strict" \? \[\] : \[\{\s*Effect\s*= "Allow"\s*Action\s*= "dynamodb:UpdateItem"\s*Resource\s*= aws_dynamodb_table\.usage_audit\[0\]\.arn\s*\}\]/,
  )
  expect(chat.match(/usage_audit\[0\]/g)).toHaveLength(1)
})
