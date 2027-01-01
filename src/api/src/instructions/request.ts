import { hasOnly } from '../conversations/format'
import { isStyle, type Style } from '../chat/instructions'
import { HIDDEN } from '../memory/request'

export interface InstructionsRequest {
  text: string
  enabled: boolean
  /** Absent from a tab loaded before #298: what is saved is then kept. */
  about?: string
  style?: Style | ''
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
  if (!hasOnly(parsed as Record<string, unknown>, ['text', 'enabled', 'about', 'style', 'updatedAt'])) return null
  const { text, enabled, about, style, updatedAt } = parsed as Record<string, unknown>
  // The two boxes share one limit, so that the largest request is no larger (#298).
  if (typeof text !== 'string' || HIDDEN.test(text)) return null
  if (about !== undefined && (typeof about !== 'string' || HIDDEN.test(about))) return null
  if (text.length + (about?.length ?? 0) > maxChars) return null
  if (style !== undefined && style !== '' && !isStyle(style)) return null
  if (typeof enabled !== 'boolean') return null
  if (updatedAt !== undefined && (typeof updatedAt !== 'string' || updatedAt.length > 40)) return null
  // Something has to be saved. An absent field may keep something that is.
  const empty = text.trim() === '' && about?.trim() === '' && style === ''
  const oldEmpty = text.trim() === '' && (about === undefined || style === undefined)
  if (empty || oldEmpty) return null
  return {
    text: text.trim(),
    enabled,
    ...(about !== undefined && { about: about.trim() }),
    ...(style !== undefined && { style }),
    ...(updatedAt !== undefined && { updatedAt }),
  }
}
