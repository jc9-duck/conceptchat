// One section of the side menu (#315): its button, and what it opens in place
// below it, in the style of the model picker.
import { useEffect, useRef, type ReactNode } from 'react'

export function MenuSection({
  open,
  onClose,
  button,
  children,
}: {
  open: boolean
  onClose: () => void
  /** Opens and closes the section. Null where it cannot be offered. */
  button: ReactNode
  children: ReactNode
}) {
  const root = useRef<HTMLDivElement>(null)

  // Low in the menu, the section is brought to the top so that it can be seen.
  // Only the menu is scrolled: scrollIntoView would move the page with it.
  useEffect(() => {
    const section = root.current
    const menu = section?.closest('nav')
    if (!open || !section || !menu) return
    const top = section.getBoundingClientRect().top - menu.getBoundingClientRect().top
    if (menu.clientHeight - top < 384) menu.scrollTop += top - 8
  }, [open])

  return (
    <div
      ref={root}
      className="menu-section"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !open) return
        // This section only, not also the menu or the panel over the message box.
        event.stopPropagation()
        onClose()
      }}
    >
      {button}
      {open && children}
    </div>
  )
}
