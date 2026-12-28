// GET /models: what the daily check hides (#154). Any failure hides nothing.
import type { Hidden } from './catalog'

export interface Availability {
  checkedAt: string | null
  hidden: Hidden[]
}

const TIMEOUT_MS = 15_000

const isHidden = (entry: unknown): entry is Hidden => {
  const { model, effort } = (entry ?? {}) as Record<string, unknown>
  return typeof model === 'string' && (effort === null || typeof effort === 'string')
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
    const { checkedAt, hidden } = ((await response.json()) ?? {}) as Record<string, unknown>
    if (!Array.isArray(hidden) || !hidden.every(isHidden)) return null
    const when = typeof checkedAt === 'string' && !Number.isNaN(Date.parse(checkedAt)) ? checkedAt : null
    return { checkedAt: when, hidden }
  } catch {
    return null
  }
}
