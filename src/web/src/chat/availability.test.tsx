import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import axe from 'axe-core'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { App } from '../App'
import { hideWelcome } from '../test/welcome'
import { GPT_120, NEMOTRON, QWEN } from '../test/models'
import { chooseModel, listedModels, modelButton } from '../test/picker'
import { byProvider, choiceFor, offered } from './catalog'

const apiUrl = 'https://abc123.execute-api.us-east-1.amazonaws.com/dev'
const account = { label: 'demo', onSignOut: () => {}, getAccessToken: () => 'access', getIdToken: () => 'id' }
const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>()

const answer = (models: () => Response | Promise<Response>) =>
  fetchMock.mockImplementation(async (url) => {
    if (url.endsWith('/models')) return models()
    if (url.endsWith('/chat')) return new Response('{"type":"done","stopReason":"end_turn"}\n')
    return new Response('{"sub":"user-1"}')
  })
const checked = (added: object[], more: object = {}) => () =>
  new Response(JSON.stringify({ checkedAt: '2026-12-28T09:00:00.000Z', added, ...more }))

beforeEach(() => {
  hideWelcome()
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  vi.unstubAllGlobals()
  fetchMock.mockReset()
})

const picker = (name: string) => screen.getByRole('combobox', { name })
const options = (name: string) => within(picker(name)).getAllByRole('option').map((option) => option.textContent)
const lastChecked = () => screen.findByText(/Models last checked/)
const note = () => screen.getByRole('status', { name: 'Model list' })
const input = () => screen.getByRole('textbox', { name: 'Message' })
const sent = () => fetchMock.mock.calls.filter(([url]) => url.endsWith('/chat'))

test('offers no model, and takes no message, until the list arrives', async () => {
  let release!: () => void
  const held = new Promise<void>((resolve) => (release = resolve))
  answer(async () => {
    await held
    return checked([NEMOTRON, QWEN])()
  })
  render(<App account={account} apiUrl={apiUrl} />)

  expect(note()).toHaveTextContent('Loading the model list…')
  expect(screen.getByRole('button', { name: 'Model: none yet' })).toBeDisabled()
  expect(input()).toBeDisabled()

  release()
  await lastChecked()
  expect(note()).toBeEmptyDOMElement()
  expect(modelButton()).toHaveTextContent(NEMOTRON.name)
  expect(input()).toBeEnabled()
  const [, init] = fetchMock.mock.calls.find(([url]) => url === `${apiUrl}/models`)!
  expect(init.headers).toEqual({ authorization: 'Bearer access' })
})

test('shows only the levels that passed, and sends the closest to Medium', async () => {
  const user = userEvent.setup()
  answer(checked([{ ...NEMOTRON, efforts: ['none', 'low', 'high'] }]))
  render(<App account={account} apiUrl={apiUrl} />)

  await lastChecked()
  expect(options('Effort')).toEqual(['Off', 'Low', 'High'])
  expect(picker('Effort')).toHaveValue('low')
  await user.type(input(), 'Hi{Enter}')
  expect(JSON.parse(sent()[0][1].body as string)).toMatchObject({ model: NEMOTRON.id, effort: 'low' })
})

test('starts on the model the server names, wherever it is in the list', async () => {
  answer(checked([QWEN, GPT_120], { default: GPT_120.id }))
  render(<App account={account} apiUrl={apiUrl} />)

  await lastChecked()
  expect(modelButton()).toHaveTextContent(GPT_120.name)
  expect(picker('Effort')).toHaveValue('medium')
})

test.each([
  ['an error', () => new Response('{}', { status: 503 })],
  ['something unexpected', () => new Response('<html>')],
  ['a malformed list', () => new Response('{"checkedAt":null,"added":[1]}')],
])('says the list could not be loaded on %s', async (_, models) => {
  answer(models)
  render(<App account={account} apiUrl={apiUrl} />)

  await screen.findByText(/couldn’t be loaded/)
  expect(input()).toBeDisabled()
})

test('says chat is not ready when no model has passed a check', async () => {
  answer(checked([]))
  render(<App account={account} apiUrl={apiUrl} />)

  await lastChecked()
  expect(note()).toHaveTextContent('Chat isn’t ready yet: no model has passed a check.')
  expect(input()).toBeDisabled()
  expect((await axe.run(document.body, { rules: { 'color-contrast': { enabled: false } } })).violations).toEqual([])
})

const gemma = (id: string, name: string) => ({
  id,
  name,
  provider: 'Google',
  price: { inputUsdPerMillion: 0.09, outputUsdPerMillion: 0.29 },
})

test('lists publishers A to Z with their models newest first, and sends the choice', async () => {
  const user = userEvent.setup()
  const added = [gemma('google.gemma-3-12b-it', 'Google Gemma 3'), gemma('google.gemma-4-31b', 'Google Gemma 4'), QWEN]
  const released = { 'google.gemma-3-12b-it': '2025-03-01T00:00:00.000Z', 'google.gemma-4-31b': '2026-04-01T00:00:00.000Z' }
  answer(checked(added, { released }))
  render(<App account={account} apiUrl={apiUrl} />)
  await lastChecked()

  const list = await listedModels(user)
  expect(list.map(([provider]) => provider)).toEqual(['Google', 'Qwen'])
  expect(list[0]).toEqual(['Google', 'Gemma 4', 'Gemma 3'])

  await chooseModel(user, 'google.gemma-4-31b')
  expect(modelButton()).toHaveTextContent('Google Gemma 4')
  expect(screen.queryByRole('group', { name: 'Choose a model' })).toBeNull()
  expect(screen.queryByRole('combobox', { name: 'Effort' })).toBeNull()

  await user.type(input(), 'Hi{Enter}')
  expect(JSON.parse(sent()[0][1].body as string)).toEqual({
    messages: [{ role: 'user', content: 'Hi' }],
    model: 'google.gemma-4-31b',
    session: expect.any(String),
    zdr: true,
  })
})

test('the list opens on the chosen model, and closes on Escape', async () => {
  const user = userEvent.setup()
  answer(checked([NEMOTRON]))
  render(<App account={account} apiUrl={apiUrl} />)
  await lastChecked()

  await user.click(modelButton())
  expect(screen.getByRole('button', { name: 'Nemotron 3 Super 120B' })).toHaveFocus()
  expect((await axe.run(document.body, { rules: { 'color-contrast': { enabled: false } } })).violations).toEqual([])
  await user.keyboard('{Escape}')
  expect(screen.queryByRole('group', { name: 'Choose a model' })).toBeNull()
  expect(modelButton()).toHaveFocus()
})

describe('the offered list', () => {
  test('orders undated models by name, the higher number first', () => {
    const named = (name: string) => ({ ...gemma(name, name), provider: 'Google' })
    const [[, google]] = byProvider(offered([named('Gemma 2'), named('Gemma 10')]))
    expect(google.map((model) => model.name)).toEqual(['Gemma 10', 'Gemma 2'])
  })

  test('has no choice to make while it is empty', () => {
    expect(choiceFor('', [])).toEqual({ model: '' })
  })
})
