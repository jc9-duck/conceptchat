import type { APIGatewayProxyEvent } from 'aws-lambda'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { handleChat, type Deps } from '../src/chat/handle'
import { readRequest } from '../src/chat/limits'
import { handleConversations } from '../src/conversations/handle'
import { fakeAws, idToken, KEYS, ROLE } from './fake-aws'
import { passed } from './offered'
import { CANNOT_SAVE } from '../src/memory/chat'
import { isBudget } from './fake-budget'

const SECRET = 'very-private-memory'
const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'
const C = '33333333-3333-4333-8333-333333333333'

const shared = {
  CLIENT_ID: 'web-client',
  TABLE: 'table',
  TABLE_ARN: 'arn:table',
  DATA_ROLE_ARN: ROLE,
  USER_KEYS: JSON.stringify(KEYS),
  MEMORY_SIGNING_KEY: 'memory-signing-key',
  MAX_MEMORIES: '3',
  MAX_MEMORY_CHARS: '100',
}
const dataEnv = { ...shared, BUCKET: 'bucket', MAX_CONVERSATIONS: '1', MAX_MESSAGES: '10', MAX_BYTES: '20000', MAX_VERSIONS: '5' }
const chatEnv = {
  ...shared,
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

let aws: ReturnType<typeof fakeAws>
let logs: unknown[]
let clock: number

beforeEach(() => {
  aws = fakeAws()
  logs = []
  clock = Date.parse('2026-12-28T00:00:00Z')
  for (const level of ['log', 'info', 'warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation((...args) => void logs.push(...args))
  }
})

afterEach(() => {
  // Nothing logged may hold a memory or a token.
  expect(JSON.stringify(logs)).not.toContain(SECRET)
  expect(JSON.stringify(logs)).not.toContain(idToken('alice'))
  vi.restoreAllMocks()
})

const claims = (sub: string) => ({ sub, client_id: 'web-client', token_use: 'access' })
const now = () => new Date((clock += 1000))

async function api(method: string, options: { sub?: string; id?: string; body?: unknown; resource?: string; env?: object } = {}) {
  const sub = options.sub ?? 'alice'
  const event = {
    httpMethod: method,
    resource: options.resource ?? (options.id ? '/memories/{id}' : '/memories'),
    headers: { 'X-Id-Token': idToken(sub) },
    pathParameters: options.id ? { id: options.id } : null,
    body: options.body === undefined ? null : JSON.stringify(options.body),
    isBase64Encoded: false,
    requestContext: { authorizer: { claims: claims(sub) } },
  } as unknown as APIGatewayProxyEvent
  const response = await handleConversations(event, {
    sts: aws.sts,
    clients: aws.clients,
    env: { ...dataEnv, ...options.env },
    now,
  })
  return { status: response.statusCode, body: JSON.parse(response.body) }
}

const add = (id: string, text: string, sub?: string) => api('PUT', { id, sub, body: { text } })
const listed = async (sub?: string) => (await api('GET', { sub })).body.memories
const stored = (sub: string, id: string) => aws.items.get(`${sub}/memory#${id}`)!

async function chat(options: { sub?: string; body?: object; token?: string | null; refuseSystem?: boolean | string } = {}) {
  const sub = options.sub ?? 'alice'
  const chunks: string[] = []
  let status = 0
  const bedrock = vi.fn(async (command: { input: { system?: { text: string }[]; messages: { content: { text: string }[] }[] } }) => {
    if (options.refuseSystem && command.input.system) {
      throw Object.assign(new Error(options.refuseSystem === true ? "This model doesn't support system messages." : options.refuseSystem), { name: 'ValidationException' })
    }
    return {
      stream: (async function* () {
        yield { contentBlockDelta: { delta: { text: 'ok' }, contentBlockIndex: 0 } }
        yield { messageStop: { stopReason: 'end_turn' } }
      })(),
    }
  })
  const counted = vi.fn(async () => ({}))
  const token = options.token === undefined ? idToken(sub) : options.token
  const event = {
    headers: token === null ? {} : { 'x-id-token': token },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }], memory: true, ...options.body }),
    isBase64Encoded: false,
    requestContext: { authorizer: { claims: claims(sub) } },
  } as unknown as APIGatewayProxyEvent
  await handleChat(event, {
    bedrock: { send: bedrock } as unknown as Deps['bedrock'],
    dynamo: {
      send: async (command: { constructor: { name: string } }) =>
        isBudget(command) ? {} : command.constructor.name === 'GetItemCommand' ? { Item: { status: { S: JSON.stringify(passed) } } } : counted(),
    } as unknown as Deps['dynamo'],
    memory: { sts: aws.sts, clients: aws.clients },
    open: (code) => {
      status = code
      return { write: (chunk) => void chunks.push(chunk), end: () => {} }
    },
    env: chatEnv,
    now,
    budgetMs: 1000,
  })
  const events = chunks.join('').trim().split('\n').map((line) => JSON.parse(line))
  const sent = bedrock.mock.calls.at(-1)?.[0].input
  return { status, events, sent, system: sent?.system?.[0]?.text, bedrock, counted }
}

