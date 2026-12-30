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

/** A web page a search used (#242). Built by our code from the results, never by the model. */
export interface Source {
  url: string
  /** Empty if the result had none. */
  title: string
  /** YYYY-MM-DD, if the result's date could be read. */
  publishedDate?: string
  /** Its site passed every check (#245): the screen may link it. Never saved. */
  checked?: true
}

/** Limits on a source list. A search asks for at most this many results. */
export const MAX_SOURCES = 10
export const MAX_SOURCE_URL_CHARS = 1_000
export const MAX_TITLE_CHARS = 200

export interface Result {
  id: string
  status: 'ran' | 'denied' | 'failed'
  text: string
  /** On a search that ran. Empty if it gave nothing to cite. */
  sources?: Source[]
  /** Why a search was not run: which cap is reached. */
  limit?: 'day' | 'month'
  /** How many search results were removed by the site check (#245). */
  dropped?: number
}

/** What one result takes of the room for results: its text, and its sources if any. */
export const resultBytes = ({ text, sources }: Pick<Result, 'text' | 'sources'>) =>
  jsonBytes(text) + (sources ? jsonBytes(sources) : 0)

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

function readSource(value: unknown): Source | null {
  if (!isRecord(value) || !hasOnly(value, ['url', 'title', 'publishedDate', 'checked'])) return null
  const { url, title, publishedDate, checked } = value
  if (checked !== undefined && checked !== true) return null
  if (typeof url !== 'string' || url.length > MAX_SOURCE_URL_CHARS) return null
  if (typeof title !== 'string' || title.length > MAX_TITLE_CHARS) return null
  if (publishedDate !== undefined && (typeof publishedDate !== 'string' || publishedDate.length > 10)) return null
  return { url, title, ...(publishedDate !== undefined && { publishedDate }), ...(checked && { checked }) }
}

function readResult(value: unknown): Result | null {
  if (!isRecord(value) || !hasOnly(value, ['id', 'status', 'text', 'sources', 'limit', 'dropped'])) return null
  const { id, status, text, sources, limit, dropped } = value
  if (dropped !== undefined && !(Number.isInteger(dropped) && Number(dropped) >= 1 && Number(dropped) <= MAX_SOURCES)) {
    return null
  }
  if (!isId(id) || (status !== 'ran' && status !== 'denied' && status !== 'failed')) return null
  if (typeof text !== 'string') return null
  if (limit !== undefined && limit !== 'day' && limit !== 'month') return null
  let list: Source[] | undefined
  if (sources !== undefined) {
    if (!Array.isArray(sources) || sources.length > MAX_SOURCES) return null
    const items = sources.map(readSource)
    if (!items.every((item) => item !== null)) return null
    list = items as Source[]
  }
  if (resultBytes({ text, sources: list }) > MAX_RESULT_BYTES) return null
  return {
    id,
    status,
    text,
    ...(list && { sources: list }),
    ...(limit !== undefined && { limit }),
    ...(dropped !== undefined && { dropped: Number(dropped) }),
  }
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
