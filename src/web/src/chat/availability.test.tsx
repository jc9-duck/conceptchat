import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import catalog from '../../../../config/models.json'
import { App } from '../App'
import { moveToOffered, offered } from './catalog'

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
const checked = (hidden: object[]) => () =>
  new Response(JSON.stringify({ checkedAt: '2026-12-28T09:00:00.000Z', hidden }))

beforeEach(() => vi.stubGlobal('fetch', fetchMock))
afterEach(() => {
  vi.unstubAllGlobals()
  fetchMock.mockReset()
})

const picker = (name: string) => screen.getByRole('combobox', { name })
const options = (name: string) => within(picker(name)).getAllByRole('option').map((option) => option.textContent)
const names = catalog.models.map((model) => model.name)
const lastChecked = () => screen.findByText(/Models last checked/)

test('asks with the access token, and shows when the models were checked', async () => {
  answer(checked([]))
  render(<App account={account} apiUrl={apiUrl} />)

  await lastChecked()
  expect(options('Model')).toEqual(names)
  const [, init] = fetchMock.mock.calls.find(([url]) => url === `${apiUrl}/models`)!
  expect(init.headers).toEqual({ authorization: 'Bearer access' })
})

test('leaves out a level, not its model, and says the choice moved', async () => {
  answer(checked([{ model: nemotron.id, effort: 'medium' }]))
  render(<App account={account} apiUrl={apiUrl} />)

  await lastChecked()
  expect(options('Model')).toEqual(names)
  expect(options('Effort')).toEqual(['Off', 'Low', 'High'])
  expect(picker('Effort')).toHaveValue('low')
  expect(screen.getByText(`Medium effort is unavailable for ${nemotron.name} right now, so Low is selected.`)).toBeVisible()
})

test('moves off a hidden default, says so, and sends the new choice', async () => {
  const user = userEvent.setup()
  answer(checked(whole(nemotron.id)))
  render(<App account={account} apiUrl={apiUrl} />)

  await lastChecked()
  expect(options('Model')).toEqual(names.slice(1))
  expect(picker('Model')).toHaveValue(large.id)
  expect(screen.getByText(`${nemotron.name} is unavailable right now, so ${large.name} is selected.`)).toBeVisible()

  await user.type(screen.getByRole('textbox', { name: 'Message' }), 'Hi{Enter}')
  const chat = fetchMock.mock.calls.find(([url]) => url.endsWith('/chat'))!
  expect(JSON.parse(chat[1].body as string)).toMatchObject({ model: large.id, effort: 'medium' })

  await user.selectOptions(picker('Model'), qwen.id)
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

  await user.selectOptions(picker('Model'), qwen.id)
  release()
  await lastChecked()
  expect(picker('Model')).toHaveValue(nemotron.id)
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
  expect(options('Model')).toEqual(names)
  expect(picker('Model')).toHaveValue(catalog.defaultModel)
})

describe('the offered list', () => {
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