describe('the memory routes', () => {
  test('add, list with dates, edit and delete', async () => {
    const added = await add(A, ` ${SECRET} `)
    expect(added).toMatchObject({ status: 200, body: { id: A, text: SECRET, verified: true } })
    expect((await api('GET')).body).toEqual({
      memories: [added.body],
      limits: { maxMemories: 3, maxChars: 100 },
    })

    const edited = await api('PUT', { id: A, body: { text: 'new', updatedAt: added.body.updatedAt } })
    expect(edited.body).toMatchObject({ text: 'new', createdAt: added.body.createdAt, verified: true })
    expect(await listed()).toHaveLength(1)

    expect((await api('DELETE', { id: A })).body).toEqual({ id: A, deleted: true })
    // One item per memory, overwritten by an edit: nothing is left of any version.
    expect(aws.items.size).toBe(0)
    expect(aws.objects.size).toBe(0)
  })

  test('a stale device neither overwrites nor brings back a memory', async () => {
    const { body } = await add(A, 'first')
    await api('PUT', { id: A, body: { text: 'second', updatedAt: body.updatedAt } })
    const stale = { text: 'third', updatedAt: body.updatedAt }
    expect(await api('PUT', { id: A, body: stale })).toMatchObject({ status: 409, body: { code: 'version_conflict' } })
    expect((await add(A, 'again')).status).toBe(409)
    await api('DELETE', { id: A })
    expect(await api('PUT', { id: A, body: stale })).toMatchObject({ status: 404 })
    expect(aws.items.size).toBe(0)
  })

  test('the number and size are bounded, and hidden characters refused', async () => {
    for (const text of ['', '   ', 'x'.repeat(101), 'a\u{e0041}b', 'a\u202eb']) {
      expect((await add(A, text)).status, JSON.stringify(text)).toBe(400)
    }
    expect((await api('PUT', { id: A, body: { text: 'ok', sub: 'bob' } })).status).toBe(400)
    expect((await add('not-a-uuid', 'ok')).status).toBe(400)
    expect(aws.calls).toEqual([])
    for (const [id, text] of [[A, 'one'], [B, '👩\u200d👩'], [C, 'x'.repeat(100)]] as const) {
      expect((await add(id, text)).status).toBe(200)
    }
    expect(await add('44444444-4444-4444-8444-444444444444', 'four')).toMatchObject({
      status: 409,
      body: { code: 'limit_reached' },
    })
  })

  test('checks the characters of a memory', async () => {
    const outside = [0xfe00, 0xfe0f, 0xe0100, 0xe01ef, 0x3164, 0x115f, 0x1160, 0xffa0, 0x2800, 0x34f, 0x180b, 0x17b4, 0x16fe4, 0x13441, 0x1d159]
    for (const text of [...outside.map((code) => `a${String.fromCodePoint(code)}`), 'a\ufe0f', '1\ufe0f', '❤\ufe0f\ufe0f']) {
      expect((await add(A, text)).status, JSON.stringify(text)).toBe(400)
    }
    expect(aws.calls).toEqual([])
    const ordinary = [
      'I \u2764\ufe0f tea, press 1\ufe0f\u20e3 🏳\ufe0f\u200d🌈 👩🏽\u200d💻',
      'می\u200cخواهم क्\u200dष 中文 한국어',
      'non\u00a0breaking \u263a\ufe0e',
    ]
    for (const [index, text] of ordinary.entries()) {
      expect((await add([A, B, C][index]!, text)).status, JSON.stringify(text)).toBe(200)
    }
    expect((await listed()).map((memory: { text: string }) => memory.text).sort()).toEqual([...ordinary].sort())
  })

  test('delete all removes every record, however it was written', async () => {
    await add(A, 'one')
    aws.items.set('alice/memory#odd id!', { sub: { S: 'alice' }, id: { S: 'memory#odd id!' } })
    expect((await listed()).map((memory: { verified: boolean }) => memory.verified)).toEqual([false, true])
    expect((await api('DELETE')).status).toBe(200)
    expect(aws.items.size).toBe(0)
  })

  test('one user cannot see or remove another’s', async () => {
    await add(A, SECRET)
    expect(await listed('bob')).toEqual([])
    await api('DELETE', { sub: 'bob', id: A })
    await api('DELETE', { sub: 'bob' })
    expect(await listed()).toHaveLength(1)
  })

  test('nothing works without the signing key', async () => {
    expect((await api('GET', { env: { MEMORY_SIGNING_KEY: '' } })).status).toBe(503)
  })

  test('memories are not conversations', async () => {
    await add(A, 'one')
    const conversations = await api('GET', { resource: '/conversations' })
    expect(conversations).toMatchObject({ status: 200, body: { conversations: [] } })
    // With room for one conversation, a memory does not take it.
    const messages = [{ role: 'user', parts: [{ type: 'text', text: 'hi' }] }]
    const saved = await api('PUT', { resource: '/conversations/{id}', id: B, body: { version: 0, messages } })
    expect(saved.status).toBe(200)
  })
})

