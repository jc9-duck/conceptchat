// The error report (#233): what it records, and what it must never hold.
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import axe from 'axe-core'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { App } from '../App'
import { streamReply } from '../chat/client'
import { LIST } from '../test/models'
import { hideWelcome } from '../test/welcome'
import { getFailures, recordFailure, reportOf } from './log'

const apiUrl = 'https://abc123.execute-api.us-east-1.amazonaws.com/dev'
const account = {
  label: 'person@example.com',
  onSignOut: () => {},
  getAccessToken: () => 'secret-access-token',
  getIdToken: () => 'secret-id-token',
}
const REQUEST_ID = '0f8fad5b-d9cb-469f-a165-70867728950e'
const MEMORY_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7'

/** One line of a report. Anything else in one is a leak. */
const LINE =
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z (GET|PUT|POST|DELETE) \/(me|models|chat|conversations(\/\{id\})?|memories(\/\{id\})?|projects(\/\{id\})?|instructions) (\d{3}|no response) [a-z_]+( request [0-9a-f-]{36})?$/

/** Everything that must not be copied, put wherever a reply could carry it. */
const SECRETS = [
  'secret-message',
  'secret-title',
  'secret-memory',
  'secret-argument',
  'secret-result',
  'secret-server-text',
  'secret-code',
  'secret-access-token',
  'secret-id-token',
  'secret-sub',
  'secret-name',
  'person@example.com',
  MEMORY_ID,
  'execute-api',
  'https://',
]

const json = (status: number, body: object, requestId = REQUEST_ID) =>
  new Response(JSON.stringify(body), { status, headers: { 'x-amzn-requestid': requestId } })
const refused = (status: number, code = 'secret-code') =>
  json(status, { code, message: 'secret-server-text', sub: 'secret-sub', name: 'secret-name' })

const fetchMock = vi.fn(async (url: string, init: RequestInit): Promise<Response> => {
  const method = init.method ?? 'GET'
  const path = url.slice(apiUrl.length)
  if (path === '/me') return refused(500)
  if (path === '/models') throw new Error(`secret-server-text ${url}`)
  if (path === '/chat') {
    const events = [
      { type: 'delta', text: 'secret-result' },
      { type: 'tool_calls', calls: [{ id: 'c1', arguments: 'secret-argument' }], state: 'secret-argument' },
      { type: 'error', code: 'secret-code', message: 'secret-server-text' },
    ]
    return new Response(events.map((event) => `${JSON.stringify(event)}\n`).join(''), {
      // Not the shape of a request ID, so it is left out.
      headers: { 'x-amzn-requestid': 'secret-server-text' },
    })
  }
  if (path === '/memories') {
    const at = '2026-12-28T00:00:00.000Z'
    const memory = { id: MEMORY_ID, createdAt: at, updatedAt: at, text: 'secret-memory', verified: true }
    return json(200, { memories: [memory], limits: { maxMemories: 20, maxChars: 500 } })
  }
  if (path.startsWith('/memories/')) return refused(method === 'PUT' ? 409 : 500)
  if (path === '/conversations') {
    const saved = { id: MEMORY_ID, title: 'secret-title', version: 1, state: 'saved', updatedAt: '2026-12-28T00:00:00.000Z' }
    return json(200, { conversations: [saved] })
  }
  return method === 'GET' ? refused(404, 'not_found') : refused(500)
})

beforeEach(() => {
  hideWelcome()
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(window, 'confirm').mockReturnValue(true)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  fetchMock.mockClear()
})

const panel = () => screen.getByText(/^Recent errors/).closest('details')!
const logged = (entry: string) => waitFor(() => expect(reportOf('v', getFailures())).toContain(entry))

test('there is no panel until something fails', () => {
  render(<App models={LIST} account={account} />)
  expect(screen.queryByText(/^Recent errors/)).not.toBeInTheDocument()
})

test('failures from every route are copied without any of the excluded values', async () => {
  const user = userEvent.setup()
  const { container } = render(<App models={LIST} account={account} apiUrl={apiUrl} />)
  const click = async (name: string | RegExp) => user.click(await screen.findByRole('button', { name }))
  await logged('GET /me 500 failed')
  await logged('GET /models no response network')
  expect(panel()).not.toHaveAttribute('open')

  await user.type(screen.getByRole('textbox', { name: 'Message' }), 'secret-message{Enter}')
  await logged('POST /chat 200 failed')
  await user.click(screen.getByRole('switch', { name: 'Zero Data Retention', hidden: true }))
  await logged('PUT /conversations/{id} 500 failed')
  await click('Saved conversations')
  await click('Open secret-title')
  await logged('GET /conversations/{id} 404 not_found')
  await click('Delete secret-title')
  await logged('DELETE /conversations/{id} 500 failed')
  await user.click(screen.getByRole('button', { name: /^Chat details/ }))
  await click(/^Memory: /)
  await user.type(screen.getByRole('textbox', { name: 'New memory' }), 'secret-memory')
  await click('Save memory')
  await logged('PUT /memories/{id} 409 failed')
  await click('Delete memory 1')
  await logged('DELETE /memories/{id} 500 failed')

  const before = fetchMock.mock.calls.length
  await user.click(screen.getByText(/^Recent errors/))
  await user.click(within(panel()).getByRole('button', { name: 'Copy report' }))
  const copied = await navigator.clipboard.readText()

  const [first, ...lines] = copied.split('\n')
  expect(first).toBe('ConceptChat Development build')
  expect(lines).toHaveLength(getFailures().length)
  for (const line of lines) expect(line).toMatch(LINE)
  for (const secret of SECRETS) expect(copied).not.toContain(secret)
  // No ID of a conversation or memory, whichever this tab made.
  const ids = fetchMock.mock.calls.flatMap(([url]) => /\/(?:conversations|memories)\/(.+)$/.exec(url)?.[1] ?? [])
  expect(ids.length).toBeGreaterThan(0)
  for (const id of ids) expect(copied).not.toContain(id)
  expect(copied).toContain(`GET /me 500 failed request ${REQUEST_ID}`)
  expect(within(panel()).getByText(/GET \/me/)).toHaveTextContent('POST /chat')

  // Nothing is stored or sent.
  expect(fetchMock.mock.calls).toHaveLength(before)
  expect(JSON.stringify([{ ...localStorage }, { ...sessionStorage }])).not.toContain('/chat')
  expect((await axe.run(container, { rules: { 'color-contrast': { enabled: false } } })).violations).toEqual([])
})

test('only the last ten are kept, and odd values are not', () => {
  for (let i = 0; i < 10; i++) recordFailure('GET', '/me', 'failed')
  recordFailure('GET', '/models', 'secret-code', refused(500, 'x'))
  recordFailure('POST', '/chat', 'network', json(502, {}, `${REQUEST_ID} secret-server-text`))

  expect(getFailures()).toHaveLength(10)
  const report = reportOf('v', getFailures())
  expect(report).not.toContain('secret')
  expect(report.split('\n').at(-2)).toContain(`GET /models 500 failed request ${REQUEST_ID}`)
  expect(report.split('\n').at(-1)).toMatch(/POST \/chat 502 network$/)
})

test('stopping a reply is not a failure', async () => {
  const stopped = new AbortController()
  stopped.abort()
  fetchMock.mockRejectedValueOnce(new DOMException('aborted', 'AbortError'))
  const notice = await streamReply({
    apiUrl,
    token: 'secret-access-token',
    turns: [],
    choice: { model: 'm' },
    signal: stopped.signal,
    onText: () => {},
    onUsage: () => {},
  })
  expect(notice).toBe('stopped')
  expect(getFailures()).toEqual([])
})
