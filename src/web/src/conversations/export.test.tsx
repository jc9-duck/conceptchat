// Export of saved conversations (#62). That the API returns only the signed-in
// user's conversations is tested in src/api.
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { ExportSaved } from '../components/ExportSaved'
import type { Code, ConversationsApi, SavedMessage, Summary } from './api'
import { collect, RETRY_DELAYS, toMarkdown, type Export } from './export'

const said = (role: SavedMessage['role'], text: string): SavedMessage => ({ role, parts: [{ type: 'text', text }] })
const summary = (id: string, state: Summary['state'] = 'saved'): Summary => ({
  id,
  title: `Title ${id}`,
  version: 1,
  state,
  updatedAt: '2026-01-02T00:00:00.000Z',
})
const ok = <T,>(value: T) => ({ ok: true as const, value })
const no = (code: Code) => ({ ok: false as const, code })

function fakeApi(items: Summary[], failures: Partial<Record<string, Code[]>> = {}) {
  const read = vi.fn(async (id: string) => {
    const code = failures[id]?.shift()
    return code ? no(code) : ok({ version: 1, messages: [said('user', `ask ${id}`), said('assistant', `answer ${id}`)] })
  })
  return { list: vi.fn(async () => ok(items)), read } as unknown as ConversationsApi & { read: typeof read }
}

const wait = vi.fn(async () => {})
const run = (api: ConversationsApi, signal = new AbortController().signal) => collect(api, { signal, wait })
const value = async (api: ConversationsApi) => {
  const result = await run(api)
  if (!result?.ok) throw new Error('expected an export')
  return result.value
}

