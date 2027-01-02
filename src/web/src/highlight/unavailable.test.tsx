import { render, screen } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import { Markdown } from '../components/Markdown'

// As when offline, or a newer deployment has removed the file.
vi.mock('./highlighter', () => {
  throw new Error('no download')
})

test('code stays readable and copyable when the highlighter cannot be loaded (#31)', async () => {
  const { container } = render(<Markdown text={'```js\nconst a = 1\n```'} />)
  await new Promise((done) => setTimeout(done, 100))

  expect(container.querySelector('pre')!.textContent).toBe('const a = 1\n')
  expect(container.querySelector('pre span')).toBeNull()
  expect(screen.getByRole('button', { name: 'Copy code' })).toBeInTheDocument()
})
