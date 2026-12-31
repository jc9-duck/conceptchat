// Copy, regenerate, and markdown rendering (#58, #57, #31), through the UI.
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import axe from 'axe-core'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { App } from '../App'
import type { SavedMessage } from '../conversations/api'
import { chooseModel } from '../test/picker'
import { Markdown } from '../components/Markdown'
import { LIST } from '../test/models'

const apiUrl = 'https://abc123.execute-api.us-east-1.amazonaws.com/dev'
const account = {
  label: 'demo@example.com',
  onSignOut: () => {},
  getAccessToken: () => 'access-token',
  getIdToken: () => 'id-token',
}

const stream = (...events: object[]) => new Response(events.map((event) => `${JSON.stringify(event)}\n`).join(''))
const answer = (text: string, stopReason = 'end_turn') => () =>
  stream({ type: 'delta', text }, { type: 'done', stopReason })

/** The chat replies to give, in order. */
let chat: ((init: RequestInit) => Response)[] = []
let stored: { version: number; messages: SavedMessage[] } | null = null
/** Store the next save but lose its reply. */
let loseReply = false

const json = (status: number, body: object) => new Response(JSON.stringify(body), { status })

const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
  if (url.endsWith('/chat')) return chat.shift()!(init)
  if (!url.includes('/conversations')) return json(200, { sub: 'user-1' })
  if (init.method === 'GET') return json(200, { ...stored! })
  const { version, messages } = JSON.parse(init.body as string)
  if (version !== (stored?.version ?? 0)) return json(409, { code: 'version_conflict' })
  stored = { version: version + 1, messages }
  if (loseReply) {
    loseReply = false
    throw new TypeError('lost')
  }
  return json(200, { version: stored.version })
})

const calls = (path: string) => fetchMock.mock.calls.filter(([url]) => url.includes(path))
const sentTurns = (n: number) => JSON.parse(calls('/chat')[n][1].body as string).messages

beforeEach(() => {
  chat = []
  stored = null
  loseReply = false
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  fetchMock.mockClear()
})

const log = () => screen.getByRole('log', { name: 'Messages' })
const button = (name: string) => screen.getByRole('button', { name })
const toggle = () => screen.getByRole('switch', { name: 'Zero Data Retention', hidden: true })
const saveStatus = (text: string) =>
  waitFor(() => expect(screen.getByRole('status', { name: 'Save status' })).toHaveTextContent(text))
const idle = () => screen.findByRole('button', { name: 'Send' })

async function start(...replies: typeof chat) {
  chat = replies
  const user = userEvent.setup()
  render(<App models={LIST} account={account} apiUrl={apiUrl} />)
  await user.type(screen.getByRole('textbox', { name: 'Message' }), 'Hello{Enter}')
  await idle()
  return user
}

test('copies a whole message as its markdown source, and one code block alone', async () => {
  const source = 'Run **this**:\n\n```sh\nls -l\npwd\n```\n'
  const user = await start(answer(source))
  const write = vi.spyOn(navigator.clipboard, 'writeText')

  const [mine, theirs] = within(log()).getAllByRole('button', { name: 'Copy message' })
  await user.click(mine)
  expect(write).toHaveBeenLastCalledWith('Hello')
  await user.click(theirs)
  expect(write).toHaveBeenLastCalledWith(source)
  await user.click(button('Copy code'))
  expect(write).toHaveBeenLastCalledWith('ls -l\npwd')
  expect(within(log()).getAllByText('Copied')).toHaveLength(3)
})

test('says when copying fails', async () => {
  const user = await start(answer('Hi'))
  vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'))

  await user.click(within(log()).getAllByRole('button', { name: 'Copy message' })[1])

  expect(await within(log()).findByText('Copy failed')).toBeVisible()
})

test('Regenerate replaces the latest reply with one more chat request, without repeating the message', async () => {
  const user = await start(answer('First'), answer('Second'), answer('Third'))

  await user.click(button('Regenerate'))
  await within(log()).findByText('Second')
  await idle()
  await user.click(button('Regenerate'))
  await within(log()).findByText('Third')

  expect(within(log()).queryByText('First')).toBeNull()
  expect(within(log()).queryByText('Second')).toBeNull()
  expect(within(log()).getAllByText('Hello')).toHaveLength(1)
  expect(calls('/chat')).toHaveLength(3)
  expect(sentTurns(2)).toEqual([{ role: 'user', content: 'Hello' }])
  expect(calls('/conversations')).toHaveLength(0)
  expect(toggle()).toBeChecked()
})

