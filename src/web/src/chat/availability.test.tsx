import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import axe from 'axe-core'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import catalog from '../../../../config/models.json'
import { App } from '../App'
import { chooseModel, listedModels, modelButton } from '../test/picker'
import { byProvider, moveToOffered, offered } from './catalog'

const apiUrl = 'https://abc123.execute-api.us-east-1.amazonaws.com/dev'
const account = { label: 'demo', onSignOut: () => {}, getAccessToken: () => 'access', getIdToken: () => 'id' }
const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>()

const [nemotron, large] = catalog.models
const qwen = catalog.models.find((model) => model.efforts.length === 0)!
const whole = (id: string) => {
  const model = catalog.models.find((entry) => entry.id === id)!
  return model.efforts.length
    ? model.efforts.map(({ level }) => ({ model: id, effort: level as string | null }))
    : [{ model: id, effort: null }]
}

const answer = (models: () => Response) =>
  fetchMock.mockImplementation(async (url) => {
    if (url.endsWith('/models')) return models()
    if (url.endsWith('/chat')) return new Response('{"type":"done","stopReason":"end_turn"}\n')
    return new Response('{"sub":"user-1"}')
  })
const checked = (hidden: object[], more: object = {}) => () =>
  new Response(JSON.stringify({ checkedAt: '2026-12-28T09:00:00.000Z', hidden, ...more }))

beforeEach(() => vi.stubGlobal('fetch', fetchMock))
afterEach(() => {
  vi.unstubAllGlobals()
  fetchMock.mockReset()
})

const picker = (name: string) => screen.getByRole('combobox', { name })
const listed = async () => (await listedModels(userEvent.setup())).flatMap(([, ...models]) => models)
const options = (name: string) => within(picker(name)).getAllByRole('option').map((option) => option.textContent)
/** A name as the list shows it, under its publisher's heading. */
const short = ({ name, provider }: { name: string; provider: string }) => name.replace(`${provider} `, '')
const names = catalog.models.map(short)
const lastChecked = () => screen.findByText(/Models last checked/)

test('asks with the access token, and shows when the models were checked', async () => {
  answer(checked([]))
  render(<App account={account} apiUrl={apiUrl} />)

  await lastChecked()
  expect(await listed()).toEqual(names)
  const [, init] = fetchMock.mock.calls.find(([url]) => url === `${apiUrl}/models`)!
  expect(init.headers).toEqual({ authorization: 'Bearer access' })
})

test('leaves out a level, not its model, and says the choice moved', async () => {
  answer(checked([{ model: nemotron.id, effort: 'medium' }]))
  render(<App account={account} apiUrl={apiUrl} />)

  await lastChecked()
  expect(await listed()).toEqual(names)
  expect(options('Effort')).toEqual(['Off', 'Low', 'High'])
  expect(picker('Effort')).toHaveValue('low')
  expect(screen.getByText(`Medium effort is unavailable for ${nemotron.name} right now, so Low is selected.`)).toBeVisible()
})

test('moves off a hidden default, says so, and sends the new choice', async () => {
  const user = userEvent.setup()
  answer(checked(whole(nemotron.id)))
  render(<App account={account} apiUrl={apiUrl} />)

  await lastChecked()
  expect(await listed()).toEqual(names.slice(1))
  expect(modelButton()).toHaveTextContent(large.name)
  expect(screen.getByText(`${nemotron.name} is unavailable right now, so ${large.name} is selected.`)).toBeVisible()

  await user.type(screen.getByRole('textbox', { name: 'Message' }), 'Hi{Enter}')
  const chat = fetchMock.mock.calls.find(([url]) => url.endsWith('/chat'))!
  expect(JSON.parse(chat[1].body as string)).toMatchObject({ model: large.id, effort: 'medium' })

  await chooseModel(user, qwen.id)
  expect(screen.queryByText(/is selected\./)).toBeNull()
})

