import { describe, expect, test } from 'vitest'
import { defaultOf } from '../src/models/default'

const SUPER = 'nvidia.nemotron-super-3-120b'
const NEXT = 'nvidia.nemotron-4-super'
const ULTRA = 'nvidia.nemotron-ultra-3'
const NANO = 'nvidia.nemotron-nano-3-30b'
const GPT = 'openai.gpt-oss-120b-1:0'
const GPT_SMALL = 'openai.gpt-oss-20b-1:0'
const GEMMA = 'google.gemma-3-12b-it'

const offered = (...ids: string[]) => ids.map((id) => ({ id, name: id }))

describe('the default model', () => {
  test.each([
    ['Super over every other', [GEMMA, GPT, NANO, ULTRA, SUPER], SUPER],
    ['then Ultra', [GEMMA, GPT, NANO, ULTRA], ULTRA],
    ['then Nano', [GEMMA, GPT, NANO], NANO],
    ['then gpt-oss, the larger one', [GEMMA, GPT_SMALL, GPT], GPT],
    ['then whatever is first', [GEMMA, 'qwen.qwen3-32b-v1:0'], GEMMA],
    ['nothing when nothing is offered', [], undefined],
  ])('is %s', (_, ids, expected) => {
    expect(defaultOf(offered(...ids))).toBe(expected)
  })

  test('passes to a newer model of the same size by itself', () => {
    const released = { [SUPER]: '2026-03-11T00:00:00.000Z', [NEXT]: '2027-01-01T00:00:00.000Z' }
    expect(defaultOf(offered(SUPER, NEXT), released)).toBe(NEXT)
  })

  test('does not pass to a newer model of a smaller size', () => {
    expect(defaultOf(offered(NANO, SUPER), { [NANO]: '2027-01-01T00:00:00.000Z' })).toBe(SUPER)
  })
})
