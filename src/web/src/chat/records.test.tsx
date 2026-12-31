// Usage records (#254), as the app shows them: the server's cost, and wording
// that follows the deployment's setting.
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { App } from '../App'
import { LIST } from '../test/models'

const account = {
  label: 'demo@example.com',
  onSignOut: () => {},
  getAccessToken: () => 'access-token',
  getIdToken: () => 'id-token',
}

afterEach(() => vi.unstubAllGlobals())

test.each([
  ['metadata', 'Usage details are recorded even when this is On'],
  ['strict', 'Per-reply usage records are off. Sign-in, counts and AWS logs are still kept.'],
  [undefined, 'Usage details, not your messages, may be recorded even when this is On.'],
] as const)('says by the switch what is recorded, when the setting is %s', (usageRecords, words) => {
  const { container } = render(<App models={{ ...LIST, usageRecords }} account={account} />)

  expect(container).toHaveTextContent(words)
  expect(container).not.toHaveTextContent(/nothing is (recorded|kept|stored)/i)
  expect(screen.getByRole('link', { name: 'What is and is not kept', hidden: true })).toHaveAttribute(
    'href',
    expect.stringMatching(/docs\/data-kept\.md$/),
  )
})

test('shows the cost the server worked out, not one from the listed price', async () => {
  const events = [
    { type: 'delta', text: 'Hi' },
    { type: 'done', stopReason: 'end_turn', usage: { inputTokens: 1000, outputTokens: 200 }, costUsd: 0.5 },
  ]
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(events.map((event) => `${JSON.stringify(event)}\n`).join(''))),
  )
  render(<App models={LIST} account={account} apiUrl="https://api.example.com/dev" />)
  const user = userEvent.setup()
  await user.type(screen.getByRole('textbox', { name: 'Message' }), 'Hello{Enter}')

  expect(await screen.findByText(/estimated \$0\.50/)).toBeInTheDocument()
})
