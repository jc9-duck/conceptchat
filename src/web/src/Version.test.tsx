import { render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { App } from './App'
import { AuthGate } from './auth/AuthGate'
import { Version } from './Version'

const account = { label: 'demo@example.com', onSignOut: () => {}, getAccessToken: () => 'a', getIdToken: () => 'i' }

function stamp(version: string, commit: string, date: string) {
  vi.stubEnv('VITE_APP_VERSION', version)
  vi.stubEnv('VITE_APP_COMMIT', commit)
  vi.stubEnv('VITE_APP_COMMIT_DATE', date)
}
afterEach(() => vi.unstubAllEnvs())

const stamped = () => stamp('0.3.0', 'abcdef0123456789abcdef0123456789abcdef01', '2026-12-28')

test('shows the version and short commit, with the commit date on hover', () => {
  stamped()
  render(<Version />)
  expect(screen.getByText('v0.3.0 · abcdef0')).toHaveAttribute('title', 'Committed 2026-12-28')
})

test('says when the number is unknown', () => {
  stamp('', 'abcdef0123456789', '2026-12-28')
  render(<Version />)
  expect(screen.getByText('Unknown version · abcdef0')).toBeInTheDocument()
})

test('says when the build was not stamped', () => {
  stamp('', '', '')
  render(<Version />)
  expect(screen.getByText('Development build')).not.toHaveAttribute('title')
})

test('is shown signed out', () => {
  stamped()
  render(<AuthGate session={null}>{() => null}</AuthGate>)
  expect(screen.getByText('v0.3.0 · abcdef0')).toBeInTheDocument()
})

test('is shown signed in', () => {
  stamped()
  render(<App account={account} />)
  expect(screen.getByText('v0.3.0 · abcdef0')).toBeInTheDocument()
})
