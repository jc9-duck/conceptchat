// Token usage and estimated model cost (#64), through the UI.
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import axe from 'axe-core'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { App } from '../App'
import { formatCost, formatPercent } from './usage'

const apiUrl = 'https://abc123.execute-api.us-east-1.amazonaws.com/dev'
const account = {
  label: 'demo@example.com',
  onSignOut: () => {},
  getAccessToken: () => 'access-token',
  getIdToken: () => 'id-token',
}

const lines = (...events: object[]) => events.map((event) => `${JSON.stringify(event)}\n`).join('')
const answer = (text: string, inputTokens?: number, outputTokens?: number) => () =>
  new Response(
    lines(
      { type: 'delta', text },
      { type: 'done', stopReason: 'end_turn', ...(inputTokens && { usage: { inputTokens, outputTokens } }) },
    ),
  )
const broken = () => new Response(lines({ type: 'delta', text: 'Half' }, { type: 'error', code: 'broken' }))
/** Sends one piece and then waits, until stopped. */
const endless = () =>
  new Response(
    new ReadableStream({
      start: (controller) => controller.enqueue(new TextEncoder().encode(lines({ type: 'delta', text: 'Half' }))),
    }),
  )

let chat: (() => Response)[] = []
let stored: { version: number; messages: { role: string; content: string }[] } | null = null
const json = (body: object) => new Response(JSON.stringify(body))
const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
  if (url.endsWith('/chat')) return chat.shift()!()
  if (url.endsWith('/conversations')) {
    const item = { id: 'kept', title: 'Hello', version: 1, state: 'saved', updatedAt: '2026-12-27T00:00:00.000Z' }
    return json({ conversations: [item] })
  }
  if (!url.includes('/conversations/')) return json({ sub: 'user-1' })
  if (init.method === 'GET') return json({ id: 'kept', ...stored! })
  const { version, messages } = JSON.parse(init.body as string)
  stored = { version: version + 1, messages }
  return json({ version: stored.version })
})

beforeEach(() => {
  chat = []
  stored = null
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(window, 'confirm').mockReturnValue(true)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  fetchMock.mockClear()
})

const log = () => screen.getByRole('log', { name: 'Messages' })
const panel = () => screen.getByText('Usage and estimated cost').closest('details')!
const button = (name: string) => screen.getByRole('button', { name })
const idle = () => screen.findByRole('button', { name: 'Send' })
const ask = async (user: ReturnType<typeof userEvent.setup>, text: string) => {
  await user.type(screen.getByRole('textbox', { name: 'Message' }), `${text}{Enter}`)
  await idle()
}
const start = () => {
  render(<App account={account} apiUrl={apiUrl} />)
  return userEvent.setup()
}
const choose = (user: ReturnType<typeof userEvent.setup>, model: string) =>
  user.selectOptions(screen.getByRole('combobox', { name: 'Model' }), model)

test('shows each reply and the total, pricing each reply at the model that produced it', async () => {
  chat = [answer('One', 1000, 200), answer('Two', 2000, 300)]
  const user = start()
  expect(panel()).toHaveTextContent('This conversationno replies yet')
  expect(panel()).not.toHaveTextContent('$0.00 ')

  await ask(user, 'first')
  // 1000 x 0.15 + 200 x 0.65, per million.
  expect(log()).toHaveTextContent('1,000 input tokens, 200 output tokens, estimated $0.00028')

  await choose(user, 'openai.gpt-oss-20b-1:0')
  expect(panel()).toHaveTextContent('$0.070 input, $0.30 output per million tokens (checked 2026-12-27)')
  await ask(user, 'second')

  // 2000 x 0.07 + 300 x 0.30, per million; the first reply keeps its own price.
  expect(log()).toHaveTextContent('OpenAI gpt-oss-20b: 2,000 input tokens, 300 output tokens, estimated $0.00023')
  expect(log()).toHaveTextContent('estimated $0.00028')
  expect(panel()).toHaveTextContent('3,000 input tokens, 500 output tokens, $0.00051')
  expect(panel()).toHaveTextContent('2,300 tokens, 1.8% of 128,000')
  expect(panel()).toHaveTextContent('estimate of model tokens only, not a bill')
  expect(panel()).not.toHaveTextContent('incomplete')
  expect(await axe.run(document.body, { rules: { 'color-contrast': { enabled: false } } })).toMatchObject({
    violations: [],
  })
})

test('a regenerated reply stays in the total', async () => {
  chat = [answer('One', 100, 10), answer('Again', 100, 20)]
  const user = start()
  await ask(user, 'Hello')
  await user.click(button('Regenerate'))
  await within(log()).findByText('Again')
  await idle()

  expect(panel()).toHaveTextContent('200 input tokens, 30 output tokens')
  expect(panel()).toHaveTextContent('120 tokens')
})

test('a failed regeneration keeps the old usage, and the total says it is incomplete', async () => {
  chat = [answer('Keep me', 100, 10), broken]
  const user = start()
  await ask(user, 'Hello')
  await user.click(button('Regenerate'))
  await waitFor(() => expect(log()).toHaveTextContent('Your previous reply is kept.'))

  expect(log()).toHaveTextContent('100 input tokens, 10 output tokens')
  expect(panel()).toHaveTextContent('at least 100 input tokens, 10 output tokens')
  expect(panel()).toHaveTextContent('usage is unknown for 1 reply.')
})

test.each([
  ['stopped', endless],
  ['failed', broken],
  ['reported without counts', answer('Half')],
])('a reply that is %s shows unknown, never zero', async (_, reply) => {
  chat = [reply]
  const user = start()
  await user.type(screen.getByRole('textbox', { name: 'Message' }), 'Hello{Enter}')
  await within(log()).findByText('Half')
  const stop = screen.queryByRole('button', { name: 'Stop' })
  if (stop) await user.click(stop)
  await idle()

  expect(log()).toHaveTextContent('usage unknown')
  expect(panel()).toHaveTextContent('This conversationunknown')
  expect(panel()).toHaveTextContent('Context usedunknown')
  expect(panel()).toHaveTextContent('Total is incomplete')
  expect(panel()).not.toHaveTextContent('$0.00 ')
})

test('usage is not saved, and a reopened conversation says it was not recorded', async () => {
  chat = [answer('One', 100, 10), answer('Two', 300, 20)]
  const user = start()
  await ask(user, 'Hello')
  await user.click(screen.getByRole('switch', { name: 'Zero Data Retention' }))
  await waitFor(() => expect(stored).not.toBeNull())
  expect(stored!.messages).toEqual([
    { role: 'user', content: 'Hello' },
    { role: 'assistant', content: 'One' },
  ])

  await user.click(button('New chat'))
  expect(panel()).toHaveTextContent('This conversationno replies yet')
  await user.click(button('Saved conversations'))
  await user.click(await screen.findByRole('button', { name: 'Open Hello' }))

  await waitFor(() => expect(log()).toHaveTextContent("Usage wasn't recorded."))
  expect(panel()).toHaveTextContent('This conversationunknown')
  expect(panel()).toHaveTextContent("earlier usage wasn't recorded")

  await ask(user, 'More')
  expect(panel()).toHaveTextContent('at least 300 input tokens, 20 output tokens')
})

test('a small amount never reads as zero', () => {
  expect(formatCost(0.00000007)).toBe('$0.000000070')
  expect(formatCost(0.0049)).toBe('$0.0049')
  expect(formatCost(0.15)).toBe('$0.15')
  expect(formatCost(12.4)).toBe('$12.40')
  expect(formatPercent(40, 256_000)).toBe('under 0.1%')
})
