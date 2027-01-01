// Search and archive of saved conversations (#61). That the API keeps each user
// to their own, and the archive flag sealed, is tested in src/api.
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { SavedList } from '../components/SavedList'
import type { ChatStore, Snapshot } from '../chat/store'
import type { Code, ConversationsApi, SavedMessage, Summary } from './api'
import { matches, searchText, wordsOf } from './search'

const said = (role: SavedMessage['role'], text: string): SavedMessage => ({ role, parts: [{ type: 'text', text }] })
const summary = (id: string, title: string, extra: Partial<Summary> = {}): Summary => ({
  id,
  title,
  version: 1,
  state: 'saved',
  updatedAt: '2026-01-02T00:00:00.000Z',
  ...extra,
})
const ok = <T,>(value: T) => ({ ok: true as const, value })
const no = (code: Code) => ({ ok: false as const, code })

const ITEMS = [summary('a', 'Garden plans'), summary('b', 'Bread'), summary('c', 'Old trip', { archived: true })]
const BODIES: Record<string, string> = { a: 'tomatoes and basil', b: 'sourdough starter', c: 'ferry times' }

function setup(items: Summary[] = ITEMS, { readFails, archiveFails }: { readFails?: Code; archiveFails?: Code } = {}) {
  let held = items
  const api = {
    list: vi.fn(async () => ok(held)),
    read: vi.fn(async (id: string) =>
      readFails ? no(readFails) : ok({ version: 1, messages: [said('user', BODIES[id] ?? '')] }),
    ),
  }
  const store = {
    archive: vi.fn(async (id: string, archived: boolean) => {
      if (archiveFails) return archiveFails
      held = held.map((item) => (item.id === id ? { ...item, archived } : item))
      return null
    }),
    remove: vi.fn(async (id: string) => {
      held = held.filter((item) => item.id !== id)
      return null
    }),
  }
  const state = { id: 'open', busy: null, saved: null, renamed: 0, projects: { list: [], error: null } }
  render(
    <SavedList
      api={api as unknown as ConversationsApi}
      store={store as unknown as ChatStore}
      state={state as unknown as Snapshot}
      deleting={null}
      setDeleting={() => {}}
      onOpened={() => {}}
      onFailed={() => {}}
    />,
  )
  return { api, store, user: userEvent.setup() }
}

const titles = () => [...document.querySelectorAll('.saved-title')].map((node) => node.textContent)
const box = () => screen.findByRole('searchbox', { name: 'Search saved conversations' })
const status = () => screen.getByRole('status', { name: 'Search status' })
const button = (name: string) => screen.getByRole('button', { name })

afterEach(() => vi.restoreAllMocks())

describe('matching', () => {
  test('needs every word, in the title or the text, whatever the case', () => {
    const text = searchText([said('user', 'Tomatoes'), said('assistant', 'and Basil')])
    expect(matches(wordsOf('BASIL garden'), 'Garden plans', text)).toBe(true)
    expect(matches(wordsOf('basil bread'), 'Garden plans', text)).toBe(false)
    expect(matches(wordsOf('basil'), null, text)).toBe(true)
    expect(matches(wordsOf('basil'), null)).toBe(false)
  })

  test('reads every version of an edited message (#60)', () => {
    const nested = { ...said('user', 'Second wording'), earlier: [[said('user', 'First wording'), said('assistant', 'Marigolds')]] }
    const text = searchText([{ ...said('user', 'Third wording'), earlier: [[nested, said('assistant', 'Peonies')]] }])
    for (const word of ['third', 'second', 'first', 'marigolds', 'peonies']) expect(text).toContain(word)
  })

  test('leaves out tool calls, results and sources', () => {
    const tool = { type: 'tool' as const, server: 's', tool: 't', input: { q: 'hidden' }, status: 'ran' as const, result: 'hidden' }
    expect(searchText([{ role: 'assistant', parts: [tool, { type: 'text', text: 'shown' }] }])).toBe('shown')
  })
})

