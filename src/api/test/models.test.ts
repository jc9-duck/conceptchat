import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { allChoices, type Choice } from '../src/chat/catalog'
import type { ProbeResult } from '../src/chat/probe'
import { checkModels } from '../src/models/check'
import { handleModels } from '../src/models/handle'
import { hiddenChoices, nextStatus, STALE_AFTER_MS, type Status } from '../src/models/status'

const NOW = new Date('2026-12-28T12:00:00Z')
const choices = allChoices()
const [first] = choices
const hiddenFirst = [{ model: first.modelId, effort: first.effort }]

/** Every level passes, except the first, which fails as given. */
const run = (failure?: ProbeResult['failure']): ProbeResult[] =>
  choices.map((choice) => {
    const bad = failure !== undefined && choice === first
    return { choice, ok: !bad, text: bad ? '' : 'Hello', reasoned: false, ...(bad && { failure }) }
  })
const allFail = (failure: ProbeResult['failure']): ProbeResult[] =>
  choices.map((choice) => ({ choice, ok: false, text: '', reasoned: false, failure }))

const after = (...runs: ProbeResult[][]) =>
  runs.reduce<Status | null>((status, results) => nextStatus(status, results, NOW), null)

describe('what is hidden', () => {
  test('access denied or not found hides that level at once, and only that level', () => {
    expect(hiddenChoices(after(run('model_unavailable')), NOW)).toEqual(hiddenFirst)
  })

  test.each(['throttled', 'timeout', 'unavailable', 'broken', 'no_text', 'failed'] as const)(
    '%s hides only after three checks in a row',
    (failure) => {
      expect(hiddenChoices(after(run(failure), run(failure)), NOW)).toEqual([])
      expect(hiddenChoices(after(run(failure), run(failure), run(failure)), NOW)).toEqual(hiddenFirst)
    },
  )

  test('a pass starts the count again', () => {
    const status = after(run('throttled'), run('throttled'), run(), run('throttled'), run('throttled'))
    expect(hiddenChoices(status, NOW)).toEqual([])
  })

  test('a hidden level stays hidden while it fails, and returns when it passes', () => {
    expect(hiddenChoices(after(run('model_unavailable'), run('throttled')), NOW)).toEqual(hiddenFirst)
    expect(hiddenChoices(after(run('model_unavailable'), run()), NOW)).toEqual([])
  })
})

describe('fails safe', () => {
  const status = after(run('model_unavailable'))!
  const later = (ms: number) => new Date(NOW.getTime() + ms)

  test('with no result', () => {
    expect(hiddenChoices(null, NOW)).toEqual([])
  })

  test('with results older than three days', () => {
    expect(hiddenChoices(status, later(STALE_AFTER_MS))).toEqual(hiddenFirst)
    expect(hiddenChoices(status, later(STALE_AFTER_MS + 1))).toEqual([])
    expect(hiddenChoices({ ...status, checkedAt: 'never' }, NOW)).toEqual([])
  })

  test.each(['model_unavailable', 'throttled'] as const)('when everything fails with %s', (failure) => {
    const failed = after(allFail(failure), allFail(failure), allFail(failure))
    expect(hiddenChoices(failed, NOW)).toEqual([])
  })

  test('without counting a check in which everything failed against any level', () => {
    const next = after(run('model_unavailable'), allFail('throttled'))!
    expect(next).toMatchObject({ allFailed: true, choices: status.choices })
    expect(hiddenChoices(after(run('throttled'), run('throttled'), allFail('throttled')), NOW)).toEqual([])
  })

  test('rather than hide every level', () => {
    const everything = { ...status, choices: status.choices.map((entry) => ({ ...entry, hidden: true })) }
    expect(hiddenChoices(everything, NOW)).toEqual([])
  })
})

/** One item, as the status table holds it. */
function table() {
  let item: unknown
  const calls: string[] = []
  return {
    calls,
    send: async (command: { constructor: { name: string }; input: { Item?: unknown } }) => {
      calls.push(command.constructor.name)
      if (command.input.Item) item = command.input.Item
      return { Item: item }
    },
  }
}

