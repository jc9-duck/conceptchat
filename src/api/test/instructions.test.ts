import { describe, expect, test } from 'vitest'
import { fitTurns, instructionText, MAX_INSTRUCTION_CHARS } from '../src/chat/instructions'
import { MAX_BODY_BYTES, MAX_TOOL_BODY_BYTES, MAX_USER_CHARS, type Turn } from '../src/chat/limits'

const user = (content: string): Turn => ({ role: 'user', content })
const reply = (content: string): Turn => ({ role: 'assistant', content })
const bytes = (turns: Turn[], text: string) => Buffer.byteLength(JSON.stringify({ messages: turns })) + Buffer.byteLength(text)

describe('instructions', () => {
  test('are told in order and quoted, and nothing is said without any', () => {
    expect(instructionText([], true)).toBe('')
    expect(instructionText([{ label: 'Mine:', text: '' }], true)).toBe('')
    const text = instructionText(
      [
        { label: 'First:', text: 'a\n"b"' },
        { label: 'Second:', text: 'c' },
      ],
      false,
    )
    expect(text).toContain('First: "a\\n\\"b\\""\nSecond: "c"')
    expect(text).not.toContain('tool call')
    expect(instructionText([{ label: 'First:', text: 'a' }], true)).toContain('tool call')
  })

  test('the oldest exchanges make room for them', () => {
    const turns = [user('a'.repeat(4_000)), reply('b'.repeat(20_000)), user('c'), reply('d'.repeat(8_000)), user('e')]
    const text = 'i'.repeat(5_000)
    expect(fitTurns(turns, '')).toBe(turns)
    const kept = fitTurns(turns, text)!
    expect(kept).toEqual(turns.slice(2))
    expect(bytes(kept, text)).toBeLessThanOrEqual(MAX_BODY_BYTES)
    // A tool reply's steps take room too.
    expect(fitTurns(turns, text, MAX_TOOL_BODY_BYTES - 7_000)).toEqual([user('e')])
    expect(fitTurns(turns, text, MAX_TOOL_BODY_BYTES)).toBeNull()
  })

  test('two of the largest and the largest ordinary message fit', () => {
    const full = { label: 'Saved:', text: '漢'.repeat(MAX_INSTRUCTION_CHARS) }
    const text = instructionText([full, full], true)
    expect(fitTurns([user('漢'.repeat(MAX_USER_CHARS))], text)).not.toBeNull()
  })
})