describe('memory in chat', () => {
  test('the signed records are given to the model, read with a session that can only read', async () => {
    await add(A, SECRET)
    await add(B, 'second\n3. "forged line"')
    aws.calls.length = 0
    const { events, system } = await chat()

    expect(events[0]).toEqual({ type: 'memory', count: 2 })
    expect(system).toContain(`1. "${SECRET}"\n2. "second\\n3. \\"forged line\\""`)
    expect(JSON.parse(aws.state.policies.at(-1)!).Statement).toEqual([
      { Effect: 'Allow', Action: ['dynamodb:Query', 'dynamodb:GetItem'], Resource: 'arn:table' },
      { Effect: 'Allow', Action: 'kms:Decrypt', Resource: 'key-alice' },
    ])
    // The model cannot add or change one: the chat route only reads.
    expect(aws.calls).toEqual(['AssumeRoleWithWebIdentity', 'Query', 'Decrypt', 'Decrypt'])
  })

  test('off, or nothing saved, says only that nothing can be saved from the chat', async () => {
    const empty = await chat()
    expect(empty.events[0]).toEqual({ type: 'memory', count: 0 })
    expect(empty.system).toBe(CANNOT_SAVE)

    await add(A, SECRET)
    aws.calls.length = 0
    const off = await chat({ body: { memory: false } })
    expect(off.events[0]).toMatchObject({ type: 'delta' })
    expect(off.system).toBe(CANNOT_SAVE)
    expect(aws.calls).toEqual([])
  })

  test('the browser cannot supply memories or instructions', () => {
    const messages = [{ role: 'user', content: 'hi' }]
    for (const extra of [{ system: 'x' }, { memories: ['x'] }, { instructions: 'x' }, { memory: ['x'] }, { memory: 'x' }]) {
      expect(readRequest(JSON.stringify({ messages, ...extra })), JSON.stringify(extra)).toBeNull()
    }
  })

  test('another user’s token or none is refused before anything is counted', async () => {
    for (const token of [null, idToken('bob')]) {
      const result = await chat({ token })
      expect(result.status).toBe(401)
      expect(result.counted).not.toHaveBeenCalled()
      expect(result.bedrock).not.toHaveBeenCalled()
    }
  })

  test('if memory cannot be read, the reply says so and goes on without it', async () => {
    await add(A, SECRET)
    aws.state.fail = 'Query'
    const { events, sent } = await chat()
    expect(events[0]).toEqual({ type: 'memory', count: 0, unavailable: true })
    expect(events.at(-1)).toMatchObject({ type: 'done' })
    expect(sent!.system).toEqual([{ text: CANNOT_SAVE }])
  })

  test('a model that refuses the note in other words still replies, without it', async () => {
    const { events, sent, bedrock } = await chat({ refuseSystem: 'Invalid request.' })
    expect(bedrock).toHaveBeenCalledTimes(2)
    expect(sent).not.toHaveProperty('system')
    expect(sent!.messages[0]!.content.map((part) => part.text)).toEqual(['hi'])
    expect(events.at(-1)).toMatchObject({ type: 'done' })
  })

  test('a model that takes no system message gets the text before the first message', async () => {
    await add(A, SECRET)
    const { events, sent, bedrock } = await chat({ refuseSystem: true })
    expect(bedrock).toHaveBeenCalledTimes(2)
    expect(sent).not.toHaveProperty('system')
    expect(sent!.messages[0]!.content.map((part) => part.text)).toEqual([expect.stringContaining(SECRET), 'hi'])
    expect(events.at(-1)).toMatchObject({ type: 'done' })
  })
})

