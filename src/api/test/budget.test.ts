import { readFileSync } from 'node:fs'
import type { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import type { APIGatewayProxyEvent } from 'aws-lambda'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { changeBudget, formatBudget, listBudgets, readCommand } from '../src/budget/admin'
import { handleChat, type Deps } from '../src/chat/handle'
import { handleModels } from '../src/models/handle'
import { TOOL_TEST_VERSION, type Status } from '../src/models/status'
import { SERVERS } from '../src/tools/config'
import { offeredServers } from '../src/tools/web-search'
import { passed } from './offered'

const NOW = new Date('2026-12-31T12:00:00.000Z')
/** In every piece of content below. None of it may reach the budget or a log. */
const SECRET = 'very-private'
const ALICE = '11111111-1111-4111-8111-111111111111'
const BOB = '22222222-2222-4222-8222-222222222222'
const env: Record<string, string> = {
  CLIENT_ID: 'web-client',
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
  Key: { sub: { S: string } }
  UpdateExpression: string
  ConditionExpression?: string
  ExpressionAttributeValues: Record<string, Value>
}

/**
 * The budget table: applies exactly the expressions the code writes, each as one
 * step, as DynamoDB does with a conditional write to one item.
 */
function budgetTable() {
  const items = new Map<string, Item>()
  const number = (value?: Value) => Number(value?.N ?? 0)
  const cancelled = () =>
    Object.assign(new Error(`${SECRET}-cancelled`), { CancellationReasons: [{ Code: 'ConditionalCheckFailed' }] })

  const apply = ({ Key, UpdateExpression, ConditionExpression, ExpressionAttributeValues: values }: Update) => {
    const item = items.get(Key.sub.S)
    const set = (change: Item) => items.set(Key.sub.S, { sub: Key.sub, ...item, ...change })
    if (UpdateExpression.startsWith('SET #left = if_not_exists')) {
      const most = number(values[':most'])
      const met =
        (!item && ConditionExpression!.includes('attribute_not_exists(#left)')) ||
        (item !== undefined && (number(item.leftMicroUsd) >= most || item.exempt?.BOOL === true))
      if (!met) throw cancelled()
      set({
        leftMicroUsd: { N: String(number(item ? item.leftMicroUsd : values[':default']) - most) },
        grantedMicroUsd: item?.grantedMicroUsd ?? values[':default']!,
      })
    } else if (UpdateExpression === 'ADD #left :back') {
      set({ leftMicroUsd: { N: String(number(item?.leftMicroUsd) + number(values[':back'])) } })
    } else {
      expect(UpdateExpression).toBe('SET #exempt = :exempt ADD #granted :granted, #left :left')
      if (item && number(item.grantedMicroUsd) !== number(values[':seen'])) {
        throw Object.assign(new Error('changed'), { name: 'ConditionalCheckFailedException' })
      }
      set({
        exempt: values[':exempt']!,
        grantedMicroUsd: { N: String(number(item?.grantedMicroUsd) + number(values[':granted'])) },
        leftMicroUsd: { N: String(number(item?.leftMicroUsd) + number(values[':left'])) },
      })
    }
    return items.get(Key.sub.S)!
  }

  const client = {
    send: async (command: { constructor: { name: string }; input: never }) => {
      const input = command.input as unknown as Update & { Key: { sub: { S: string } } }
      const op = command.constructor.name
      if (op === 'GetItemCommand') return { Item: items.get(input.Key.sub.S) }
      if (op === 'ScanCommand') return { Items: [...items.values()] }
      expect(op).toBe('UpdateItemCommand')
      return { Attributes: apply(input) }
    },
  }
  return { items, apply, client: client as unknown as Pick<DynamoDBClient, 'send'> }
}

let budgets: ReturnType<typeof budgetTable>
let logged: unknown[][]

beforeEach(() => {
  budgets = budgetTable()
  logged = []
  for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, method).mockImplementation((...args) => void logged.push(args))
  }
})

afterEach(() => {
  expect(JSON.stringify(logged)).not.toContain(SECRET)
  expect(JSON.stringify(logged)).not.toContain(ALICE)
  expect(JSON.stringify([...budgets.items.values()])).not.toContain(SECRET)
  vi.restoreAllMocks()
})

