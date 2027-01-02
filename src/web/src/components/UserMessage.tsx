// The user's own message: Edit (#60), and the switcher between its versions.
import { useAuiState } from '@assistant-ui/react'
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { MAX_USER_CHARS } from '../chat/history'
import { CopyButton } from './CopyButton'

export interface EditActions {
  onEdit: (messageId: string, text: string) => void
  onShow: (messageId: string, step: -1 | 1) => void
}

/** Where the version shown stands among a message's versions, from 1. */
export interface Version {
  number: number
  total: number
}

export function UserMessage({
  id,
  turn,
  text,
  version,
  edits,
  onRemember,
}: {
  id: string
  /** Its place in the conversation, which another version takes over. */
  turn: number
  text: string
  version?: Version
  edits: EditActions
  onRemember?: (text: string) => void
}) {
  const running = useAuiState((state) => state.thread.isRunning)
  const disabled = useAuiState((state) => state.thread.isDisabled)
  // Asked of two models and not yet picked (#199): not yet in the conversation.
  const comparing = useAuiState((state) => state.message.metadata.custom.comparing === true)
  /** The new wording while the message is being edited, else null. */
  const [draft, setDraft] = useState<string | null>(null)
  const editButton = useRef<HTMLButtonElement>(null)
  const cancelled = useRef(false)
  useEffect(() => {
    if (draft === null && cancelled.current) editButton.current?.focus()
    cancelled.current = false
  }, [draft])

  const cancel = () => {
    cancelled.current = true
    setDraft(null)
  }
  const blocked = running || disabled || !draft?.trim()
  const submit = (event?: FormEvent) => {
    event?.preventDefault()
    if (blocked) return
    setDraft(null)
    edits.onEdit(id, draft!)
  }
  const keys = (event: KeyboardEvent) => {
    if (event.key === 'Escape') cancel()
    // As in the message box: Enter sends, Shift+Enter adds a line.
    else if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) submit(event)
  }

  if (draft !== null) {
    return (
      <form className="message-edit" onSubmit={submit}>
        <textarea
          className="message-edit-input"
          aria-label="Edit message"
          aria-describedby={`edit-hint-${id}`}
          autoFocus
          maxLength={MAX_USER_CHARS}
          rows={Math.min(6, draft.split('\n').length + 1)}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={keys}
        />
        <p className="message-status" id={`edit-hint-${id}`}>
          Sending asks for a new reply, which counts as a chat. This message and everything after it are kept as an
          earlier version.
        </p>
        <div className="message-actions">
          <button type="submit" className="button button-small button-primary" disabled={blocked}>
            Send edit
          </button>
          <button type="button" className="button button-small" onClick={cancel}>
            Cancel
          </button>
        </div>
      </form>
    )
  }

  // aria-disabled, not disabled: a button that stays focusable keeps a keyboard user's place.
  const arrow = (step: -1 | 1, label: string, sign: string) => {
    const off = running || (step < 0 ? version!.number <= 1 : version!.number >= version!.total)
    return (
      <button
        type="button"
        className="button button-small"
        aria-label={label}
        aria-disabled={off}
        onClick={() => {
          if (!off) edits.onShow(id, step)
        }}
      >
        {sign}
      </button>
    )
  }

  return (
    <>
      <div className="message-text">{text}</div>
      <div className="message-actions">
        {text !== '' && <CopyButton label="Copy message" getText={() => text} />}
        {onRemember && (
          <button type="button" className="button button-small" onClick={() => onRemember(text)}>
            Add to memory
          </button>
        )}
        {!running && !comparing && (
          <button
            ref={editButton}
            type="button"
            className="button button-small"
            aria-label="Edit message"
            onClick={() => setDraft(text)}
          >
            Edit
          </button>
        )}
        {version && (
          <div className="message-versions" role="group" aria-label="Message versions" data-turn={turn}>
            {arrow(-1, 'Previous version', '‹')}
            <span role="status">
              Version {version.number} of {version.total}
            </span>
            {arrow(1, 'Next version', '›')}
          </div>
        )}
      </div>
      {version && <p className="message-status">The chat continues from the version shown.</p>}
    </>
  )
}
