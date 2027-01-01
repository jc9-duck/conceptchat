// A saved chat's own title (#56). It stays through later saves.
import { useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import type { ChatStore } from '../chat/store'
import { REASONS } from '../conversations/messages'

/** As the server allows (src/api/src/conversations/limits.ts). */
const TITLE_CHARS = 60

export function RenameChat({
  store,
  id,
  title,
  disabled,
}: {
  store: ChatStore
  id: string
  title: string
  disabled: boolean
}) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [words, setWords] = useState('')
  const [error, setError] = useState('')
  const opener = useRef<HTMLButtonElement>(null)

  const close = () => {
    flushSync(() => setOpen(false))
    opener.current?.focus()
  }

  const rename = async () => {
    setBusy(true)
    setError('')
    const code = await store.rename(id, words.trim())
    setBusy(false)
    if (code) return setError(`Not renamed. ${REASONS[code]}`)
    close()
  }

  if (!open) {
    return (
      <button
        type="button"
        className="button button-small"
        ref={opener}
        disabled={disabled}
        aria-label={`Rename ${title}`}
        onClick={() => {
          setWords(title)
          setError('')
          setOpen(true)
        }}
      >
        Rename
      </button>
    )
  }

  return (
    <form
      className="memory-row"
      onSubmit={(event) => {
        event.preventDefault()
        void rename()
      }}
    >
      <label>
        Title{' '}
        <input autoFocus maxLength={TITLE_CHARS} value={words} onChange={(e) => setWords(e.target.value)} />
      </label>
      <button type="submit" className="button button-primary button-small" disabled={disabled || busy || !words.trim()}>
        {busy ? 'Saving…' : 'Save title'}
      </button>
      <button type="button" className="button button-small" disabled={busy} onClick={close}>
        Cancel
      </button>
      {error && (
        <p className="save-status save-status-failed" role="alert">
          {error}
        </p>
      )}
    </form>
  )
}
