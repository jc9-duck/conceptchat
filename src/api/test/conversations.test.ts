import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { ExpiredTokenException, InvalidIdentityTokenException } from '@aws-sdk/client-sts'
import type { APIGatewayProxyEvent } from 'aws-lambda'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { handleConversations } from '../src/conversations/handle'
import { EFFORTS, MAX_ASSISTANT_CHARS, MAX_TOKENS, MAX_USER_CHARS } from '../src/conversations/format'
import { titleOf } from '../src/conversations/limits'
import catalog from '../../../config/models.json'
import { fakeAws, idToken, KEYS, ROLE } from './fake-aws'

const SECRET = 'very-private-content'
const ID = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'
const env = {
  CLIENT_ID: 'web-client',
  BUCKET: 'bucket',
  TABLE: 'table',
  DATA_ROLE_ARN: ROLE,
  USER_KEYS: JSON.stringify(KEYS),
  MAX_CONVERSATIONS: '3',
  MAX_MESSAGES: '10',
  MAX_BYTES: '20000',
  MAX_VERSIONS: '5',
}

const text = (value: string) => [{ type: 'text', text: value }]
const MODEL = 'qwen.qwen3-next-80b-a3b'
const messages = [
  { role: 'user', parts: text(SECRET) },
  { role: 'assistant', parts: text('reply') },
]

let aws: ReturnType<typeof fakeAws>
let logs: unknown[]
let clock: number

