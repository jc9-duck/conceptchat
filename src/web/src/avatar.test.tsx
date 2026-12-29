import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import securityHeaders from '../../../infra/dev/functions/security-headers.js?raw'
import { App } from './App'
import { LIST } from './test/models'
import { hideWelcome } from './test/welcome'

// #202: the user's picture, and nothing else from that host.
const AVATAR = 'https://lh3.googleusercontent.com/a/abc=s96-c'
const account = { label: 'demo@example.com', onSignOut: () => {}, getAccessToken: () => 'a', getIdToken: () => 'i' }

const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>()
beforeEach(() => {
  hideWelcome()
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  vi.unstubAllGlobals()
  fetchMock.mockReset()
})

const avatar = () => document.querySelector('.account .avatar')!

test('shows the picture over the initial, without a referrer', () => {
  render(<App models={LIST} account={{ ...account, picture: AVATAR }} />)

  const image = avatar().querySelector('img')!
  expect(image).toHaveAttribute('src', AVATAR)
  expect(image).toHaveAttribute('referrerpolicy', 'no-referrer')
  expect(image).toHaveAttribute('alt', '')
  expect(avatar()).toHaveTextContent('D')
})

test('keeps the initial when there is no picture', () => {
  render(<App models={LIST} account={account} />)

  expect(avatar()).toHaveTextContent('D')
  expect(avatar().querySelector('img')).toBeNull()
})

test('keeps the initial when the picture fails to load', () => {
  render(<App models={LIST} account={{ ...account, picture: AVATAR }} />)
  fireEvent.error(avatar().querySelector('img')!)

  expect(avatar()).toHaveTextContent('D')
  expect(avatar().querySelector('img')).toBeNull()
})

// The policy now allows the host, so only the renderer keeps these out.
test('loads no image from a model reply or a tool result, even from the avatar host', async () => {
  const image = `![pixel](${AVATAR}) <img src="${AVATAR}">`
  const usage = { inputTokens: 1, outputTokens: 1 }
  const calls = [{ id: 'c1', server: 'aws-docs', tool: 'search', input: {} }]
  const replies = [
    [
      { type: 'delta', text: image },
      { type: 'tool_calls', calls, state: 'signed' },
      { type: 'done', stopReason: 'tool_use', usage },
    ],
    [
      { type: 'tool_result', id: 'c1', status: 'ran', text: image, truncated: false },
      { type: 'delta', text: image },
      { type: 'done', stopReason: 'end_turn', usage },
    ],
  ]
  fetchMock.mockImplementation(async (url) =>
    url.endsWith('/chat')
      ? new Response(replies.shift()!.map((event) => `${JSON.stringify(event)}\n`).join(''))
      : new Response('{"sub":"u"}'),
  )
  const user = userEvent.setup()
  const models = {
    ...LIST,
    added: LIST.added.map((model) => ({ ...model, tools: true })),
    toolServers: [{ id: 'aws-docs', name: 'AWS Knowledge' }],
  }
  render(<App models={models} account={account} apiUrl="https://api.example/dev" />)
  await user.click(screen.getByRole('checkbox', { name: 'AWS Knowledge' }))
  await user.type(screen.getByRole('textbox', { name: 'Message' }), 'Hello{Enter}')
  await user.click(await screen.findByRole('button', { name: 'Approve' }))
  await screen.findByRole('button', { name: 'Regenerate' })

  const log = screen.getByRole('log', { name: 'Messages' })
  // The result is shown as text, and the replies name the image they left out.
  expect(log).toHaveTextContent(`<img src="${AVATAR}">`)
  expect(log).toHaveTextContent('[Image not shown: pixel]')
  expect(log.querySelector('img, [src], [style*="url("]')).toBeNull()
})

test('allows images from this site and the avatar host only', () => {
  expect(securityHeaders).toContain("\"img-src 'self' data: https://lh3.googleusercontent.com\",")
})
