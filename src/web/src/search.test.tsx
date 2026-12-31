// Web search in the app (#243, docs/web-search-design.md), against a stand-in for
// the API. What the API itself checks is tested in src/api.
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import axe from 'axe-core'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { App } from './App'
import { domainOf } from './chat/sources'
import type { SavedMessage } from './conversations/api'
import { LIST } from './test/models'
import { hideWelcome } from './test/welcome'

const apiUrl = 'https://abc123.execute-api.us-east-1.amazonaws.com/dev'
const account = { label: 'demo', onSignOut: () => {}, getAccessToken: () => 'access', getIdToken: () => 'id' }
const models = { ...LIST, added: LIST.added.map((model) => ({ ...model, tools: true })), webSearch: true }
const NOTICE =
  "Web search is not covered by Zero Data Retention. Your search query is sent to AWS's web search service, and AWS does not say how long it keeps it. This app still does not store your conversation."

const QUERY = 'weather "today" in Springfield'
const call = { id: 'c1', server: 'web-search', tool: 'WebSearch', input: { query: QUERY } }
const SOURCES = [
  { url: 'https://weather.example.com/springfield?d=1', title: 'Springfield\u202e <img src=x>', publishedDate: '2026-12-29' },
  { url: 'https://accounts.example.com.evil.test/a', title: '[click](https://evil.test)' },
]
const PASSED = SOURCES.map((source, index) => (index === 0 ? { ...source, checked: true } : source))
const SNIPPET = 'Web search results.\n\n> private snippet ![i](https://evil.test/p.png)'
const usage = { inputTokens: 10, outputTokens: 5 }

const asks = [
  { type: 'tool_calls', calls: [call], state: 'signed' },
  { type: 'done', stopReason: 'tool_use', usage },
]
const says = (text: string) => [
  { type: 'delta', text },
  { type: 'done', stopReason: 'end_turn', usage },
]
const found = [
  { type: 'tool_result', id: 'c1', status: 'ran', text: SNIPPET, truncated: true, sources: SOURCES },
  ...says('Sunny, says [this page](https://evil.test/x).'),
]

let replies: object[][]
let stored: SavedMessage[] | null
const json = (body: object) => new Response(JSON.stringify(body))
const memory = { id: 'm1', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', text: 'I live in Springfield', verified: true }
const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
  if (url.endsWith('/chat')) return new Response(replies.shift()!.map((event) => `${JSON.stringify(event)}\n`).join(''))
  if (url.endsWith('/memories')) return json({ memories: [memory], limits: { maxMemories: 20, maxChars: 500 } })
  const match = /\/conversations(?:\/(.+))?$/.exec(url)
  if (!match) return json({ sub: 'user-1' })
  if (!match[1]) {
    const conversation = { id: 'one', title: 'Saved one', version: 1, state: 'saved', updatedAt: '2026-12-28T00:00:00Z' }
    return json({ conversations: stored ? [conversation] : [] })
  }
  if (init.method === 'GET') return json({ id: match[1], version: 1, messages: stored })
  stored = (JSON.parse(init.body as string) as { messages: SavedMessage[] }).messages
  return json({ id: match[1], version: 1 })
})
const chats = () => fetchMock.mock.calls.filter(([url]) => url.endsWith('/chat'))
const sent = (n: number) => JSON.parse(chats()[n]![1].body as string) as Record<string, unknown>

beforeEach(() => {
  hideWelcome()
  replies = []
  stored = null
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(window, 'confirm').mockReturnValue(true)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  fetchMock.mockClear()
})

type User = ReturnType<typeof userEvent.setup>
const messages = () => screen.getByRole('log', { name: 'Messages' })
const theSwitch = () => screen.getByRole('switch', { name: 'Web search', hidden: true })
const ask = (user: User, text: string) => user.type(screen.getByRole('textbox', { name: 'Message' }), `${text}{Enter}`)
const approve = () => screen.findByRole('button', { name: 'Approve' })
const done = () => screen.findByRole('button', { name: 'Regenerate' })
const domains = () => [...messages().querySelectorAll('.source-domain')].map((element) => element.textContent)

async function start(turnOn = true) {
  const user = userEvent.setup()
  render(<App models={models} account={account} apiUrl={apiUrl} />)
  await screen.findByRole('button', { name: 'Memory: 1 in use', hidden: true })
  if (turnOn) await user.click(theSwitch())
  return user
}

