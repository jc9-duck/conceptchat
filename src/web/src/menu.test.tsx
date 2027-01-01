// The side menu (#302). How it looks and slides needs a real browser.
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import axe from 'axe-core'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { App } from './App'
import { PHONE } from './components/menu'
import { LIST } from './test/models'
import { hideWelcome } from './test/welcome'

const apiUrl = 'https://abc123.execute-api.us-east-1.amazonaws.com/dev'
const account = {
  label: 'demo@example.com',
  onSignOut: () => {},
  getAccessToken: () => 'access-token',
  getIdToken: () => 'id-token',
}

beforeEach(() => {
  localStorage.clear()
  hideWelcome()
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url.endsWith('/instructions')) return new Response('{"instructions":null,"limits":{"maxChars":40}}')
      if (url.endsWith('/memories')) return new Response('{"memories":[],"limits":{"maxMemories":5,"maxChars":40}}')
      if (url.includes('/projects')) {
        return new Response('{"projects":[],"limits":{"maxProjects":3,"maxInstructionChars":40}}')
      }
      return new Response(url.endsWith('/conversations') ? '{"conversations":[]}' : '{"sub":"user-1"}')
    }),
  )
})
afterEach(() => vi.unstubAllGlobals())

const onPhone = () =>
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === PHONE,
    addEventListener: () => {},
    removeEventListener: () => {},
  }))

const start = () => {
  render(<App models={LIST} account={account} apiUrl={apiUrl} />)
  return userEvent.setup()
}
const button = (name: string | RegExp) => screen.getByRole('button', { name })
const toggle = () => button('Menu')
// jsdom still finds what is inside an inert element, so the tests ask for it.
const menu = () => screen.getByRole('navigation', { name: 'Menu' })
const chat = () => screen.getByRole('main').parentElement!

test('on a wide screen is open, and remembers being closed', async () => {
  const user = start()
  expect(toggle()).toHaveAttribute('aria-expanded', 'true')
  expect(menu()).not.toHaveAttribute('inert')
  expect(chat()).not.toHaveAttribute('inert')

  await user.click(toggle())
  expect(toggle()).toHaveAttribute('aria-expanded', 'false')
  expect(menu()).toHaveAttribute('inert')
  expect(localStorage.getItem('openchat.menu')).toBe('closed')
})

test('stays closed on the next visit, and opening it again is remembered', async () => {
  localStorage.setItem('openchat.menu', 'closed')
  const user = start()
  expect(menu()).toHaveAttribute('inert')
  await user.click(toggle())
  expect(menu()).not.toHaveAttribute('inert')
  expect(localStorage.getItem('openchat.menu')).toBeNull()
})

test('on a phone starts closed, then lies over a chat that cannot be reached', async () => {
  onPhone()
  const user = start()
  expect(menu()).toHaveAttribute('inert')

  await user.click(toggle())
  expect(menu()).toHaveFocus()
  expect(chat()).toHaveAttribute('inert')
  expect(screen.queryByRole('link', { name: 'Skip to message input' })).not.toBeInTheDocument()
  expect(localStorage.getItem('openchat.menu')).toBeNull()
  expect((await axe.run(document.body, { rules: { 'color-contrast': { enabled: false } } })).violations).toEqual([])
})

test.each(['Escape', 'a tap beside it', 'a tap on the header', 'the menu button'])(
  'on a phone closes on %s',
  async (how) => {
    onPhone()
    const user = start()
    await user.click(toggle())
    if (how === 'Escape') await user.keyboard('{Escape}')
    else if (how === 'a tap beside it') await user.click(document.querySelector('.menu-backdrop')!)
    else if (how === 'a tap on the header') await user.click(screen.getByRole('heading', { name: 'ConceptChat' }))
    else await user.click(toggle())
    expect(menu()).toHaveAttribute('inert')
    expect(chat()).not.toHaveAttribute('inert')
    if (how !== 'a tap on the header') expect(toggle()).toHaveFocus()
  },
)

const SECTIONS = [
  ['Saved conversations', 'Saved conversations'],
  ['Projects', 'Projects'],
  [/^Memory/, 'Memory'],
  ['Instructions', 'Custom instructions'],
] as const
const section = (name: string) => screen.queryByRole('group', { name })
const audit = async () =>
  (await axe.run(document.body, { rules: { 'color-contrast': { enabled: false } } })).violations

test.each(SECTIONS)('%s opens and closes in place in the menu', async (name, title) => {
  const user = start()
  await user.click(button(name))
  expect(button(name)).toHaveAttribute('aria-expanded', 'true')
  expect(within(menu()).getByRole('group', { name: title })).toHaveFocus()
  expect(chat()).not.toHaveAttribute('inert')
  expect(await audit()).toEqual([])

  await user.click(button(name))
  expect(button(name)).toHaveAttribute('aria-expanded', 'false')
  expect(section(title)).not.toBeInTheDocument()
  expect(button(name)).toHaveFocus()
})

test('one section is open at a time', async () => {
  const user = start()
  await user.click(button('Projects'))
  await user.click(button('Instructions'))
  expect(section('Projects')).not.toBeInTheDocument()
  expect(section('Custom instructions')).toBeInTheDocument()
})

test('an open section is still there when the menu is closed and reopened', async () => {
  const user = start()
  await user.click(button(/^Memory/))
  await user.type(await screen.findByRole('textbox', { name: 'New memory' }), 'Not saved yet')
  await user.click(toggle())
  expect(menu()).toHaveAttribute('inert')
  await user.click(toggle())
  expect(screen.getByRole('textbox', { name: 'New memory' })).toHaveValue('Not saved yet')
})

test.each(SECTIONS)('on a phone, %s opens inside the menu, and Escape closes it first', async (name, title) => {
  onPhone()
  const user = start()
  await user.click(toggle())
  await user.click(button(name))
  expect(menu()).not.toHaveAttribute('inert')
  expect(section(title)).toHaveFocus()

  await user.keyboard('{Escape}')
  expect(section(title)).not.toBeInTheDocument()
  expect(menu()).not.toHaveAttribute('inert')
  expect(button(name)).toHaveFocus()

  await user.keyboard('{Escape}')
  expect(menu()).toHaveAttribute('inert')
  expect(toggle()).toHaveFocus()
})

test('on a phone, New chat closes the menu', async () => {
  onPhone()
  const user = start()
  await user.click(toggle())
  await user.click(button('New chat'))
  expect(menu()).toHaveAttribute('inert')
  expect(toggle()).toHaveFocus()
})

test('on a phone, About opens the welcome and closing it returns to the menu button', async () => {
  onPhone()
  const user = start()
  await user.click(toggle())
  await user.click(button('About ConceptChat'))
  expect(menu()).toHaveAttribute('inert')
  await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }))
  expect(toggle()).toHaveFocus()
})

test('"remember" with the menu closed shows the Memory section, and leaves the choice to stay closed', async () => {
  localStorage.setItem('openchat.menu', 'closed')
  const user = start()
  await user.type(screen.getByRole('textbox', { name: 'Message' }), 'remember I like tea{Enter}')
  expect(menu()).not.toHaveAttribute('inert')
  expect(await screen.findByRole('textbox', { name: 'New memory' })).toHaveValue('I like tea')
  expect(localStorage.getItem('openchat.menu')).toBe('closed')
})