afterEach(() => {
  wait.mockClear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('collect', () => {
  test('keeps the order of conversations, messages and attempts', async () => {
    const api = fakeApi([summary('a'), summary('b')])
    api.read.mockResolvedValueOnce(
      ok({ version: 1, messages: [said('user', 'one'), { ...said('assistant', 'two'), attempt: { number: 2 } }] }),
    )
    const data = await value(api)
    expect(data.conversations.map(({ id }) => id)).toEqual(['a', 'b'])
    expect(data.conversations[0].messages.map((message) => message.attempt?.number)).toEqual([undefined, 2])
  })

  test('keeps an archived conversation’s earlier versions, in both formats (#60)', async () => {
    const api = fakeApi([{ ...summary('a'), archived: true }])
    const earlier = [[{ ...said('user', 'old wording'), attempt: { number: 1 } }, said('assistant', 'old reply')]]
    const messages = [{ ...said('user', 'new wording'), attempt: { number: 2 }, earlier }]
    api.read.mockResolvedValueOnce(ok({ version: 1, messages }))
    const data = await value(api)
    expect(data.conversations[0].messages).toEqual(messages)
    expect(toMarkdown(data)).toMatch(/old wording[\s\S]*old reply/)
  })

  test('names the project, if known', async () => {
    const result = await collect(fakeApi([{ ...summary('a'), projectId: 'p' }]), {
      signal: new AbortController().signal,
      projects: [{ id: 'p', name: 'Garden', createdAt: '', updatedAt: '', instructions: '', verified: true }],
    })
    expect(result?.ok && result.value.conversations[0]).toMatchObject({ projectId: 'p', project: 'Garden' })
  })

  test('tries again after a throttled read', async () => {
    const data = await value(fakeApi([summary('a')], { a: ['throttled', 'throttled'] }))
    expect(data.conversations).toHaveLength(1)
    expect(wait.mock.calls).toEqual([[RETRY_DELAYS[0]], [RETRY_DELAYS[1]]])
  })

  test('gives up after a bounded number of tries', async () => {
    const api = fakeApi([summary('a'), summary('b')], { a: Array<Code>(20).fill('throttled') })
    expect(await run(api)).toEqual(no('throttled'))
    expect(api.read).toHaveBeenCalledTimes(RETRY_DELAYS.length + 1)
  })

  test('lists what it could not include', async () => {
    const api = fakeApi([summary('a'), summary('b', 'incomplete'), summary('c')], { c: ['integrity_failed'] })
    const data = await value(api)
    expect(data.conversations.map(({ id }) => id)).toEqual(['a'])
    expect(data.notExported.map(({ id }) => id)).toEqual(['b', 'c'])
    expect(api.read).not.toHaveBeenCalledWith('b')
  })

  test('stops when sign-in has expired', async () => {
    expect(await run(fakeApi([summary('a')], { a: ['unauthorized'] }))).toEqual(no('unauthorized'))
  })

  test('stops when cancelled', async () => {
    const controller = new AbortController()
    const api = fakeApi([summary('a'), summary('b')])
    api.read.mockImplementationOnce(async () => {
      controller.abort()
      return ok({ version: 1, messages: [] })
    })
    expect(await run(api, controller.signal)).toBeNull()
    expect(api.read).toHaveBeenCalledTimes(1)
  })
})

describe('Markdown', () => {
  const data = (title: string | null, messages: SavedMessage[]): Export => ({
    format: 'conceptchat-conversations',
    version: 1,
    exportedAt: '2026-01-02T00:00:00.000Z',
    conversations: [{ id: 'a', title, updatedAt: '2026-01-02T00:00:00.000Z', messages }],
    notExported: [],
  })

  /** What a viewer would render as Markdown: everything outside fenced blocks and code spans. */
  const rendered = (markdown: string) => {
    let fence = ''
    const outside = markdown.split('\n').filter((line) => {
      const marks = /^`{3,}/.exec(line)?.[0]
      if (!fence && marks && line.endsWith('text')) fence = marks
      else if (fence && line === fence) fence = ''
      else return !fence
      return false
    })
    expect(fence).toBe('')
    return outside.join('\n').replace(/(`+)[\s\S]*?[^`]\1(?!`)/g, '')
  }

  const hostile = '![x](https://evil.example/?d=1) <img src=x onerror=alert(1)> [y](javascript:alert(1))'

  test('renders no image, link or HTML from content', () => {
    const markdown = toMarkdown(
      data(`\`\` ${hostile}`, [
        said('user', `\`\`\`\n${hostile}\n\`\`\`\`\n${hostile}`),
        {
          role: 'assistant',
          parts: [
            {
              type: 'tool',
              server: 'web',
              tool: 'search',
              input: { query: `\`\`\`\n${hostile}` },
              status: 'ran',
              result: `~~~\n\`\`\`\n${hostile}`,
              refused: hostile,
              sources: [{ url: 'https://evil.example/', title: `\n\`\`\`\n${hostile}` }],
            },
          ],
          reply: { status: 'stopped', model: 'm`<b>' },
        },
      ]),
    )
    expect(markdown).toContain('evil.example')
    expect(rendered(markdown)).not.toMatch(/evil|onerror|javascript:|<b>/)
  })

  test('writes out characters that hide or reorder text', () => {
    const markdown = toMarkdown(data('a\u202eb', [said('user', 'one\r\ntwo\u200b')]))
    expect(markdown).toContain('a\\u{202e}b')
    expect(markdown).toContain('one\ntwo\\u{200b}')
  })

  test('marks an edited message’s other versions off from the chat (#60)', () => {
    const earlier = [[{ ...said('user', 'old wording'), attempt: { number: 1 } }, said('assistant', 'old reply')]]
    const markdown = toMarkdown(
      data(null, [{ ...said('user', 'new wording'), attempt: { number: 2 }, earlier }, said('assistant', 'new reply')]),
    )
    const order = ['You (version 2)', 'new wording', 'Start of version 1', 'old wording', 'old reply', 'End of version 1', 'new reply']
    const at = order.map((text) => markdown.indexOf(text))
    expect(at).not.toContain(-1)
    expect(at).toEqual([...at].sort((a, b) => a - b))
  })

  test('holds the attempt and an untitled conversation', () => {
    const markdown = toMarkdown(data(null, [{ ...said('assistant', 'hi'), attempt: { number: 3 } }]))
    expect(markdown).toContain('## `Untitled`')
    expect(markdown).toContain('### Assistant (attempt 3)')
  })
})

describe('the buttons', () => {
  const press = async (name: string) => {
    const files: Blob[] = []
    const names: string[] = []
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: (file: Blob) => (files.push(file), 'blob:x') }))
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download)
    })
    const user = userEvent.setup()
    render(<ExportSaved api={fakeApi([summary('a')])} projects={null} disabled={false} />)
    await user.click(screen.getByRole('button', { name }))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Download started: 1 of 1'))
    return { text: await files[0].text(), name: names[0] }
  }

  test('download JSON', async () => {
    const file = await press('Export as JSON')
    expect(file.name).toMatch(/^conceptchat-conversations-\d{4}-\d\d-\d\d\.json$/)
    expect(JSON.parse(file.text).conversations[0].messages[0]).toEqual(said('user', 'ask a'))
  })

  test('download Markdown', async () => {
    const file = await press('Export as Markdown')
    expect(file.name).toMatch(/\.md$/)
    expect(file.text).toContain('```text\nask a\n```')
  })
})