test('is off until the globe is pressed, which turns it on and says what that means', async () => {
  const user = await start(false)
  expect(theSwitch()).not.toBeChecked()
  expect(screen.queryByRole('status', { name: 'Web search notice' })).not.toBeInTheDocument()

  const globe = screen.getByRole('button', { name: 'Web search is off. Details' })
  await user.click(globe)
  expect(theSwitch()).toBeChecked()
  expect(globe).toHaveAccessibleName('Web search is on. Details')
  expect(globe).toHaveTextContent('Search')
  const notice = screen.getByRole('status', { name: 'Web search notice' })
  expect(notice).toBeVisible()
  expect(notice).toHaveTextContent(NOTICE)
  expect(notice).toHaveTextContent('Web results may be wrong or hostile. Memories are off while search is on.')
  expect(screen.getByRole('button', { name: 'Memory: off while searching', hidden: true })).toBeInTheDocument()

  // Going back to the message box puts the panel away, and search stays on.
  await user.click(screen.getByRole('textbox', { name: 'Message' }))
  expect(notice).not.toBeVisible()
  expect(theSwitch()).toBeChecked()

  // A later press only opens the panel, where the switch turns it off.
  await user.click(globe)
  await user.click(theSwitch())
  expect(theSwitch()).not.toBeChecked()
  await user.click(globe)
  await user.click(globe)
  expect(theSwitch()).not.toBeChecked()

  await user.click(screen.getByRole('button', { name: 'New chat' }))
  expect(theSwitch()).not.toBeChecked()
})

test.each([
  ['search is not offered', { ...models, webSearch: undefined }],
  ['the model cannot use tools', { ...models, added: LIST.added }],
])('has no switch when %s', (_, list) => {
  render(<App models={list} account={account} apiUrl={apiUrl} />)
  expect(screen.queryByRole('switch', { name: 'Web search', hidden: true })).not.toBeInTheDocument()
})

test('sends no memory and no ID token while search is on', async () => {
  replies = [says('Hi'), says('Hello')]
  const user = await start()
  await ask(user, 'One')
  await done()
  expect(sent(0)).toMatchObject({ tools: ['web-search'] })
  expect(sent(0)).not.toHaveProperty('memory')
  expect(chats()[0]![1].headers).not.toHaveProperty('x-id-token')

  await user.click(theSwitch())
  await ask(user, 'Two')
  await screen.findByText('Hello')
  expect(sent(1)).toMatchObject({ memory: true })
  expect(sent(1)).not.toHaveProperty('tools')
})

test('writes links out in a reply made with search on, even if nothing was searched', async () => {
  replies = [says('See [here](https://evil.test/x) and https://evil.test/y ![i](https://evil.test/p.png)')]
  const user = await start()
  await ask(user, 'One')
  await done()
  expect(within(messages()).queryByRole('link')).not.toBeInTheDocument()
  expect(messages()).toHaveTextContent('here (https://evil.test/x)')
  expect(messages().querySelector('img')).toBeNull()
})

test('shows the exact query, sends nothing until approved, then lists the sources', async () => {
  replies = [asks, found]
  const user = await start()
  await ask(user, 'Weather?')
  await approve()
  expect(chats()).toHaveLength(1)
  expect(messages().querySelector('.tool-text')!.textContent).toBe(QUERY)
  // Not ended yet, so nothing to say about usage.
  expect(messages().querySelector('.message-usage')).toBeNull()
  expect(messages()).toHaveTextContent("Goes to AWS's web search service, outside Zero Data Retention.")

  await user.click(await approve())
  await done()
  expect(sent(1)).toMatchObject({ toolRun: { decisions: { c1: 'approve' }, state: 'signed' } })

  // Folded until asked for (#263), the site first, and nothing to click.
  expect(domains()).toEqual(['weather.example.com', 'accounts.example.com.evil.test'])
  const items = messages().querySelectorAll('.sources li')
  expect(items[0]!.firstElementChild).toHaveClass('source-domain')
  expect(items[0]!.closest('details')).not.toHaveAttribute('open')
  expect(within(messages()).getByText('Sources (2)')).toBeVisible()
  expect(items[0]).toHaveTextContent('Springfield\\u{202e} <img src=x>')
  expect(items[0]).toHaveTextContent('Published 2026-12-29')
  expect(items[1]).toHaveTextContent('[click](https://evil.test)')
  expect(within(messages()).queryByRole('link')).not.toBeInTheDocument()
  expect(messages().querySelector('img')).toBeNull()
  expect(messages()).toHaveTextContent('this page (https://evil.test/x)')
  expect((await axe.run(document.body, { rules: { 'color-contrast': { enabled: false } } })).violations).toEqual([])
})

