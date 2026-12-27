import { describe, expect, test } from 'vitest'
import { allChoices } from '../src/chat/catalog'
import { probeAll, probeChoice, PROBE_PROMPT } from '../src/chat/probe'

const [choice] = allChoices()
const delta = (value: object) => ({ contentBlockDelta: { delta: value } })
const stop = (stopReason = 'end_turn') => ({ messageStop: { stopReason } })

const client = (events: unknown[], sent: unknown[] = []) =>
  ({
    send: async (command: { input: unknown }) => {
      sent.push(command.input)
      return {
        stream: (async function* () {
          yield* events
        })(),
      }
    },
  }) as never

const failing = (name: string) =>
  ({
    send: async () => {
      throw Object.assign(new Error('why'), { name })
    },
  }) as never

test('passes on a reply with text, using the settings chat sends', async () => {
  const sent: unknown[] = []
  const events = [delta({ reasoningContent: { text: 'hm' } }), delta({ text: 'Hello' }), stop()]
  const result = await probeChoice(client(events, sent), choice, 1024, 1000)

  expect(result).toMatchObject({ ok: true, text: 'Hello', reasoned: true, stopReason: 'end_turn' })
  expect(sent).toEqual([
    {
      modelId: choice.modelId,
      messages: [{ role: 'user', content: [{ text: PROBE_PROMPT }] }],
      inferenceConfig: { maxTokens: 1024 },
      additionalModelRequestFields: choice.requestFields,
    },
  ])
})

describe('fails', () => {
  test.each([
    ['a reply with only reasoning', [delta({ reasoningContent: { text: 'hm' } }), stop('max_tokens')], 'no_text'],
    ['a blank reply', [delta({ text: '  ' }), stop()], 'no_text'],
    ['a reply that breaks off', [delta({ text: 'Hel' })], 'broken'],
  ])('%s', async (_, events, failure) => {
    expect(await probeChoice(client(events), choice, 1024, 1000)).toMatchObject({ ok: false, failure })
  })

  test.each([
    ['AccessDeniedException', 'model_unavailable'],
    ['ResourceNotFoundException', 'model_unavailable'],
    ['ThrottlingException', 'throttled'],
    ['ValidationException', 'failed'],
  ])('on %s, saying which', async (name, failure) => {
    expect(await probeChoice(failing(name), choice, 1024, 1000)).toMatchObject({
      ok: false,
      failure,
      detail: `${name}: why`,
    })
  })
})

test('tries every model at every level, and carries on after a failure', async () => {
  const results = await probeAll(failing('ThrottlingException'), 1024, 1000)

  expect(results.map((result) => result.choice)).toEqual(allChoices())
})
