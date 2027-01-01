// Asks for a short title for a saved conversation (#56). The server picks the
// model and the limits. Any failure gives null: the conversation then keeps the
// start of its first message, and nothing is said.
import type { Spend } from './usage'

/** Above the server's longest wait (infra/dev/variables.tf). */
const TIMEOUT_MS = 35_000
/** The server cuts it further, and refuses more than this. */
const SENT_CHARS = 4_000

export interface Exchange {
  user: string
  reply: string
}

export interface Titled {
  title: string
  /** What it cost, if the server could count it. */
  spend?: Spend
}

export async function requestTitle(
  apiUrl: string,
  token: string,
  { user, reply }: Exchange,
  session: string,
): Promise<Titled | null> {
  try {
    const response = await fetch(`${apiUrl}/chat`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ title: { user: user.slice(0, SENT_CHARS), reply: reply.slice(0, SENT_CHARS) }, session }),
      credentials: 'omit',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!response.ok) return null
    const { title, model, effort, usage, costUsd } = ((await response.json()) ?? {}) as Record<string, unknown>
    if (typeof title !== 'string' || !title) return null
    const { inputTokens: input, outputTokens: output } = (usage ?? {}) as Record<string, unknown>
    if (typeof model !== 'string' || typeof input !== 'number' || typeof output !== 'number') return { title }
    return {
      title,
      spend: {
        replyId: crypto.randomUUID(),
        model,
        ...(typeof effort === 'string' && { effort }),
        tokens: { input, output },
        ...(typeof costUsd === 'number' && costUsd >= 0 && { costUsd }),
      },
    }
  } catch {
    return null
  }
}
