// "Remember ..." opens Add to memory (#165) with the user's own words. Plain
// matching in the browser: nothing is saved by it, and no model is involved.
const ASKS = /^\s*(?:please\s+)?remember\b(\s+(?:this|that)\b)?[\s:,.\-–—]*/i

/** The text to offer as a memory, or null if the message does not ask for one. */
export function toRemember(message: string): string | null {
  const match = ASKS.exec(message)
  if (!match || message.trim().endsWith('?')) return null
  const [asked, pointing] = match
  const rest = message.slice(asked.length).trim()
  // "Remember when..." recalls something. "Remember that if..." asks to keep it.
  if (!pointing && /^(when|how|what|where|why|who|if)\b/i.test(rest)) return null
  // "Remember to..." reads wrongly without its first word.
  if (!pointing && /^to\b/i.test(rest)) return message.trim()
  return rest || null
}
