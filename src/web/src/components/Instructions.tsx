// Custom instructions (#285): who the user is and how every reply should be
// written, with a ready-made style (#298). One per user, saved only when they
// press Save. Text is always plain.
import { useEffect, useRef, useState, type Ref } from 'react'
import { instructionsOn, searchOn, type ChatStore, type Snapshot } from '../chat/store'
import { visible } from '../chat/tools'
import { REPLY_STYLES, type InstructionFields, type ReplyStyle } from '../conversations/api'
import { INSTRUCTION_REASONS } from '../conversations/messages'
import { useKeepFocus } from './useKeepFocus'

/** Under the message box: opens the panel, and says whether they are in use. */
export function InstructionsButton({
  state,
  expanded,
  onClick,
  ref,
}: {
  state: Snapshot
  expanded: boolean
  onClick: () => void
  ref: Ref<HTMLButtonElement>
}) {
  const { value, error } = state.instructions
  if (error === 'saving_unavailable') {
    return <p className="message-status">{INSTRUCTION_REASONS.saving_unavailable}</p>
  }
  let words = 'Instructions'
  if (value === undefined && error) words = 'Instructions: not loaded, so not used'
  else if (value) {
    if (!instructionsOn(state.instructions)) words = 'Instructions: off'
    else words = searchOn(state) ? 'Instructions: off while searching' : 'Instructions: on'
  }
  return (
    <button type="button" className="button button-small memory-button" ref={ref} aria-expanded={expanded} onClick={onClick}>
      {words}
    </button>
  )
}

export function InstructionsPanel({ store, state, onClose }: { store: ChatStore; state: Snapshot; onClose: () => void }) {
  const { value, maxChars, error } = state.instructions
  // Null until the user types, so that the saved text shows when it arrives.
  const [draft, setDraft] = useState<InstructionFields | null>(null)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<{ failed: boolean; words: string } | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const panel = useKeepFocus<HTMLElement>(() => heading.current)

  useEffect(() => {
    heading.current?.focus()
    void store.loadInstructions()
  }, [store])

  const run = async (action: () => ReturnType<ChatStore['removeInstructions']>, done: string, failed: string) => {
    setBusy(true)
    setStatus(null)
    const code = await action()
    setBusy(false)
    setStatus(code ? { failed: true, words: `${failed} ${INSTRUCTION_REASONS[code]}` } : { failed: false, words: done })
    return code === null
  }

  const saved: InstructionFields = { text: value?.text ?? '', about: value?.about ?? '', style: value?.style ?? '' }
  const fields = draft ?? saved
  const trimmed = { ...fields, text: fields.text.trim(), about: fields.about.trim() }
  const empty = !trimmed.text && !trimmed.about && !trimmed.style
  const length = trimmed.text.length + trimmed.about.length
  const tooLong = maxChars !== null && length > maxChars
  const change = (part: Partial<InstructionFields>) => setDraft({ ...fields, ...part })
  // A record that does not verify is shown with its hidden characters visible.
  const shown = (field: 'text' | 'about') =>
    draft === null && value && !value.verified ? visible(fields[field]) : fields[field]

  const save = async () => {
    if (await run(() => store.saveInstructions(trimmed, value?.enabled ?? true), 'Saved.', 'Not saved.')) {
      setDraft(null)
    }
  }
  // Takes effect at once, on the saved text: what is being typed stays unsaved.
  const toggle = () =>
    void run(
      () => store.saveInstructions(saved, !value!.enabled),
      value!.enabled ? 'Switched off.' : 'Switched on.',
      'Not changed.',
    )
  const remove = async () => {
    if (!window.confirm('Delete your custom instructions, including About you and the reply style? This cannot be undone.')) return
    if (await run(store.removeInstructions, 'Deleted.', 'Delete not confirmed.')) setDraft(null)
  }

  return (
    <aside
      ref={panel}
      className="saved"
      aria-labelledby="instructions-heading" onKeyDown={(e) => {
        if (e.key !== 'Escape') return
        // This panel only, not also the one over the message box.
        e.stopPropagation()
        onClose()
      }}
    >
      <div className="saved-header">
        <h2 id="instructions-heading" className="title" tabIndex={-1} ref={heading}>
          Custom instructions
        </h2>
        <button type="button" className="button" onClick={onClose}>
          Close
        </button>
      </div>
      <p className="message-status">
        What to know about you, and how you want every reply written. They are sent to the model with each message, and
        their tokens are part of each reply’s cost. They are not sent while web search is on.
      </p>

      {error && (
        <>
          <p className="save-status save-status-failed" role="alert">
            Couldn't load your instructions. {INSTRUCTION_REASONS[error]}
          </p>
          {error !== 'saving_unavailable' && (
            <button type="button" className="button" onClick={() => void store.loadInstructions()}>
              Try again
            </button>
          )}
        </>
      )}
      {!error && value === undefined && <p className="message-status">Loading…</p>}

      {value !== undefined && (
        <>
          {value?.verified && value.text !== null && (
            <label className="memory-switch">
              <input type="checkbox" checked={value.enabled} disabled={busy} onChange={toggle} /> Use my instructions
            </label>
          )}
          {value && !value.verified && (
            <p className="save-status save-status-failed">
              Not verified: this app did not save these as they are now, so they are never sent to the model. Check the
              text and save it, or delete it.
            </p>
          )}
          {value && value.text === null && <p className="message-status">The saved text can’t be read.</p>}
          <form
            className="memory-form"
            onSubmit={(event) => {
              event.preventDefault()
              void save()
            }}
          >
            <label htmlFor="instructions-about">About you</label>
            <textarea
              id="instructions-about"
              aria-describedby="instructions-count"
              placeholder="What to call you, what you do"
              rows={3}
              value={shown('about')}
              onChange={(e) => change({ about: e.target.value })}
            />
            <label htmlFor="instructions-style">Reply style</label>
            <select
              id="instructions-style"
              value={fields.style}
              onChange={(e) => change({ style: e.target.value as ReplyStyle })}
            >
              {REPLY_STYLES.map(({ id, label }) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
            <label htmlFor="instructions-text">How to reply</label>
            <textarea
              id="instructions-text"
              aria-describedby="instructions-count"
              rows={6}
              value={shown('text')}
              onChange={(e) => change({ text: e.target.value })}
            />
            {state.retention === 'on' && (
              <p className="message-status">
                Zero Data Retention is on. Instructions are still saved, encrypted with your key, until you delete them.
              </p>
            )}
            <div className="memory-row">
              <span id="instructions-count" className="message-status">
                {length} of {maxChars} characters in both boxes{tooLong && ': too long'}
              </span>
              <button
                type="submit"
                className="button button-primary button-small"
                disabled={busy || empty || tooLong}
              >
                Save instructions
              </button>
            </div>
          </form>
          {value && (
            <button type="button" className="button button-small" disabled={busy} onClick={() => void remove()}>
              Delete
            </button>
          )}
        </>
      )}
      {/* Always present, so that a new message is announced. */}
      <p
        className={!status ? 'visually-hidden' : status.failed ? 'save-status save-status-failed' : 'save-status'}
        role="status"
      >
        {status?.words}
      </p>
    </aside>
  )
}
