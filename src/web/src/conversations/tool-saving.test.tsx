// Saved tool calls (#150) through the UI, against an in-memory stand-in for the
// API. The API's own checks are tested in src/api.
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { App } from '../App'
import { LIST } from '../test/models'
import { hideWelcome } from '../test/welcome'
import type { SavedMessage } from './api'

const apiUrl = 'https://abc123.execute-api.us-east-1.amazonaws.com/dev'
const account = { label: 'demo', onSignOut: () => {}, getAccessToken: () => 'access', getIdToken: () => 'id' }
const models = {
  ...LIST,
  added: LIST.added.map((model) => ({ ...model, tools: true })),
  toolServers: [{ id: 'aws-docs', name: 'AWS Knowledge' }],
}

const call = (n: number) => ({
  id: `c${n}`,
  server: 'aws-docs',
  tool: 'aws___search_documentation',
  input: { search_phrase: 'gate\u202eways' },
})
const RESULT = '[a](https://evil.example/x) <img src=x>'
const part = (status: string, result: string) => ({
  type: 'tool',
  server: 'aws-docs',
  tool: 'aws___search_documentation',
  input: { search_phrase: 'gate\u202eways' },
  status,
  result,
})

let stored: SavedMessage[] | null
let saveStatus: number
let chats: Record<string, unknown>[]
let replies: object[][]

const json = (status: number, body: object) => new Response(JSON.stringify(body), { status })
const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
  if (url.endsWith('/chat')) {
    chats.push(JSON.parse(init.body as string) as Record<string, unknown>)
    return new Response(replies.shift()!.map((event) => `${JSON.stringify(event)}\n`).join(''))
  }
  const match = /\/conversations(?:\/(.+))?$/.exec(url)
  if (!match) return json(200, { sub: 'user-1' })
  if (!match[1]) {
    const conversation = { id: 'one', title: 'Saved one', version: 1, state: 'saved', updatedAt: '2026-12-28T00:00:00.000Z' }
    return json(200, { conversations: stored ? [conversation] : [] })
  }
  if (init.method === 'GET') return json(200, { id: match[1], version: 1, messages: stored })
  if (saveStatus !== 200) return json(saveStatus, { code: 'invalid_request' })
  stored = (JSON.parse(init.body as string) as { messages: SavedMessage[] }).messages
  return json(200, { id: match[1], version: 1 })
})

const asksFor = (n: number, text: string) => [
  { type: 'delta', text },
  { type: 'tool_calls', calls: [call(n)], state: 'signed' },
  { type: 'done', stopReason: 'tool_use' },
]
const afterTool = (n: number, text: string) => [
  { type: 'tool_result', id: `c${n}`, status: 'ran', text: RESULT },
  { type: 'delta', text },
  { type: 'done', stopReason: 'end_turn' },
]
const says = (text: string) => [
  { type: 'delta', text },
  { type: 'done', stopReason: 'end_turn' },
]

beforeEach(() => {
  hideWelcome()
  stored = null
  saveStatus = 200
  chats = []
  replies = []
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(window, 'confirm').mockReturnValue(true)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  fetchMock.mockClear()
})

const messages = () => screen.getByRole('log', { name: 'Messages' })
const status = () => screen.getByRole('status', { name: 'Save status' })
const saved = (text: string) => waitFor(() => expect(status()).toHaveTextContent(text))
type User = ReturnType<typeof userEvent.setup>
const ask = (user: User, text: string) => user.type(screen.getByRole('textbox', { name: 'Message' }), `${text}{Enter}`)

async function start(keep = true) {
  const user = userEvent.setup()
  const view = render(<App models={models} account={account} apiUrl={apiUrl} />)
  await user.click(screen.getByRole('checkbox', { name: 'AWS Knowledge' }))
  if (keep) await user.click(screen.getByRole('switch', { name: 'Zero Data Retention', hidden: true }))
  return { user, ...view }
}

async function reopen(user: User) {
  await user.click(screen.getByRole('button', { name: 'New chat' }))
  await user.click(screen.getByRole('button', { name: 'Saved conversations' }))
  await user.click(await screen.findByRole('button', { name: 'Open Saved one' }))
  await within(messages()).findByText(/Answer/)
}

/** What a reader sees of the replies, less the buttons under them. */
const shown = () =>
  [...messages().querySelectorAll('.message-assistant')].map((reply) =>
    [...reply.children]
      .filter((child) => !child.matches('.message-actions, .message-usage, h2'))
      .map((child) => child.textContent)
      .join('|'),
  )

