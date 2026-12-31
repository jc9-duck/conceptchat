// Token usage and estimated model cost (#64), through the UI.
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import axe from 'axe-core'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { App } from '../App'
import type { SavedMessage } from '../conversations/api'
import { chooseModel } from '../test/picker'
import { formatCost } from './usage'
import { LIST } from '../test/models'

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
let stored: { version: number; messages: SavedMessage[] } | null = null
const json = (body: object) => new Response(JSON.stringify(body))
/** The listed conversation: the one last saved, if any. */
let listed = 'kept'
const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
  if (url.endsWith('/chat')) return chat.shift()!()
  if (url.endsWith('/conversations')) {
    const item = { id: listed, title: 'Hello', version: 1, state: 'saved', updatedAt: '2026-12-27T00:00:00.000Z' }
    return json({ conversations: [item] })
  }
  if (!url.includes('/conversations/')) return json({ sub: 'user-1' })
  if (init.method === 'GET') return json({ id: 'kept', ...stored! })
  const { version, messages } = JSON.parse(init.body as string)
  stored = { version: version + 1, messages }
  listed = url.split('/').at(-1)!
  return json({ version: stored.version })
})

beforeEach(() => {
  chat = []
  stored = null
  listed = 'kept'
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
  render(<App models={LIST} account={account} apiUrl={apiUrl} />)
  return userEvent.setup()
}
const choose = chooseModel

test('shows each reply and the total, pricing each reply at the model that produced it', async () => {
  chat = [answer('One', 1000, 200), answer('Two', 2000, 300)]
  const user = start()
  expect(panel()).toHaveTextContent('This conversationno replies yet')
  expect(panel()).not.toHaveTextContent('$0.00 ')

  await ask(user, 'first')
  // 1000 x 0.15 + 200 x 0.65, per million.
  expect(log()).toHaveTextContent('1,000 input tokens, 200 output tokens, estimated $0.00028')

  await choose(user, 'openai.gpt-oss-20b-1:0')
  expect(panel()).toHaveTextContent('$0.070 input, $0.30 output per million tokens (from AWS\'s price list)')
  await ask(user, 'second')

  // 2000 x 0.07 + 300 x 0.30, per million; the first reply keeps its own price.
  expect(log()).toHaveTextContent('OpenAI gpt-oss-20b: 2,000 input tokens, 300 output tokens, estimated $0.00023')
  expect(log()).toHaveTextContent('estimated $0.00028')
  expect(panel()).toHaveTextContent('3,000 input tokens, 500 output tokens, $0.00051')
  expect(panel()).toHaveTextContent('Context used2,300 tokens')
  expect(panel()).toHaveTextContent('estimate of model tokens and web searches, not a bill')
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
  expect(panel()).toHaveTextContent('usage or price is unknown for 1 reply.')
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

const zdr = () => screen.getByRole('switch', { name: 'Zero Data Retention', hidden: true })
const said = (role: SavedMessage['role'], text: string, more: Partial<SavedMessage> = {}): SavedMessage => ({
  role,
  parts: [{ type: 'text', text }],
  ...more,
})
const record = (status: 'complete' | 'stopped' | 'failed', model: string, input?: number, output = 0) => ({
  id: crypto.randomUUID(),
  reply: { status, model, ...(input !== undefined && { usage: { inputTokens: input, outputTokens: output } }) },
})
/** As after a reload, or on another device. */
async function openSaved(user: ReturnType<typeof userEvent.setup>) {
  await user.click(button('Saved conversations'))
  await user.click(await screen.findByRole('button', { name: 'Open Hello' }))
  await within(log()).findByText('Hello')
}

test('saves what each reply used, and shows it and the total on a reopened conversation', async () => {
  chat = [answer('One', 1000, 200)]
  const user = start()
  await ask(user, 'Hello')
  await user.click(zdr())
  await waitFor(() => expect(stored).not.toBeNull())
  expect(stored!.messages[1].reply).toEqual({
    status: 'complete',
    model: 'nvidia.nemotron-super-3-120b',
    effort: 'medium',
    usage: { inputTokens: 1000, outputTokens: 200 },
  })
  expect(stored!.messages[0]).not.toHaveProperty('reply')

  await user.click(button('New chat'))
  expect(panel()).toHaveTextContent('This conversationno replies yet')
  await openSaved(user)

  expect(log()).toHaveTextContent('1,000 input tokens, 200 output tokens, estimated $0.00028')
  expect(panel()).toHaveTextContent('at least 1,000 input tokens, 200 output tokens, $0.00028')
  expect(panel()).toHaveTextContent('a saved conversation records only the replies it holds')
})

test('shows stopped and failed on a reopened conversation, and no price for a model that has gone', async () => {
  stored = {
    version: 1,
    messages: [
      said('user', 'Hello'),
      said('assistant', 'Cut', record('stopped', 'nvidia.nemotron-super-3-120b')),
      said('user', 'More'),
      said('assistant', 'Broke', record('failed', 'nvidia.nemotron-super-3-120b')),
      said('user', 'Again'),
      said('assistant', 'Old', record('complete', 'qwen.qwen3-retired', 500, 50)),
    ],
  }
  const user = start()
  await openSaved(user)

  expect(log()).toHaveTextContent('Stopped.')
  expect(log()).toHaveTextContent('This reply did not finish.')
  expect(log()).toHaveTextContent('qwen.qwen3-retired: 500 input tokens, 50 output tokens, cost unknown')
  expect(panel()).toHaveTextContent('This conversationunknown')
  expect(panel()).toHaveTextContent('usage or price is unknown for 3 replies.')
  expect(panel()).not.toHaveTextContent('$0.00 ')
})

test('reopening the open conversation counts each reply once, and adds replies from elsewhere', async () => {
  chat = [answer('One', 100, 10), answer('Again', 100, 20)]
  const user = start()
  await ask(user, 'Hello')
  await user.click(zdr())
  await waitFor(() => expect(stored?.version).toBe(1))
  await user.click(button('Regenerate'))
  await waitFor(() => expect(stored?.version).toBe(2))
  stored!.messages.push(said('user', 'phone'), said('assistant', 'Hi', record('complete', 'openai.gpt-oss-20b-1:0', 7, 3)))

  await openSaved(user)

  // Both replies asked for here, and the one asked for on the other device.
  await waitFor(() => expect(panel()).toHaveTextContent('207 input tokens, 33 output tokens'))
})

test('a schema 1 conversation opens, says usage was not recorded, and saves on', async () => {
  // As the API returns one: no IDs and no records.
  stored = { version: 1, messages: [said('user', 'Hello'), said('assistant', 'One')] }
  chat = [answer('Two', 300, 20)]
  const user = start()
  await openSaved(user)

  expect(log()).toHaveTextContent("Usage wasn't recorded.")
  expect(panel()).toHaveTextContent('This conversationunknown')

  await ask(user, 'More')
  await waitFor(() => expect(stored!.version).toBe(2))
  expect(stored!.messages[1]).not.toHaveProperty('reply')
  expect(stored!.messages[3].reply).toMatchObject({ status: 'complete' })
  expect(panel()).toHaveTextContent('at least 300 input tokens, 20 output tokens')
})

test('saving again keeps lineage, and regenerating keeps the parent', async () => {
  const asked = crypto.randomUUID()
  const lineage = { parentMessageId: asked, attempt: { number: 2 } }
  stored = {
    version: 1,
    messages: [said('user', 'Hello', { id: asked }), said('assistant', 'One', { id: crypto.randomUUID(), ...lineage })],
  }
  chat = [answer('Two'), answer('Three')]
  const user = start()
  await openSaved(user)

  await ask(user, 'More')
  await waitFor(() => expect(stored!.version).toBe(2))
  expect(stored!.messages[1]).toMatchObject(lineage)

  await openSaved(user)
  // The latest reply has no lineage; give the earlier one the last word.
  stored!.messages.splice(2)
  stored!.version = 3
  await openSaved(user)
  await user.click(button('Regenerate'))
  await waitFor(() => expect(stored!.version).toBe(4))
  expect(stored!.messages[1].parentMessageId).toBe(asked)
  expect(stored!.messages[1]).not.toHaveProperty('attempt')
})

test('refuses a saved part it cannot show, and stays usable', async () => {
  stored = { version: 1, messages: [{ role: 'user', parts: [{ type: 'image' as 'text', text: 'x' }] }] }
  const user = start()
  await user.click(button('Saved conversations'))
  await user.click(await screen.findByRole('button', { name: 'Open Hello' }))

  expect(await screen.findByRole('alert')).toHaveTextContent('Hello')
  expect(button('New chat')).toBeEnabled()
})

test('a small amount never reads as zero', () => {
  expect(formatCost(0.00000007)).toBe('$0.000000070')
  expect(formatCost(0.0049)).toBe('$0.0049')
  expect(formatCost(0.15)).toBe('$0.15')
  expect(formatCost(12.4)).toBe('$12.40')
})

// #228: what is left of the user's spending budget.
test('shows what is left of a budget, reads it again after a reply, and says when it is used up', async () => {
  chat = [answer('Hi', 10, 5), () => new Response(JSON.stringify({ code: 'budget_used' }), { status: 402 })]
  let leftUsd = 4.999
  const before = fetchMock.getMockImplementation()!
  fetchMock.mockImplementation(async (url, init) =>
    url.endsWith('/models') ? json({ ...LIST, budget: { leftUsd, ofUsd: 5 } }) : before(url, init),
  )
  render(<App models={{ ...LIST, budget: { leftUsd: 5, ofUsd: 5 } }} account={account} apiUrl={apiUrl} />)
  const user = userEvent.setup()
  expect(screen.getByText(/Spending budget/).textContent).toContain('$5.00 left of $5.00')

  leftUsd = 4.5
  await ask(user, 'Hello')
  await waitFor(() => expect(screen.getByText(/Spending budget/).textContent).toContain('$4.50 left'))

  await ask(user, 'Again')
  expect(within(log()).getByText(/Not enough of your spending budget is left/)).toBeTruthy()
  fetchMock.mockImplementation(before)
})

test('shows no budget for an account without a limit', async () => {
  start()
  expect(screen.queryByText(/Spending budget/)).toBeNull()
})
