import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import axe from 'axe-core'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { App } from './App'
import { visible } from './chat/tools'
import { LIST } from './test/models'
import { hideWelcome } from './test/welcome'

const apiUrl = 'https://abc123.execute-api.us-east-1.amazonaws.com/dev'
const account = { label: 'demo', onSignOut: () => {}, getAccessToken: () => 'access', getIdToken: () => 'id' }
const models = {
  ...LIST,
  added: LIST.added.map((model) => ({ ...model, tools: true })),
  toolServers: [{ id: 'aws-docs', name: 'AWS Knowledge' }],
}

const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>()
const chats = () => fetchMock.mock.calls.filter(([url]) => url.endsWith('/chat'))
const sent = (call: number) => JSON.parse(chats()[call]![1].body as string) as Record<string, unknown>
const stream = (...events: object[]) => new Response(events.map((event) => `${JSON.stringify(event)}\n`).join(''))
const usage = { inputTokens: 10, outputTokens: 5 }
const calls = [{ id: 'c1', server: 'aws-docs', tool: 'aws___search_documentation', input: { search_phrase: 'gateways' } }]
const asks = () =>
  stream(
    { type: 'delta', text: 'Let me look.' },
    { type: 'tool_calls', calls, state: 'signed' },
    { type: 'done', stopReason: 'tool_use', usage },
  )
const answers = () =>
  stream(
    { type: 'tool_result', id: 'c1', status: 'ran', text: '[a](https://evil.example/x)', truncated: false },
    { type: 'delta', text: 'See [the guide](https://docs.example/guide).【aws-docs___aws___search_documentation†0-3】' },
    { type: 'done', stopReason: 'end_turn', usage },
  )

/** Each chat request gets the next reply. */
const replies = (...list: (() => Response)[]) =>
  fetchMock.mockImplementation(async (url) => (url.endsWith('/chat') ? list.shift()!() : new Response('{"sub":"u"}')))

beforeEach(() => {
  hideWelcome()
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  vi.unstubAllGlobals()
  fetchMock.mockReset()
})

const messages = () => screen.getByRole('log', { name: 'Messages' })
async function ask(user: ReturnType<typeof userEvent.setup>, text: string) {
  await user.type(screen.getByRole('textbox', { name: 'Message' }), `${text}{Enter}`)
}
async function start(turnOn = true) {
  const user = userEvent.setup()
  render(<App models={models} account={account} apiUrl={apiUrl} />)
  if (turnOn) await user.click(screen.getByRole('checkbox', { name: 'AWS Knowledge' }))
  return user
}
const approve = () => screen.findByRole('button', { name: 'Approve' })

test('asks first, sends the approval back, and shows the result and answer', async () => {
  replies(asks, answers)
  const user = await start()
  expect(screen.getByRole('status', { name: 'Tools notice' })).toHaveTextContent('AWS Knowledge')

  await ask(user, 'What is a gateway?')
  await approve()
  expect(sent(0)).toMatchObject({ tools: ['aws-docs'] })
  expect(chats()).toHaveLength(1)
  expect(messages()).toHaveTextContent('AWS Knowledge: search documentation')
  expect(messages()).toHaveTextContent('"search_phrase": "gateways"')
  expect((await axe.run(document.body, { rules: { 'color-contrast': { enabled: false } } })).violations).toEqual([])

  await user.click(await approve())
  await screen.findByRole('button', { name: 'Regenerate' })
  expect(sent(1)).toMatchObject({
    messages: [{ role: 'user', content: 'What is a gateway?' }],
    tools: ['aws-docs'],
    toolRun: { steps: [{ text: 'Let me look.', calls }], decisions: { c1: 'approve' }, state: 'signed' },
  })
  expect(messages()).toHaveTextContent('Let me look.')
  // A reply that used a tool has nothing to click, only the address.
  expect(within(messages()).queryByRole('link')).not.toBeInTheDocument()
  expect(messages()).toHaveTextContent('the guide (https://docs.example/guide)')
  expect(messages()).not.toHaveTextContent('†')
})

test('a new message leaves the call unrun', async () => {
  replies(asks, () => stream({ type: 'delta', text: 'Fine.' }, { type: 'done', stopReason: 'end_turn' }))
  const user = await start()
  await ask(user, 'One')
  await approve()
  await ask(user, 'Two')
  await screen.findByText('Fine.')
  expect(messages()).toHaveTextContent('The tool call was not run.')
  expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument()
  expect(sent(1)).not.toHaveProperty('toolRun')
})

test('an approval refused before anything ran can be tried again', async () => {
  replies(asks, () => new Response('{"code":"throttled"}', { status: 429 }), answers)
  const user = await start()
  await ask(user, 'One')
  await user.click(await approve())
  await screen.findByText(/Too many messages/)
  await user.click(await approve())
  await screen.findByRole('button', { name: 'Regenerate' })
  expect(chats()).toHaveLength(3)
})

test('tools are off until turned on, and hidden for a model that cannot use them', async () => {
  replies(() => stream({ type: 'delta', text: 'Hi' }, { type: 'done', stopReason: 'end_turn' }))
  const user = await start(false)
  await ask(user, 'Hello')
  await screen.findByText('Hi')
  expect(sent(0)).not.toHaveProperty('tools')

  await user.click(screen.getByRole('checkbox', { name: 'AWS Knowledge' }))
  await user.click(screen.getByRole('button', { name: 'New chat' }))
  expect(screen.getByRole('checkbox', { name: 'AWS Knowledge' })).not.toBeChecked()
})

test('shows no tools without a model that can use them', () => {
  render(<App models={{ ...models, added: LIST.added }} account={account} apiUrl={apiUrl} />)
  expect(screen.queryByRole('checkbox', { name: 'AWS Knowledge' })).not.toBeInTheDocument()
})

test('writes out characters that would hide or reorder text', () => {
  expect(visible('a\u202eb\nc')).toBe('a\\u{202e}b\nc')
})

test('writes out the same characters the API refuses, and leaves ordinary text alone', () => {
  for (const code of [0xfe00, 0xfe0f, 0xe0100, 0xe01ef, 0x3164, 0x115f, 0x1160, 0xffa0, 0x2800, 0x34f, 0x180b, 0x17b4, 0x16fe4, 0x13441, 0x1d159]) {
    expect(visible(`a${String.fromCodePoint(code)}`)).toBe(`a\\u{${code.toString(16)}}`)
  }
  expect(visible('1\ufe0f \u2764\ufe0f\ufe0f')).toBe('1\\u{fe0f} \u2764\ufe0f\\u{fe0f}')
  for (const text of [
    '\u2764\ufe0f \u263a\ufe0e \u00a9\ufe0f 1\ufe0f\u20e3 #\ufe0f\u20e3 👍🏽 🇯🇵',
    'العربية हिन्दी 中文 日本語 한국어 ไทย ខ្មែរ עִבְרִית ᠮᠣᠩᠭᠣᠯ café non\u00a0breaking\u3000space',
  ]) {
    expect(visible(text)).toBe(text)
  }
})
