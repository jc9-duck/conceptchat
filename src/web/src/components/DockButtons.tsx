// The icons in the message box (#263). Each opens one short panel above it, so
// that nothing but a problem is written under the box.
import { canSearch, searchOn, type ChatStore, type Snapshot } from '../chat/store'
import { SEARCH_ID } from '../chat/tools'
import { cannotSave, saveAttention } from './panels'

/**
 * The first press turns web search on and shows what that means. Later presses
 * only open the panel, where the switch is. Shown only where search is offered.
 */
export function SearchButton({
  store,
  state,
  open,
  seen,
  onPress,
}: {
  store: ChatStore
  state: Snapshot
  open: boolean
  /** The panel has been shown in this tab. */
  seen: boolean
  onPress: () => void
}) {
  if (!canSearch(state)) return null
  const on = searchOn(state)
  const label = on ? 'Web search is on. Details' : 'Web search is off. Details'
  return (
    <button
      type="button"
      className={on ? 'icon-button icon-button-amber pulse' : 'icon-button'}
      aria-expanded={open}
      aria-label={label}
      title={on ? 'Web search is on' : 'Web search'}
      onClick={() => {
        if (!on && !seen) store.toggleTool(SEARCH_ID)
        onPress()
      }}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="12" r="9" />
        <path d="M3 12h18M12 3c3 3.2 3 14.8 0 18M12 3c-3 3.2-3 14.8 0 18" />
      </svg>
      {on && <span>Search</span>}
    </button>
  )
}

/**
 * Like the globe: the first press in an empty chat turns Zero Data Retention
 * off, so that the chat is saved, and shows what that means. It never turns it
 * on, which deletes a copy, and never stores messages already there. Filled
 * while on; a dot says there is something to read.
 */
export function PrivacyButton({
  store,
  state,
  open,
  seen,
  onPress,
}: {
  store: ChatStore
  state: Snapshot
  open: boolean
  seen: boolean
  onPress: () => void
}) {
  const on = state.retention === 'on'
  const off = state.retention === 'off'
  const attention = saveAttention(state)
  const words = on ? 'Zero Data Retention is on' : 'Zero Data Retention is off'
  const startsSaving =
    !seen && on && state.messages.length === 0 && state.busy === null && !cannotSave(state) && state.notice === null
  const className = ['icon-button', on && 'icon-button-private', off && 'icon-button-amber', (off || attention) && 'pulse']
    .filter(Boolean)
    .join(' ')
  return (
    <button
      type="button"
      className={className}
      aria-expanded={open}
      aria-label={`Privacy: ${words}. Details`}
      title={words}
      onClick={() => {
        if (startsSaving) store.toggleRetention()
        onPress()
      }}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 3l8 3v6c0 4.6-3.3 8-8 9-4.7-1-8-4.4-8-9V6z" />
      </svg>
      {off && !attention && <span>Saved</span>}
      {(attention || !seen) && <span className="icon-dot" aria-hidden="true" />}
    </button>
  )
}

/** Memory, cost and when the models were checked. */
export function DetailsButton({ open, onPress }: { open: boolean; onPress: () => void }) {
  return (
    <button
      type="button"
      className="icon-button"
      aria-expanded={open}
      aria-label="Chat details: memory, cost and models"
      title="Chat details"
      onClick={onPress}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="12" r="9" />
        <path d="M12 11v5M12 7.5v.5" />
      </svg>
    </button>
  )
}
