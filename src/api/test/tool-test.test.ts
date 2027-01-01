import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ProbeResult } from '../src/chat/probe'
import { TOOL_ANSWER, TOOL_NAME, type ToolResult } from '../src/chat/tool-probe'
import { addedModels, nextStatus, toolTestsDue, TOOL_TEST_VERSION, withToolTests, type Status } from '../src/models/status'
import { MIN_START_MS, STORE_MARGIN_MS, testTools } from '../src/models/tool-test'
import { CHOICES, IDS, passed } from './offered'

const NOW = new Date('2026-12-28T12:00:00Z')
const found = passed.found!
const ok: ProbeResult[] = CHOICES.map((choice) => ({ choice, ok: true, text: 'Hello', reasoned: false }))
const tested = (usable: boolean, choices = CHOICES, verdict: ToolResult['verdict'] = usable ? 'pass' : 'fail') =>
  choices.map((choice) => ({ choice, usable, verdict }) as ToolResult)
const withTools = (status: Status) => addedModels(status, 4096).filter((model) => model.tools).map((model) => model.id)

const [first] = CHOICES
const levels = CHOICES.filter((choice) => choice.modelId === first.modelId)

beforeEach(() => vi.spyOn(console, 'log').mockImplementation(() => {}))
afterEach(() => vi.restoreAllMocks())

describe('what gets tools', () => {
  test('a model only once every offered level has passed', () => {
    expect(withTools(passed)).toEqual([])
    expect(withTools(withToolTests(passed, tested(true)))).toEqual(IDS)
    expect(withTools(withToolTests(passed, tested(true, CHOICES.slice(1))))).toEqual(IDS.slice(1))
  })

  test('a failure is tried once more before it is saved', () => {
    const once = withToolTests(passed, tested(false, [first]))
    expect(once.choices[0]!.toolTest).toEqual({ version: TOOL_TEST_VERSION })
    expect(toolTestsDue(once, ok)).toContain(first)
    const twice = withToolTests(once, tested(false, [first]))
    expect(twice.choices[0]!.toolTest).toEqual({ version: TOOL_TEST_VERSION, passed: false })
    // Nor are the model's other levels asked.
    expect(toolTestsDue(twice, ok).map((choice) => choice.modelId)).not.toContain(first.modelId)
  })

  test('a throttle or timeout saves nothing', () => {
    expect(withToolTests(passed, tested(false, CHOICES, 'untested'))).toEqual(passed)
  })

  test('a passed level is not tested again, unless the test changes', () => {
    const done = withToolTests(passed, tested(true))
    expect(toolTestsDue(done, ok)).toEqual([])
    const old = { ...done, choices: done.choices.map((c) => ({ ...c, toolTest: { version: 0, passed: true } })) }
    expect(toolTestsDue(old, ok)).toEqual(CHOICES)
    expect(withTools(old)).toEqual([])
  })

  test('only levels that just passed the ordinary check are tested, and results are kept', () => {
    expect(toolTestsDue(passed, ok.map((result) => ({ ...result, ok: false })))).toEqual([])
    const done = withToolTests(passed, tested(true))
    expect(withTools(nextStatus(done, ok, NOW, found))).toEqual(IDS)
  })
})

/** A model that uses the tool properly. Records what it is sent. */
function model(broken = false) {
  const sent: { messages: { content: object[] }[]; toolConfig?: object }[] = []
  return {
    sent,
    send: async (command: { input: (typeof sent)[number] & { modelId: string } }) => {
      sent.push(command.input)
      const { messages, toolConfig } = command.input
      const plain = JSON.stringify(messages[0]).includes('2 plus 3')
      const events = !toolConfig
        ? [{ contentBlockDelta: { delta: { text: 'Hello' } } }, { messageStop: { stopReason: 'end_turn' } }]
        : messages.length > 1 || plain || broken
          ? [
              { contentBlockDelta: { delta: { text: plain ? '5' : `${TOOL_ANSWER}` }, contentBlockIndex: 0 } },
              { messageStop: { stopReason: 'end_turn' } },
            ]
          : [
              { contentBlockDelta: { delta: { reasoningContent: { text: 'hm' } }, contentBlockIndex: 0 } },
              { contentBlockStart: { start: { toolUse: { toolUseId: 't', name: TOOL_NAME } }, contentBlockIndex: 1 } },
              {
                contentBlockDelta: {
                  delta: { toolUse: { input: '{"item":"AB-1234","warehouse":"north"}' } },
                  contentBlockIndex: 1,
                },
              },
              { messageStop: { stopReason: 'tool_use' } },
            ]
      return { stream: (async function* () { yield* events })() }
    },
  }
}

describe('the test', () => {
  test('sends what chat will: no reasoning, and a text result', async () => {
    const fake = model()
    const results = await testTools(fake as never, [first], 4096, () => 900_000)
    expect(results[0]).toMatchObject({ usable: true, calls: 3 })
    const second = JSON.stringify(fake.sent[1]!.messages)
    expect(second).not.toContain('reasoningContent')
    expect(second).toContain(JSON.stringify({ text: JSON.stringify({ units: TOOL_ANSWER }) }))
  })

  test('starts nothing without time to finish, and stops a model at its first failure', async () => {
    const fake = model()
    await expect(testTools(fake as never, CHOICES, 4096, () => STORE_MARGIN_MS + MIN_START_MS - 1)).resolves.toEqual([])
    expect(fake.sent).toEqual([])
    await expect(testTools(model(true) as never, levels, 4096, () => 900_000)).resolves.toHaveLength(1)
  })
})