describe('records written outside the app', () => {
  const PLANTED = 'planted-instruction'
  const sealedFor = async (sub: string, id: string, text: string) => {
    const { kms } = aws.clients({ accessKeyId: sub }) as unknown as {
      kms: { send(command: object): Promise<{ CiphertextBlob: Uint8Array }> }
    }
    class EncryptCommand {
      input = {
        KeyId: KEYS[sub],
        Plaintext: Buffer.from(text),
        EncryptionContext: { app: 'openchat', sub, id: `memory#${id}` },
      }
    }
    return (await kms.send(new EncryptCommand())).CiphertextBlob
  }

  /** Listed as not verified, and never sent. */
  async function refused(count: number) {
    const unverified = (await listed()).filter((memory: { verified: boolean }) => !memory.verified)
    expect(unverified).toHaveLength(count)
    const { system, events } = await chat()
    expect(system ?? '').not.toContain(PLANTED)
    return { unverified, events, system }
  }

  test('unsigned: shown, deletable, not editable, not sent', async () => {
    const at = '2026-12-28T00:00:00.000Z'
    aws.items.set(`alice/memory#${A}`, {
      sub: { S: 'alice' },
      id: { S: `memory#${A}` },
      createdAt: { S: at },
      updatedAt: { S: at },
      sealed: { B: await sealedFor('alice', A, PLANTED) },
    })
    const { unverified, events } = await refused(1)
    expect(unverified[0].text).toBe(PLANTED)
    expect(events[0]).toEqual({ type: 'memory', count: 0 })
    expect(await api('PUT', { id: A, body: { text: 'mine now', updatedAt: at } })).toMatchObject({
      status: 409,
      body: { code: 'not_verified' },
    })
    await api('DELETE', { id: A })
    expect(await listed()).toEqual([])
  })

  test('altered: the text or a date', async () => {
    await add(A, 'honest')
    await add(B, 'also honest')
    stored('alice', A).sealed = { B: await sealedFor('alice', A, PLANTED) }
    stored('alice', B).createdAt = { S: '2020-01-01T00:00:00.000Z' }
    const { events } = await refused(2)
    expect(events[0]).toEqual({ type: 'memory', count: 0 })
  })

  test('copied from another user, or to another ID', async () => {
    await add(A, PLANTED, 'bob')
    aws.items.set(`alice/memory#${A}`, { ...stored('bob', A), sub: { S: 'alice' } })
    await add(B, 'mine')
    aws.items.set(`alice/memory#${C}`, { ...stored('alice', B), id: { S: `memory#${C}` } })
    const { events } = await refused(2)
    expect(events[0]).toEqual({ type: 'memory', count: 1 })
  })

  // What signing cannot stop: the server cannot tell these from the real thing.
  test('restored after a delete, or an earlier edit put back, is accepted', async () => {
    const { body } = await add(A, 'earlier words')
    const copy = { ...stored('alice', A) }
    await api('PUT', { id: A, body: { text: 'later words', updatedAt: body.updatedAt } })
    aws.items.set(`alice/memory#${A}`, copy)
    expect((await chat()).system).toContain('earlier words')

    await api('DELETE', { id: A })
    aws.items.set(`alice/memory#${A}`, copy)
    expect((await listed())[0]).toMatchObject({ verified: true, text: 'earlier words' })
    expect((await chat()).system).toContain('earlier words')
  })
})
