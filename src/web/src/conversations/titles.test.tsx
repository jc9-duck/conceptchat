// Conversation titles (#56): asked for after the first saved exchange, and the
// user's own rename. The server's rules are tested in src/api.
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import axe from 'axe-core'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { App } from '../App'
import { textOf, type SavedMessage } from './api'
import { hideWelcome } from '../test/welcome'
import { LIST } from '../test/models'

const apiUrl = 'https://abc123.execute-api.us-east-1.amazonaws.com/dev'
const account = {
  label: 'demo@example.com',
  onSignOut: () => {},
  getAccessToken: () => 'access-token',
  getIdToken: () => 'id-token',
}

const server = new Map<string, { version: number; title: string; named?: boolean }>()
/** How the title request is answered. */
let titling: () => Response
let replies = 0

const json = (status: number, body: object) => new Response(JSON.stringify(body), { status })

const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
  if (url.endsWith('/chat')) {
    if ('title' in JSON.parse(init.body as string)) return titling()
    const events = [{ type: 'delta', text: `Reply ${++replies}` }, { type: 'done', stopReason: 'end_turn' }]
    return new Response(events.map((event) => `${JSON.stringify(event)}\n`).join(''))
  }
  const match = /\/conversations(?:\/(.+))?$/.exec(url)
  if (!match) return json(200, {})
  const id = match[1]
  if (!id) {
    const conversations = [...server].map(([key, { version, title }]) => ({
      id: key,
      title,
      version,
      state: 'saved',
      updatedAt: '2026-12-27T00:00:00.000Z',
    }))
    return json(200, { conversations })
  }
  const body = JSON.parse(init.body as string) as { version?: number; messages?: SavedMessage[]; title?: string; generatedTitle?: string }
  const stored = server.get(id)
  if (body.messages) {
    const title = stored?.named ? stored.title : textOf(body.messages[0])
    server.set(id, { ...stored, version: body.version! + 1, title })
    return json(200, { id, version: body.version! + 1 })
  }
  if (!stored) return json(404, { code: 'not_found' })
  if (body.title !== undefined) server.set(id, { ...stored, title: body.title, named: true })
  else if (!stored.named) server.set(id, { ...stored, title: body.generatedTitle!, named: true })
  return json(200, { id })
})

const calls = () => fetchMock.mock.calls.map(([url, init]) => ({ url, body: init.body ? JSON.parse(init.body as string) : null }))
const titleRequests = () => calls().filter((call) => call.url.endsWith('/chat') && 'title' in call.body)

beforeEach(() => {
  hideWelcome()
  replies = 0
  server.clear()
  titling = () =>
    json(200, { title: 'A short name', model: LIST.added[0].id, usage: { inputTokens: 40, outputTokens: 4 }, costUsd: 0.00001 })
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(window, 'confirm').mockReturnValue(true)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  fetchMock.mockClear()
})

const toggle = () => screen.getByRole('switch', { name: 'Zero Data Retention', hidden: true })
const status = () => screen.getByRole('status', { name: 'Save status' })
const panel = () => screen.getByRole('complementary', { name: 'Saved conversations' })

function start(titles = true) {
  const user = userEvent.setup()
  const view = render(<App models={{ ...LIST, titles }} account={account} apiUrl={apiUrl} />)
  return { user, ...view }
}

async function ask(user: ReturnType<typeof userEvent.setup>, text: string) {
  const count = replies
  await user.type(screen.getByRole('textbox', { name: 'Message' }), `${text}{Enter}`)
  await within(screen.getByRole('log', { name: 'Messages' })).findByText(`Reply ${count + 1}`)
  await screen.findByRole('button', { name: 'Send' })
}

const saved = () => waitFor(() => expect(status()).toHaveTextContent('Saved.'))
const openList = (user: ReturnType<typeof userEvent.setup>) =>
  user.click(screen.getByRole('button', { name: 'Saved conversations' }))

describe('a generated title', () => {
  test('is asked for once, after the first saved exchange, and shown in the list', async () => {
    const { user } = start()
    await user.click(toggle())
    await ask(user, 'Hello')
    await saved()
    await openList(user)
    expect(await within(panel()).findByText('A short name')).toBeInTheDocument()
    await user.click(within(panel()).getByRole('button', { name: 'Close' }))

    await ask(user, 'More')
    await saved()
    expect(titleRequests()).toHaveLength(1)
    expect(titleRequests()[0].body.title).toEqual({ user: 'Hello', reply: 'Reply 1' })
  })

  test('is not asked for while Zero Data Retention is on, then once saving starts', async () => {
    const { user } = start()
    await ask(user, 'Hello')
    await ask(user, 'More')
    expect(titleRequests()).toHaveLength(0)
    await user.click(toggle())
    await waitFor(() => expect(titleRequests()).toHaveLength(1))
    expect(titleRequests()[0].body.title).toEqual({ user: 'Hello', reply: 'Reply 1' })
  })

  test('is not asked for where the copy has titles off', async () => {
    const { user } = start(false)
    await user.click(toggle())
    await ask(user, 'Hello')
    await saved()
    expect(titleRequests()).toHaveLength(0)
  })

  test('that fails leaves the reply, the save and the first words', async () => {
    titling = () => json(502, { code: 'timeout' })
    const { user } = start()
    await user.click(toggle())
    await ask(user, 'Hello')
    await saved()
    await openList(user)
    expect(await within(panel()).findByText('Hello')).toBeInTheDocument()
    expect(within(screen.getByRole('log', { name: 'Messages' })).getByText('Reply 1')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})

test('the user renames a saved chat, and later saves keep that name', async () => {
  const { user, container } = start()
  await user.click(toggle())
  await ask(user, 'Hello')
  await saved()
  await openList(user)
  await user.click(await within(panel()).findByRole('button', { name: 'Rename A short name' }))
  const field = within(panel()).getByRole('textbox', { name: 'Title' })
  expect((await axe.run(container, { rules: { 'color-contrast': { enabled: false } } })).violations).toEqual([])
  await user.clear(field)
  await user.type(field, 'My own name')
  await user.click(within(panel()).getByRole('button', { name: 'Save title' }))
  expect(await within(panel()).findByText('My own name')).toBeInTheDocument()

  await user.click(within(panel()).getByRole('button', { name: 'Close' }))
  await ask(user, 'More')
  await saved()
  await openList(user)
  expect(await within(panel()).findByText('My own name')).toBeInTheDocument()
})
