// Token counts and estimated model cost. Counts are only ever Bedrock's, passed
// on by the API; nothing here estimates them. Held in this tab's memory.
import { infoOf } from './catalog'

export interface Tokens {
  input: number
  output: number
}

/** One request to a model. `tokens` is null when the counts never arrived. */
export interface Spend {
  /** The message ID of the reply it asked for, so it is counted once. */
  replyId: string
  model: string
  effort?: string
  tokens: Tokens | null
}

export const modelOf = infoOf

/** In US dollars, at the price of the model that replied. */
export function costOf(model: string, tokens: Tokens): number | null {
  const price = modelOf(model)?.price
  if (!price) return null
  return (tokens.input * price.inputUsdPerMillion + tokens.output * price.outputUsdPerMillion) / 1_000_000
}

/** The sum of what is known, and how many replies are missing from it. */
export function totalOf(spent: Spend[]) {
  const total = { input: 0, output: 0, cost: 0, known: 0, unknown: 0 }
  for (const { model, tokens } of spent) {
    const cost = tokens && costOf(model, tokens)
    if (!tokens || cost === null) {
      total.unknown++
      continue
    }
    total.known++
    total.input += tokens.input
    total.output += tokens.output
    total.cost += cost
  }
  return total
}

export const formatCount = (count: number) => count.toLocaleString('en-US')

/** Two significant digits below a dollar, so a small cost never reads as zero. */
export const formatCost = (usd: number) =>
  usd.toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
    ...(usd > 0 && usd < 1 ? { minimumSignificantDigits: 2, maximumSignificantDigits: 2 } : {}),
  })

export function formatPercent(part: number, whole: number) {
  const percent = (part / whole) * 100
  return percent > 0 && percent < 0.1 ? 'under 0.1%' : `${percent.toFixed(1)}%`
}