const delta = (text: string) => ({ contentBlockDelta: { delta: { text }, contentBlockIndex: 0 } })
const stop = (stopReason: string) => ({ messageStop: { stopReason } })
const counted = (inputTokens: number, outputTokens: number) => ({ metadata: { usage: { inputTokens, outputTokens } } })
const answer = [delta(`${SECRET}-reply`), stop('end_turn'), counted(1000, 200)]
/** 1,000 input and 200 output tokens at USD 0.10 and 0.50 a million. */
const ANSWER_COST = 200
const searchFor = [
  { contentBlockStart: { start: { toolUse: { toolUseId: 'call-0', name: 'web-search___WebSearch' } }, contentBlockIndex: 1 } },
  { contentBlockDelta: { delta: { toolUse: { input: JSON.stringify({ query: `${SECRET}-query` }) } }, contentBlockIndex: 1 } },
  stop('tool_use'),
  counted(300, 40),
]

interface Setup {
  sub?: string
  body?: object
  events?: unknown[]
  modelFailure?: Error
  env?: Record<string, string>
  /** Fails every write to the budget table, or only what is given back. */
  broken?: 'all' | 'give-back'
  /** Holds the model back, so that requests overlap. */
  wait?: Promise<void>
}

async function run(setup: Setup = {}) {
  const chunks: string[] = []
  let status = 0
  const order: string[] = []
  const model = vi.fn(async () => {
    order.push('model')
    await setup.wait
    if (setup.modelFailure) throw setup.modelFailure
    return {
      stream: (async function* () {
        yield* (setup.events ?? answer) as never[]
      })(),
    }
  })
  const request = vi.fn(async () => {
    order.push('search')
    return { result: { content: [{ type: 'text', text: JSON.stringify({ results: [] }) }] }, bytes: 0 }
  })
  await handleChat(
    {
      body: JSON.stringify({ messages: [{ role: 'user', content: `${SECRET}-prompt` }], ...setup.body }),
      isBase64Encoded: false,
      headers: {},
      stageVariables: {},
      requestContext: { authorizer: { claims: { sub: setup.sub ?? ALICE, client_id: 'web-client', token_use: 'access' } } },
    } as unknown as APIGatewayProxyEvent,
    {
      bedrock: { send: model } as unknown as Deps['bedrock'],
      dynamo: {
        send: async (command: { constructor: { name: string }; input: { TransactItems: { Update: Update }[] } }) => {
          if (command.constructor.name === 'GetItemCommand') return { Item: { status: { S: JSON.stringify(tested) } } }
          const [first] = command.input.TransactItems.map((item) => item.Update)
          if (first!.TableName !== 'budget') {
            order.push(first!.TableName)
            return {}
          }
          const giving = first!.UpdateExpression.startsWith('ADD')
          if (setup.broken === 'all' || (setup.broken === 'give-back' && giving)) throw new Error(`${SECRET}-aws-error`)
          budgets.apply(first!)
          order.push(giving ? 'give' : 'take')
          return {}
        },
      } as unknown as Deps['dynamo'],
      open: (code) => {
        status = code
        return { write: (chunk) => void chunks.push(chunk), end: () => void order.push('end') }
      },
      env: { ...env, ...setup.env },
      now: () => NOW,
      budgetMs: 100_000,
      tools: { request, servers: offeredServers(env, SERVERS), signingKey: 'k'.repeat(64) },
    },
  )
  const lines = chunks.join('').split('\n').filter(Boolean).map((line) => JSON.parse(line))
  return { status, lines, model, request, order }
}

const left = (sub = ALICE) => Number(budgets.items.get(sub)!.leftMicroUsd!.N)
const granted = (sub = ALICE) => Number(budgets.items.get(sub)!.grantedMicroUsd!.N)
const set = (sub: string, usd: number) =>
  changeBudget(budgets.client, 'budget', sub, { command: 'set', microUsd: usd * 1_000_000 })

