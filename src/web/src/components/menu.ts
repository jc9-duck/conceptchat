// When the side menu (#302) is open, and how wide the screen is.
import { useCallback, useState, useSyncExternalStore } from 'react'

/** The same width as the narrow-screen rules in styles.css. */
export const PHONE = '(max-width: 45rem)'
const KEY = 'openchat.menu'

/** False where the browser cannot say, which is the desktop layout. */
export function useMediaQuery(query: string) {
  const subscribe = useCallback(
    (changed: () => void) => {
      const media = window.matchMedia?.(query)
      media?.addEventListener('change', changed)
      return () => media?.removeEventListener('change', changed)
    },
    [query],
  )
  return useSyncExternalStore(subscribe, () => window.matchMedia?.(query).matches ?? false)
}

function closedBefore() {
  try {
    return localStorage.getItem(KEY) === 'closed'
  } catch {
    return false
  }
}

function remember(open: boolean) {
  try {
    if (open) localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, 'closed')
  } catch {
    // Not remembered. It still applies until the page is closed.
  }
}

/**
 * On a wide screen the menu is open unless this browser closed it before. On a
 * phone it always starts closed, and opening it there is not remembered.
 */
export function useSideMenu() {
  const phone = useMediaQuery(PHONE)
  const [wideOpen, setWideOpen] = useState(() => !closedBefore())
  const [phoneOpen, setPhoneOpen] = useState(false)
  // Widening the window closes the phone's menu, so narrowing it starts closed.
  if (!phone && phoneOpen) setPhoneOpen(false)
  const open = phone ? phoneOpen : wideOpen
  const setOpen = useCallback(
    (next: boolean) => {
      if (phone) return setPhoneOpen(next)
      setWideOpen(next)
      remember(next)
    },
    [phone],
  )
  /** Opens it to show something, without changing what is remembered. */
  const reveal = useCallback(() => (phone ? setPhoneOpen : setWideOpen)(true), [phone])
  return { phone, open, setOpen, reveal }
}
