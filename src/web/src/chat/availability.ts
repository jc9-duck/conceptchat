// GET /models: the models the daily check passed (#154, #171). Any failure
// gives null, and the app says the list could not be loaded.
import { codeFor, recordFailure } from '../diagnostics/log'
import type { Added } from './catalog'
import type { ToolServer } from './tools'

export interface Availability {
  checkedAt: string | null
  added: Added[]
  /** The model that starts selected, as the server picked it (#173). */
  default?: string
  /** When models arrived on Bedrock, by ID. */
  released: Record<string, string>
  /** MCP servers that can be turned on, while tools are on (#150). */
  toolServers?: ToolServer[]
  /** What the server records of a chat (#254). Missing if it did not say. */
  usageRecords?: 'metadata' | 'strict'
  /** Web search can be turned on (#243). */
  webSearch?: boolean
  /** Saved conversations are named by a model (#56). */
  titles?: boolean
  /** What is left to spend (#228). Missing for an account with no limit. */
  budget?: { leftUsd: number; ofUsd: number }
}

const TIMEOUT_MS = 15_000

const isAdded = (entry: unknown): entry is Added => {
  const { id, name, provider, price, efforts = [] } = (entry ?? {}) as Record<string, unknown>
  const { inputUsdPerMillion: input, outputUsdPerMillion: output } = (price ?? {}) as Record<string, unknown>
  if (!Array.isArray(efforts) || !efforts.every((level) => typeof level === 'string')) return false
  return [id, name, provider].every((value) => typeof value === 'string') && typeof input === 'number' && typeof output === 'number'
}

export async function fetchAvailability(apiUrl: string, token: string): Promise<Availability | null> {
  let response: Response | undefined
  const fail = () => {
    recordFailure('GET', '/models', codeFor(response), response)
    return null
  }
  try {
    response = await fetch(`${apiUrl}/models`, {
      headers: { authorization: `Bearer ${token}` },
      // No cache mode: 'no-store' also stops the browser reusing the preflight.
      // The API's answers say no-store themselves.
      credentials: 'omit',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!response.ok) return fail()
    const { checkedAt, added, released, toolServers, webSearch, titles, default: preferred, usageRecords, budget } = ((await response.json()) ?? {}) as Record<string, unknown>
    if (!Array.isArray(added) || !added.every(isAdded)) return fail()
    const when = typeof checkedAt === 'string' && !Number.isNaN(Date.parse(checkedAt)) ? checkedAt : null
    const dates = Object.entries((released ?? {}) as object).filter(([, value]) => typeof value === 'string')
    const servers = (Array.isArray(toolServers) ? toolServers : []).filter(
      (server): server is ToolServer => typeof server?.id === 'string' && typeof server.name === 'string',
    )
    const { leftUsd, ofUsd } = (budget ?? {}) as Record<string, unknown>
    return {
      ...(typeof leftUsd === 'number' && typeof ofUsd === 'number' && { budget: { leftUsd, ofUsd } }),
      ...(servers.length && { toolServers: servers }),
      ...((usageRecords === 'metadata' || usageRecords === 'strict') && { usageRecords }),
      ...(webSearch === true && { webSearch }),
      ...(titles === true && { titles }),
      checkedAt: when,
      added,
      ...(typeof preferred === 'string' && { default: preferred }),
      released: Object.fromEntries(dates) as Record<string, string>,
    }
  } catch {
    return fail()
  }
}