test('copies a reply with its sources', async () => {
  replies = [asks, found]
  const user = await start()
  const write = vi.spyOn(navigator.clipboard, 'writeText')
  await ask(user, 'Weather?')
  await user.click(await approve())
  await done()
  await user.click(within(messages()).getAllByRole('button', { name: 'Copy message' }).at(-1)!)
  const copied = write.mock.calls[0]![0]
  expect(copied).toContain('Sunny, says [this page]')
  expect(copied).toContain(`Sources for the search "${QUERY}":`)
  expect(copied).toContain(`1. weather.example.com - Springfield\\u{202e} <img src=x> - published 2026-12-29\n   ${SOURCES[0]!.url}`)
  expect(copied).toContain(SOURCES[1]!.url)
  expect(copied).not.toContain('private snippet')
})

test('sends sources and a reached limit back as they came when the reply goes on', async () => {
  const second = { ...call, id: 'c2' }
  const third = { ...call, id: 'c3' }
  replies = [
    asks,
    [found[0]!, { type: 'tool_calls', calls: [second], state: 'signed-2' }, { type: 'done', stopReason: 'tool_use', usage }],
    [
      { type: 'tool_result', id: 'c2', status: 'failed', text: "Not run: today's search limit is reached.", truncated: false, limit: 'day' },
      { type: 'tool_calls', calls: [third], state: 'signed-3' },
      { type: 'done', stopReason: 'tool_use', usage },
    ],
    says('I could not search again.'),
  ]
  const user = await start()
  await ask(user, 'Weather?')
  await user.click(await approve())
  // Listed already while the next one waits.
  await waitFor(() => expect(chats()).toHaveLength(2))
  await approve()
  expect(domains()).toHaveLength(2)
  await user.click(await approve())
  await screen.findByText("Today's search limit is reached.")
  await user.click(await approve())
  await done()

  const { steps } = sent(3).toolRun as { steps: { results?: object[] }[] }
  expect(steps[0]!.results).toEqual([{ id: 'c1', status: 'ran', text: SNIPPET, sources: SOURCES }])
  expect(steps[1]!.results).toEqual([
    { id: 'c2', status: 'failed', text: "Not run: today's search limit is reached.", limit: 'day' },
  ])
})

test('saves the query and links only, and shows them again with search off', async () => {
  replies = [asks, found, says('Again [there](https://evil.test/z)')]
  const user = await start()
  await user.click(screen.getByRole('switch', { name: 'Zero Data Retention', hidden: true }))
  await ask(user, 'Weather?')
  await user.click(await approve())
  await waitFor(() => expect(stored).toHaveLength(2))
  expect(stored![1]!.parts[0]).toEqual({
    type: 'tool',
    server: 'web-search',
    tool: 'WebSearch',
    input: { query: QUERY },
    status: 'ran',
    result: '',
    sources: SOURCES.map(({ url, title }) => ({ url, title })),
  })
  expect(JSON.stringify(stored)).not.toMatch(/private snippet|publishedDate|2026-12-29/)

  await user.click(screen.getByRole('button', { name: 'New chat' }))
  await user.click(screen.getByRole('button', { name: 'Saved conversations' }))
  await user.click(await screen.findByRole('button', { name: 'Open Saved one' }))
  await within(messages()).findByText(/Sunny/)
  expect(theSwitch()).not.toBeChecked()
  expect(messages().querySelector('.tool-text')!.textContent).toBe(QUERY)
  expect(messages()).toHaveTextContent("The results' text is not kept in a saved conversation.")
  expect(domains()).toEqual(['weather.example.com', 'accounts.example.com.evil.test'])
  expect(within(messages()).queryByRole('link')).not.toBeInTheDocument()

  // A later reply can repeat what the web said, so its links are written out too.
  await ask(user, 'And now?')
  await screen.findByText(/Again/)
  expect(sent(2)).not.toHaveProperty('tools')
  expect(within(messages()).queryByRole('link')).not.toBeInTheDocument()
})

