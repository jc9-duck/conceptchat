/** Custom instructions (#285): the route, tenant isolation, and their place in a chat. */
import type { APIGatewayProxyEvent } from 'aws-lambda'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { handleChat, type Deps } from '../src/chat/handle'
import { readRequest } from '../src/chat/limits'
import { handleConversations } from '../src/conversations/handle'
import { fakeAws, idToken, KEYS, ROLE } from './fake-aws'
import { isBudget } from './fake-budget'
import { passed } from './offered'

const SECRET = 'very-private-instruction'

const shared = {
  CLIENT_ID: 'web-client',
  TABLE: 'table',
  TABLE_ARN: 'arn:table',
  DATA_ROLE_ARN: ROLE,
  USER_KEYS: JSON.stringify(KEYS),
  MEMORY_SIGNING_KEY: 'memory-signing-key',
  MAX_MEMORIES: '3',
  MAX_MEMORY_CHARS: '100',
  INSTRUCTION_MAX_CHARS: '100',
}
const dataEnv: Record<string, string> = { ...shared, BUCKET: 'bucket', MAX_CONVERSATIONS: '1', MAX_MESSAGES: '10', MAX_BYTES: '20000', MAX_VERSIONS: '5' }
const chatEnv = {
  ...shared,
  CHAT_ENABLED: 'true',
  MAX_OUTPUT_TOKENS: '1024',
  DAILY_LIMIT: '100',
  MONTHLY_LIMIT: '2000',
  USAGE_TABLE: 'usage',
  BUDGET_TABLE: 'budget',
  TESTER_BUDGET_USD: '5',
  AUDIT_MODE: 'strict',
  STATUS_TABLE: 'status',
}

let aws: ReturnType<typeof fakeAws>
let logs: unknown[]
let clock: number

beforeEach(() => {
  aws = fakeAws()
  logs = []
  clock = Date.parse('2026-12-31T00:00:00Z')
  for (const level of ['log', 'info', 'warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation((...args) => void logs.push(...args))
  }
})

afterEach(() => {
  // Nothing logged may hold an instruction or a token.
  expect(JSON.stringify(logs)).not.toContain(SECRET)
  expect(JSON.stringify(logs)).not.toContain(idToken('alice'))
  vi.restoreAllMocks()
})

const claims = (sub: string) => ({ sub, client_id: 'web-client', token_use: 'access' })
const now = () => new Date((clock += 1000))

async function api(method: string, options: { sub?: string; token?: string; body?: unknown; resource?: string; id?: string } = {}) {
  const sub = options.sub ?? 'alice'
  const event = {
    httpMethod: method,
    resource: options.resource ?? '/instructions',
    headers: { 'X-Id-Token': options.token ?? idToken(sub) },
    pathParameters: options.id ? { id: options.id } : null,
    body: options.body === undefined ? null : JSON.stringify(options.body),
    isBase64Encoded: false,
    requestContext: { authorizer: { claims: claims(sub) } },
  } as unknown as APIGatewayProxyEvent
  const response = await handleConversations(event, { sts: aws.sts, clients: aws.clients, env: dataEnv, now })
  return { status: response.statusCode, body: JSON.parse(response.body) }
}

const save = (text = SECRET, options: { sub?: string; enabled?: boolean; updatedAt?: string } = {}) =>
  api('PUT', { sub: options.sub, body: { text, enabled: options.enabled ?? true, updatedAt: options.updatedAt } })
const stored = (sub = 'alice') => aws.items.get(`${sub}/instructions`)

async function chat(options: { sub?: string; body?: object; token?: string | null } = {}) {
  const sub = options.sub ?? 'alice'
  const chunks: string[] = []
  let status = 0
  let system: string | undefined
  const sent = vi.fn(async (command: { input: { system?: { text: string }[] } }) => {
    system = command.input.system?.[0]?.text
    return {
      stream: (async function* () {
        yield { contentBlockDelta: { delta: { text: 'ok' } } }
        yield { messageStop: { stopReason: 'end_turn' } }
      })(),
    }
  })
  const deps: Deps = {
    bedrock: { send: sent },
    dynamo: {
      send: async (command: { constructor: { name: string } }) =>
        isBudget(command) || command.constructor.name !== 'GetItemCommand' ? {} : { Item: { status: { S: JSON.stringify(passed) } } },
    } as never,
    open: (code) => {
      status = code
      return { write: (chunk) => void chunks.push(chunk), end: () => {} }
    },
    env: chatEnv,
    now,
    budgetMs: 1000,
    memory: { sts: aws.sts, clients: aws.clients },
  }
  const token = options.token === undefined ? idToken(sub) : options.token
  await handleChat(
    {
      body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }], instructions: true, ...options.body }),
      headers: token === null ? {} : { 'x-id-token': token },
      requestContext: { authorizer: { claims: claims(sub) } },
    } as unknown as APIGatewayProxyEvent,
    deps,
  )
  const events = chunks
    .join('')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
  return { status, events, system, sent }
}