describe('a budget', () => {
  test('is given at the first chat, taken before the model is called, and charged what was used', async () => {
    const result = await run()

    expect(result.order).toEqual(['take', 'usage', 'audit', 'model', 'give', 'end', 'audit'])
    expect(granted()).toBe(5_000_000)
    expect(left()).toBe(5_000_000 - ANSWER_COST)
  })

  test('works the same in strict mode, keeping only a running total', async () => {
    const result = await run({ env: { AUDIT_MODE: 'strict' } })

    expect(result.order).toEqual(['take', 'usage', 'model', 'give', 'end'])
    expect(Object.keys(budgets.items.get(ALICE)!).sort()).toEqual(['grantedMicroUsd', 'leftMicroUsd', 'sub'])
    expect(left()).toBe(5_000_000 - ANSWER_COST)
  })

  test('that is used up refuses before any model, count or record', async () => {
    await set(ALICE, 0)
    const result = await run()

    expect(result.status).toBe(402)
    expect(result.lines).toEqual([{ code: 'budget_used' }])
    expect(result.order).toEqual(['end'])
    expect(result.model).not.toHaveBeenCalled()
    expect(left()).toBe(0)
  })

  test('smaller than the most a request could cost refuses it', async () => {
    await set(ALICE, 0.000001)

    expect((await run()).status).toBe(402)
    expect((await run({ env: { TESTER_BUDGET_USD: '0' }, sub: BOB })).status).toBe(402)
    expect(budgets.items.has(BOB)).toBe(false)
  })

  test('cannot be overspent by requests made at once', async () => {
    let release!: () => void
    const wait = new Promise<void>((resolve) => (release = resolve))
    // Room for two requests at their most (about 700 each), not for ten.
    await set(ALICE, 0.0015)
    const all = Array.from({ length: 10 }, () => run({ wait }))
    await vi.waitFor(() => expect(left()).toBeLessThan(700))
    release()
    const results = await Promise.all(all)

    const answered = results.filter((result) => result.status === 200)
    expect(answered.length).toBeGreaterThan(0)
    expect(answered.length).toBeLessThan(10)
    expect(results.filter((result) => result.status === 402)).toHaveLength(10 - answered.length)
    expect(left()).toBe(1500 - answered.length * ANSWER_COST)
    expect(left()).toBeGreaterThanOrEqual(0)
  })

  test('is each user’s own', async () => {
    await set(ALICE, 0)

    expect((await run({ sub: BOB, body: { sub: ALICE } })).status).toBe(400)
    expect((await run({ sub: BOB })).status).toBe(200)
    expect(left(BOB)).toBe(5_000_000 - ANSWER_COST)
    expect(left(ALICE)).toBe(0)
    expect((await run()).status).toBe(402)
  })

  test.each([
    ['cannot be written', { broken: 'all' as const }],
    ['has no table', { env: { BUDGET_TABLE: '' } }],
    ['has no amount', { env: { TESTER_BUDGET_USD: '' } }],
    ['has an unreadable amount', { env: { TESTER_BUDGET_USD: 'five' } }],
  ])('that %s calls nothing', async (_, setup) => {
    const result = await run(setup)

    expect(result.status).toBe(503)
    expect(result.order).toEqual(['end'])
  })

  test('keeps the most if what was unused cannot be given back', async () => {
    const result = await run({ broken: 'give-back' })

    expect(result.status).toBe(200)
    expect(result.lines.at(-1)).toMatchObject({ type: 'done' })
    expect(left()).toBeLessThan(5_000_000 - ANSWER_COST)
  })

  test.each([
    ['a model that fails', { modelFailure: new Error(SECRET) }],
    ['no token counts', { events: [delta('a'), stop('end_turn')] }],
  ])('keeps the most after %s', async (_, setup) => {
    await run(setup)

    // Every byte sent as a token, and the longest reply allowed.
    expect(left()).toBeLessThan(5_000_000 - 500)
  })

  test('is given back whole for a request that the shared cap refuses', async () => {
    const result = await run({ env: { DAILY_LIMIT: '0' } })

    expect(result.status).toBe(429)
    expect(left()).toBe(5_000_000)
  })

  test('does not limit an exempt user, and still counts what they spend', async () => {
    await changeBudget(budgets.client, 'budget', ALICE, { command: 'exempt' })
    const result = await run()

    expect(result.status).toBe(200)
    expect(granted() - left()).toBe(ANSWER_COST)
  })

  test('pays for an approved search before it is sent', async () => {
    const tools = { tools: ['web-search'] }
    const first = await run({ body: tools, events: searchFor })
    const { calls, state } = first.lines.find((line) => line.type === 'tool_calls')
    const toolRun = { steps: [{ text: '', calls }], decisions: { 'call-0': 'approve' }, state }
    const spent = () => 5_000_000 - left()
    const before = spent()

    // Room for the model, not for the search as well.
    await set(ALICE, (before + 5_000) / 1_000_000)
    const refused = await run({ body: { ...tools, toolRun } })
    expect(refused.status).toBe(402)
    expect(refused.request).not.toHaveBeenCalled()

    await set(ALICE, 5)
    const result = await run({ body: { ...tools, toolRun } })
    expect(result.request).toHaveBeenCalledOnce()
    expect(spent()).toBe(before + ANSWER_COST + 7_000)
  })
})

