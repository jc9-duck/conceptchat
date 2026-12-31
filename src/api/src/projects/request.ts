import { hasOnly } from '../conversations/format'
import { HIDDEN } from '../memory/request'

export const MAX_NAME_CHARS = 60
export interface ProjectRequest {
  name: string
  instructions: string
  /** Present for an edit: the updatedAt the caller last saw. */
  updatedAt?: string
}

/** A project to save, or null if anything about it is unexpected. */
export function readProject(body: string | null, isBase64Encoded: boolean, maxChars: number): ProjectRequest | null {
  if (!body || body.length > 32 * 1024) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(isBase64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body)
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null) return null
  if (!hasOnly(parsed as Record<string, unknown>, ['name', 'instructions', 'updatedAt'])) return null
  const { name, instructions, updatedAt } = parsed as Record<string, unknown>
  if (typeof name !== 'string' || name.trim() === '' || name.length > MAX_NAME_CHARS) return null
  if (HIDDEN.test(name) || /[\n\t]/.test(name)) return null
  // May be empty: a project can be for grouping only.
  if (typeof instructions !== 'string' || instructions.length > maxChars || HIDDEN.test(instructions)) return null
  if (updatedAt !== undefined && (typeof updatedAt !== 'string' || updatedAt.length > 40)) return null
  return { name: name.trim(), instructions: instructions.trim(), ...(updatedAt !== undefined && { updatedAt }) }
}