describe('the instructions route', () => {
  test('saves one set, encrypted, then changes and deletes it', async () => {
    expect((await api('GET')).body).toEqual({ instructions: null, limits: { maxChars: 100 } })
    const first = await save()
    expect(first.body).toMatchObject({ text: SECRET, enabled: true, verified: true })
    expect(Buffer.from(stored()!.sealed.B!).toString()).not.toContain(SECRET)
    const off = await save('plainer', { enabled: false, updatedAt: first.body.updatedAt })
    expect((await api('GET')).body.instructions).toEqual(off.body)
    expect([...aws.items.keys()]).toEqual(['alice/instructions'])
    await api('DELETE')
    expect(aws.items.size).toBe(0)
    expect((await api('DELETE')).status).toBe(200)
  })

  test('a stale device neither overwrites nor brings them back', async () => {
    const first = await save()
    await save('newer', { updatedAt: first.body.updatedAt })
    expect((await save('stale', { updatedAt: first.body.updatedAt })).status).toBe(409)
    expect((await save('blind')).status).toBe(409)
    await api('DELETE')
    expect((await save('stale', { updatedAt: first.body.updatedAt })).status).toBe(409)
  })

  test('refuses anything unexpected before asking AWS', async () => {
    for (const body of [
      { text: '', enabled: true },
      { text: 'x'.repeat(101), enabled: true },
      { text: 'a\u202eb', enabled: true },
      { text: 'ok' },
      { text: 'ok', enabled: 'yes' },
      { text: 'ok', enabled: true, sub: 'bob' },
      { text: '', about: '', style: '', enabled: true },
      { text: '', style: 'concise', enabled: true },
      { text: 'x'.repeat(60), about: 'y'.repeat(41), style: '', enabled: true },
      { text: 'ok', about: 'a\u202eb', enabled: true },
      { text: 'ok', style: 'constructor', enabled: true },
      { text: 'ok', style: 'shouting', enabled: true },
    ]) {
      expect((await api('PUT', { body })).status).toBe(400)
    }
    expect(aws.calls).toEqual([])
  })

  test('an account that cannot save is told so', async () => {
    expect((await api('GET', { sub: 'mallory' })).body).toEqual({ code: 'saving_unavailable' })
  })

  test('one user cannot reach another’s', async () => {
    await save()
    expect((await api('GET', { sub: 'bob' })).body.instructions).toBeNull()
    expect((await api('GET', { sub: 'bob', token: idToken('alice') })).status).toBe(401)
    await api('DELETE', { sub: 'bob' })
    expect(stored()).toBeDefined()
    // Copied into bob's records, they neither verify nor decrypt.
    aws.items.set('bob/instructions', { ...stored()!, sub: { S: 'bob' } })
    expect((await api('GET', { sub: 'bob' })).body.instructions).toMatchObject({ verified: false, text: null })
  })

  test('are not a conversation, to this version or an earlier one', async () => {
    await save()
    const list = await api('GET', { resource: '/conversations' })
    expect(list.body.conversations).toEqual([])
    // An earlier version skips any item in this state.
    expect(stored()!.state.S).toBe('deleted')
  })
})