test('a reply is not saved while it waits, then is saved with its call in order', async () => {
  replies = [asksFor(1, 'Looking.'), afterTool(1, 'Answer.')]
  const { user } = await start()
  await ask(user, 'One')
  const approve = await screen.findByRole('button', { name: 'Approve' })
  await saved('Saved.')
  expect(stored!.map((message) => message.role)).toEqual(['user'])

  await user.click(approve)
  await waitFor(() => expect(stored).toHaveLength(2))
  expect(stored![1]!.parts).toEqual([
    { type: 'text', text: 'Looking.' },
    part('ran', RESULT),
    { type: 'text', text: 'Answer.' },
  ])
})

test('reopens as it was: links written out, hidden characters shown, results closed', async () => {
  replies = [asksFor(1, 'Looking.'), afterTool(1, 'Answer [here](https://docs.example/a).'), says('Again.')]
  const { user } = await start()
  await ask(user, 'One')
  await user.click(await screen.findByRole('button', { name: 'Approve' }))
  await saved('Saved.')
  const live = shown()

  await reopen(user)
  expect(shown()).toEqual(live)
  expect(within(messages()).queryByRole('link')).not.toBeInTheDocument()
  expect(messages().querySelector('img')).toBeNull()
  expect(messages()).toHaveTextContent('here (https://docs.example/a)')
  expect(messages()).toHaveTextContent('gate\\u{202e}ways')
  expect(messages().querySelector('details')).not.toHaveAttribute('open')
  expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument()
  await saved('Saved.')

  // A follow-up sends the earlier replies' text only, and no tools until turned on.
  await ask(user, 'Two')
  await within(messages()).findByText('Again.')
  expect(chats.at(-1)).toEqual({
    messages: [
      { role: 'user', content: 'One' },
      { role: 'assistant', content: 'Looking.\n\nAnswer [here](https://docs.example/a).' },
      { role: 'user', content: 'Two' },
    ],
    model: LIST.default,
    effort: 'medium',
    session: expect.any(String),
    zdr: false,
  })
  await waitFor(() => expect(stored).toHaveLength(4))
  expect(stored![1]!.parts).toHaveLength(3)
})

test('a call abandoned for a new message is saved as not run', async () => {
  replies = [asksFor(1, ''), says('Answer.')]
  const { user } = await start()
  await ask(user, 'One')
  await screen.findByRole('button', { name: 'Approve' })
  await ask(user, 'Two')
  await waitFor(() => expect(stored).toHaveLength(4))
  expect(stored![1]!.parts).toEqual([part('denied', 'Not run: a new message was sent instead.')])
  const live = shown()
  await reopen(user)
  // The notice is the saved one, "Stopped."; the call reads the same.
  expect(shown()[0]!.replace('Stopped.', 'The tool call was not run.')).toBe(live[0])
})

test('nothing is saved while Zero Data Retention is on', async () => {
  replies = [asksFor(1, ''), afterTool(1, 'Answer.')]
  const { user } = await start(false)
  await ask(user, 'One')
  await user.click(await screen.findByRole('button', { name: 'Approve' }))
  await within(messages()).findByText('Answer.')
  expect(fetchMock.mock.calls.filter(([url]) => url.includes('/conversations'))).toEqual([])
})

test('says so when a conversation has grown too big to save', async () => {
  replies = [asksFor(1, ''), afterTool(1, 'Answer.')]
  const { user } = await start()
  await ask(user, 'One')
  const approve = await screen.findByRole('button', { name: 'Approve' })
  await saved('Saved.')
  saveStatus = 400
  await user.click(approve)
  await saved('The latest messages are not saved. An earlier copy is. It may be too long to save.')
})

// After a tool is used, a later reply can repeat what its result said (#197).
const LINK = 'Read [this](https://later.example/x).'
const links = () => within(messages()).queryAllByRole('link')
const written = () => messages().textContent!.split('this (https://later.example/x)').length - 1
const off = (user: User) => user.click(screen.getByRole('checkbox', { name: 'AWS Knowledge' }))

