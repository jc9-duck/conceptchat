// Projects (#284) through the UI, against an in-memory stand-in for the API. The
// records, keys and isolation are tested in src/api/test/projects.test.ts.
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import axe from 'axe-core'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { App } from './App'
import type { Project } from './conversations/api'
import { LIST } from './test/models'
import { hideWelcome } from './test/welcome'

const apiUrl = 'https://abc123.execute-api.us-east-1.amazonaws.com/dev'
const account = {
  label: 'demo@example.com',
  onSignOut: () => {},
  getAccessToken: () => 'access-token',
  getIdToken: () => 'id-token',
}
const at = '2026-12-31T00:00:00.000Z'
const json = (status: number, body: object) => new Response(JSON.stringify(body), { status })
const lines = (...events: object[]) => new Response(events.map((event) => `${JSON.stringify(event)}\n`).join(''))

let stored: Project[]
let chats: { id: string; title: string; version: number; state: 'saved'; updatedAt: string; projectId?: string; archived?: boolean }[]
let saves: Record<string, unknown>[]
let applied: boolean
let cannotSave: boolean
let moved: boolean

const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
  if (url.endsWith('/chat')) {
    const { project } = JSON.parse(init.body as string) as { project?: string }
    return lines(
      ...(project ? [{ type: 'project', applied }] : []),
      { type: 'delta', text: 'A reply' },
      { type: 'done', stopReason: 'end_turn' },
    )
  }
  if (cannotSave) return json(403, { code: 'saving_unavailable' })
  if (url.endsWith('/conversations')) return json(200, { conversations: chats })
  if (url.includes('/conversations/') && init.method === 'GET') {
    const chat = chats[0]!
    const messages = [
      { role: 'user', parts: [{ type: 'text', text: 'Hello' }] },
      { role: 'assistant', parts: [{ type: 'text', text: '[a link](https://example.com)' }] },
    ]
    return json(200, { version: 1, messages, projectId: chat.projectId, ...(moved && { moved: true }) })
  }
  if (url.includes('/conversations/') && !('messages' in (JSON.parse(init.body as string) as object))) {
    const { projectId, archived } = JSON.parse(init.body as string) as { projectId: string | null; archived?: boolean }
    if (archived !== undefined) {
      chats = chats.map((chat) => ({ ...chat, archived }))
      return json(200, { id: url.split('/').at(-1)!, archived })
    }
    moved = true
    chats = chats.map((chat) => ({ ...chat, projectId: projectId ?? undefined }))
    return json(200, { id: url.split('/').at(-1)! })
  }
  if (url.includes('/conversations/')) {
    const body = JSON.parse(init.body as string) as { version: number; projectId?: string }
    saves.push(body)
    const id = url.split('/').at(-1)!
    chats = [{ id, title: 'Hello', version: 1, state: 'saved', updatedAt: at, projectId: body.version === 0 ? body.projectId : chats[0]?.projectId }]
    return json(200, { version: 1 })
  }
  if (url.endsWith('/memories')) return json(200, { memories: [], limits: { maxMemories: 3, maxChars: 40 } })
  const match = /\/projects(?:\/(.+))?$/.exec(url)
  if (!match) return json(200, { sub: 'user-1' })
  const [, id] = match
  if (init.method === 'GET') return json(200, { projects: stored, limits: { maxProjects: 3, maxInstructionChars: 40 } })
  if (init.method === 'DELETE') {
    stored = stored.filter((entry) => entry.id !== id)
    return json(200, { id, deleted: true })
  }
  const { name, instructions } = JSON.parse(init.body as string) as { name: string; instructions: string }
  const next: Project = { id: id!, name, instructions, createdAt: at, updatedAt: at, verified: true }
  stored = [...stored.filter((entry) => entry.id !== id), next]
  return json(200, next)
})

const request = () => {
  const [, init] = fetchMock.mock.calls.filter(([url]) => url.endsWith('/chat')).at(-1)!
  return { headers: init.headers as Record<string, string>, body: JSON.parse(init.body as string) as Record<string, unknown> }
}

beforeEach(() => {
  hideWelcome()
  stored = []
  chats = []
  saves = []
  applied = true
  cannotSave = false
  moved = false
  vi.stubGlobal('fetch', fetchMock)
  vi.stubGlobal('confirm', () => true)
})
afterEach(() => {
  vi.unstubAllGlobals()
  fetchMock.mockClear()
})

const start = () => {
  render(<App models={LIST} account={account} apiUrl={apiUrl} />)
  return userEvent.setup()
}
type User = ReturnType<typeof userEvent.setup>
const panel = () => screen.getByRole('group', { name: 'Projects' })
const openProjects = (user: User) => user.click(screen.getByRole('button', { name: 'Projects' }))
async function ask(user: User, text: string) {
  await user.type(screen.getByRole('textbox', { name: 'Message' }), `${text}{Enter}`)
  await screen.findByRole('button', { name: 'Send' })
}
async function create(user: User) {
  await openProjects(user)
  await user.type(await within(panel()).findByRole('textbox', { name: 'Name' }), 'Garden')
  await user.type(within(panel()).getByRole('textbox', { name: 'Instructions (optional)' }), 'Use metric.')
  await user.click(within(panel()).getByRole('button', { name: 'Create project' }))
  await within(panel()).findByRole('button', { name: 'New chat in this project' })
}