test('saves a search that was not allowed with an empty source list, as the API requires', async () => {
  replies = [asks, [{ type: 'tool_result', id: 'c1', status: 'denied', text: 'Not approved.' }, ...says('I did not search.')]]
  const user = await start()
  await user.click(screen.getByRole('switch', { name: 'Zero Data Retention', hidden: true }))
  await ask(user, 'Weather?')
  await user.click(await screen.findByRole('button', { name: "Don't allow" }))
  await waitFor(() => expect(stored).toHaveLength(2))
  expect(stored![1]!.parts[0]).toMatchObject({ status: 'denied', result: '', sources: [] })
  expect(messages().querySelector('.sources')).toBeNull()
})

test('names the site an address really goes to', () => {
  expect(domainOf('https://good.example@evil.test/a')).toBe('evil.test')
  expect(domainOf('https://ex\u0430mple.com/')).toBe('xn--exmple-4nf.com')
  expect(domainOf('javascript:alert(1)')).toBe('Unknown site')
  expect(domainOf('not an address')).toBe('Unknown site')
})

test('links only a source whose site was checked, and not once saved and reopened', async () => {
  replies = [asks, [{ ...found[0]!, sources: PASSED, dropped: 2 }, ...found.slice(1)], says('Again')]
  const user = await start()
  await user.click(screen.getByRole('switch', { name: 'Zero Data Retention', hidden: true }))
  await ask(user, 'Weather?')
  await user.click(await approve())
  await done()
  const links = within(messages()).getAllByRole('link')
  expect(links).toHaveLength(1)
  expect(links[0]).toHaveAttribute('href', SOURCES[0]!.url)
  expect(links[0]).toHaveTextContent(SOURCES[0]!.url)
  expect(links[0]).toHaveAttribute('rel', 'noopener noreferrer')
  const items = messages().querySelectorAll('.sources li')
  expect(items[0]).not.toHaveTextContent('Not checked')
  expect(items[1]).toHaveTextContent('Not checked')
  expect(messages()).toHaveTextContent('That does not mean it is safe.')
  expect(messages()).toHaveTextContent('2 results were removed by the site check.')
  expect((await axe.run(document.body, { rules: { 'color-contrast': { enabled: false } } })).violations).toEqual([])

  await waitFor(() => expect(stored).toHaveLength(2))
  expect(JSON.stringify(stored)).not.toMatch(/checked|dropped/)
  await user.click(screen.getByRole('button', { name: 'New chat' }))
  await user.click(screen.getByRole('button', { name: 'Saved conversations' }))
  await user.click(await screen.findByRole('button', { name: 'Open Saved one' }))
  await within(messages()).findByText(/Sunny/)
  expect(within(messages()).queryByRole('link')).not.toBeInTheDocument()
  expect(messages().querySelectorAll('.source-unchecked')).toHaveLength(2)
})

test('sends the mark and the count back as they came', async () => {
  const second = { ...call, id: 'c2' }
  replies = [
    asks,
    [{ ...found[0]!, sources: PASSED, dropped: 1 }, { type: 'tool_calls', calls: [second], state: 'signed-2' }, { type: 'done', stopReason: 'tool_use', usage }],
    says('Done.'),
  ]
  const user = await start()
  await ask(user, 'Weather?')
  await user.click(await approve())
  await waitFor(() => expect(chats()).toHaveLength(2))
  await user.click(await approve())
  await done()
  const { steps } = sent(2).toolRun as { steps: { results?: object[] }[] }
  expect(steps[0]!.results).toEqual([{ id: 'c1', status: 'ran', text: SNIPPET, sources: PASSED, dropped: 1 }])
})

test('shows a refused site as one short line, counts nothing, and never resends it', async () => {
  const message = "That site isn't allowed here, so I didn't search for it."
  replies = [[{ type: 'done', stopReason: 'blocked_site', message }], says('Sunny.')]
  const user = await start()
  await ask(user, 'a movie from thepiratebay.org')
  expect(await screen.findByText(message)).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument()
  expect(messages()).not.toHaveTextContent(/usage|tokens/i)

  await ask(user, 'the weather')
  await screen.findByText('Sunny.')
  expect(sent(1).messages).toEqual([{ role: 'user', content: 'the weather' }])
})

test('ends a reply whose next search is refused with the same line, and its usage', async () => {
  replies = [[{ type: 'done', stopReason: 'blocked_site', message: 'Not allowed here.', usage }]]
  const user = await start()
  await ask(user, 'pirate movies')
  expect(await screen.findByText('Not allowed here.')).toBeInTheDocument()
  expect(messages()).toHaveTextContent('10 input tokens')
})