/** Nothing listed beyond the catalog; discovery.test.ts covers that. */
const listing = {
  models: { send: async () => ({ modelSummaries: [] }) } as never,
  fetch: (async () => new Response(JSON.stringify({ products: {}, terms: { OnDemand: {} } }))) as typeof fetch,
}

const env = { CHAT_ENABLED: 'true', STATUS_TABLE: 'status', MAX_OUTPUT_TOKENS: '4096', CALL_TIMEOUT_MS: '1000' }

/** Refuses one level, and answers the rest. */
function bedrock(refused?: Choice) {
  const sent: unknown[] = []
  return {
    sent,
    send: async (command: { input: { modelId: string; additionalModelRequestFields?: object } }) => {
      sent.push(command.input)
      const { modelId, additionalModelRequestFields: fields } = command.input
      if (modelId === refused?.modelId && JSON.stringify(fields) === JSON.stringify(refused.requestFields)) {
        throw Object.assign(new Error('very-private-detail'), { name: 'AccessDeniedException' })
      }
      return {
        stream: (async function* () {
          yield { contentBlockDelta: { delta: { text: 'very-private-reply' } } }
          yield { messageStop: { stopReason: 'end_turn' } }
        })(),
      }
    },
  }
}

const request = (claims: object) =>
  ({ stageVariables: { allowedOrigin: 'https://chat.example.com' }, requestContext: { authorizer: { claims } } }) as never
const user = { sub: 'user-1', client_id: 'web-client', token_use: 'access' }
const reading = (dynamo: object) => ({
  dynamo: dynamo as never,
  env: { CLIENT_ID: 'web-client', STATUS_TABLE: 'status' },
  now: () => NOW,
})

beforeEach(() => {
  for (const method of ['log', 'warn', 'error'] as const) vi.spyOn(console, method).mockImplementation(() => {})
})
afterEach(() => vi.restoreAllMocks())

test('checks every level with chat’s settings, stores the result, and the app is told', async () => {
  const dynamo = table()
  const model = bedrock(first)
  const summary = await checkModels({ ...listing, bedrock: model as never, dynamo: dynamo as never, env, now: () => NOW })

  expect(summary).toEqual({ check: 'done', passed: choices.length - 1, failed: 1, hidden: 1, added: 0 })
  expect(model.sent).toHaveLength(choices.length)
  expect(model.sent[0]).toMatchObject({ inferenceConfig: { maxTokens: 100 } })
  expect(JSON.stringify(vi.mocked(console.log).mock.calls)).not.toContain('very-private')

  const response = await handleModels(request(user), reading(dynamo))
  expect(response.statusCode).toBe(200)
  expect(JSON.parse(response.body)).toEqual({ checkedAt: NOW.toISOString(), hidden: hiddenFirst, added: [], released: {} })
})

test('calls no model while chat is off', async () => {
  const model = bedrock()
  const dynamo = table()
  const off = { ...env, CHAT_ENABLED: 'false' }
  const summary = await checkModels({ ...listing, bedrock: model as never, dynamo: dynamo as never, env: off, now: () => NOW })

  expect(summary.check).toBe('off')
  expect(model.sent).toEqual([])
  expect(dynamo.calls).toEqual([])
})

describe('GET /models', () => {
  test('says nothing was checked, and hides nothing, before the first check', async () => {
    const response = await handleModels(request(user), reading(table()))
    expect(JSON.parse(response.body)).toEqual({ checkedAt: null, hidden: [], added: [], released: {} })
  })

  test('refuses another client’s token without reading anything', async () => {
    const dynamo = table()
    const response = await handleModels(request({ ...user, client_id: 'other' }), reading(dynamo))
    expect(response.statusCode).toBe(401)
    expect(dynamo.calls).toEqual([])
  })

  test('answers an error, without AWS’s message, if the status cannot be read', async () => {
    const broken = {
      send: async () => {
        throw new Error('very-private-detail')
      },
    }
    const response = await handleModels(request(user), reading(broken))
    expect(response.statusCode).toBe(503)
    expect(response.body).not.toContain('very-private')
  })
})

test('one model’s levels fit the function’s 900 seconds, each tested and then retried', () => {
  const most = Math.max(...choices.map((choice) => choices.filter((other) => other.modelId === choice.modelId).length))
  expect(most * (30 + 175)).toBeLessThan(900 - 60)
})
