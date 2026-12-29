/**
 * The half-finished reply a browser sends back to continue it (#150), and the
 * limits on it. Only its shape is checked here; approval.ts checks that the
 * server wrote it.
 */
export const MAX_CALLS = 5
export const MAX_INPUT_BYTES = 2 * 1024
export const MAX_RESULT_BYTES = 8 * 1024
export const MAX_RESULTS_BYTES = 24 * 1024
export const MAX_SERVERS = 10
const MAX_TEXT_CHARS = 20_000

export interface Call {
  id: string
  server: string
  tool: string
  input: Record<string, unknown>
  /** Why it will not be run. The user is not asked about it. */
  refused?: string
}

export interface Result {
  id: string
  status: 'ran' | 'denied' | 'failed'
  text: string
}

/** One answer from the model that asked for tools. The last one has no results yet. */
export interface Step {
  text: string
  calls: Call[]
  results?: Result[]
}

export interface ToolRun {
  steps: Step[]
  decisions: Record<string, 'approve' | 'deny'>
  state: string
}

/** Sizes are of the JSON as sent, since escaping makes text longer. */
export const jsonBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8')

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const hasOnly = (value: Record<string, unknown>, keys: string[]) => Object.keys(value).every((key) => keys.includes(key))
const isId = (value: unknown): value is string => typeof value === 'string' && /^[\w.:-]{1,64}$/.test(value)

function readCall(value: unknown): Call | null {
  if (!isRecord(value) || !hasOnly(value, ['id', 'server', 'tool', 'input', 'refused'])) return null
  const { id, server, tool, input, refused } = value
  if (!isId(id) || typeof server !== 'string' || typeof tool !== 'string' || !isRecord(input)) return null
  if (refused !== undefined && typeof refused !== 'string') return null
  if (jsonBytes(input) > MAX_INPUT_BYTES) return null
  return { id, server, tool, input, ...(refused !== undefined && { refused }) }
}

function readResult(value: unknown): Result | null {
  if (!isRecord(value) || !hasOnly(value, ['id', 'status', 'text'])) return null
  const { id, status, text } = value
  if (!isId(id) || (status !== 'ran' && status !== 'denied' && status !== 'failed')) return null
  if (typeof text !== 'string' || jsonBytes(text) > MAX_RESULT_BYTES) return null
  return { id, status, text }
}

function readList<T>(value: unknown, read: (item: unknown) => T | null): T[] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_CALLS) return null
  const items = value.map(read)
  return items.every((item) => item !== null) ? (items as T[]) : null
}

export function readToolRun(value: unknown): ToolRun | null {
  if (!isRecord(value) || !hasOnly(value, ['steps', 'decisions', 'state'])) return null
  const { steps, decisions, state } = value
  if (typeof state !== 'string' || !isRecord(decisions) || !Array.isArray(steps)) return null
  if (steps.length < 1 || steps.length > MAX_CALLS) return null

  const read: Step[] = []
  const ids = new Set<string>()
  let calls = 0
  for (const [index, step] of steps.entries()) {
    const waiting = index === steps.length - 1
    if (!isRecord(step) || !hasOnly(step, waiting ? ['text', 'calls'] : ['text', 'calls', 'results'])) return null
    if (typeof step.text !== 'string' || step.text.length > MAX_TEXT_CHARS) return null
    const asked = readList(step.calls, readCall)
    if (!asked) return null
    calls += asked.length
    for (const { id } of asked) ids.add(id)
    if (waiting) {
      read.push({ text: step.text, calls: asked })
      continue
    }
    const results = readList(step.results, readResult)
    if (!results || results.length !== asked.length || !results.every(({ id }, i) => id === asked[i]!.id)) return null
    read.push({ text: step.text, calls: asked, results })
  }
  if (calls > MAX_CALLS || ids.size !== calls) return null

  // One decision for each call the user was asked about, and no others.
  const asked = read.at(-1)!.calls.filter((call) => call.refused === undefined)
  const chosen = Object.entries(decisions)
  if (chosen.length !== asked.length) return null
  if (!asked.every(({ id }) => decisions[id] === 'approve' || decisions[id] === 'deny')) return null
  return { steps: read, decisions: decisions as ToolRun['decisions'], state }
}
