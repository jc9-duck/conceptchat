// Editing an earlier message (#60), through the UI.
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import axe from 'axe-core'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { App } from '../App'
import type { SavedMessage } from '../conversations/api'
import { hideWelcome } from '../test/welcome'
import { LIST } from '../test/models'

const apiUrl = 'https://abc123.execute-api.us-east-1.amazonaws.com/dev'
const account = {
  label: 'demo@example.com',
  onSignOut: () => {},
  getAccessToken: () => 'access-token',
  getIdToken: () => 'id-token',
}
const ID = '11111111-1111-4111-8111-111111111111'

const stream = (...events: object[]) => new Response(events.map((event) => `${JSON.stringify(event)}\n`).join(''))
const answer = (text: string) => () => stream({ type: 'delta', text }, { type: 'done', stopReason: 'end_turn' })
const json = (status: number, body: object) => new Response(JSON.stringify(body), { status })

let chat: (() => Response)[] = []
let stored: { version: number; messages: SavedMessage[] } | null = null

const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
  if (url.endsWith('/chat')) return chat.shift()!()
  if (url.endsWith('/conversations')) {
    const list = stored ? [{ id: ID, title: 'Old chat', version: stored.version, state: 'saved', updatedAt: '2026-12-27T00:00:00.000Z' }] : []
    return json(200, { conversations: list })
  }
  if (!url.includes('/conversations/')) return json(200, { sub: 'user-1' })
  if (init.method === 'GET') return json(200, { id: ID, ...stored! })
  const { version, messages } = JSON.parse(init.body as string)
  if (version !== (stored?.version ?? 0)) return json(409, { code: 'version_conflict' })
  stored = { version: version + 1, messages }
  return json(200, { version: stored.version })
})

const calls = (path: string) => fetchMock.mock.calls.filter(([url]) => url.includes(path))
const sentTurns = (n: number) => JSON.parse(calls('/chat')[n][1].body as string).messages
const saves = () => calls('/conversations/').filter(([, init]) => init.method === 'PUT')

beforeEach(() => {
  hideWelcome()
  chat = []
  stored = null
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  fetchMock.mockClear()
})

const log = () => screen.getByRole('log', { name: 'Messages' })
const shows = (text: string) => within(log()).queryByText(text) !== null
const button = (name: string) => screen.getByRole('button', { name })
const toggle = () => screen.getByRole('switch', { name: 'Zero Data Retention', hidden: true })
const idle = () => screen.findByRole('button', { name: 'Send' })
const versions = () => within(log()).getByRole('group', { name: 'Message versions' })
const saved = (version: number) => waitFor(() => expect(stored?.version).toBe(version))
type User = ReturnType<typeof userEvent.setup>

async function send(user: User, text: string, reply: string) {
  await user.type(screen.getByRole('textbox', { name: 'Message' }), `${text}{Enter}`)
  await within(log()).findByText(reply)
  await idle()
}

/** Two exchanges: One/First, Two/Second. */
async function start(...replies: typeof chat) {
  chat = [answer('First'), answer('Second'), ...replies]
  const user = userEvent.setup()
  render(<App models={LIST} account={account} apiUrl={apiUrl} />)
  await send(user, 'One', 'First')
  await send(user, 'Two', 'Second')
  return user
}

async function edit(user: User, at: number, text: string) {
  await user.click(within(log()).getAllByRole('button', { name: 'Edit message' })[at])
  const box = within(log()).getByRole('textbox', { name: 'Edit message' })
  await user.clear(box)
  await user.type(box, `${text}{Enter}`)
  await idle()
}

test('editing an earlier message keeps it and what followed, and sends only what came before', async () => {
  const user = await start(answer('Third'))

  await edit(user, 0, 'One again')
  await within(log()).findByText('Third')

  expect(sentTurns(2)).toEqual([{ role: 'user', content: 'One again' }])
  expect([shows('One again'), shows('One'), shows('First'), shows('Second')]).toEqual([true, false, false, false])
  expect(versions()).toHaveTextContent('Version 2 of 2')
  expect(log()).toHaveTextContent('The chat continues from the version shown.')
  expect(saves()).toHaveLength(0)

  await user.click(button('Previous version'))
  expect([shows('One'), shows('First'), shows('Two'), shows('Second'), shows('Third')]).toEqual([true, true, true, true, false])
  expect(versions()).toHaveTextContent('Version 1 of 2')
  expect(button('Previous version')).toHaveAttribute('aria-disabled', 'true')
  // A keyboard user's place stays on the switcher.
  expect(versions()).toContainElement(document.activeElement as HTMLElement)
  await user.click(button('Next version'))
  expect(shows('Third')).toBe(true)
  // Looking at another version asks the model for nothing.
  expect(calls('/chat')).toHaveLength(3)
})

