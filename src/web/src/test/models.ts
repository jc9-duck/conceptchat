/** A list from GET /models, as tests of the app pass it in. */
import type { Availability } from '../chat/availability'

const model = (id: string, name: string, provider: string, input: number, output: number, efforts?: string[]) => ({
  id,
  name,
  provider,
  price: { inputUsdPerMillion: input, outputUsdPerMillion: output },
  ...(efforts && { efforts }),
})

export const NEMOTRON = model(
  'nvidia.nemotron-super-3-120b',
  'NVIDIA Nemotron 3 Super 120B',
  'NVIDIA',
  0.15,
  0.65,
  ['none', 'low', 'medium', 'high'],
)
export const GPT_120 = model('openai.gpt-oss-120b-1:0', 'OpenAI gpt-oss-120b', 'OpenAI', 0.15, 0.6, ['low', 'medium', 'high'])
export const GPT_20 = model('openai.gpt-oss-20b-1:0', 'OpenAI gpt-oss-20b', 'OpenAI', 0.07, 0.3, ['low', 'medium', 'high'])
export const QWEN = model('qwen.qwen3-next-80b-a3b', 'Qwen3 Next 80B A3B', 'Qwen', 0.15, 1.2)

export const LIST: Availability = { checkedAt: null, default: NEMOTRON.id, added: [NEMOTRON, GPT_120, GPT_20, QWEN], released: {} }
