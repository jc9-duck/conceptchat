import { useEffect, useRef } from 'react'

/**
 * A browser drops focus to the page when the control holding it is removed or
 * disabled, which loses a keyboard or screen reader user's place (#39). Inside
 * the returned ref's element, moves it to `fallback` instead.
 */
export function useKeepFocus<T extends HTMLElement>(fallback: (root: T, lost: Element) => HTMLElement | null | undefined) {
  const ref = useRef<T>(null)
  const latest = useRef(fallback)
  useEffect(() => {
    latest.current = fallback
  })
  useEffect(() => {
    const root = ref.current
    if (!root) return
    let held: Element | null = null
    const onFocus = (event: FocusEvent) => (held = event.target as Element)
    const observer = new MutationObserver(() => {
      // Focus the user moved away themselves is left alone.
      if (!held || (held.isConnected && !held.matches(':disabled'))) return
      if (document.activeElement !== document.body && document.activeElement !== held) return
      const lost = held
      held = null
      latest.current(root, lost)?.focus({ preventScroll: true })
    })
    root.addEventListener('focusin', onFocus)
    observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled'] })
    return () => {
      observer.disconnect()
      root.removeEventListener('focusin', onFocus)
    }
  }, [])
  return ref
}
