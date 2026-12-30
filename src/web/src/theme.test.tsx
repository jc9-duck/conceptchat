import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, test } from 'vitest'
import script from '../public/theme.js?raw'
import { ThemeButton } from './components/ThemeButton'

// What a page load does before React starts.
const load = () => {
  delete document.documentElement.dataset.theme
  new Function(script)()
}
const chosen = () => document.documentElement.dataset.theme

beforeEach(() => localStorage.clear())

test('follows the system by default and saves nothing', () => {
  load()
  render(<ThemeButton />)
  expect(screen.getByRole('button', { name: 'Theme: System' })).toBeInTheDocument()
  expect(chosen()).toBeUndefined()
  expect(localStorage.length).toBe(0)
})

test('the keyboard cycles System, Light, Dark, and System forgets the choice', async () => {
  const user = userEvent.setup()
  load()
  render(<ThemeButton />)
  await user.tab()

  await user.keyboard('{Enter}')
  expect(screen.getByRole('button', { name: 'Theme: Light' })).toHaveFocus()
  expect(chosen()).toBe('light')
  await user.keyboard(' ')
  expect(chosen()).toBe('dark')
  expect(localStorage.getItem('openchat.theme')).toBe('dark')
  await user.keyboard('{Enter}')
  expect(screen.getByRole('button', { name: 'Theme: System' })).toBeInTheDocument()
  expect(chosen()).toBeUndefined()
  expect(localStorage.length).toBe(0)
})

test.each([
  ['light', 'Theme: Light'],
  ['dark', 'Theme: Dark'],
])('a saved %s choice is applied on load', (saved, name) => {
  localStorage.setItem('openchat.theme', saved)
  load()
  render(<ThemeButton />)
  expect(chosen()).toBe(saved)
  expect(screen.getByRole('button', { name })).toBeInTheDocument()
})

test('an unknown saved value is ignored', () => {
  localStorage.setItem('openchat.theme', 'purple')
  load()
  expect(chosen()).toBeUndefined()
})