test('only the latest reply can be regenerated, with the earlier turns resent', async () => {
  const user = await start(answer('One'), answer('Two'), answer('Again'))
  await user.type(screen.getByRole('textbox', { name: 'Message' }), 'More{Enter}')
  await within(log()).findByText('Two')
  await idle()

  expect(screen.getAllByRole('button', { name: 'Regenerate' })).toHaveLength(1)
  await user.click(button('Regenerate'))
  await within(log()).findByText('Again')

  expect(within(log()).getByText('One')).toBeVisible()
  expect(sentTurns(2)).toEqual([
    { role: 'user', content: 'Hello' },
    { role: 'assistant', content: 'One' },
    { role: 'user', content: 'More' },
  ])
})

test.each([
  ['the cap refuses it', () => json(429, { code: 'day_limit' }), "daily chat limit"],
  ['it breaks part way', () => stream({ type: 'delta', text: 'Half' }, { type: 'error', code: 'broken' }), 'broke'],
  ['it returns nothing', () => stream({ type: 'done', stopReason: 'end_turn' }), 'without writing an answer'],
])('a regeneration keeps the previous reply when %s', async (_case, reply, words) => {
  const user = await start(answer('Keep me'), reply)
  await user.click(toggle())
  await saveStatus('Saved.')

  await user.click(button('Regenerate'))
  await waitFor(() => expect(within(log()).getByRole('alert')).toHaveTextContent(words))

  expect(within(log()).getByRole('alert')).toHaveTextContent('Your previous reply is kept.')
  expect(within(log()).getByText('Keep me')).toBeVisible()
  expect(within(log()).queryByText('Half')).toBeNull()
  expect(stored).toMatchObject({ version: 1, messages: [{}, { parts: [{ type: 'text', text: 'Keep me' }] }] })
})

test('Stop during a regeneration keeps the previous reply', async () => {
  const half = () =>
    new Response(
      new ReadableStream({
        start: (controller) =>
          controller.enqueue(new TextEncoder().encode(`${JSON.stringify({ type: 'delta', text: 'Half' })}\n`)),
      }),
    )
  const user = await start(answer('Keep me'), half)

  await user.click(button('Regenerate'))
  await within(log()).findByText('Half')
  await user.click(button('Stop'))
  await idle()

  expect(within(log()).getByRole('alert')).toHaveTextContent('Stopped. Your previous reply is kept.')
  expect(within(log()).getByText('Keep me')).toBeVisible()
  expect(within(log()).queryByText('Half')).toBeNull()
})

test('a saved conversation saves the regenerated reply over the old one', async () => {
  const user = await start(answer('Old'), answer('New'))
  await user.click(toggle())
  await saveStatus('Saved.')

  await user.click(button('Regenerate'))
  await within(log()).findByText('New')
  await saveStatus('Saved.')

  await waitFor(() => expect(stored!.version).toBe(2))
  expect(stored!.messages).toMatchObject([
    { role: 'user', parts: [{ type: 'text', text: 'Hello' }] },
    { role: 'assistant', parts: [{ type: 'text', text: 'New' }], reply: { status: 'complete' } },
  ])
})

test('turning saving Off while regenerating saves the old reply until the new one completes', async () => {
  let finish = () => {}
  const held = () =>
    new Response(
      new ReadableStream({
        start(controller) {
          finish = () => {
            const events = [{ type: 'delta', text: 'New' }, { type: 'done' }]
            controller.enqueue(new TextEncoder().encode(events.map((e) => `${JSON.stringify(e)}\n`).join('')))
          }
        },
      }),
    )
  const user = await start(answer('Old'), held)

  await user.click(button('Regenerate'))
  await user.click(toggle())
  await waitFor(() => expect(stored?.messages[1]?.parts[0]).toMatchObject({ text: 'Old' }))
  finish()

  await waitFor(() => expect(stored!.messages[1].parts[0]).toMatchObject({ text: 'New' }))
  expect(stored!.messages).toHaveLength(2)
})

test('regenerating after a save whose reply was lost still saves the new reply', async () => {
  const user = await start(answer('Old'), answer('New'))
  loseReply = true
  await user.click(toggle())
  await saveStatus("Couldn't confirm")

  await user.click(button('Regenerate'))
  await within(log()).findByText('New')

  await saveStatus('Saved.')
  expect(stored).toMatchObject({ version: 2, messages: [{}, { parts: [{ type: 'text', text: 'New' }] }] })
})

