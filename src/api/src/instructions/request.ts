import { hasOnly } from '../conversations/format'
import { HIDDEN } from '../memory/request'

export interface InstructionsRequest {
  text: string
  enabled: boolean
  /** Present once something is saved: the updatedAt the caller last saw. */
  updatedAt?: string
}

/** Instructions to save, or null if anything about them is unexpected. */
export function readInstructions(
  body: string | null,
  isBase64Encoded: boolean,
  maxChars: number,
): InstructionsRequest | null {
  if (!body || body.length > 32 * 1024) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(isBase64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body)
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null) return null
  if (!hasOnly(parsed as Record<string, unknown>, ['text', 'enabled', 'updatedAt'])) return null
  const { text, enabled, updatedAt } = parsed as Record<string, unknown>
  if (typeof text !== 'string' || text.trim() === '' || text.length > maxChars || HIDDEN.test(text)) return null
  if (typeof enabled !== 'boolean') return null
  if (updatedAt !== undefined && (typeof updatedAt !== 'string' || updatedAt.length > 40)) return null
  return { text: text.trim(), enabled, ...(updatedAt !== undefined && { updatedAt }) }
}