describe('About you and reply styles', () => {
  const put = (body: object) => api('PUT', { body: { enabled: true, ...body } })

  test('are saved encrypted, and told with the user’s own words last', async () => {
    const saved = await put({ about: `${SECRET} name`, style: 'concise', text: 'Use British spelling' })
    expect(saved.body).toMatchObject({ about: `${SECRET} name`, style: 'concise' })
    expect(Buffer.from(stored()!.sealed.B!).toString()).not.toContain(SECRET)
    expect((await api('GET')).body.instructions).toEqual(saved.body)
    const { events, system } = await chat()
    expect(events[0]).toEqual({ type: 'instructions', applied: true })
    const order = [`"${SECRET} name"`, 'Keep replies short', '"Use British spelling"'].map((part) => system!.indexOf(part))
    expect(order[0]).toBeGreaterThan(-1)
    expect(order).toEqual([...order].sort((a, b) => a - b))
  })

  test('any one of them is enough', async () => {
    await put({ about: '', style: 'plain', text: '' })
    const { events, system } = await chat()
    expect(events[0]).toEqual({ type: 'instructions', applied: true })
    expect(system).toContain('plain, everyday words')
    expect(system).not.toContain('For every conversation: ""')
  })

  test('a tab loaded before them does not remove them', async () => {
    const first = await put({ about: 'Sam', style: 'detailed', text: 'one' })
    const old = await save('two', { updatedAt: first.body.updatedAt, enabled: false })
    expect(old.body).toMatchObject({ text: 'two', about: 'Sam', style: 'detailed', enabled: false })
    // Both boxes still fit the one limit.
    expect((await save('x'.repeat(98), { updatedAt: old.body.updatedAt })).status).toBe(400)
    expect((await api('GET')).body.instructions).toEqual(old.body)
    // Nothing altered is read to be kept, and so none of it is signed again.
    stored()!.mac = { S: 'altered' }
    const repaired = await save('three', { updatedAt: old.body.updatedAt })
    expect(repaired.body).toMatchObject({ about: '', style: '', verified: true })
  })

  test('what cannot be read is not saved over', async () => {
    const first = await put({ about: 'Sam', style: '', text: 'one' })
    aws.state.fail = 'Decrypt'
    expect((await save('two', { updatedAt: first.body.updatedAt })).status).toBe(503)
  })

  test('a lowered limit covers both boxes', async () => {
    await put({ about: 'a'.repeat(60), style: '', text: 'b'.repeat(40) })
    chatEnv.INSTRUCTION_MAX_CHARS = '99'
    try {
      expect((await chat()).events[0]).toEqual({ type: 'instructions', applied: false })
    } finally {
      chatEnv.INSTRUCTION_MAX_CHARS = '100'
    }
  })
})

describe('instructions in chat', () => {
  test('are read with a read-only session and told to the model, quoted', async () => {
    await save(`${SECRET}\nsecond line`)
    const { events, system } = await chat()
    expect(events[0]).toEqual({ type: 'instructions', applied: true })
    expect(system).toContain(`For every conversation: "${SECRET}\\nsecond line"`)
    expect(JSON.parse(aws.state.policies.at(-1)!).Statement[0].Action).toEqual(['dynamodb:Query', 'dynamodb:GetItem'])
  })

  test('with memory, they come first and one session reads both', async () => {
    await save()
    const before = aws.state.policies.length
    const { events, system } = await chat({ body: { memory: true } })
    expect(events.slice(0, 2).map((event) => event.type)).toEqual(['memory', 'instructions'])
    expect(aws.state.policies).toHaveLength(before + 1)
    expect(system!.indexOf(SECRET)).toBeLessThan(system!.indexOf('You cannot save'))
  })

  test('switched off, not asked for, or altered, they are not sent', async () => {
    const first = await save(SECRET, { enabled: false })
    expect((await chat()).events[0]).toEqual({ type: 'instructions', applied: false })
    await save(SECRET, { updatedAt: first.body.updatedAt })
    const unasked = await chat({ body: { instructions: false }, token: null })
    expect(unasked.system).not.toContain(SECRET)
    stored()!.updatedAt = { S: 'rolled back' }
    const altered = await chat()
    expect(altered.system).not.toContain(SECRET)
    expect(altered.events[0]).toEqual({ type: 'instructions', applied: false })
  })

  test('if they cannot be read, the reply says so and goes on', async () => {
    await save()
    aws.state.fail = 'Decrypt'
    const { events, status } = await chat()
    expect(status).toBe(200)
    expect(events[0]).toEqual({ type: 'instructions', applied: false, unavailable: true })
    expect(events.at(-1).type).toBe('done')
  })

  test('the caller’s own token is needed, and the browser cannot send the text', async () => {
    await save()
    for (const token of [null, idToken('bob')]) {
      const { status, sent } = await chat({ token })
      expect(status).toBe(401)
      expect(sent).not.toHaveBeenCalled()
    }
    const messages = [{ role: 'user', content: 'hi' }]
    for (const extra of [{ instructions: 'x' }, { instructions: { text: 'x' } }, { system: 'x' }]) {
      expect(readRequest(JSON.stringify({ messages, ...extra }))).toBeNull()
    }
  })
})