beforeEach(() => {
  aws = fakeAws()
  logs = []
  clock = Date.parse('2026-12-26T00:00:00Z')
  for (const level of ['log', 'info', 'warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation((...args) => void logs.push(...args))
  }
})

afterEach(() => {
  // Nothing logged may hold content or a token.
  expect(JSON.stringify(logs)).not.toContain(SECRET)
  expect(JSON.stringify(logs)).not.toContain(idToken('alice'))
  vi.restoreAllMocks()
})

interface Options {
  sub?: string
  id?: string | null
  body?: unknown
  token?: string | null
  claims?: object
  env?: Record<string, string>
}

async function call(method: string, options: Options = {}) {
  const sub = options.sub ?? 'alice'
  const token = options.token === undefined ? idToken(sub) : options.token
  const event = {
    httpMethod: method,
    headers: token === null ? {} : { 'X-Id-Token': token },
    pathParameters: options.id === null ? null : { id: options.id ?? ID },
    body: options.body === undefined ? null : typeof options.body === 'string' ? options.body : JSON.stringify(options.body),
    isBase64Encoded: false,
    stageVariables: { allowedOrigin: 'https://chat.example.com' },
    requestContext: { authorizer: { claims: options.claims ?? { sub, client_id: 'web-client', token_use: 'access' } } },
  } as unknown as APIGatewayProxyEvent

  const response = await handleConversations(event, {
    sts: aws.sts,
    clients: aws.clients,
    env: { ...env, ...options.env },
    now: () => new Date((clock += 1000)),
  })
  return { status: response.statusCode, body: JSON.parse(response.body) }
}

/** Entries still holding something of a conversation. A deleted one is its ID and a marker. */
const entries = () => [...aws.items.values()].filter((item) => item.state.S !== 'deleted')
const put = (version: number, options: Options = {}) => call('PUT', { body: { version, messages }, ...options })
const listOf = async (sub = 'alice') => (await call('GET', { sub, id: null })).body.conversations

describe('each operation', () => {
  test('saves, lists, reads, replaces and deletes', async () => {
    expect(await put(0)).toMatchObject({ status: 200, body: { id: ID, version: 1, state: 'saved', title: SECRET } })
    expect(await listOf()).toEqual([expect.objectContaining({ id: ID, title: SECRET, version: 1 })])

    const longer = [...messages, { role: 'user', parts: text('again') }]
    expect((await call('PUT', { body: { version: 1, messages: longer } })).body.version).toBe(2)
    expect((await call('GET')).body.messages).toEqual(longer)
    expect(aws.objects.get(`users/alice/${ID}.json`)).toHaveLength(2)

    expect(await call('DELETE')).toEqual({ status: 200, body: { id: ID, deleted: true } })
    expect(aws.objects.size).toBe(0)
    expect(entries()).toEqual([])
    expect((await call('GET')).status).toBe(404)
  })

  test('writes with the caller’s own key and keeps the title encrypted', async () => {
    await put(0)
    await put(0, { sub: 'bob' })
    expect(aws.objects.get(`users/alice/${ID}.json`)![0].keyId).toBe(KEYS.alice)
    expect(aws.objects.get(`users/bob/${ID}.json`)![0].keyId).toBe(KEYS.bob)
    const item = aws.items.get(`alice/${ID}`)!
    expect(Object.keys(item).sort()).toEqual(['createdAt', 'id', 'sealed', 'state', 'sub', 'updatedAt', 'version'])
  })

  test('lists newest first', async () => {
    await put(0)
    await put(0, { id: OTHER })
    expect((await listOf()).map((c: { id: string }) => c.id)).toEqual([OTHER, ID])
  })

  test('reads a missing, an empty and a populated conversation', async () => {
    expect((await call('GET')).status).toBe(404)
    aws.state.fail = 'PutObject'
    await put(0)
    aws.state.fail = undefined
    expect((await call('GET')).body).toMatchObject({ state: 'incomplete', messages: [] })
    await put(0)
    expect((await call('GET')).body.messages).toEqual(messages)
  })

  test('deleting something that is not there succeeds', async () => {
    expect((await call('DELETE')).status).toBe(200)
  })
})

describe('two devices', () => {
  test('refuses a stale save and changes nothing', async () => {
    await put(0)
    await put(1)
    expect(await put(1)).toEqual({ status: 409, body: { code: 'version_conflict' } })
    expect(await put(0)).toEqual({ status: 409, body: { code: 'version_conflict' } })
    expect((await call('GET')).body.version).toBe(2)
  })

  test('does not bring back a deleted conversation', async () => {
    await put(0)
    await call('DELETE')
    expect((await put(1)).status).toBe(404)
    expect(aws.objects.size).toBe(0)
  })

  // #214. The first save was stored, but its reply was lost, so the device still holds version 0.
  test('does not bring back a deleted conversation when its first save is retried', async () => {
    await put(0)
    await call('DELETE')
    expect(await put(0)).toEqual({ status: 404, body: { code: 'not_found' } })
    expect(aws.objects.size).toBe(0)
    expect(await listOf()).toEqual([])
  })

  test('a delete that arrives before anything was saved still wins', async () => {
    await call('DELETE')
    expect((await put(0)).status).toBe(404)
    expect(aws.objects.size).toBe(0)
  })

  /** Runs `then` once, just before the first call of this kind. */
  function just(before: string, then: () => Promise<void>) {
    aws.state.before = async (op) => {
      if (op !== before) return
      aws.state.before = undefined
      await then()
    }
  }

  // #180. A stopped function leaves the same state as a cleanup that fails.
  const orphan = async () => {
    just('PutObject', async () => {
      await call('DELETE')
      aws.state.fail = 'DeleteObject'
    })
    expect((await put(0)).status).toBe(404)
    aws.state.fail = undefined
    expect(aws.objects.has(`users/alice/${ID}.json`)).toBe(true)
    logs.length = 0
  }

  test('listing removes a version that a racing save left after a delete', async () => {
    await put(0, { id: OTHER })
    await orphan()
    expect(await listOf()).toEqual([expect.objectContaining({ id: OTHER })])
    expect([...aws.objects.keys()]).toEqual([`users/alice/${OTHER}.json`])
  })

  test.each(['ListObjectVersions', 'DeleteObjects'])('a failed %s does not fail the list', async (op) => {
    await orphan()
    aws.state.fail = op
    expect(await listOf()).toEqual([])
    expect(logs).toEqual(['conversations: orphan_version'])
    expect(aws.objects.size).toBe(1)
  })

  test('listing asks nothing of S3 when nothing was deleted', async () => {
    await put(0)
    aws.calls.length = 0
    await listOf()
    expect(aws.calls).not.toContain('ListObjectVersions')
  })

  test.each(['PutItem', 'PutObject', 'UpdateItem'])('a delete during a first save, before its %s, wins', async (step) => {
    just(step, async () => expect((await call('DELETE')).status).toBe(200))
    expect((await put(0)).status).toBeGreaterThanOrEqual(400)
    expect(aws.objects.size).toBe(0)
    expect(entries()).toEqual([])
    expect((await put(0)).status).toBe(404)
  })

  test('refuses a first save that arrives while a delete is running', async () => {
    just('ListObjectVersions', async () => expect(await put(0)).toEqual({ status: 409, body: { code: 'delete_incomplete' } }))
    expect((await call('DELETE')).status).toBe(200)
    expect(aws.objects.size).toBe(0)
    expect(entries()).toEqual([])
  })

  test('keeps only the ID and a marker, which is not listed or counted and can be deleted again', async () => {
    await put(0)
    await call('DELETE')
    const marker = {
      sub: { S: 'alice' },
      id: { S: ID },
      state: { S: 'deleted' },
      // For a rollback: the previous code reads these from every entry.
      version: { N: '0' },
      createdAt: { S: '1970-01-01T00:00:00.000Z' },
      updatedAt: { S: '1970-01-01T00:00:00.000Z' },
    }
    expect([...aws.items.values()]).toEqual([marker])
    expect((await call('DELETE')).status).toBe(200)
    expect([...aws.items.values()]).toEqual([marker])
    expect(await listOf()).toEqual([])
    for (const last of ['2', '3', '4']) expect((await put(0, { id: ID.slice(0, -1) + last })).status).toBe(200)
  })

  test('keeps the version when a retried update is refused after it landed', async () => {
    aws.state.retryUpdate = true
    expect((await put(0)).status).toBe(200)
    expect((await call('GET')).body.messages).toEqual(messages)
  })

  test('removes its own version when another save wins', async () => {
    await put(0)
    aws.state.beforeUpdate = () => {
      aws.items.get(`alice/${ID}`)!.version = { N: '9' }
    }
    expect((await put(1)).status).toBe(409)
    expect(aws.objects.get(`users/alice/${ID}.json`)).toHaveLength(1)
  })
})

describe('partial failures', () => {
  test.each(['PutObject', 'Encrypt', 'UpdateItem'])('a save failing at %s keeps the old version readable', async (step) => {
    await put(0)
    aws.state.fail = step
    expect((await put(1)).status).toBe(500)
    aws.state.fail = undefined
    expect((await call('GET')).body).toMatchObject({ version: 1, messages })
    await call('DELETE')
    expect(aws.objects.size).toBe(0)
  })

  test.each(['PutObject', 'Encrypt', 'UpdateItem'])('a first save failing at %s stays listed and deletable', async (step) => {
    aws.state.fail = step
    await put(0)
    aws.state.fail = undefined
    expect(await listOf()).toEqual([expect.objectContaining({ id: ID, state: 'incomplete' })])
    await call('DELETE')
    expect(aws.objects.size + entries().length).toBe(0)
  })

  test.each(['UpdateItem', 'ListObjectVersions', 'DeleteObjects', 'PutItem'])(
    'a delete failing at %s reports it, and a retry finishes',
    async (step) => {
      await put(0)
      aws.state.fail = step
      expect(await call('DELETE')).toEqual({ status: 502, body: { code: 'delete_incomplete' } })
      expect(entries()).toHaveLength(1)
      aws.state.fail = undefined
      expect((await call('DELETE')).status).toBe(200)
      expect(aws.objects.size + entries().length).toBe(0)
    },
  )

  test('refuses a document that was swapped', async () => {
    await put(0)
    aws.objects.get(`users/alice/${ID}.json`)![0].body = '{"messages":[]}'
    expect(await call('GET')).toEqual({ status: 500, body: { code: 'integrity_failed' } })
  })
})

// F-25. The live smoke script checks the same against real IAM and KMS.
describe('tenant isolation', () => {
  beforeEach(async () => {
    await put(0)
  })

  test('bob cannot list, read, change or delete alice’s by changing IDs', async () => {
    expect(await listOf('bob')).toEqual([])
    expect((await call('GET', { sub: 'bob' })).status).toBe(404)
    expect((await put(1, { sub: 'bob' })).status).toBe(404)
    expect((await call('DELETE', { sub: 'bob' })).status).toBe(200)
    expect((await call('GET')).body.messages).toEqual(messages)
  })

  test.each([{ title: 'bob was here' }, { generatedTitle: 'bob was here' }])('bob cannot rename alice’s with %o', async (body) => {
    const before = (await listOf())[0]
    expect(await call('PUT', { sub: 'bob', body })).toEqual({ status: 404, body: { code: 'not_found' } })
    expect((await listOf())[0]).toEqual(before)
    expect(await listOf('bob')).toEqual([])
  })

  test.each(['sub', 'userId', 'keyId', 'kmsKeyId', 'title'])('rejects %s in a request', async (field) => {
    expect((await call('PUT', { sub: 'bob', body: { version: 0, messages, [field]: 'alice' } })).status).toBe(400)
  })

  test.each([
    ['another user’s ID token', { sub: 'bob', token: idToken('alice') }],
    ['no ID token', { token: null }],
    ['an unreadable ID token', { token: 'nonsense' }],
    ['another client', { claims: { sub: 'alice', client_id: 'other', token_use: 'access' } }],
    ['an ID token as the access token', { claims: { sub: 'alice', aud: 'web-client', token_use: 'id' } }],
  ])('refuses %s before asking AWS for anything', async (_, options) => {
    aws.calls.length = 0
    expect((await call('GET', options as Options)).status).toBe(401)
    expect(aws.calls).toEqual([])
  })

  // The SDK's own classes, so the names checked for cannot drift from what it throws.
  test.each([InvalidIdentityTokenException, ExpiredTokenException])('asks for a new sign-in on %o', async (Thrown) => {
    aws.state.stsError = new Thrown({ message: SECRET, $metadata: {} })
    expect(await call('GET')).toEqual({ status: 401, body: { code: 'unauthorized' } })
  })

  test.each(['carol', 'constructor', '__proto__'])('gives %s, with no key, nothing', async (sub) => {
    aws.calls.length = 0
    expect(await call('GET', { sub, id: null })).toEqual({ status: 403, body: { code: 'saving_unavailable' } })
    expect(aws.calls).toEqual([])
  })
})

describe('bad requests and limits', () => {
  test.each([
    ['a bad ID', { id: '../../bob' }],
    ['no body', { body: '' }],
    ['not JSON', { body: SECRET }],
    ['no messages', { body: { version: 0, messages: [] } }],
    ['a reply first', { body: { version: 0, messages: [messages[1]] } }],
    ['too long', { body: { version: 0, messages: [{ role: 'user', content: 'x'.repeat(MAX_USER_CHARS + 1) }] } }],
    ['too many', { body: { version: 0, messages: Array(11).fill(messages[0]) } }],
    ['too large', { body: { version: 0, messages: Array(6).fill({ role: 'user', content: 'x'.repeat(4000) }) } }],
    ['a system message', { body: { version: 0, messages: [{ role: 'system', content: 'x' }] } }],
  ])('refuses %s', async (_, options) => {
    expect(await call('PUT', { body: { version: 0, messages }, ...options })).toEqual({
      status: 400,
      body: { code: 'invalid_request' },
    })
  })

  test('caps conversations and saves', async () => {
    for (const last of ['1', '2', '3']) await put(0, { id: ID.slice(0, -1) + last })
    expect((await put(0, { id: OTHER })).body).toEqual({ code: 'limit_reached' })
    for (let version = 1; version < 5; version++) await put(version)
    expect((await put(5)).body).toEqual({ code: 'limit_reached' })
  })

  test('answers safely when AWS fails', async () => {
    aws.state.fail = 'Query'
    expect(await call('GET', { id: null })).toEqual({ status: 500, body: { code: 'failed' } })
  })

  test('makes a one-line title that splits no character', () => {
    expect(titleOf([{ role: 'user', parts: [{ type: 'text', text: `a\n\n b ${'🙂'.repeat(80)}` }] }])).toBe(`a b ${'🙂'.repeat(56)}`)
  })
})

describe('schema 2 (#59)', () => {
  const ASKED = '33333333-3333-4333-8333-333333333333'
  const REPLY = '44444444-4444-4444-8444-444444444444'
  const asked = { id: ASKED, role: 'user', parts: text('question') }
  const reply = {
    id: REPLY,
    role: 'assistant',
    parts: [...text('first '), ...text('second')],
    parentMessageId: ASKED,
    attempt: { number: 2 },
    reply: { status: 'stopped', model: MODEL, effort: 'high', usage: { inputTokens: 12, outputTokens: 0 } },
  }
  // Room for the longest reply, so that the shape is what refuses it.
  const save = (list: unknown[], version = 0) =>
    call('PUT', { body: { version, messages: list }, env: { MAX_BYTES: '400000' } })
  const withReply = (change: object) => [asked, { ...reply, ...change }]
  const withRecord = (change: object) => withReply({ reply: { ...reply.reply, ...change } })
  const stored = (at: number) => aws.objects.get(`users/alice/${ID}.json`)![at].body

  test('keeps parts in order, lineage and what a reply used', async () => {
    expect((await save([asked, reply])).status).toBe(200)
    expect(JSON.parse(stored(0))).toMatchObject({ schema: 2, messages: [asked, reply] })
    expect((await call('GET')).body.messages).toEqual([asked, reply])
  })

  test.each(['complete', 'stopped', 'failed'])('accepts a %s reply without effort or counts', async (status) => {
    expect((await save(withReply({ reply: { status, model: MODEL } }))).status).toBe(200)
  })

  test('accepts a discovered model from an approved family', async () => {
    expect((await save(withRecord({ model: 'google.gemma-3-12b-it', effort: undefined }))).status).toBe(200)
  })

  test('every configured effort level can be saved', () => {
    for (const { levels } of catalog.effortLevels) for (const level of levels) expect(EFFORTS).toContain(level)
  })

  test.each([
    ['an unknown part type', withReply({ parts: [{ type: 'image', text: 'x' }] })],
    ['an unknown part field', withReply({ parts: [{ type: 'text', text: 'x', url: 'y' }] })],
    ['no parts', withReply({ parts: [] })],
    ['too many parts', withReply({ parts: Array(17).fill(text('x')[0]) })],
    ['an empty part', withReply({ parts: [...text('x'), ...text('')] })],
    ['only blank parts', withReply({ parts: text('  ') })],
    ['parts too long together', withReply({ parts: [...text('x'.repeat(MAX_ASSISTANT_CHARS)), ...text('x')] })],
    ['both content and parts', withReply({ content: 'x' })],
    ['an unknown message field', withReply({ notice: 'x' })],
    ['a bad message id', withReply({ id: 'nope' })],
    ['a repeated message id', withReply({ id: ASKED })],
    ['a parent that is not there', withReply({ parentMessageId: OTHER })],
    ['a parent that is itself', withReply({ parentMessageId: REPLY })],
    ['a parent that comes later', [{ ...asked, parentMessageId: REPLY }, reply]],
    ['attempt 0', withReply({ attempt: { number: 0 } })],
    ['an unknown attempt field', withReply({ attempt: { number: 1, of: 2 } })],
    ['a reply record on a user message', [{ ...asked, reply: reply.reply }]],
    ['an unknown reply field', withRecord({ cost: 1 })],
    ['an unknown status', withRecord({ status: 'running' })],
    ['an unknown model', withRecord({ model: 'anthropic.claude' })],
    ['a model that is not an ID', withRecord({ model: 'qwen.qwen3 <b>' })],
    ['an unknown effort', withRecord({ effort: 'max' })],
    ['negative tokens', withRecord({ usage: { inputTokens: -1, outputTokens: 1 } })],
    ['a fraction of a token', withRecord({ usage: { inputTokens: 1, outputTokens: 1.5 } })],
    ['too many tokens', withRecord({ usage: { inputTokens: MAX_TOKENS + 1, outputTokens: 1 } })],
    ['tokens as text', withRecord({ usage: { inputTokens: '1', outputTokens: 1 } })],
    ['one count only', withRecord({ usage: { inputTokens: 1 } })],
    ['an unknown usage field', withRecord({ usage: { inputTokens: 1, outputTokens: 1, total: 2 } })],
  ])('refuses %s', async (_, list) => {
    expect(await save(list)).toEqual({ status: 400, body: { code: 'invalid_request' } })
    expect(aws.calls).toEqual([])
  })

  /** Replaces the stored object, keeping its entry's sealed hash in step. */
  function rewrite(body: string) {
    aws.objects.get(`users/alice/${ID}.json`)![0].body = body
    const item = aws.items.get(`alice/${ID}`)!
    const [tag, data] = JSON.parse(Buffer.from(item.sealed.B!).toString()) as string[]
    const sealed = { ...JSON.parse(Buffer.from(data, 'base64').toString()), sha256: createHash('sha256').update(body).digest('hex') }
    item.sealed = { B: Buffer.from(JSON.stringify([tag, Buffer.from(JSON.stringify(sealed)).toString('base64')])) }
  }

  /** A conversation as the previous version of this code stored it. */
  async function savedAsSchema1(list: { role: string; content: string }[], schema = 1) {
    await save(list)
    rewrite(JSON.stringify({ schema, id: ID, version: 1, messages: list }))
  }

  const old = [
    { role: 'user', content: SECRET },
    { role: 'assistant', content: 'from before' },
  ]

  test('opens, saves and deletes a schema 1 conversation, rewriting no old version', async () => {
    await savedAsSchema1(old)
    const before = stored(0)

    const opened = await call('GET')
    expect(opened.body.messages).toEqual([
      { role: 'user', parts: text(SECRET) },
      { role: 'assistant', parts: text('from before') },
    ])
    expect(aws.objects.get(`users/alice/${ID}.json`)).toHaveLength(1)

    expect((await save([...opened.body.messages, asked, reply], 1)).status).toBe(200)
    expect(stored(0)).toBe(before)
    expect(JSON.parse(stored(1)).schema).toBe(2)

    expect((await call('DELETE')).status).toBe(200)
    expect(aws.objects.size + entries().length).toBe(0)
  })

  test('still takes the schema 1 form from a tab loaded before this format', async () => {
    expect((await save(old)).status).toBe(200)
    expect(JSON.parse(stored(0))).toMatchObject({ schema: 2, messages: [{ parts: text(SECRET) }, {}] })
  })

  test('refuses to show a schema it does not know', async () => {
    await savedAsSchema1(old, 6)
    expect(await call('GET')).toEqual({ status: 500, body: { code: 'failed' } })
  })

  test('fits the most messages with full metadata, and a full schema 1 save, in the default size', async () => {
    const variables = readFileSync(new URL('../../../infra/dev/variables.tf', import.meta.url), 'utf8')
    const limit = (name: string) => Number(new RegExp(`"conversation_max_${name}"[^}]*?default\\s*=\\s*(\\d+)`).exec(variables)![1])
    const [count, bytes] = [limit('messages'), limit('bytes')]
    const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
    // Longer than any model ID Bedrock lists in an approved family.
    const longest = 'nvidia.nemotron-super-3-120b'.padEnd(64, 'x')
    const overhead = Array.from({ length: count }, (_, n) => ({
      id: uuid(n),
      role: n % 2 ? 'assistant' : 'user',
      parts: text(''),
      ...(n > 0 && { parentMessageId: uuid(n - 1) }),
      ...(n % 2 && {
        attempt: { number: 1000 },
        reply: { status: 'complete', model: longest, effort: 'medium', usage: { inputTokens: MAX_TOKENS, outputTokens: MAX_TOKENS } },
      }),
    }))
    const added = Buffer.byteLength(JSON.stringify({ version: 200, messages: overhead }))
    // 262,144 was the schema 1 default: all of it can still be saved again.
    expect(262_144 + added).toBeLessThanOrEqual(bytes)
  })
})

describe('schema 5, edited messages (#60)', () => {
  const FIRST = '33333333-3333-4333-8333-333333333333'
  const SECOND = '55555555-5555-4555-8555-555555555555'
  const said = (role: string, value: string, more: object = {}) => ({ role, parts: text(value), ...more })
  const original = [said('user', `old ${SECRET}`, { id: FIRST, attempt: { number: 1 } }), said('assistant', 'old reply')]
  const edited = [said('user', 'new wording', { id: SECOND, attempt: { number: 2 }, earlier: [original] }), said('assistant', 'new reply')]
  const save = (list: unknown[], options: Options = {}) => call('PUT', { body: { version: 0, messages: list }, ...options })
  const stored = () => JSON.parse(aws.objects.get(`users/alice/${ID}.json`)!.at(-1)!.body) as { schema: number }
  const search = { type: 'tool', server: 'web-search', tool: 'WebSearch', input: {}, status: 'ran', result: '', sources: [] }

  test('keeps both versions, and titles the chat from the one shown', async () => {
    expect(await save(edited)).toMatchObject({ status: 200, body: { title: 'new wording' } })
    expect(stored().schema).toBe(5)
    expect((await call('GET')).body.messages).toEqual(edited)
  })

  test('keeps versions of versions, and stays schema 5 with a search inside one', async () => {
    const nested = [
      said('user', 'one'),
      said('assistant', 'two'),
      said('user', 'three b', { earlier: [[said('user', 'three a'), { role: 'assistant', parts: [search] }]] }),
    ]
    const list = [said('user', 'first b', { earlier: [nested] })]
    expect((await save(list)).status).toBe(200)
    expect(stored().schema).toBe(5)
    expect((await call('GET')).body.messages).toEqual(list)
  })

  const version = (list: unknown) => [said('user', 'x', { id: SECOND, earlier: list })]
  test.each([
    ['versions on a reply', [said('user', 'x'), said('assistant', 'y', { earlier: [original] })]],
    ['no versions', version([])],
    ['an empty version', version([[]])],
    ['a version that is not a list', version([said('user', 'y')])],
    ['a version that starts with a reply', version([[said('assistant', 'y')]])],
    ['versions on a version’s first message', version([[said('user', 'y', { earlier: [original] })]])],
    ['an id used in two versions', version([[said('user', 'y', { id: SECOND })]])],
    ['a parent in another version', version([[said('user', 'y'), said('assistant', 'z', { parentMessageId: SECOND })]])],
    ['a tool call from the user inside one', version([[{ role: 'user', parts: [...text('y'), search] }]])],
    ['an unknown field inside one', version([[said('user', 'y', { keyId: 'bob' })]])],
    ['more messages than the limit, counting every version', version([Array(10).fill(said('user', 'y'))])],
  ])('refuses %s', async (_, list) => {
    expect(await save(list)).toEqual({ status: 400, body: { code: 'invalid_request' } })
    expect(aws.calls).toEqual([])
  })

  test('another user cannot read, overwrite or delete them', async () => {
    await save(edited)
    expect((await call('GET', { sub: 'bob' })).status).toBe(404)
    expect((await call('PUT', { sub: 'bob', body: { version: 1, messages } })).status).toBe(404)
    expect((await call('DELETE', { sub: 'bob' })).status).toBe(200)
    expect((await call('GET')).body.messages).toEqual(edited)
    expect(aws.objects.get(`users/alice/${ID}.json`)![0].keyId).toBe(KEYS.alice)
  })

  test('archive, restore and rename read and write no content', async () => {
    await save(edited)
    const objects = () => structuredClone(aws.objects.get(`users/alice/${ID}.json`))
    const before = objects()
    const opened = (await call('GET')).body

    aws.calls.length = 0
    for (const body of [{ archived: true }, { title: 'Renamed' }, { archived: false }]) {
      expect((await call('PUT', { body })).status).toBe(200)
    }
    expect(aws.calls.join()).not.toMatch(/PutObject|GetObject|DeleteObject/)
    expect(objects()).toEqual(before)
    expect(stored().schema).toBe(5)
    expect((await call('GET')).body).toEqual({ ...opened, title: 'Renamed' })
  })

  test('a save restores an archived one and keeps its versions', async () => {
    await save(edited)
    await call('PUT', { body: { archived: true } })
    expect((await call('PUT', { body: { version: 1, messages: edited } })).status).toBe(200)
    expect((await listOf())[0].archived).toBeUndefined()
    expect(stored().schema).toBe(5)
    expect((await call('GET')).body.messages).toEqual(edited)
  })

  test('deleting removes every version', async () => {
    await save(edited)
    expect((await call('DELETE')).status).toBe(200)
    expect(aws.objects.size).toBe(0)
  })
})

describe('schema 3, tool parts (#150)', () => {
  const toolPart = (change: object = {}) => ({
    type: 'tool',
    server: 'aws-docs',
    tool: 'aws___search_documentation',
    input: { search_phrase: 'gateways' },
    status: 'ran',
    result: 'found',
    ...change,
  })
  const replyWith = (...parts: object[]) => [messages[0], { role: 'assistant', parts }]
  const save = (list: unknown[], version = 0) =>
    call('PUT', { body: { version, messages: list }, env: { MAX_BYTES: '400000' } })
  const stored = () => JSON.parse(aws.objects.get(`users/alice/${ID}.json`)!.at(-1)!.body) as { schema: number }
  const open = () => call('GET')

  test('keeps each call in order with the text', async () => {
    const list = replyWith(
      ...text('Looking.'),
      toolPart({ truncated: true }),
      toolPart({ status: 'denied', result: '' }),
      toolPart({ status: 'failed', input: {}, refused: 'input is not allowed' }),
      ...text('Done.'),
    )
    expect((await save(list)).status).toBe(200)
    expect(stored().schema).toBe(3)
    expect((await open()).body.messages).toEqual(list)
  })

  test('takes a reply that is only a call, and writes schema 2 without one', async () => {
    expect((await save(replyWith(toolPart({ status: 'denied' })))).status).toBe(200)
    expect((await save(messages, 1)).status).toBe(200)
    expect(stored().schema).toBe(2)
  })

  test.each([
    ['a call from the user', [{ role: 'user', parts: [...text('x'), toolPart()] }]],
    ['an unknown field', replyWith(toolPart({ url: 'https://x' }))],
    ['a waiting call', replyWith(toolPart({ status: 'waiting' }))],
    ['no status', replyWith(toolPart({ status: undefined }))],
    ['a server that is not an id', replyWith(toolPart({ server: '<b>' }))],
    ['a tool that is not a name', replyWith(toolPart({ tool: 'a b' }))],
    ['input that is not an object', replyWith(toolPart({ input: [1] }))],
    ['input over 2 KB', replyWith(toolPart({ input: { q: 'x'.repeat(2048) } }))],
    ['a result over 8 KB as sent', replyWith(toolPart({ result: '"'.repeat(4096) }))],
    ['results over 25 KB together', replyWith(...Array(4).fill(toolPart({ result: 'x'.repeat(8000) })))],
    ['six calls', replyWith(...Array(6).fill(toolPart()))],
    ['a long reason', replyWith(toolPart({ refused: 'x'.repeat(1001) }))],
    ['truncated that is not true', replyWith(toolPart({ truncated: 'yes' }))],
  ])('refuses %s', async (_, list) => {
    expect(await save(list)).toEqual({ status: 400, body: { code: 'invalid_request' } })
    expect(aws.calls).toEqual([])
  })

  /** The largest reply chat can produce: five calls, every limit used. */
  const heavy = replyWith(
    ...Array.from({ length: 5 }, () => toolPart({ input: { q: 'x'.repeat(2000) }, result: 'y'.repeat(4900) })),
    ...text('z'.repeat(8000)),
  )

  test('keeps the default size limit: nine of the heaviest replies fit, and a tenth is refused whole', async () => {
    const conversation = (replies: number) => Array(replies).fill(heavy).flat()
    const limits = { MAX_BYTES: '393216', MAX_MESSAGES: '200' }
    const send = (version: number, replies: number) =>
      call('PUT', { body: { version, messages: conversation(replies) }, env: limits })

    expect((await send(0, 9)).status).toBe(200)
    expect(await send(1, 10)).toEqual({ status: 400, body: { code: 'invalid_request' } })
    // The nine already saved are still there.
    expect((await call('GET')).body.messages).toHaveLength(18)
  })
})

// The policies themselves are only proven live; these catch an accidental edit.
describe('schema 4, web searches (#242)', () => {
  const sources = [
    { url: 'https://docs.aws.amazon.com/gateway.html', title: 'Gateways' },
    { url: 'http://xn--exmple-cua.com/%E2%80%AE', title: '' },
  ]
  const search = (change: object = {}) => ({
    type: 'tool',
    server: 'web-search',
    tool: 'WebSearch',
    input: { query: 'very-private-query' },
    status: 'ran',
    result: '',
    sources,
    ...change,
  })
  const replyWith = (...parts: object[]) => [messages[0], { role: 'assistant', parts }]
  const save = (list: unknown[]) => call('PUT', { body: { version: 0, messages: list }, env: { MAX_BYTES: '400000' } })
  const stored = () => JSON.parse(aws.objects.get(`users/alice/${ID}.json`)!.at(-1)!.body) as { schema: number }

  test('keeps the query and the links, in every state of a search', async () => {
    const list = replyWith(
      search({ truncated: true }),
      search({ status: 'failed', sources: [] }),
      search({ status: 'denied', sources: [] }),
      // Refused arguments are kept as the model sent them.
      search({ status: 'failed', sources: [], input: { query: 'a', filters: {} }, refused: 'input has an argument' }),
      ...text('Done.'),
    )
    expect((await save(list)).status).toBe(200)
    expect(stored().schema).toBe(4)
    expect((await call('GET')).body.messages).toEqual(list)
  })

  test.each([
    ['a snippet', { result: 'what the page said' }],
    ['no source list, which would lose the sources silently', { sources: undefined }],
    ['another tool name', { tool: 'Other' }],
    ['a snippet inside a source', { sources: [{ ...sources[0], text: 'snippet' }] }],
    ['a mark that the site was checked, which only a live reply may carry', { sources: [{ ...sources[0], checked: true }] }],
    ['a source that is not a web address', { sources: [{ url: 'javascript:alert(1)', title: '' }] }],
    ['a source with a password', { sources: [{ url: 'https://a:b@example.com/', title: '' }] }],
    ['a source with no title field', { sources: [{ url: 'https://example.com/' }] }],
    ['a long title', { sources: [{ url: 'https://example.com/', title: 'a'.repeat(201) }] }],
    ['too many sources', { sources: Array.from({ length: 11 }, () => sources[0]) }],
    ['sources over the size of one result', { sources: Array.from({ length: 10 }, () => ({ url: `https://example.com/${'a'.repeat(900)}`, title: '' })) }],
  ])('refuses a search with %s', async (_, change) => {
    expect((await save(replyWith(search(change)))).status).toBe(400)
  })

  test('refuses sources on any other tool', async () => {
    expect((await save(replyWith(search({ server: 'aws-docs', tool: 'aws___read_documentation' })))).status).toBe(400)
  })
})

describe('infrastructure', () => {
  const read = (file: string) => readFileSync(new URL(`../../../infra/dev/${file}`, import.meta.url), 'utf8')
  const tf = read('conversations.tf')

  test('limits the data role and each key to the signed-in sub', () => {
    expect(tf).toContain('users/$${${local.issuer_host}:sub}/*')
    expect(tf).toContain('"dynamodb:LeadingKeys" = "$${${local.issuer_host}:sub}"')
    expect(tf).toContain('"${local.issuer_host}:sub" = local.conversation_subs[each.key]')
  })

  test('gives the chat role no access to saved conversations', () => {
    expect(read('chat.tf')).not.toMatch(/conversation|kms:|s3:/i)
  })
})

describe('titles (#56)', () => {
  const rename = (title: string, options: Options = {}) => call('PUT', { body: { title }, ...options })
  const generate = (generatedTitle: string) => call('PUT', { body: { generatedTitle } })
  const title = async () => (await listOf())[0].title

  test('a generated title replaces the first words, and a save keeps it', async () => {
    await put(0)
    expect(await generate('Garden plans')).toEqual({ status: 200, body: { id: ID, title: 'Garden plans' } })
    expect(await title()).toBe('Garden plans')
    // The version stays, so the open chat's next save is not refused.
    expect(await put(1)).toMatchObject({ status: 200, body: { title: 'Garden plans' } })
    expect((await call('GET')).body.title).toBe('Garden plans')
  })

  test('the user’s own title wins over a generated one, before or after it', async () => {
    await put(0)
    await rename('  Mine\n first ')
    expect(await generate('Generated')).toEqual({ status: 200, body: { id: ID, title: 'Mine first' } })
    await rename('Mine again')
    await put(1)
    expect(await title()).toBe('Mine again')
  })

  test('is stored only sealed with the user’s key', async () => {
    await put(0)
    await rename('Garden plans')
    const item = aws.items.get(`alice/${ID}`)!
    expect(item.named).toEqual({ S: 'manual' })
    expect(Object.keys(item)).not.toContain('title')
    const { sealed, ...rest } = item
    expect(JSON.stringify(rest)).not.toContain('Garden')
    expect(sealed).toBeDefined()
  })

  test('a rename while a save runs is kept', async () => {
    await put(0)
    aws.state.before = async (op: string) => {
      if (op !== 'UpdateItem') return
      aws.state.before = undefined
      await rename('Renamed meanwhile')
    }
    expect(await put(1)).toMatchObject({ status: 200, body: { title: 'Renamed meanwhile', version: 2 } })
    expect(await title()).toBe('Renamed meanwhile')
  })

  test('is refused for a missing or deleted conversation, which stays gone', async () => {
    expect((await rename('x')).status).toBe(404)
    await put(0)
    await call('DELETE')
    expect((await generate('x')).status).toBe(404)
    expect(entries()).toEqual([])
  })

  test('deleting removes the title', async () => {
    await put(0)
    await rename('Garden plans')
    await call('DELETE')
    expect(aws.items.get(`alice/${ID}`)).not.toHaveProperty('sealed')
    expect(aws.items.get(`alice/${ID}`)).not.toHaveProperty('named')
  })

  test.each([
    { title: '' },
    { title: 'x'.repeat(61) },
    { title: 5 },
    { title: 'a', generatedTitle: 'b' },
    { title: 'a', version: 1 },
  ])('refuses %j', async (body) => {
    await put(0)
    expect((await call('PUT', { body })).status).toBe(400)
    expect(await title()).toBe(SECRET)
  })
})

describe('archive (#61)', () => {
  const archive = (archived: boolean, options: Options = {}) => call('PUT', { body: { archived }, ...options })
  const flags = async () => (await listOf()).map((item: { archived?: boolean }) => item.archived ?? false)

  test('archives and restores, keeping the title, version and date', async () => {
    await put(0)
    const [before] = await listOf()
    expect(await archive(true)).toEqual({ status: 200, body: { id: ID, archived: true } })
    expect(await listOf()).toEqual([{ ...before, archived: true }])
    expect((await call('GET')).status).toBe(200)
    expect(await archive(false)).toEqual({ status: 200, body: { id: ID, archived: false } })
    expect(await listOf()).toEqual([before])
  })

  test('is stored only sealed with the user’s key', async () => {
    await put(0)
    const { sealed: before, ...plain } = aws.items.get(`alice/${ID}`)!
    await archive(true)
    const { sealed: after, ...rest } = aws.items.get(`alice/${ID}`)!
    expect(rest).toEqual(plain)
    expect(after).not.toEqual(before)
  })

  test('a save restores it', async () => {
    await put(0)
    await archive(true)
    expect(await put(1)).toMatchObject({ status: 200, body: { version: 2 } })
    expect(await flags()).toEqual([false])
  })

  test('a rename keeps it archived', async () => {
    await put(0)
    await archive(true)
    await call('PUT', { body: { title: 'Garden plans' } })
    expect(await listOf()).toMatchObject([{ title: 'Garden plans', archived: true }])
  })

  test('an archived conversation can be deleted', async () => {
    await put(0)
    await archive(true)
    expect((await call('DELETE')).status).toBe(200)
    expect(await listOf()).toEqual([])
    expect(entries()).toEqual([])
  })

  test('is refused for a missing or deleted conversation, which stays gone', async () => {
    expect((await archive(true)).status).toBe(404)
    await put(0)
    await call('DELETE')
    expect((await archive(false)).status).toBe(404)
    expect(entries()).toEqual([])
  })

  test('bob cannot archive alice’s, and his list holds none of hers', async () => {
    await put(0)
    expect((await archive(true, { sub: 'bob' })).status).toBe(404)
    expect(await listOf('bob')).toEqual([])
    expect(await flags()).toEqual([false])
  })

  test.each([{ archived: 'yes' }, { archived: true, title: 'a' }, { archived: true, version: 1 }, { archived: null }])(
    'refuses %j',
    async (body) => {
      await put(0)
      expect((await call('PUT', { body })).status).toBe(400)
      expect(await flags()).toEqual([false])
    },
  )
})