test('create a project, chat in it, save the chat, then delete the project', async () => {
  const user = start()
  await create(user)
  expect((await axe.run(document.body, { rules: { 'color-contrast': { enabled: false } } })).violations).toEqual([])
  await user.click(within(panel()).getByRole('button', { name: 'New chat in this project' }))
  expect(screen.queryByRole('group', { name: 'Projects' })).toBeNull()
  expect(screen.getByRole('button', { name: 'Garden' })).toBeInTheDocument()

  await ask(user, 'Hello')
  // The ID only, with the token: never the instructions.
  expect(request().body.project).toBe(stored[0]!.id)
  expect(request().headers['x-id-token']).toBe('id-token')
  expect(JSON.stringify(request().body)).not.toContain('metric')
  expect(request().body.memory).toBeUndefined()
  // Zero Data Retention is as it was.
  expect(saves).toEqual([])

  await user.click(screen.getByRole('button', { name: /^Privacy/ }))
  await user.click(screen.getByRole('switch', { name: 'Zero Data Retention' }))
  await screen.findByText('Saved.')
  expect(saves[0]!.projectId).toBe(stored[0]!.id)

  await user.click(screen.getByRole('button', { name: 'Garden' }))
  expect(await within(panel()).findByRole('button', { name: 'Open Hello' })).toBeInTheDocument()

  await user.click(within(panel()).getByRole('button', { name: 'Delete project' }))
  expect(await within(panel()).findByText('Deleted. Its chats are kept.')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Garden' })).toBeNull()
  await ask(user, 'Again')
  expect(request().body.project).toBeUndefined()
  expect(chats).toHaveLength(1)
})

test('moves a saved chat into a project and out, and asks the next message accordingly', async () => {
  stored = [{ id: 'p1', name: 'Garden', instructions: 'Use metric.', createdAt: at, updatedAt: at, verified: true }]
  chats = [{ id: 'c1', title: 'Hello', version: 1, state: 'saved', updatedAt: at }]
  const user = start()
  const list = () => screen.getByRole('group', { name: 'Saved conversations' })
  const openSaved = () => user.click(screen.getByRole('button', { name: 'Saved conversations' }))
  await openSaved()
  await user.click(await within(list()).findByRole('button', { name: 'Open Hello' }))
  expect(await screen.findByRole('link', { name: 'a link' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Garden' })).toBeNull()

  const moveTo = async (project: string) => {
    await user.click(await within(list()).findByRole('button', { name: 'Move Hello' }))
    expect(within(list()).getByRole('button', { name: 'Move here' })).toBeDisabled()
    await user.selectOptions(within(list()).getByRole('combobox', { name: 'Project' }), project)
    await user.click(within(list()).getByRole('button', { name: 'Move here' }))
  }
  await openSaved()
  await moveTo('Garden')
  expect(await within(list()).findByText(/Moved “Hello” to “Garden”/)).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Garden' })).toBeInTheDocument()
  expect((await axe.run(document.body, { rules: { 'color-contrast': { enabled: false } } })).violations).toEqual([])
  await ask(user, 'Again')
  expect(request().body.project).toBe('p1')

  await moveTo('No project')
  expect(await within(list()).findByText(/Removed “Hello” from its project/)).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Garden' })).toBeNull()
  await ask(user, 'Once more')
  expect(request().body.project).toBeUndefined()

  // Reopened, its replies may have followed a project, so links are written out.
  await user.click(within(list()).getByRole('button', { name: 'Open Hello' }))
  expect(await screen.findByText(/a link/)).toBeInTheDocument()
  expect(screen.queryByRole('link', { name: 'a link' })).toBeNull()
})

test('says when the instructions could not be used', async () => {
  const user = start()
  await create(user)
  await user.click(within(panel()).getByRole('button', { name: 'New chat in this project' }))
  applied = false
  await ask(user, 'Hello')
  expect(await screen.findByText(/This project’s instructions couldn't be read/)).toBeInTheDocument()
})

test('an account that cannot save has no projects, and is told why', async () => {
  cannotSave = true
  const user = start()
  await openProjects(user)
  expect(await within(panel()).findByRole('alert')).toHaveTextContent(
    "Projects aren't available for this account, because it cannot save.",
  )
  expect(within(panel()).queryByRole('textbox')).toBeNull()
})

test('an archived chat leaves its project’s list, which says where it is', async () => {
  stored = [{ id: 'p1', name: 'Garden', instructions: '', createdAt: at, updatedAt: at, verified: true }]
  chats = [{ id: 'c1', title: 'Hello', version: 1, state: 'saved', updatedAt: at, projectId: 'p1' }]
  const user = start()
  await user.click(screen.getByRole('button', { name: 'Saved conversations' }))
  await user.click(await screen.findByRole('button', { name: 'Archive Hello' }))
  expect(await screen.findByText('All saved conversations are archived.')).toBeInTheDocument()
  const sent = fetchMock.mock.calls.find(([url, init]) => url.endsWith('/conversations/c1') && init.method === 'PUT')!
  // The flag and nothing else: no content, title or project.
  expect(JSON.parse(sent[1].body as string)).toEqual({ archived: true })

  await openProjects(user)
  await user.click(await within(panel()).findByRole('button', { name: /Garden/ }))
  expect(await within(panel()).findByText('1 archived chat is listed under Saved conversations.')).toBeInTheDocument()
  expect(within(panel()).queryByRole('button', { name: 'Open Hello' })).toBeNull()
})