describe('the screen', () => {
  const models = async (change: Record<string, string> = {}) => {
    const response = await handleModels(
      {
        stageVariables: {},
        requestContext: { authorizer: { claims: { sub: ALICE, client_id: 'web-client', token_use: 'access' } } },
      } as unknown as APIGatewayProxyEvent,
      {
        dynamo: {
          send: async (command: { input: { TableName: string } }) =>
            command.input.TableName === 'budget'
              ? budgets.client.send(command as never)
              : { Item: { status: { S: JSON.stringify(tested) } } },
        } as never,
        env: { ...env, ...change },
        now: () => NOW,
      },
    )
    return JSON.parse(response.body)
  }

  test('is told what is left of the caller’s own budget', async () => {
    expect((await models()).budget).toEqual({ leftUsd: 5, ofUsd: 5 })
    await set(ALICE, 10)
    await set(BOB, 1)
    expect((await models()).budget).toEqual({ leftUsd: 10, ofUsd: 10 })
  })

  test('is told of none for an exempt user, or when it cannot be read', async () => {
    expect(await models({ TESTER_BUDGET_USD: '' })).not.toHaveProperty('budget')
    await changeBudget(budgets.client, 'budget', ALICE, { command: 'exempt' })
    const answer = await models()
    expect(answer).not.toHaveProperty('budget')
    expect(answer.added).not.toHaveLength(0)
  })
})

describe('the owner', () => {
  const change = (command: 'set' | 'add', usd: number, sub = ALICE) =>
    changeBudget(budgets.client, 'budget', sub, { command, microUsd: usd * 1_000_000 })

  test('sets, tops up, removes and exempts, keeping what was spent', async () => {
    await run()
    await change('set', 10)
    expect(left()).toBe(10_000_000 - ANSWER_COST)
    await change('add', 5)
    expect([granted(), left()]).toEqual([15_000_000, 15_000_000 - ANSWER_COST])

    await changeBudget(budgets.client, 'budget', ALICE, { command: 'remove' })
    expect([granted(), left()]).toEqual([ANSWER_COST, 0])
    // Not given the default again.
    expect((await run()).status).toBe(402)

    await changeBudget(budgets.client, 'budget', ALICE, { command: 'exempt' })
    expect((await run()).status).toBe(200)
    await change('add', 1)
    expect(left()).toBe(1_000_000)
    expect(budgets.items.get(ALICE)!.exempt).toEqual({ BOOL: false })
  })

  test('cannot top up a user who has no budget yet', async () => {
    await expect(change('add', 5)).rejects.toThrow('use set')
    expect(budgets.items.size).toBe(0)
  })

  test('lists every budget', async () => {
    await run()
    await changeBudget(budgets.client, 'budget', BOB, { command: 'exempt' })
    const lines = (await listBudgets(budgets.client, 'budget')).map((one) => formatBudget(one.sub, one))

    expect(lines).toEqual([
      `user ${ALICE}: USD 5.00 left of USD 5.00, USD 0.00 spent`,
      `user ${BOB}: exempt, USD 0.00 spent`,
    ])
  })

  test('takes only a whole command', () => {
    expect(readCommand(['list'])).toEqual({ command: 'list' })
    expect(readCommand(['set', ALICE, '10'])).toEqual({ command: 'set', sub: ALICE, microUsd: 10_000_000 })
    expect(readCommand(['remove', ALICE])).toEqual({ command: 'remove', sub: ALICE })
    for (const bad of [[], ['set', ALICE], ['set', 'me@example.com', '5'], ['set', ALICE, '-1'], ['set', ALICE, '1e3'], ['remove', ALICE, '5'], ['drop', ALICE]]) {
      expect(() => readCommand(bad)).toThrow('give the table name')
    }
  })
})

test('the chat function may only update the table, and the model list only read it', () => {
  const file = (name: string) => readFileSync(new URL(`../../../infra/dev/${name}`, import.meta.url), 'utf8')

  expect(file('chat.tf')).toMatch(/Action\s*= "dynamodb:UpdateItem"\s*Resource\s*= aws_dynamodb_table\.tester_budget\[0\]\.arn/)
  expect(file('model-check.tf')).toMatch(/Action\s*= "dynamodb:GetItem"[\s\S]*tester_budget\[0\]\.arn/)
})
