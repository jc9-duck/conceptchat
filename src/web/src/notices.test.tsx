// What is written under the message box, and what opens from its icons (#263).
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import axe from 'axe-core'
import { beforeEach, expect, test } from 'vitest'
import { App } from './App'
import { LIST } from './test/models'
import { hideWelcome } from './test/welcome'

const account = { label: 'demo', onSignOut: () => {}, getAccessToken: () => 'access', getIdToken: () => 'id' }
const added = LIST.added.map((model) => ({ ...model, tools: true }))
const models = { ...LIST, added, checkedAt: '2026-12-30T12:00:00Z', webSearch: true }
const show = () => render(<App models={models} account={account} />)
const privacy = () => screen.getByRole('button', { name: /^Privacy/ })
const details = () => screen.getByRole('button', { name: /^Chat details/ })

beforeEach(hideWelcome)

test('the privacy and cost text is closed until asked for', () => {
  show()
  expect(screen.getByRole('switch', { name: 'Zero Data Retention', hidden: true })).not.toBeVisible()
  expect(screen.getByText('What is still kept when this is On')).not.toBeVisible()
  expect(screen.getByText('Memories you add are saved, even when this is On.')).not.toBeVisible()
  expect(screen.getByText('Usage and estimated cost')).not.toBeVisible()
  expect(screen.getByText(/Models last checked/)).not.toBeVisible()
})

test('one panel is open at a time, and Escape closes it', async () => {
  const user = userEvent.setup()
  show()

  await user.click(privacy())
  expect(privacy()).toHaveAttribute('aria-expanded', 'true')
  expect(screen.getByRole('switch', { name: 'Zero Data Retention' })).toBeVisible()
  expect(screen.getByText('What is still kept when this is On')).toBeVisible()

  await user.click(details())
  expect(privacy()).toHaveAttribute('aria-expanded', 'false')
  expect(screen.getByText('What is still kept when this is On')).not.toBeVisible()
  expect(screen.getByText('Usage and estimated cost')).toBeVisible()
  expect(screen.getByText(/Models last checked/)).toBeVisible()

  await user.keyboard('{Escape}')
  expect(details()).toHaveAttribute('aria-expanded', 'false')
  expect(screen.getByText('Usage and estimated cost')).not.toBeVisible()
})

test('an open panel has no automatically detectable accessibility violations', async () => {
  const user = userEvent.setup()
  const { baseElement } = show()
  for (const button of [privacy(), details(), screen.getByRole('button', { name: /^Web search/ })]) {
    await user.click(button)
    const result = await axe.run(baseElement, { rules: { 'color-contrast': { enabled: false } } })
    expect(result.violations).toEqual([])
  }
})
