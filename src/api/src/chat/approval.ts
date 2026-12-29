/**
 * Approval with no state (#150): the browser holds the half-finished reply and
 * sends it back, so the server signs what it sends. Anything changed, or older
 * than ten minutes, fails.
 */
import { createHmac, timingSafeEqual } from 'node:crypto'
import type { Turn } from './limits'
import type { Step } from './tool-steps'

export const APPROVAL_SECONDS = 600

export interface Signed {
  sub: string
  model: string
  effort?: string | null
  servers: string[]
  turns: Turn[]
  steps: Step[]
}

/** One unambiguous encoding: fixed field order, and object keys sorted. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object') {
    const entries = Object.entries(value).filter(([, item]) => item !== undefined)
    entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`
  }
  return JSON.stringify(value)
}

function mac(key: string, expires: number, { sub, model, effort, servers, turns, steps }: Signed) {
  const content = canonical([expires, sub, model, effort ?? null, [...servers].sort(), turns, steps])
  return createHmac('sha256', key).update(content).digest('base64url')
}

export function sign(key: string, signed: Signed, now: Date): string {
  const expires = Math.floor(now.getTime() / 1000) + APPROVAL_SECONDS
  return `${expires}.${mac(key, expires, signed)}`
}

export function verify(key: string, state: string, signed: Signed, now: Date): boolean {
  const match = /^(\d{1,12})\.([A-Za-z0-9_-]{43})$/.exec(state)
  if (!match || Number(match[1]) * 1000 <= now.getTime()) return false
  return timingSafeEqual(Buffer.from(match[2]!), Buffer.from(mac(key, Number(match[1]), signed)))
}
