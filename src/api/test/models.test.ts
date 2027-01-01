import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Choice } from '../src/chat/catalog'
import type { ProbeResult } from '../src/chat/probe'
import { checkModels } from '../src/models/check'
import { handleModels } from '../src/models/handle'
import { addedModels, nextStatus, type Status } from '../src/models/status'
import { CHOICES, IDS, passed } from './offered'

const NOW = new Date('2026-12-28T12:00:00Z')
const choices = CHOICES
const [first] = choices
const found = passed.found!
const efforts = (status: Status | null) => addedModels(status, 4096).find(({ id }) => id === first.modelId)?.efforts
const all = ['none', 'low', 'medium', 'high']
const withoutFirst = all.slice(1)

/** Every level passes, except the first, which fails as given. */
const run = (failure?: ProbeResult['failure']): ProbeResult[] =>
  choices.map((choice) => {
    const bad = failure !== undefined && choice === first
    return { choice, ok: !bad, text: bad ? '' : 'Hello', reasoned: false, ...(bad && { failure }) }
  })
const allFail = (failure: ProbeResult['failure']): ProbeResult[] =>
  choices.map((choice) => ({ choice, ok: false, text: '', reasoned: false, failure }))

const after = (...runs: ProbeResult[][]) =>
  runs.reduce<Status | null>((status, results) => nextStatus(status, results, NOW, found), null)

describe('what is offered', () => {
  test('a level is offered only once it has passed', () => {
    expect(efforts(after(run('throttled')))).toEqual(withoutFirst)
    expect(efforts(after(run('throttled'), run()))).toEqual(all)
  })

  test('access denied or not found hides a level at once, and only that level', () => {
    expect(efforts(after(run(), run('model_unavailable')))).toEqual(withoutFirst)
  })

  test.each(['throttled', 'timeout', 'unavailable', 'broken', 'no_text', 'failed'] as const)(
    '%s hides only after three checks in a row',
    (failure) => {
      expect(efforts(after(run(), run(failure), run(failure)))).toEqual(all)
      expect(efforts(after(run(), run(failure), run(failure), run(failure)))).toEqual(withoutFirst)
    },
  )

  test('a pass starts the count again', () => {
    expect(efforts(after(run(), run('throttled'), run('throttled'), run(), run('throttled'), run('throttled')))).toEqual(all)
  })

  test('nothing, before any check has passed', () => {
    expect(addedModels(null, 4096)).toEqual([])
    expect(addedModels(after(allFail('throttled')), 4096)).toEqual([])
  })

  test('the last list, when a check in which everything failed follows it', () => {
    const before = after(run())!
    const next = after(run(), allFail('model_unavailable'), allFail('throttled'))!
    expect(next).toMatchObject({ choices: before.choices, found: before.found })
    expect(addedModels(next, 4096).map(({ id }) => id)).toEqual(IDS)
  })

  test('the last list, however old it is', () => {
    expect(addedModels({ ...passed, checkedAt: '2020-01-01T00:00:00.000Z' }, 4096)).toHaveLength(IDS.length)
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

/** Bedrock lists the four, and the price list has them. discovery.test.ts covers the rules. */
const sku = (id: string, side: string) => `${id}-${side}`
const listing = {
  models: {
    send: async () => ({
      modelSummaries: IDS.map((modelId) => ({
        modelId,
        modelName: modelId,
        inputModalities: ['TEXT'],
        outputModalities: ['TEXT'],
        responseStreamingSupported: true,
        inferenceTypesSupported: ['ON_DEMAND'],
      })),
    }),
  } as never,
  fetch: (async () => {
    const rows = IDS.flatMap((id) => ['input', 'output'].map((side) => [id, side]))
    return new Response(
      JSON.stringify({
        products: Object.fromEntries(
          rows.map(([id, side]) => [sku(id, side), { attributes: { model: id, usagetype: `USE1-x-${side}-tokens` } }]),
        ),
        terms: {
          OnDemand: Object.fromEntries(
            rows.map(([id, side]) => [
              sku(id, side),
              { t: { priceDimensions: { d: { unit: '1M tokens', pricePerUnit: { USD: '0.1' } } } } },
            ]),
          ),
        },
      }),
    )
  }) as typeof fetch,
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
  const summary = await checkModels({ ...listing, bedrock: model as never, dynamo: dynamo as never, env, now: () => NOW, remainingMs: () => 900_000 })

  expect(summary).toEqual({ check: 'done', passed: choices.length - 1, failed: 1, hidden: 1, added: IDS.length })
  expect(model.sent).toHaveLength(choices.length)
  expect(model.sent[0]).toMatchObject({ inferenceConfig: { maxTokens: 100 } })
  expect(JSON.stringify(vi.mocked(console.log).mock.calls)).not.toContain('very-private')

  const response = await handleModels(request(user), reading(dynamo))
  expect(response.statusCode).toBe(200)
  const body = JSON.parse(response.body) as { checkedAt: string; added: { id: string; efforts?: string[] }[] }
  expect(body.checkedAt).toBe(NOW.toISOString())
  // The preferred model's Off level failed, but it is still offered.
  expect(body).toMatchObject({ default: IDS[0] })
  expect(body.added.map(({ id, efforts }) => [id, efforts])).toEqual([
    [IDS[0], withoutFirst],
    [IDS[1], ['low', 'medium', 'high']],
    [IDS[2], ['low', 'medium', 'high']],
    [IDS[3], undefined],
  ])
})

test('calls no model while chat is off', async () => {
  const model = bedrock()
  const dynamo = table()
  const off = { ...env, CHAT_ENABLED: 'false' }
  const summary = await checkModels({ ...listing, bedrock: model as never, dynamo: dynamo as never, env: off, now: () => NOW, remainingMs: () => 900_000 })

  expect(summary.check).toBe('off')
  expect(model.sent).toEqual([])
  expect(dynamo.calls).toEqual([])
})

describe('GET /models', () => {
  test('says nothing was checked, and offers nothing, before the first check', async () => {
    const response = await handleModels(request(user), reading(table()))
    expect(JSON.parse(response.body)).toEqual({ checkedAt: null, default: null, added: [], released: {}, usageRecords: 'metadata' })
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

test('tests tool use only while tools are on, after the ordinary result is stored', async () => {
  const dynamo = table()
  const model = bedrock()
  const deps = { ...listing, bedrock: model as never, dynamo: dynamo as never, now: () => NOW, remainingMs: () => 900_000 }

  await checkModels({ ...deps, env })
  expect(JSON.stringify(model.sent)).not.toContain('toolConfig')

  dynamo.calls.length = 0
  const summary = await checkModels({ ...deps, env: { ...env, TOOLS_ENABLED: 'true' } })
  // This model only ever answers in words, so none may use tools.
  expect(summary.withTools).toBe(0)
  expect(JSON.stringify(model.sent)).toContain('toolConfig')
  expect(dynamo.calls).toEqual(['GetItemCommand', 'PutItemCommand', 'PutItemCommand'])
})
