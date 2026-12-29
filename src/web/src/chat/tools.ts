// Tools in a reply (#150): what the API streams about them, and what is sent
// back to continue. Held in memory only; saving them is a later step.

export interface ToolServer {
  id: string
  name: string
}

export interface ToolCall {
  id: string
  server: string
  tool: string
  input: Record<string, unknown>
  /** Why it will not be run. The user is not asked about it. */
  refused?: string
}

export interface ToolResult {
  id: string
  status: 'ran' | 'denied' | 'failed'
  text: string
  truncated?: boolean
}

/** What the model wrote and asked for at one stop, and what came back. */
export interface ToolStep {
  text: string
  calls: ToolCall[]
  results: ToolResult[]
}

export type Decision = 'approve' | 'deny'

export interface ToolRun {
  steps: { text: string; calls: ToolCall[]; results?: Omit<ToolResult, 'truncated'>[] }[]
  decisions: Record<string, Decision>
  state: string
}

export const asked = (calls: ToolCall[]) => calls.filter((call) => call.refused === undefined)

/** The request that continues a reply: the last step waits, so it has no results. */
export const toolRun = (steps: ToolStep[], decisions: ToolRun['decisions'], state: string): ToolRun => ({
  steps: steps.map(({ text, calls, results }, index) =>
    index === steps.length - 1
      ? { text, calls }
      : { text, calls, results: results.map(({ id, status, text }) => ({ id, status, text })) },
  ),
  decisions,
  state,
})

const isText = (value: unknown): value is string => typeof value === 'string'

export function readCalls(value: unknown): ToolCall[] | null {
  if (!Array.isArray(value) || !value.length) return null
  const fits = value.every((call: Partial<ToolCall> | null) => {
    const { id, server, tool, input, refused } = call ?? {}
    return [id, server, tool].every(isText) && typeof input === 'object' && input !== null && (refused === undefined || isText(refused))
  })
  // Kept exactly as sent: the server signed them.
  return fits ? (value as ToolCall[]) : null
}

export function readResult(value: Record<string, unknown>): ToolResult | null {
  const { id, status, text, truncated } = value
  if (!isText(id) || !isText(text)) return null
  if (status !== 'ran' && status !== 'denied' && status !== 'failed') return null
  return { id, status, text, ...(truncated === true && { truncated }) }
}

// The same set as the API's checks. The selectors an emoji uses stay as they are.
const HIDDEN =
  /(?![\n\t]|(?<=\p{Extended_Pictographic})[\ufe0e\ufe0f]|(?<=[0-9#*])\ufe0f(?=\u20e3))[\u{16fe4}\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2028\u2029\u2800\u{13441}\u{13442}\u{1d159}]/gu

/** Characters that can hide or reorder what is shown are written out. */
export const visible = (text: string) =>
  text.replace(HIDDEN, (char) => `\\u{${char.codePointAt(0)!.toString(16)}}`)