test('the chat continues from the version shown, and later ones are numbered on', async () => {
  const user = await start(answer('Third'), answer('Fourth'), answer('Fifth'))
  await edit(user, 1, 'Two again')
  expect(sentTurns(2)).toEqual([
    { role: 'user', content: 'One' },
    { role: 'assistant', content: 'First' },
    { role: 'user', content: 'Two again' },
  ])

  await user.click(button('Previous version'))
  await send(user, 'More', 'Fourth')
  expect(sentTurns(3).map((turn: { content: string }) => turn.content)).toEqual(['One', 'First', 'Two', 'Second', 'More'])

  // Editing version 1 of 2 makes version 3, and keeps both others.
  await edit(user, 1, 'Two once more')
  expect(versions()).toHaveTextContent('Version 3 of 3')
  await user.click(button('Previous version'))
  expect(shows('Third')).toBe(true)
  await user.click(button('Previous version'))
  expect([shows('Second'), shows('Fourth')]).toEqual([true, true])
})

test('a failed reply to an edit leaves the original one step away, and can be regenerated', async () => {
  const user = await start(() => json(502, { code: 'model_unavailable' }), answer('Third'))
  await edit(user, 1, 'Two again')
  expect(within(log()).getByRole('alert')).toHaveTextContent('This model is unavailable.')

  await user.click(button('Regenerate'))
  await within(log()).findByText('Third')
  await idle()
  expect(versions()).toHaveTextContent('Version 2 of 2')
  await user.click(button('Previous version'))
  expect(shows('Second')).toBe(true)
})

test('Cancel and Escape change nothing and return to the Edit button', async () => {
  const user = await start()
  const editButton = () => within(log()).getAllByRole('button', { name: 'Edit message' })[0]

  await user.click(editButton())
  expect(log()).toHaveTextContent('are kept as an earlier version')
  await user.type(within(log()).getByRole('textbox', { name: 'Edit message' }), ' changed{Escape}')
  expect(editButton()).toHaveFocus()
  await user.click(editButton())
  await user.click(button('Cancel'))
  expect(editButton()).toHaveFocus()
  expect(calls('/chat')).toHaveLength(2)
  expect(shows('One')).toBe(true)

  await user.click(editButton())
  await user.clear(within(log()).getByRole('textbox', { name: 'Edit message' }))
  expect(button('Send edit')).toBeDisabled()
  expect(await axe.run(document.body, { rules: { 'color-contrast': { enabled: false } } })).toMatchObject({
    violations: [],
  })
})

test('a saved chat keeps every version, the one shown as the conversation', async () => {
  const user = await start(answer('Third'))
  await user.click(toggle())
  await saved(1)
  await edit(user, 1, 'Two again')
  await within(log()).findByText('Third')
  await waitFor(() => expect(stored!.messages[2]?.earlier).toBeDefined())

  expect(stored!.messages.map((message) => message.parts[0])).toMatchObject([
    { text: 'One' },
    { text: 'First' },
    { text: 'Two again' },
    { text: 'Third' },
  ])
  expect(stored!.messages[2]).toMatchObject({
    attempt: { number: 2 },
    earlier: [[{ role: 'user', attempt: { number: 1 } }, { parts: [{ text: 'Second' }] }]],
  })

  const before = stored!.version
  await user.click(button('Previous version'))
  await saved(before + 1)
  expect(stored!.messages.at(-1)).toMatchObject({ parts: [{ text: 'Second' }] })
  expect(stored!.messages[2].earlier![0][0]).toMatchObject({ attempt: { number: 2 } })
})

test('opens a saved chat with versions, and one saved before them', async () => {
  const said = (role: SavedMessage['role'], text: string, more: Partial<SavedMessage> = {}): SavedMessage => ({
    role,
    parts: [{ type: 'text', text }],
    ...more,
  })
  const reply = { status: 'complete' as const, model: 'qwen.qwen3-next-80b-a3b', usage: { inputTokens: 5, outputTokens: 2 } }
  const old = [said('user', 'Before'), said('assistant', 'Shown', { reply })]
  stored = {
    version: 1,
    messages: [
      said('user', 'New wording', { attempt: { number: 2 }, earlier: [old] }),
      said('assistant', 'New reply', { reply }),
    ],
  }
  const user = userEvent.setup()
  const view = render(<App models={LIST} account={account} apiUrl={apiUrl} />)
  await user.click(button('Saved conversations'))
  await user.click(await screen.findByRole('button', { name: 'Open Old chat' }))

  await within(log()).findByText('New reply')
  expect(versions()).toHaveTextContent('Version 2 of 2')
  // Reading it writes nothing.
  expect(saves()).toHaveLength(0)
  await user.click(button('Previous version'))
  expect([shows('Before'), shows('Shown')]).toEqual([true, true])
  await saved(2)
  // Nothing was added or lost by switching.
  expect(stored!.messages[0].earlier![0][0]).toMatchObject({ parts: [{ text: 'New wording' }] })

  // A chat from before this has no switcher and saves as it was.
  stored = { version: 7, messages: old }
  view.unmount()
  render(<App models={LIST} account={account} apiUrl={apiUrl} />)
  await user.click(button('Saved conversations'))
  await user.click(await screen.findByRole('button', { name: 'Open Old chat' }))
  await within(log()).findByText('Shown')
  expect(within(log()).queryByRole('group', { name: 'Message versions' })).toBeNull()
  expect(within(log()).getByRole('button', { name: 'Edit message' })).toBeInTheDocument()
})
