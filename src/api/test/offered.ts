/** A check that four models passed, at every level, for tests that need a list. */
import { choicesOf } from '../src/chat/catalog'
import type { Status } from '../src/models/status'

export const IDS = [
  'nvidia.nemotron-super-3-120b',
  'openai.gpt-oss-120b-1:0',
  'openai.gpt-oss-20b-1:0',
  'qwen.qwen3-next-80b-a3b',
]
export const CHOICES = IDS.flatMap(choicesOf)

export const passed: Status = {
  checkedAt: '2026-12-25T12:00:00.000Z',
  choices: CHOICES.map(({ modelId, effort }) => ({ model: modelId, effort, failures: 0, hidden: false })),
  found: IDS.map((id) => ({ id, name: id, provider: 'Test', price: { inputUsdPerMillion: 0.1, outputUsdPerMillion: 0.5 } })),
}