test('moves a choice the user made before the answer arrived', async () => {
  const user = userEvent.setup()
  let release!: () => void
  const held = new Promise<void>((resolve) => (release = resolve))
  fetchMock.mockImplementation(async (url) => {
    if (!url.endsWith('/models')) return new Response('{"sub":"user-1"}')
    await held
    return checked(whole(qwen.id))()
  })
  render(<App account={account} apiUrl={apiUrl} />)

  await chooseModel(user, qwen.id)
  release()
  await lastChecked()
  expect(modelButton()).toHaveTextContent(nemotron.name)
  expect(screen.getByText(`${qwen.name} is unavailable right now, so ${nemotron.name} is selected.`)).toBeVisible()
})

test.each([
  ['an error', () => new Response('{}', { status: 503 })],
  ['something unexpected', () => new Response('<html>')],
  ['a malformed list', () => new Response('{"checkedAt":null,"hidden":[1]}')],
  ['everything hidden', () => checked(catalog.models.flatMap((model) => whole(model.id)))()],
])('offers the whole catalog on %s', async (_, models) => {
  answer(models)
  render(<App account={account} apiUrl={apiUrl} />)

  // The answer has been read once the other request made on load has shown.
  await screen.findByText('API access verified')
  expect(await listed()).toEqual(names)
  expect(modelButton()).toHaveTextContent(nemotron.name)
})

const gemma = (id: string, name: string) => ({
  id,
  name,
  provider: 'Google',
  price: { inputUsdPerMillion: 0.09, outputUsdPerMillion: 0.29 },
})

test('lists publishers A to Z with their models newest first, and sends a discovered choice', async () => {
  const user = userEvent.setup()
  const added = [gemma('google.gemma-3-12b-it', 'Google Gemma 3'), gemma('google.gemma-4-31b', 'Google Gemma 4')]
  const released = { 'google.gemma-3-12b-it': '2025-03-01T00:00:00.000Z', 'google.gemma-4-31b': '2026-04-01T00:00:00.000Z' }
  answer(checked([], { added, released }))
  render(<App account={account} apiUrl={apiUrl} />)
  await lastChecked()

  const list = await listedModels(user)
  expect(list.map(([provider]) => provider)).toEqual(['Google', 'NVIDIA', 'OpenAI', 'Qwen'])
  expect(list[0]).toEqual(['Google', 'Gemma 4', 'Gemma 3'])

  await chooseModel(user, 'google.gemma-4-31b')
  expect(modelButton()).toHaveTextContent('Google Gemma 4')
  expect(screen.queryByRole('group', { name: 'Choose a model' })).toBeNull()
  expect(screen.queryByRole('combobox', { name: 'Effort' })).toBeNull()

  await user.type(screen.getByRole('textbox', { name: 'Message' }), 'Hi{Enter}')
  const chat = fetchMock.mock.calls.find(([url]) => url.endsWith('/chat'))!
  expect(JSON.parse(chat[1].body as string)).toEqual({
    messages: [{ role: 'user', content: 'Hi' }],
    model: 'google.gemma-4-31b',
  })
})

test('the list opens on the chosen model, and closes on Escape', async () => {
  const user = userEvent.setup()
  answer(checked([]))
  render(<App account={account} apiUrl={apiUrl} />)

  await user.click(modelButton())
  expect(screen.getByRole('button', { name: short(nemotron) })).toHaveFocus()
  expect((await axe.run(document.body, { rules: { 'color-contrast': { enabled: false } } })).violations).toEqual([])
  await user.keyboard('{Escape}')
  expect(screen.queryByRole('group', { name: 'Choose a model' })).toBeNull()
  expect(modelButton()).toHaveFocus()
})

describe('the offered list', () => {
  test('orders undated models by name, the higher number first', () => {
    const [, openai] = byProvider(offered([]))
    expect(openai[1].map((model) => model.name)).toEqual(['OpenAI gpt-oss-120b', 'OpenAI gpt-oss-20b'])
  })

  test('hides a model with no levels, or with none left', () => {
    const ids = (hidden: Parameters<typeof offered>[0]) => offered(hidden).map((model) => model.id)
    expect(ids(whole(qwen.id))).not.toContain(qwen.id)
    expect(ids(whole(large.id))).not.toContain(large.id)
  })

  test('keeps a choice that is still offered', () => {
    const choice = { model: large.id, effort: 'high' }
    expect(moveToOffered(choice, offered(whole(qwen.id)))).toBe(choice)
  })
})
