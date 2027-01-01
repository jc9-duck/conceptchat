import type { APIGatewayProxyEvent } from 'aws-lambda'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { handleConversations } from '../src/conversations/handle'
import { openReader } from '../src/memory/chat'
import { keyFor, SLOT_CLAIM } from '../src/session'
import { fakeAws, idToken, invitedToken, KEYS, ROLE, SLOTS } from './fake-aws'

// #234: a user invited by slot saves at their first sign-in, without their sub
// being listed anywhere.

const ID = '11111111-1111-4111-8111-111111111111'
const env = {
  CLIENT_ID: 'web-client',
  BUCKET: 'bucket',
  TABLE: 'table',
  TABLE_ARN: 'arn:table',
  DATA_ROLE_ARN: ROLE,
  USER_KEYS: JSON.stringify(KEYS),
  SLOT_KEYS: JSON.stringify(SLOTS),
  MEMORY_SIGNING_KEY: 'memory-signing-key',
  MAX_CONVERSATIONS: '3',
  MAX_MESSAGES: '10',
  MAX_BYTES: '20000',
  MAX_VERSIONS: '5',
}
const messages = [{ role: 'user', parts: [{ type: 'text', text: 'made-up text' }] }]

let aws: ReturnType<typeof fakeAws>

beforeEach(() => {
  aws = fakeAws()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => vi.restoreAllMocks())

async function call(method: string, sub: string, token: string, { id = ID as string | null, body = undefined as unknown, vars = env as Record<string, string> } = {}) {
  const response = await handleConversations(
    {
      httpMethod: method,
      headers: { 'X-Id-Token': token },
      pathParameters: id === null ? null : { id },
      body: body === undefined ? null : JSON.stringify(body),
      isBase64Encoded: false,
      stageVariables: { allowedOrigin: 'https://chat.example.com' },
      requestContext: { authorizer: { claims: { sub, client_id: 'web-client', token_use: 'access' } } },
    } as unknown as APIGatewayProxyEvent,
    { sts: aws.sts, clients: aws.clients, env: vars, now: () => new Date('2027-01-01T00:00:00Z') },
  )
  return { status: response.statusCode, body: JSON.parse(response.body) }
}
const save = (sub: string, token: string) => call('PUT', sub, token, { body: { version: 0, messages } })

describe('choosing the key', () => {
  test('a mapped sub wins over any tag', () => {
    expect(keyFor(env, 'alice', invitedToken('alice', 'user-3'))).toBe('key-alice')
    expect(keyFor(env, 'alice', undefined)).toBe('key-alice')
  })

  test('an unmapped sub gets the key of the slot in its own token', () => {
    expect(keyFor(env, 'carol', invitedToken('carol', 'user-3'))).toBe('key-user-3')
  })

  test.each([
    ['no token', undefined],
    ['an unreadable token', 'nonsense'],
    ['no tag', idToken('carol')],
    ['another sub’s token', invitedToken('dave', 'user-3')],
    ['an unknown slot', invitedToken('carol', 'user-9')],
    ['an inherited name', invitedToken('carol', 'constructor')],
    ['a list of slots', invitedToken('carol', ['user-3'])],
  ])('gives nothing for %s', (_, token) => {
    expect(keyFor(env, 'carol', token)).toBeNull()
  })

  test('gives nothing with nobody invited', () => {
    expect(keyFor({ USER_KEYS: env.USER_KEYS }, 'carol', invitedToken('carol', 'user-3'))).toBeNull()
  })

  test('the claim is the one STS reads as a session tag', () => {
    expect(SLOT_CLAIM).toBe('https://aws.amazon.com/tags/principal_tags/openchat_slot')
  })
})

describe('an invited user', () => {
  test('saves and reads back at their first sign-in', async () => {
    const token = invitedToken('carol', 'user-3')
    expect((await save('carol', token)).status).toBe(200)
    expect((await call('GET', 'carol', token)).body.messages).toHaveLength(1)
  })

  test('sees nothing of another user, even with that user’s slot tag', async () => {
    expect((await save('carol', invitedToken('carol', 'user-3'))).status).toBe(200)
    const wrong = invitedToken('dave', 'user-3')
    expect((await call('GET', 'dave', wrong, { id: null })).body.conversations).toEqual([])
    expect((await call('GET', 'dave', wrong)).status).toBe(404)
  })

  test('cannot use another sub’s token', async () => {
    aws.calls.length = 0
    expect((await call('GET', 'dave', invitedToken('carol', 'user-3'))).status).toBe(403)
    expect(aws.calls).toEqual([])
  })

  test('is refused once the slot is no longer listed', async () => {
    const vars = { ...env, SLOT_KEYS: '{}' }
    expect((await call('GET', 'carol', invitedToken('carol', 'user-3'), { vars })).body).toEqual({ code: 'saving_unavailable' })
  })

  test('reads memories in chat with a read-only session on their own key', async () => {
    const reader = await openReader(aws, env, 'carol', invitedToken('carol', 'user-4'))
    expect(reader.keyArn).toBe('key-user-4')
    expect(aws.state.policies[0]).toContain('"kms:Decrypt","Resource":"key-user-4"')
  })
})