test('renders markdown, including tables and code blocks', async () => {
  await start(answer('# Title\n\n- **bold** item\n- [x] done\n\n| a | b |\n|:-|-:|\n| 1 | 2 |\n\n```js\nconst a = 1\n```'))

  expect(within(log()).getByRole('heading', { level: 3, name: 'Title' })).toBeVisible()
  expect(within(log()).getByText('bold').tagName).toBe('STRONG')
  expect(within(log()).getByRole('table')).toBeVisible()
  expect(within(log()).getByText('const a = 1').closest('pre')).not.toBeNull()
  expect(await axe.run(document.body, { rules: { 'color-contrast': { enabled: false } } })).toMatchObject({
    violations: [],
  })
})

test('untrusted markup stays inert: no HTML, no images, only safe links', () => {
  const source = [
    '<script>alert(1)</script>',
    '<img src="https://evil.example/a.png" onerror="alert(1)">',
    '![pixel](https://evil.example/p.png?q=secret)',
    '![ref][r]',
    '[js](javascript:alert(1)) [data](data:text/html,x) [rel](/logout) [proto](//evil.example) [enc](&#106;avascript:alert(1))',
    '[good](https://example.com/a)',
    '[r]: https://evil.example/r.png',
  ].join('\n\n')
  const { container } = render(<Markdown text={source} />)

  expect(container.querySelector('script, img, iframe, [onerror], [src]')).toBeNull()
  expect(container).toHaveTextContent('<script>alert(1)</script>')
  expect(container).toHaveTextContent('[Image not shown: pixel]')
  const links = [...container.querySelectorAll('a')]
  expect(links.map((link) => link.getAttribute('href'))).toEqual(['https://example.com/a'])
  expect(links[0]).toHaveAttribute('rel', 'noopener noreferrer nofollow')
})

test('a reply too deeply nested to render is shown as text', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  // Rendering overflows the stack from about 2,000 levels. Far deeper only makes
  // the parse slow enough to time out in a full run.
  const { container } = render(<Markdown text={`${'>'.repeat(5_000)} deep`} />)

  expect(container.querySelector('.message-text')).toHaveTextContent('deep')
})

const unavailable = () => json(502, { code: 'model_unavailable' })
const pick = chooseModel
const sentModel = (n: number) => JSON.parse(calls('/chat')[n][1].body as string).model

test('keeps the message when the model is unavailable, and retries with another', async () => {
  const user = await start(unavailable, answer('Hi'))

  expect(within(log()).getByRole('alert')).toHaveTextContent('This model is unavailable. Pick another.')
  expect(within(log()).getByText('Hello')).toBeInTheDocument()

  await pick(user, 'openai.gpt-oss-20b-1:0')
  await user.click(button('Regenerate'))
  await idle()
  expect(sentModel(1)).toBe('openai.gpt-oss-20b-1:0')
  expect(sentTurns(1)).toEqual([{ role: 'user', content: 'Hello' }])
  expect(within(log()).getByText('Hi')).toBeInTheDocument()
  expect(within(log()).queryByRole('alert')).not.toBeInTheDocument()
})

test.each([
  ['unavailable', unavailable, 'This model is unavailable. Pick another.'],
  ['throttled', () => json(429, { code: 'throttled' }), 'Too many messages at once.'],
  ['too slow', () => json(504, { code: 'timeout' }), 'The reply took too long'],
  ['out of room', () => stream({ type: 'done', stopReason: 'max_tokens' }), 'used up its reply limit'],
])('keeps the earlier reply when a regeneration is %s', async (_, failure, words) => {
  const user = await start(answer('First reply'), failure, answer('Second reply'))
  await user.click(toggle())
  await saveStatus('Saved.')

  await user.click(button('Regenerate'))
  await idle()
  expect(within(log()).getByRole('alert')).toHaveTextContent(words)
  expect(within(log()).getByRole('alert')).toHaveTextContent('Your previous reply is kept.')
  expect(within(log()).getByText('First reply')).toBeInTheDocument()
  expect(stored!.messages.at(-1)).toMatchObject({ role: 'assistant', parts: [{ type: 'text', text: 'First reply' }] })

  await pick(user, 'qwen.qwen3-next-80b-a3b')
  await user.click(button('Regenerate'))
  await saveStatus('Saved.')
  expect(sentModel(2)).toBe('qwen.qwen3-next-80b-a3b')
  // The saved format is unchanged: no model or effort in it.
  expect(stored!.messages).toMatchObject([
    { role: 'user', parts: [{ type: 'text', text: 'Hello' }] },
    { role: 'assistant', parts: [{ type: 'text', text: 'Second reply' }] },
  ])
})