describe('search', () => {
  test('searches titles without reading any conversation, and says so', async () => {
    const { api, user } = setup()
    await user.type(await box(), 'garden')
    expect(titles()).toEqual(['Garden plans'])
    expect(screen.getByText('Searches titles only.')).toBeInTheDocument()
    expect(status()).toHaveTextContent('1 match.')
    expect(api.read).not.toHaveBeenCalled()
  })

  test('searches message text once asked, archived conversations too', async () => {
    const { api, user } = setup()
    await user.type(await box(), 'ferry')
    expect(titles()).toEqual([])
    expect(status()).toHaveTextContent('No conversation matches.')

    await user.click(button('Search message text too'))
    await waitFor(() => expect(titles()).toEqual(['Old trip']))
    expect(screen.getByText(/message text of 3 of 3\. Not tool calls, results or sources/)).toBeInTheDocument()
    expect(screen.getByText(/· Archived/)).toBeInTheDocument()
    expect(api.read).toHaveBeenCalledTimes(3)
  })

  test('finds an archived conversation by an earlier version of a message (#60)', async () => {
    const { api, user } = setup()
    api.read.mockImplementation(async (id: string) => {
      const earlier = id === 'c' ? [[said('user', 'the night ferry')]] : undefined
      return ok({ version: 1, messages: [{ ...said('user', 'by train'), ...(earlier && { earlier }) }] })
    })
    await user.type(await box(), 'ferry')
    await user.click(button('Search message text too'))
    await waitFor(() => expect(titles()).toEqual(['Old trip']))
    expect(screen.getByText(/Earlier versions of edited messages are included/)).toBeInTheDocument()
  })

  test('says when the text could not be read, and still searches titles', async () => {
    const { user } = setup(ITEMS, { readFails: 'unauthorized' })
    await user.click(await screen.findByRole('button', { name: 'Search message text too' }))
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't read the message text.")
    await user.type(await box(), 'bread')
    expect(titles()).toEqual(['Bread'])
  })

  test('counts conversations it could not read', async () => {
    const { user } = setup(ITEMS, { readFails: 'integrity_failed' })
    await user.click(await screen.findByRole('button', { name: 'Search message text too' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('3 conversations could not be read.')
    expect(screen.getByText('Searches titles only.')).toBeInTheDocument()
  })

  test('Escape clears the box', async () => {
    const { user } = setup()
    await user.type(await box(), 'garden{Escape}')
    expect(await box()).toHaveValue('')
    expect(titles()).toEqual(['Garden plans', 'Bread'])
  })

  test('is not offered with nothing saved', async () => {
    setup([])
    expect(await screen.findByText('No saved conversations.')).toBeInTheDocument()
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument()
  })
})

describe('archive', () => {
  test('moves a conversation out of the list, and restores it', async () => {
    const { store, user } = setup()
    await user.click(await screen.findByRole('button', { name: 'Archive Bread' }))
    expect(store.archive).toHaveBeenCalledWith('b', true)
    await waitFor(() => expect(titles()).toEqual(['Garden plans']))

    await user.click(button('Show archived (2)'))
    expect(titles()).toEqual(['Bread', 'Old trip'])
    await user.click(button('Restore Bread'))
    expect(store.archive).toHaveBeenCalledWith('b', false)
    await waitFor(() => expect(titles()).toEqual(['Old trip']))
  })

  test('an archived conversation can be deleted, leaving the archive empty', async () => {
    const { store, user } = setup()
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    await user.click(await screen.findByRole('button', { name: 'Show archived (1)' }))
    await user.click(button('Delete Old trip'))
    expect(store.remove).toHaveBeenCalledWith('c')
    expect(await screen.findByText('Nothing is archived.')).toBeInTheDocument()
  })

  test('says when everything is archived', async () => {
    setup([ITEMS[2]])
    expect(await screen.findByText('All saved conversations are archived.')).toBeInTheDocument()
  })

  test('says when it failed, and keeps the conversation listed', async () => {
    const { user } = setup(ITEMS, { archiveFails: 'network' })
    await user.click(await screen.findByRole('button', { name: 'Archive Bread' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('“Bread” was not archived.')
    expect(titles()).toEqual(['Garden plans', 'Bread'])
  })
})
