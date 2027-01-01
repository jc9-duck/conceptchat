// Custom instructions (#285) through the UI, against a stand-in for the API.
// Storage, signing and isolation are tested in src/api/test/custom-instructions.test.ts.
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import axe from 'axe-core'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { App } from './App'
import type { Instructions } from './conversations/api'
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
const done = { type: 'done', stopReason: 'end_turn' }

let stored: Instructions | null
let unreadable: boolean
let refusal: string | null

const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
  if (url.endsWith('/chat')) {
    const { instructions } = JSON.parse(init.body as string) as { instructions?: boolean }
    const event = { type: 'instructions', applied: !unreadable, ...(unreadable && { unavailable: true }) }
    return lines(...(instructions ? [event] : []), { type: 'delta', text: 'hello' }, done)
  }
  if (url.endsWith('/memories')) return json(200, { memories: [], limits: { maxMemories: 3, maxChars: 40 } })
  if (!url.endsWith('/instructions')) return json(200, { sub: 'user-1' })
  if (refusal) return json(403, { code: refusal })
  if (init.method === 'GET') return json(200, { instructions: stored, limits: { maxChars: 40 } })
  if (init.method === 'DELETE') {
    stored = null
    return json(200, { deleted: true })
  }
  const { text, about, style, enabled } = JSON.parse(init.body as string) as Instructions
  stored = { text, about, style, enabled, updatedAt: at, verified: true }
  return json(200, stored)
})

const chatCalls = () =>
  fetchMock.mock.calls
    .filter(([url]) => url.endsWith('/chat'))
    .map(([, init]) => ({
      headers: init.headers as Record<string, string>,
      body: JSON.parse(init.body as string) as Record<string, unknown>,
    }))

beforeEach(() => {
  hideWelcome()
  stored = null
  unreadable = false
  refusal = null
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
const panel = () => screen.getByRole('complementary', { name: 'Custom instructions' })
const opener = () => screen.getByRole('button', { name: /^Instructions/, hidden: true })
async function open(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: /^Chat details/ }))
  await user.click(opener())
}
async function ask(user: ReturnType<typeof userEvent.setup>, text: string) {
  await user.type(screen.getByRole('textbox', { name: 'Message' }), `${text}{Enter}`)
  await screen.findByRole('button', { name: 'Send' })
}

test('saved instructions are asked for, switched off, and deleted', async () => {
  const user = start()
  await ask(user, 'one')
  expect(chatCalls()[0]!.body).not.toHaveProperty('instructions')

  await open(user)
  await user.type(await within(panel()).findByRole('textbox', { name: 'How to reply' }), 'Be brief')
  await user.click(within(panel()).getByRole('button', { name: 'Save instructions' }))
  await within(panel()).findByText('Saved.')
  expect((await axe.run(panel(), { rules: { 'color-contrast': { enabled: false } } })).violations).toEqual([])
  await ask(user, 'two')
  // Only the fact, and the token that lets the server read them: never the text.
  expect(chatCalls()[1]!.body.instructions).toBe(true)
  expect(chatCalls()[1]!.headers['x-id-token']).toBe('id-token')
  expect(JSON.stringify(chatCalls()[1]!.body)).not.toContain('Be brief')

  // The side panel is still open beside the chat.
  await user.click(await within(panel()).findByRole('checkbox', { name: 'Use my instructions' }))
  await within(panel()).findByText('Switched off.')
  expect(stored).toMatchObject({ text: 'Be brief', enabled: false })
  expect(opener()).toHaveTextContent('Instructions: off')
  await ask(user, 'three')
  expect(chatCalls()[2]!.body).not.toHaveProperty('instructions')
  expect(chatCalls()[2]!.headers).not.toHaveProperty('x-id-token')

  await user.click(within(panel()).getByRole('button', { name: 'Delete' }))
  await within(panel()).findByText('Deleted.')
  expect(stored).toBeNull()
})

test('About you and a style are saved without a reply instruction', async () => {
  const user = start()
  await open(user)
  const button = () => within(panel()).getByRole('button', { name: 'Save instructions' })
  const about = await within(panel()).findByRole('textbox', { name: 'About you' })
  expect(button()).toBeDisabled()
  await user.type(about, 'x'.repeat(30))
  await user.type(within(panel()).getByRole('textbox', { name: 'How to reply' }), 'y'.repeat(11))
  // The two boxes share the limit.
  expect(within(panel()).getByText(/41 of 40 characters in both boxes: too long/)).toBeVisible()
  expect(button()).toBeDisabled()
  await user.clear(within(panel()).getByRole('textbox', { name: 'How to reply' }))
  await user.selectOptions(within(panel()).getByRole('combobox', { name: 'Reply style' }), 'Plain language')
  await user.click(button())
  await within(panel()).findByText('Saved.')
  expect(stored).toMatchObject({ text: '', about: 'x'.repeat(30), style: 'plain' })
  await ask(user, 'one')
  expect(chatCalls()[0]!.body.instructions).toBe(true)
  expect(JSON.stringify(chatCalls()[0]!.body)).not.toContain('xxx')
})

test('a reply that could not use them says so', async () => {
  stored = { text: 'Be brief', about: '', style: '', enabled: true, updatedAt: at, verified: true }
  unreadable = true
  const user = start()
  await ask(user, 'one')
  await screen.findByText(/custom instructions couldn't be read/)
})

test('an account that cannot save gets a plain message', async () => {
  refusal = 'saving_unavailable'
  const user = start()
  await user.click(screen.getByRole('button', { name: /^Chat details/ }))
  await waitFor(() => expect(screen.getByText("Custom instructions aren't available for this account.")).toBeVisible())
})