/** One tool reply, decided as asked, then tools off and a reply with a link. */
async function toolThenLink(decision = 'Approve', result = afterTool(1, 'Answer.'), keep = true) {
  replies = [asksFor(1, 'Looking.'), result, says(LINK)]
  const started = await start(keep)
  await ask(started.user, 'One')
  await started.user.click(await screen.findByRole('button', { name: decision }))
  await within(messages()).findByText(/Answer/)
  await off(started.user)
  await ask(started.user, 'Two')
  await within(messages()).findByText(/Read/)
  return started
}

test('a later reply with tools off has its links written out, also reopened elsewhere', async () => {
  const { unmount } = await toolThenLink()
  expect(chats.at(-1)).not.toHaveProperty('tools')
  expect(links()).toEqual([])
  expect(written()).toBe(1)
  await waitFor(() => expect(stored).toHaveLength(4))

  // Another device: nothing held here, only what was saved.
  unmount()
  const other = userEvent.setup()
  render(<App models={models} account={account} apiUrl={apiUrl} />)
  await other.click(screen.getByRole('button', { name: 'Saved conversations' }))
  await other.click(await screen.findByRole('button', { name: 'Open Saved one' }))
  await within(messages()).findByText(/Read/)
  expect(links()).toEqual([])
  expect(written()).toBe(1)

  replies = [says(LINK)]
  await ask(other, 'Three')
  await waitFor(() => expect(written()).toBe(2))
  expect(links()).toEqual([])
})

test('a regenerated later reply has its links written out', async () => {
  const { user } = await toolThenLink()
  replies = [says('Again [this](https://later.example/x).')]
  await user.click(screen.getByRole('button', { name: 'Regenerate' }))
  await within(messages()).findByText(/Again/)
  expect(links()).toEqual([])
})

test('a tool reply regenerated without tools takes its result with it', async () => {
  replies = [asksFor(1, 'Looking.'), afterTool(1, 'Answer.'), says(LINK)]
  const { user } = await start()
  await ask(user, 'One')
  await user.click(await screen.findByRole('button', { name: 'Approve' }))
  await within(messages()).findByText('Answer.')
  await off(user)
  await user.click(screen.getByRole('button', { name: 'Regenerate' }))
  await within(messages()).findByRole('link', { name: 'this' })
  // It was asked with nothing from the reply it replaced.
  expect(chats.at(-1)!.messages).toEqual([{ role: 'user', content: 'One' }])
})

test('still written out once the tool reply is no longer sent to the model', async () => {
  const { user } = await toolThenLink('Approve', afterTool(1, 'Answer.'), false)
  for (let i = 0; i < 10; i++) {
    replies = [says(i === 9 ? 'Last [this](https://later.example/x).' : `Reply ${i}.`)]
    await ask(user, `More ${i}`)
    await within(messages()).findByText(i === 9 ? /Last/ : `Reply ${i}.`)
  }
  expect(JSON.stringify(chats.at(-1))).not.toContain('Answer.')
  expect(links()).toEqual([])
}, 30_000)

test.each([
  ['denied', "Don't allow", 'denied'],
  ['failed', 'Approve', 'failed'],
])('a call that was %s counts too', async (_name, decision, status) => {
  const result = [
    { type: 'tool_result', id: 'c1', status, text: RESULT },
    { type: 'delta', text: 'Answer.' },
    { type: 'done', stopReason: 'end_turn' },
  ]
  await toolThenLink(decision, result, false)
  expect(links()).toEqual([])
})

test('a call whose approval expired counts too', async () => {
  replies = [asksFor(1, 'Answer?'), [{ type: 'error', code: 'invalid_request' }], says(LINK)]
  const { user } = await start(false)
  await ask(user, 'One')
  await user.click(await screen.findByRole('button', { name: 'Approve' }))
  await within(messages()).findByText(/approval expired/)
  await ask(user, 'Two')
  await within(messages()).findByText(/Read/)
  expect(links()).toEqual([])
})

test('links stay clickable before a tool is used, without one, and in a new chat', async () => {
  replies = [says(LINK), asksFor(1, ''), afterTool(1, 'Answer.'), says(LINK)]
  const { user } = await start(false)
  await ask(user, 'One')
  await within(messages()).findByRole('link', { name: 'this' })
  await ask(user, 'Two')
  await user.click(await screen.findByRole('button', { name: 'Approve' }))
  await within(messages()).findByText('Answer.')
  // The earlier reply was written before the tool was used.
  expect(links()).toHaveLength(1)

  await user.click(screen.getByRole('button', { name: 'New chat' }))
  await ask(user, 'Three')
  await within(messages()).findByRole('link', { name: 'this' })
})
