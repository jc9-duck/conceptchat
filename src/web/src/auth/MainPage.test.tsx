import { render, screen } from '@testing-library/react'
import axe from 'axe-core'
import { expect, test } from 'vitest'
import about from '../../../../docs/about.md?raw'
import { AuthGate } from './AuthGate'
import { MainPage } from './MainPage'

test('puts sign-in above the project text, and links out without a referrer', () => {
  render(
    <MainPage>
      <button type="button">Sign in with Google</button>
    </MainPage>,
  )

  const signIn = screen.getByRole('button', { name: 'Sign in with Google' })
  const first = screen.getByRole('heading', { level: 2, name: 'Security first. Open source. Open weights.' })
  expect(signIn.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

  // The diagram is this site's own file, shown and linked full size (#289).
  const diagram = screen.getByRole('img', { name: /^Architecture diagram/ })
  const source = diagram.getAttribute('src')
  expect(source).toMatch(/^\/(?!\/).*implemented[^/]*\.svg$/)
  expect(diagram.closest('a')).toHaveAttribute('href', source)
  expect(diagram.closest('a')).toHaveAttribute('rel', 'noreferrer')

  for (const link of screen.getAllByRole('link').filter((each) => !each.contains(diagram))) {
    expect(link.getAttribute('href')).toMatch(/^https:\/\/github\.com\/jc9-duck\/conceptchat/)
    expect(link).toHaveAttribute('rel', 'noreferrer')
  }
  // Every section of docs/about.md is on the page, as elements and not as markdown.
  for (const [, name] of about.matchAll(/^## (.*)$/gm)) {
    expect(screen.getByRole('heading', { level: 2, name })).toBeInTheDocument()
  }
  expect(screen.getByRole('main').textContent).not.toMatch(/\*\*|\]\(/)
  // The same default limits the welcome states.
  expect(screen.getByRole('main')).toHaveTextContent('100 chats a day and 2,000 a month')
})

test('is the page shown when sign-in is not set up', () => {
  render(<AuthGate session={null}>{() => <p>Protected chat shell</p>}</AuthGate>)

  expect(screen.getByRole('alert')).toHaveTextContent('Sign-in isn’t set up')
  expect(screen.getByRole('heading', { name: 'Who can sign in' })).toBeInTheDocument()
  expect(screen.queryByText('Protected chat shell')).not.toBeInTheDocument()
})

test('has no accessibility violations', async () => {
  const { container } = render(
    <MainPage>
      <button type="button">Sign in with Google</button>
    </MainPage>,
  )

  const results = await axe.run(container, { rules: { 'color-contrast': { enabled: false } } })
  expect(results.violations).toEqual([])
})
