import { describe, expect, test } from 'vitest'
import type { GatewayRequest } from '../src/tools/gateway'
import { checkSearch, QUERY, RESULTS, SEARCH_TOOL } from '../src/tools/search-check'

const listed = { name: SEARCH_TOOL, inputSchema: { properties: { query: {}, maxResults: {} } } }
const found = { text: 'SNIPPET', url: 'https://docs.example.com/a', title: 'A page', publishedDate: '2026-01-01' }

function fake(call: Record<string, unknown>, tools: object[] = [listed]) {
  const sent: object[] = []
  const request: GatewayRequest = async (method, params) => {
    if (method === 'tools/list') return { result: { tools }, bytes: 1 }
    sent.push(params)
    return { result: call, bytes: 1 }
  }
  return { request, sent }
}

const reply = (results: unknown) => ({ content: [{ type: 'text', text: JSON.stringify({ id: '1', results }) }] })

async function run(call: Record<string, unknown>, blocked: string[] = [], tools?: object[]) {
  const lines: string[] = []
  const { request, sent } = fake(call, tools)
  const passed = await checkSearch(request, (line) => lines.push(line), blocked)
  return { passed, sent, output: lines.join('\n') }
}

describe('the web search check (#241)', () => {
  test('searches once for the fixed query and prints citations, not result text', async () => {
    const { passed, sent, output } = await run(reply([found]))

    expect(passed).toBe(true)
    expect(sent).toEqual([{ name: 'web-search___WebSearch', arguments: { query: QUERY, maxResults: RESULTS } }])
    expect(output).toContain('https://docs.example.com/a')
    expect(output).toContain('A page')
    expect(output).not.toContain('SNIPPET')
  })

  test('does not search if the tool is not listed', async () => {
    const { passed, sent } = await run(reply([found]), [], [{ name: 'aws-docs___x' }])

    expect(passed).toBe(false)
    expect(sent).toEqual([])
  })

  test.each([
    ['a tool error', { isError: true, content: [{ type: 'text', text: 'AccessDenied' }] }],
    ['text that is not JSON', { content: [{ type: 'text', text: 'hello' }] }],
    ['no results', reply([])],
    ['more results than asked for', reply(Array(RESULTS + 1).fill(found))],
    ['a result without an address', reply([{ text: 'x' }])],
    ['an address that is not a web address', reply([{ ...found, url: 'javascript:alert(1)' }])],
    ['a result without text', reply([{ url: found.url }])],
  ])('fails on %s', async (_name, call) => {
    expect((await run(call)).passed).toBe(false)
  })

  test('fails on a blocked domain or its subdomain, and not on a lookalike', async () => {
    expect((await run(reply([found]), ['example.com'])).passed).toBe(false)
    expect((await run(reply([found]), ['docs.example.com'])).passed).toBe(false)
    expect((await run(reply([found]), ['ample.com'])).passed).toBe(true)
  })

  test('strips terminal escape codes from what a result says', async () => {
    const { output } = await run(reply([{ ...found, title: 'a\u001b[2Jb' }]))

    expect(output).not.toContain('\u001b')
  })
})
