// The welcome for testers (#167). jsdom has no modal dialogs (test/setup.ts
// stands in), so focus trapping and Escape are the browser's and not tested here.
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import axe from 'axe-core'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import variables from '../../../../infra/dev/variables.tf?raw'
import { App } from '../App'

const account = { label: 'demo@example.com', onSignOut: () => {}, getAccessToken: () => undefined, getIdToken: () => undefined }
const welcome = () => screen.queryByRole('dialog', { name: 'Welcome to ConceptChat' })
const checkbox = () => screen.getByRole('checkbox', { name: 'Don’t show again on this browser' })
const close = () => screen.getByRole('button', { name: 'Close' })
const about = () => screen.getByRole('button', { name: 'About ConceptChat' })

beforeEach(() => localStorage.clear())
afterEach(() => vi.restoreAllMocks())

test('shows after sign-in, takes focus, and has no axe violations', async () => {
  render(<App account={account} />)

  expect(welcome()).toBeInTheDocument()
  expect(screen.getByRole('heading', { name: 'Welcome to ConceptChat' })).toHaveFocus()
  expect(within(welcome()!).getByRole('link', { name: 'Read the code on GitHub' })).toHaveAttribute(
    'href',
    'https://github.com/jc9-duck/conceptchat',
  )
  expect((await axe.run(document.body, { rules: { 'color-contrast': { enabled: false } } })).violations).toEqual([])
})

test('comes back next time unless the box is ticked, and reopens from the header', async () => {
  const user = userEvent.setup()
  const first = render(<App account={account} />)
  await user.click(close())
  expect(welcome()).not.toBeInTheDocument()
  expect(about()).toHaveFocus()
  first.unmount()

  const second = render(<App account={account} />)
  await user.click(checkbox())
  await user.click(close())
  second.unmount()

  render(<App account={account} />)
  expect(welcome()).not.toBeInTheDocument()

  // Reopened, the box shows the choice, and unticking it undoes it.
  await user.click(about())
  expect(checkbox()).toBeChecked()
  await user.click(checkbox())
  await user.click(close())
  expect(localStorage.length).toBe(0)
})

test('still closes when the browser cannot store the choice', async () => {
  const blocked = () => {
    throw new DOMException('blocked', 'SecurityError')
  }
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(blocked)
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked)
  const user = userEvent.setup()
  render(<App account={account} />)

  await user.click(checkbox())
  await user.click(close())
  expect(welcome()).not.toBeInTheDocument()
})

test('states the default limits', () => {
  render(<App account={account} />)
  const byDefault = (name: string) =>
    Number(new RegExp(`variable "${name}" \\{[^}]*?default\\s*=\\s*(\\d+)`).exec(variables)![1]).toLocaleString('en-US')

  expect(welcome()).toHaveTextContent(
    `${byDefault('chat_daily_limit')} a day and ${byDefault('chat_monthly_limit')} a month`,
  )
})

test('says what is kept with Zero Data Retention on, and that a title uses a chat', () => {
  render(<App account={account} />)

  expect(welcome()).toHaveTextContent(/kept even while Zero Data Retention is on.*projects’ names and instructions/)
  expect(welcome()).toHaveTextContent(/give it a title, which uses one more chat/)
})
