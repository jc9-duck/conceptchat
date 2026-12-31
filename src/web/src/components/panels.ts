// Which panel over the message box is open, and when one should be (#263).
import { useEffect } from 'react'
import type { Snapshot } from '../chat/store'

export type Panel = 'search' | 'privacy' | 'details'

/** Something about saving that the user should see without opening anything. */
export const saveAttention = ({ retention, problem, busy, notice }: Snapshot) =>
  (problem !== null && busy === null) ||
  retention === 'removing' ||
  notice === 'unavailable' ||
  notice === 'deleted_elsewhere'

/** Closes the open panel on Escape, or when the user goes back to the chat. */
export function useClosePanel(open: boolean, close: () => void) {
  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      // From inside the panel, back to the icon that opened it, not nowhere.
      if (document.activeElement?.closest('.panel')) {
        document.querySelector<HTMLElement>('.composer-bar .icon-button[aria-expanded="true"]')?.focus()
      }
      close()
    }
    const onElsewhere = (event: Event) => {
      if (event.target instanceof Element && event.target.closest('.viewport, .composer-input')) close()
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('pointerdown', onElsewhere)
    document.addEventListener('focusin', onElsewhere)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('pointerdown', onElsewhere)
      document.removeEventListener('focusin', onElsewhere)
    }
  }, [open, close])
}

/**
 * The API has already said this account has no saving key, when the memories
 * were read (#232). Any other failure may pass, so it blocks nothing.
 */
export const cannotSave = ({ retention, memories }: Snapshot) => retention === 'on' && memories.error === 'saving_unavailable'
