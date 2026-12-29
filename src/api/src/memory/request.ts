import { hasOnly } from '../conversations/format'

/**
 * Characters that can hide text from the person reading it. The two joiners are
 * left in: emoji and several languages need them.
 */
const HIDDEN = /(?![\n\t\u200c\u200d])[\p{Cc}\p{Cf}\u2028\u2029]/u

export interface MemoryRequest {
  text: string
  /** Present for an edit: the updatedAt the caller last saw. */
  updatedAt?: string
}

/** A memory to save, or null if anything about it is unexpected. */
export function readMemory(body: string | null, isBase64Encoded: boolean, maxChars: number): MemoryRequest | null {
  if (!body || body.length > 16 * 1024) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(isBase64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body)
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null || !hasOnly(parsed as Record<string, unknown>, ['text', 'updatedAt'])) return null
  const { text, updatedAt } = parsed as Record<string, unknown>
  if (typeof text !== 'string' || text.trim() === '' || text.length > maxChars || HIDDEN.test(text)) return null
  if (updatedAt !== undefined && (typeof updatedAt !== 'string' || updatedAt.length > 40)) return null
  return { text: text.trim(), ...(updatedAt !== undefined && { updatedAt }) }
}
