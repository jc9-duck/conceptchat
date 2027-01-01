// The side menu (#302): everything about the account and the app. The controls
// for the chat in hand stay by the message box.
import { useEffect, useRef, type ReactNode } from 'react'

export const MENU_ID = 'side-menu'

export function MenuButton({
  open,
  onClick,
  ref,
}: {
  open: boolean
  onClick: () => void
  ref: React.Ref<HTMLButtonElement>
}) {
  return (
    <button
      type="button"
      className="menu-button"
      ref={ref}
      aria-label="Menu"
      title={open ? 'Close the menu' : 'Open the menu'}
      aria-expanded={open}
      aria-controls={MENU_ID}
      onClick={onClick}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path d="M4 6h16M4 12h16M4 18h16" />
      </svg>
    </button>
  )
}

/**
 * Closed, it stays in the page so that it can slide, but cannot be reached. On a
 * phone it lies over the chat: it takes focus, and Escape or a tap beside it
 * closes it. The caller makes what is under it inert.
 */
export function SideMenu({
  open,
  phone,
  onDismiss,
  children,
}: {
  open: boolean
  phone: boolean
  onDismiss: () => void
  children: ReactNode
}) {
  const menu = useRef<HTMLElement>(null)
  const over = open && phone
  const dismiss = useRef(onDismiss)
  useEffect(() => {
    dismiss.current = onDismiss
  })
  useEffect(() => {
    if (!over) return
    // Unless a section opened with the menu has already taken it.
    if (!menu.current?.contains(document.activeElement)) menu.current?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') dismiss.current()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [over])

  return (
    <>
      <nav ref={menu} id={MENU_ID} className="side-menu" aria-label="Menu" tabIndex={-1} inert={!open}>
        {children}
      </nav>
      {/* For a pointer only: the menu button and Escape do the same. */}
      {over && <div className="menu-backdrop" aria-hidden="true" onClick={onDismiss} />}
    </>
  )
}
