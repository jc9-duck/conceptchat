import type { APIGatewayProxyEvent } from 'aws-lambda'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { handleChat, type Deps } from '../src/chat/handle'
import { readRequest } from '../src/chat/limits'
import { handleConversations } from '../src/conversations/handle'
import { fakeAws, idToken, KEYS, ROLE } from './fake-aws'
import { passed } from './offered'
import { isBudget } from './fake-budget'

const SECRET = 'very-private-instructions'
const NAME = 'very-private-name'
const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'
const CHAT = '33333333-3333-4333-8333-333333333333'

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
const dataEnv = {
  ...shared,
  BUCKET: 'bucket',
  MAX_PROJECTS: '2',
  MAX_CONVERSATIONS: '3',
  MAX_MESSAGES: '10',
  MAX_BYTES: '20000',
  MAX_VERSIONS: '5',
}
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
  // Nothing logged may hold a project or a token.
  for (const secret of [SECRET, NAME, idToken('alice')]) expect(JSON.stringify(logs)).not.toContain(secret)
  vi.restoreAllMocks()
})

const claims = (sub: string) => ({ sub, client_id: 'web-client', token_use: 'access' })
const now = () => new Date((clock += 1000))

async function api(method: string, options: { sub?: string; id?: string; body?: unknown; resource?: string; env?: object } = {}) {
  const sub = options.sub ?? 'alice'
  const event = {
    httpMethod: method,
    resource: options.resource ?? (options.id ? '/projects/{id}' : '/projects'),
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

const fields = { name: NAME, instructions: SECRET }
const add = (id: string, body: object = fields, sub?: string) => api('PUT', { id, sub, body })
const listed = async (sub?: string) => (await api('GET', { sub })).body.projects
const stored = (sub: string, id: string) => aws.items.get(`${sub}/project#${id}`)!

async function chat(options: { sub?: string; body?: object; token?: string | null } = {}) {
  const sub = options.sub ?? 'alice'
  const chunks: string[] = []
  let status = 0
  const bedrock = vi.fn(async (command: { input: { system?: { text: string }[] } }) => ({
    command,
    stream: (async function* () {
      yield { contentBlockDelta: { delta: { text: 'ok' }, contentBlockIndex: 0 } }
      yield { messageStop: { stopReason: 'end_turn' } }
    })(),
  }))
  const token = options.token === undefined ? idToken(sub) : options.token
  const event = {
    headers: token === null ? {} : { 'x-id-token': token },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }], project: A, ...options.body }),
    isBase64Encoded: false,
    requestContext: { authorizer: { claims: claims(sub) } },
  } as unknown as APIGatewayProxyEvent
  await handleChat(event, {
    bedrock: { send: bedrock } as unknown as Deps['bedrock'],
    dynamo: {
      send: async (command: { constructor: { name: string } }) =>
        isBudget(command) || command.constructor.name !== 'GetItemCommand' ? {} : { Item: { status: { S: JSON.stringify(passed) } } },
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
  return { status, events, system: bedrock.mock.calls.at(-1)?.[0].input.system?.[0]?.text, bedrock }
}

describe('the project routes', () => {
  test('create, list, edit and delete', async () => {
    const added = await add(A)
    expect(added).toMatchObject({ status: 200, body: { id: A, ...fields, verified: true } })
    expect((await api('GET')).body).toEqual({ projects: [added.body], limits: { maxProjects: 2, maxInstructionChars: 100 } })
    // Encrypted, and nothing of it is readable in the table.
    expect(Object.keys(stored('alice', A)).sort()).toEqual(['createdAt', 'id', 'mac', 'sealed', 'state', 'sub', 'updatedAt'])
    expect(Buffer.from(stored('alice', A).sealed!.B!).toString()).not.toContain(SECRET)

    const edited = await api('PUT', { id: A, body: { name: 'new', instructions: '', updatedAt: added.body.updatedAt } })
    expect(edited.body).toMatchObject({ name: 'new', instructions: '', createdAt: added.body.createdAt })
    expect(await api('PUT', { id: A, body: { ...fields, updatedAt: added.body.updatedAt } })).toMatchObject({
      status: 409,
      body: { code: 'version_conflict' },
    })
    expect((await api('DELETE', { id: A })).body).toEqual({ id: A, deleted: true })
    expect(await listed()).toEqual([])
    expect((await api('PUT', { id: A, body: { ...fields, updatedAt: edited.body.updatedAt } })).status).toBe(404)
  })

  test('holds to the limits and refuses anything unexpected', async () => {
    for (const body of [
      {},
      { name: ' ', instructions: '' },
      { name: 'n'.repeat(61), instructions: '' },
      { name: 'a\nb', instructions: '' },
      { name: 'n', instructions: 'i'.repeat(101) },
      { name: 'n', instructions: 'hidden\u202e' },
      { ...fields, sub: 'bob' },
    ]) {
      expect((await add(A, body)).status).toBe(400)
    }
    expect((await add('not-an-id')).status).toBe(400)
    expect(aws.calls).toEqual([])
    await add(A)
    await add(B)
    expect(await add(CHAT)).toMatchObject({ status: 409, body: { code: 'limit_reached' } })
  })

  test('one user neither sees, changes nor deletes another’s', async () => {
    await add(A)
    expect(await listed('bob')).toEqual([])
    await api('DELETE', { sub: 'bob', id: A })
    expect(await listed()).toHaveLength(1)
    // Copied into another user's partition it does not verify, and is not read.
    aws.items.set(`bob/project#${A}`, { ...stored('alice', A), sub: { S: 'bob' } })
    expect(await listed('bob')).toEqual([expect.objectContaining({ verified: false, name: null, instructions: null })])
    const reply = await chat({ sub: 'bob' })
    expect(reply.events[0]).toEqual({ type: 'project', applied: false })
    expect(reply.system).not.toContain(SECRET)
  })

  test('an account without a key has no projects', async () => {
    expect(await api('GET', { sub: 'mallory' })).toEqual({ status: 403, body: { code: 'saving_unavailable' } })
  })

  test('a memory record cannot pass as a project', async () => {
    await api('PUT', { id: A, resource: '/memories/{id}', body: { text: SECRET } })
    const memory = aws.items.get(`alice/memory#${A}`)!
    aws.items.set(`alice/project#${A}`, { ...memory, id: { S: `project#${A}` } })
    expect(await listed()).toEqual([expect.objectContaining({ verified: false })])
  })
})

describe('a chat in a project', () => {
  const save = (body: object) => api('PUT', { id: CHAT, resource: '/conversations/{id}', body })
  const messages = [{ role: 'user', parts: [{ type: 'text', text: 'hi' }] }]
  const chats = async () => (await api('GET', { resource: '/conversations' })).body.conversations

  test('keeps the project from its first save, and survives its deletion', async () => {
    await add(A)
    expect((await save({ version: 0, messages, projectId: A })).body.projectId).toBe(A)
    // A later save does not move it, and one that says nothing keeps it.
    await save({ version: 1, messages, projectId: B })
    await save({ version: 2, messages })
    expect(await chats()).toEqual([expect.objectContaining({ id: CHAT, projectId: A })])
    expect((await api('GET', { id: CHAT, resource: '/conversations/{id}' })).body.projectId).toBe(A)

    await api('DELETE', { id: A })
    expect(await chats()).toHaveLength(1)
  })

  test('a project is not a conversation', async () => {
    await add(A)
    await add(B)
    expect(await chats()).toEqual([])
    // What code from before projects does with the item: skips it as deleted.
    expect(stored('alice', A).state).toEqual({ S: 'deleted' })
  })

  test('refuses a project ID that is not one', async () => {
    expect((await save({ version: 0, messages, projectId: 'x' })).status).toBe(400)
  })
})

describe('moving a saved chat (#297)', () => {
  const conversation = '/conversations/{id}'
  const messages = [{ role: 'user', parts: [{ type: 'text', text: 'hi' }] }]
  const save = (body: object) => api('PUT', { id: CHAT, resource: conversation, body })
  const move = (projectId: string | null, sub?: string) => api('PUT', { sub, id: CHAT, resource: conversation, body: { projectId } })
  const read = () => api('GET', { id: CHAT, resource: conversation })

  test('into a project, to another, and out, without touching what is saved', async () => {
    await add(A)
    await add(B)
    await save({ version: 0, messages })
    const before = (await read()).body
    expect(before.moved).toBeUndefined()

    const calls = aws.calls.length
    expect(await move(A)).toEqual({ status: 200, body: { id: CHAT, projectId: A } })
    // No object or key is used.
    expect(aws.calls.slice(calls)).toEqual(['AssumeRoleWithWebIdentity', 'GetItem', 'UpdateItem'])
    expect((await read()).body).toEqual({ ...before, projectId: A, moved: true })
    expect((await move(B)).body).toEqual({ id: CHAT, projectId: B })
    expect((await move(null)).body).toEqual({ id: CHAT })
    expect((await read()).body).toEqual({ ...before, moved: true })

    // The next save builds on the same version and leaves it where it was put.
    await move(A)
    expect((await save({ version: 1, messages, projectId: B })).status).toBe(200)
    expect((await read()).body).toMatchObject({ version: 2, projectId: A, moved: true })
  })

  test('only one’s own chat, into one’s own project', async () => {
    await add(A)
    await add(B, fields, 'bob')
    await save({ version: 0, messages })
    expect(await move(B)).toEqual({ status: 404, body: { code: 'project_not_found' } })
    expect(await move(B, 'bob')).toEqual({ status: 404, body: { code: 'not_found' } })
    expect(aws.items.get(`alice/${CHAT}`)!.project).toBeUndefined()
    expect(aws.items.has(`bob/${CHAT}`)).toBe(false)
  })

  test('neither creates a chat nor brings back a deleted one', async () => {
    await add(A)
    expect((await move(A)).status).toBe(404)
    expect(aws.items.has(`alice/${CHAT}`)).toBe(false)
    await save({ version: 0, messages })
    await api('DELETE', { id: CHAT, resource: conversation })
    expect((await move(null)).status).toBe(404)
    expect(aws.items.get(`alice/${CHAT}`)!.state).toEqual({ S: 'deleted' })
  })

  test('says when a delete has not finished', async () => {
    await save({ version: 0, messages })
    aws.state.fail = 'ListObjectVersions'
    await api('DELETE', { id: CHAT, resource: conversation })
    aws.state.fail = undefined
    expect(await move(null)).toEqual({ status: 409, body: { code: 'delete_incomplete' } })
  })

  test('takes the project and nothing else', async () => {
    for (const body of [{ projectId: 'x' }, { projectId: A, messages }, { projectId: A, version: 1 }, {}]) {
      expect((await api('PUT', { id: CHAT, resource: conversation, body })).status).toBe(400)
    }
    expect(aws.calls).toEqual([])
  })
})

describe('moving an edited chat (#60)', () => {
  test('keeps its versions and writes no content', async () => {
    const conversation = '/conversations/{id}'
    const said = (role: string, text: string) => ({ role, parts: [{ type: 'text', text }] })
    const edited = [{ ...said('user', 'new'), earlier: [[said('user', 'old'), said('assistant', 'reply')]] }]
    await add(A)
    expect((await api('PUT', { id: CHAT, resource: conversation, body: { version: 0, messages: edited } })).status).toBe(200)
    const objects = structuredClone([...aws.objects])

    for (const projectId of [A, null]) {
      expect((await api('PUT', { id: CHAT, resource: conversation, body: { projectId } })).status).toBe(200)
    }
    expect([...aws.objects]).toEqual(objects)
    expect((await api('GET', { id: CHAT, resource: conversation })).body.messages).toEqual(edited)
  })
})

describe('project instructions in chat', () => {
  test('are read by the server, with a session that can only read', async () => {
    await add(A)
    const reply = await chat()
    expect(reply.events[0]).toEqual({ type: 'project', applied: true })
    expect(reply.system).toContain(`For the project this chat is in: "${SECRET}"`)
    expect(reply.system).not.toContain(NAME)
    expect(JSON.parse(aws.state.policies.at(-1)!).Statement).toEqual([
      { Effect: 'Allow', Action: ['dynamodb:Query', 'dynamodb:GetItem'], Resource: 'arn:table' },
      { Effect: 'Allow', Action: 'kms:Decrypt', Resource: 'key-alice' },
    ])
  })

  test('go with memory in one session', async () => {
    await add(A)
    const before = aws.calls.length
    await chat({ body: { memory: true } })
    expect(aws.calls.slice(before).filter((call) => call === 'AssumeRoleWithWebIdentity')).toHaveLength(1)
  })

  test('the chat goes on without them, and says so', async () => {
    const reply = await chat()
    expect(reply.events[0]).toEqual({ type: 'project', applied: false })
    expect(reply.events.at(-1)).toMatchObject({ type: 'done' })
  })

  test('are not used when the limit was lowered below them', async () => {
    await api('PUT', { id: A, body: { ...fields, instructions: 'x'.repeat(100) } })
    chatEnv.INSTRUCTION_MAX_CHARS = '50'
    expect((await chat()).events[0]).toEqual({ type: 'project', applied: false })
    chatEnv.INSTRUCTION_MAX_CHARS = '100'
  })

  test('need the caller’s own token', async () => {
    await add(A)
    for (const token of [null, idToken('bob')]) {
      const reply = await chat({ token })
      expect(reply.status).toBe(401)
      expect(reply.bedrock).not.toHaveBeenCalled()
    }
  })

  test('cannot be supplied by the browser', () => {
    const turns = { messages: [{ role: 'user', content: 'hi' }] }
    for (const extra of [{ instructions: 'x' }, { system: 'x' }, { project: 'x' }, { project: { instructions: 'x' } }]) {
      expect(readRequest(JSON.stringify({ ...turns, ...extra }))).toBeNull()
    }
    expect(readRequest(JSON.stringify({ ...turns, project: A }))).toMatchObject({ project: A })
  })
})

describe('with custom instructions too (#285)', () => {
  test('the user’s own are told first, then the project’s, from one session', async () => {
    await add(A)
    await api('PUT', { resource: '/instructions', body: { text: 'my own words', enabled: true } })
    const before = aws.calls.length
    const reply = await chat({ body: { instructions: true } })
    expect(reply.events.slice(0, 2)).toEqual([
      { type: 'project', applied: true },
      { type: 'instructions', applied: true },
    ])
    const system = reply.system!
    expect(system.indexOf('my own words')).toBeGreaterThan(-1)
    expect(system.indexOf('my own words')).toBeLessThan(system.indexOf(SECRET))
    expect(aws.calls.slice(before).filter((call) => call === 'AssumeRoleWithWebIdentity')).toHaveLength(1)
  })
})
