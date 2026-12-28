// GET /models: what the daily check hides (#154) and adds (#162). Any failure
// leaves the catalog as it is.
import type { Added, Hidden } from './catalog'

export interface Availability {
  checkedAt: string | null
  hidden: Hidden[]
  added: Added[]
  /** When models arrived on Bedrock, by ID. */
  released: Record<string, string>
}

const TIMEOUT_MS = 15_000

const isHidden = (entry: unknown): entry is Hidden => {
  const { model, effort } = (entry ?? {}) as Record<string, unknown>
  return typeof model === 'string' && (effort === null || typeof effort === 'string')
}

const isAdded = (entry: unknown): entry is Added => {
  const { id, name, provider, price } = (entry ?? {}) as Record<string, unknown>
  const { inputUsdPerMillion: input, outputUsdPerMillion: output } = (price ?? {}) as Record<string, unknown>
  return [id, name, provider].every((value) => typeof value === 'string') && typeof input === 'number' && typeof output === 'number'
}

export async function fetchAvailability(apiUrl: string, token: string): Promise<Availability | null> {
  try {
    const response = await fetch(`${apiUrl}/models`, {
      headers: { authorization: `Bearer ${token}` },
      cache: 'no-store',
      credentials: 'omit',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!response.ok) return null
    const { checkedAt, hidden, added = [], released } = ((await response.json()) ?? {}) as Record<string, unknown>
    if (!Array.isArray(hidden) || !hidden.every(isHidden)) return null
    const when = typeof checkedAt === 'string' && !Number.isNaN(Date.parse(checkedAt)) ? checkedAt : null
    const dates = Object.entries((released ?? {}) as object).filter(([, value]) => typeof value === 'string')
    return {
      checkedAt: when,
      hidden,
      added: Array.isArray(added) && added.every(isAdded) ? added : [],
      released: Object.fromEntries(dates) as Record<string, string>,
    }
  } catch {
    return null
  }
}
