import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { FACTS, lineAt, PHRASES, ROTATE_MS } from '../chat/waiting'
import { Waiting } from './Waiting'

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const shown = (container: HTMLElement) => container.querySelector('[aria-hidden="true"]')!.textContent

test('phrases and facts take turns', () => {
  expect([0, 1, 2, 3].map((turn) => lineAt(0, turn))).toEqual([
    PHRASES[0],
    `While you wait: ${FACTS[0]}`,
    PHRASES[1],
    `While you wait: ${FACTS[1]}`,
  ])
})

test('the line changes, and screen readers hear one steady status', () => {
  vi.spyOn(Math, 'random').mockReturnValue(0)
  const { container } = render(<Waiting />)
  expect(shown(container)).toBe(PHRASES[0])
  act(() => void vi.advanceTimersByTime(ROTATE_MS))
  expect(shown(container)).toBe(`While you wait: ${FACTS[0]}`)
  expect(screen.getByText('Waiting for the model…')).toBeInTheDocument()
})

test('the line stays put when reduced motion is asked for', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  const { container } = render(<Waiting />)
  const first = shown(container)
  act(() => void vi.advanceTimersByTime(ROTATE_MS * 3))
  expect(shown(container)).toBe(first)
})
