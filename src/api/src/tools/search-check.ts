/** Checks the Web Search tool behind the Gateway with one search (#241). */
import { listTools, printable } from './check'
import { DEFAULT_TIMEOUT_SECONDS, gatewayName } from './config'
import type { GatewayRequest } from './gateway'

export const SEARCH_TOOL = gatewayName('web-search', 'WebSearch')
/** Fixed and public: nothing about the owner or the project goes out. */
export const QUERY = 'Amazon Bedrock AgentCore Gateway'
export const RESULTS = 5

type SearchResult = { text?: unknown; url?: unknown; title?: unknown; publishedDate?: unknown }

const shown = (value: unknown) => (typeof value === 'string' && value ? printable(value.slice(0, 300)) : '(none)')

function hostOf(url: unknown) {
  if (typeof url !== 'string') return null
  try {
    const parsed = new URL(url)
    return ['http:', 'https:'].includes(parsed.protocol) ? parsed.hostname : null
  } catch {
    return null
  }
}

/** The results in the tool's text, which is JSON, or null if it is not as documented. */
export function readResults(text: string): SearchResult[] | null {
  try {
    const { results } = JSON.parse(text) as { results?: unknown }
    if (!Array.isArray(results)) return null
    return results.every((item) => item && typeof item === 'object') ? (results as SearchResult[]) : null
  } catch {
    return null
  }
}

/**
 * Prints what it finds, and returns whether everything was as expected. Result
 * text is measured but not printed: only the citations are.
 */
export async function checkSearch(request: GatewayRequest, print: (line: string) => void, blocked: string[] = []) {
  const tools = await listTools(request)
  print(`The Gateway offers: ${tools.map((tool) => printable(tool.name)).join(', ') || 'nothing'}`)
  const tool = tools.find((listed) => listed.name === SEARCH_TOOL)
  if (!tool) {
    print(`FAIL: ${SEARCH_TOOL} is not listed`)
    return false
  }
  const inputs = Object.keys((tool.inputSchema?.properties ?? {}) as object)
  print(`Its inputs: ${printable(inputs.join(', '))}`)

  print(`\nSearching once for "${QUERY}"`)
  const started = Date.now()
  const { result, bytes } = await request(
    'tools/call',
    { name: SEARCH_TOOL, arguments: { query: QUERY, maxResults: RESULTS } },
    DEFAULT_TIMEOUT_SECONDS,
  )
  const content = Array.isArray(result.content) ? (result.content as { type?: unknown; text?: unknown }[]) : []
  const text = content.map((part) => (part.type === 'text' && typeof part.text === 'string' ? part.text : '')).join('')
  print(`${((Date.now() - started) / 1000).toFixed(1)} s, ${bytes} bytes`)
  print(`Reply fields: ${printable(Object.keys(result).join(', '))}`)
  print(`Content parts: ${printable(content.map((part) => String(part.type)).join(', '))}`)

  if (result.isError === true) {
    // The one place an error's own text is shown: it says what is not allowed.
    print(`FAIL: the tool reported an error: ${printable(text.slice(0, 500))}`)
    return false
  }
  const results = readResults(text)
  if (!results?.length) {
    print(results ? 'FAIL: no results' : 'FAIL: the text is not JSON with a list of results')
    return false
  }

  let passed = results.length <= RESULTS
  if (!passed) print(`FAIL: asked for ${RESULTS} results, got ${results.length}`)
  for (const [index, found] of results.entries()) {
    const host = hostOf(found.url)
    const size = typeof found.text === 'string' ? Buffer.byteLength(found.text) : 0
    print(`\n[${index + 1}] ${shown(found.title)}`)
    print(`    ${shown(found.url)}`)
    print(`    published ${shown(found.publishedDate)}, ${size} bytes of text`)
    if (!size) {
      passed = false
      print('    FAIL: no text')
    }
    if (!host) {
      passed = false
      print('    FAIL: no web address, so it could not be cited')
    } else if (blocked.some((domain) => host === domain || host.endsWith(`.${domain}`))) {
      passed = false
      print('    FAIL: from a blocked domain')
    }
  }
  print(`\n${passed ? 'ok' : 'FAIL'}: ${results.length} results`)
  return passed
}
