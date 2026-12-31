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
  /** The reply being continued, so that its usage record is one (#254). */
  replyId: string
  model: string
  effort?: string | null
  servers: string[]
  turns: Turn[]
  steps: Step[]
  /** The project whose instructions it is asked with (#284). */
  project?: string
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

function mac(key: string, expires: number, { sub, replyId, model, effort, servers, turns, steps, project }: Signed) {
  const content = canonical([expires, sub, replyId, model, effort ?? null, [...servers].sort(), turns, steps, ...(project ? [project] : [])])
  return createHmac('sha256', key).update(content).digest('base64url')
}

export function sign(key: string, signed: Signed, now: Date): string {
  const expires = Math.floor(now.getTime() / 1000) + APPROVAL_SECONDS
  return `${expires}.${signed.replyId}.${mac(key, expires, signed)}`
}

const STATE = /^(\d{1,12})\.([A-Za-z0-9-]{1,36})\.([A-Za-z0-9_-]{43})$/

/** The reply ID a state names. Trust it only after `verify`. */
export const replyIdOf = (state: string): string | undefined => STATE.exec(state)?.[2]

export function verify(key: string, state: string, signed: Signed, now: Date): boolean {
  const match = STATE.exec(state)
  if (!match || match[2] !== signed.replyId || Number(match[1]) * 1000 <= now.getTime()) return false
  return timingSafeEqual(Buffer.from(match[3]!), Buffer.from(mac(key, Number(match[1]), signed)))
}
