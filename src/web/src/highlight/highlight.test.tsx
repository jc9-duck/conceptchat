import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeAll, describe, expect, test, vi } from 'vitest'
import { Markdown } from '../components/Markdown'
import { MAX_HIGHLIGHTED, SLOW_MS } from './useHighlighted'

const fence = (language: string, code: string) => `\`\`\`${language}\n${code}\n\`\`\``
const code = (container: HTMLElement) => container.querySelector('pre code')!
const label = (container: HTMLElement) => container.querySelector('.code-language')!.textContent
const colored = (container: HTMLElement) =>
  waitFor(() => expect(container.querySelector('pre [class^="hljs-"]')).not.toBeNull())
/** Gives a download that should not happen, or a result that should not show, time to. */
const settle = async () => {
  await import('./highlighter')
  await new Promise((done) => setTimeout(done, 20))
}

// The first load is slow enough under a full run to outlast waitFor.
beforeAll(() => import('./highlighter'))

describe('highlighted code blocks (#31)', () => {
  test('names the language, colors the code and leaves the text as written', async () => {
    const source = 'const a = "x" // note'
    const { container } = render(<Markdown text={fence('js', source)} />)

    expect(label(container)).toBe('js')
    await colored(container)
    expect(container.querySelector('.hljs-keyword')).toHaveTextContent('const')
    expect(code(container).textContent).toBe(`${source}\n`)
  })

  test('copies the code alone, without the language or the colors', async () => {
    const user = userEvent.setup()
    const write = vi.spyOn(navigator.clipboard, 'writeText')
    const { container } = render(<Markdown text={fence('python', 'def f():\n    return 1')} />)
    await colored(container)

    await user.click(screen.getByRole('button', { name: 'Copy code' }))

    expect(write).toHaveBeenCalledWith('def f():\n    return 1')
  })

  test.each([
    ['xml', '<img src="https://evil.example/a.png" onerror="alert(1)"><script>alert(1)</script>'],
    ['html', '</code></pre><iframe src="https://evil.example"></iframe>'],
    ['javascript', '`</span><img src=x onerror=alert(1)>`'],
    ['markdown', '![a](https://evil.example/p.png) [b](javascript:alert(1)) <b onclick="x()">'],
  ])('markup inside a %s block stays text', async (language, source) => {
    const { container } = render(<Markdown text={fence(language, source)} />)
    await colored(container)

    expect(container.querySelector('script, img, iframe, a, b, [src], [href], [style]')).toBeNull()
    expect(code(container).textContent).toBe(`${source}\n`)
    for (const element of code(container).querySelectorAll('*')) {
      expect(element.tagName).toBe('SPAN')
      expect([...element.attributes].map((a) => a.name)).toEqual(['class'])
    }
  })

  test.each([
    ['an unnamed', ''],
    ['an unknown', 'klingon'],
  ])('%s block stays plain', async (_, language) => {
    const { container } = render(<Markdown text={fence(language, 'const a = 1')} />)
    await settle()

    expect(label(container)).toBe(language)
    expect(code(container).querySelector('span')).toBeNull()
    expect(screen.getByRole('button', { name: 'Copy code' })).toBeInTheDocument()
  })

  test.each(['"><img/src=x>', 'a'.repeat(21), 'constructor()'])('does not show the odd name %s', (name) => {
    const { container } = render(<Markdown text={fence(name, 'x')} />)
    expect(label(container)).toBe('')
    expect(container.querySelector('img')).toBeNull()
  })

  test.each(['constructor', '__proto__', 'toString'])('survives a language called %s', async (name) => {
    const { container } = render(<Markdown text={fence(name, 'x = 1')} />)
    await settle()
    expect(code(container).textContent).toBe('x = 1\n')
  })

  test('a very long block stays plain', async () => {
    const source = 'const a = 1\n'.repeat(MAX_HIGHLIGHTED / 12 + 1)
    const { container } = render(<Markdown text={fence('js', source)} />)
    await settle()

    expect(code(container).querySelector('span')).toBeNull()
    expect(label(container)).toBe('js')
  })

  test('a block that was slow to color stays plain as it grows', async () => {
    let clock = 0
    const now = vi.spyOn(performance, 'now').mockImplementation(() => (clock += SLOW_MS + 1))
    const { container, rerender } = render(<Markdown text={'```js\nconst a'} />)
    await colored(container)

    rerender(<Markdown text={'```js\nconst a = 1'} />)

    expect(code(container).querySelector('span')).toBeNull()
    expect(code(container).textContent).toBe('const a = 1\n')
    now.mockRestore()
  })

  test('follows a reply as it streams, before the fence is closed', async () => {
    const { container, rerender } = render(<Markdown text={'```js\nconst a'} />)
    await colored(container)
    const block = container.querySelector('.code-block')

    rerender(<Markdown text={'```js\nconst a = 1\nreturn "two'} />)

    expect(container.querySelector('.code-block')).toBe(block)
    expect([...container.querySelectorAll('.hljs-keyword')].map((e) => e.textContent)).toEqual(['const', 'return'])
    expect(code(container).textContent).toBe('const a = 1\nreturn "two\n')
  })
})
