// Where focus goes (#39). Layout and contrast need a real browser (README.md).
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { App } from './App'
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
const json = (body: object) => new Response(JSON.stringify(body))

beforeEach(() => {
  hideWelcome()
  let projects = [{ id: 'p1', name: 'Garden', instructions: '', createdAt: at, updatedAt: at, verified: true }]
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith('/instructions')) return json({ instructions: null, limits: { maxChars: 40 } })
      if (url.includes('/projects')) {
        if (init.method !== 'DELETE') return json({ projects, limits: { maxProjects: 3, maxInstructionChars: 40 } })
        projects = []
        return json({ deleted: true })
      }
      if (url.endsWith('/conversations/c1')) return json({ version: 1, messages: [] })
      const chat = { id: 'c1', title: 'Pots', version: 1, state: 'saved', updatedAt: at }
      return url.endsWith('/conversations') ? json({ conversations: [chat] }) : json({ sub: 'user-1' })
    }),
  )
  vi.stubGlobal('confirm', () => true)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const start = () => {
  render(<App models={{ ...LIST, toolServers: [{ id: 'docs', name: 'Docs' }], added: LIST.added.map((model) => ({ ...model, tools: true })) }} account={account} apiUrl={apiUrl} />)
  return userEvent.setup()
}
const button = (name: string | RegExp) => screen.getByRole('button', { name })

test.each(['Escape', 'its button'])('%s closes a menu section and leaves focus on its button', async (how) => {
  const user = start()
  await user.click(button(/^Chat details/))
  await user.click(button('Instructions'))
  expect(screen.getByRole('group', { name: 'Custom instructions' })).toHaveFocus()
  if (how === 'Escape') await user.keyboard('{Escape}')
  else await user.click(button('Instructions'))
  expect(screen.queryByRole('group', { name: 'Custom instructions' })).not.toBeInTheDocument()
  expect(button('Instructions')).toHaveFocus()
  expect(button('Instructions')).toBeVisible()
})

test('deleting what had focus keeps focus in the section', async () => {
  const user = start()
  await user.click(button('Projects'))
  await user.click(await screen.findByRole('button', { name: 'Garden' }))
  await user.click(button('Delete project'))
  await screen.findByText('Deleted. Its chats are kept.')
  expect(screen.getByRole('group', { name: 'Projects' })).toHaveFocus()
})

test('Escape closes the tool menu', async () => {
  const user = start()
  const summary = screen.getByText('Tools', { selector: 'summary' })
  await user.click(summary)
  await user.tab()
  await user.keyboard('{Escape}')
  expect(summary.closest('details')).not.toHaveAttribute('open')
  expect(summary).toHaveFocus()
})

const openSaved = async () => {
  const user = start()
  await user.click(button('Saved conversations'))
  await screen.findByRole('button', { name: 'Open Pots' })
  return user
}

test.each(['Rename Pots', 'Move Pots'])('Escape cancels "%s" and leaves the section open', async (name) => {
  const user = await openSaved()
  await user.click(await screen.findByRole('button', { name }))
  await user.keyboard('{Escape}')
  expect(button(name)).toHaveFocus()
  expect(screen.getByRole('group', { name: 'Saved conversations' })).toBeInTheDocument()
})

test('export hands focus to Cancel, and back again', async () => {
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x' }))
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  const user = await openSaved()
  await user.click(button('Export as JSON'))
  await screen.findByText(/^Download started/)
  expect(button('Export as JSON')).toHaveFocus()
  // A read that never answers, so that there is something to cancel.
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
  await user.click(button('Export as Markdown'))
  expect(button('Cancel export')).toHaveFocus()
  await user.click(button('Cancel export'))
  expect(button('Export as Markdown')).toHaveFocus()
})
