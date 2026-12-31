// Memory (#165): every saved record, with its date. The user writes them here or
// with Add to memory; nothing else does. Text is always plain.
import { useEffect, useRef, useState, type Ref } from 'react'
import { memoriesInUse, searchOn, type ChatStore, type Snapshot } from '../chat/store'
import { visible } from '../chat/tools'
import type { Memory } from '../conversations/api'
import { MEMORY_REASONS } from '../conversations/messages'
import { useKeepFocus } from './useKeepFocus'

const count = (n: number) => (n === 1 ? '1 memory' : `${n} memories`)
const day = (at: string) => (at ? new Date(at).toLocaleDateString() : 'an unknown date')

/** Under the message box: opens the panel, and says how many are in use. */
export function MemoryButton({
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
  const { list, error } = state.memories
  if (error === 'saving_unavailable') return null
  const unverified = list?.filter((memory) => !memory.verified).length ?? 0
  let words = 'Memory'
  if (!list && error) words = 'Memory: not loaded, so not used'
  else if (list?.length && searchOn(state)) words = 'Memory: off while searching'
  else if (list?.length) words = state.memoryOn ? `Memory: ${memoriesInUse(state.memories).length} in use` : 'Memory: off here'
  return (
    <button type="button" className="button button-small memory-button" ref={ref} aria-expanded={expanded} onClick={onClick}>
      {words}
      {unverified > 0 && ` · ${unverified} not verified`}
    </button>
  )
}

export function MemoryPanel({
  store,
  state,
  draft = '',
  onClose,
}: {
  store: ChatStore
  state: Snapshot
  /** Text to start a new memory with, from Add to memory. Not saved until the user says so. */
  draft?: string
  onClose: () => void
}) {
  const { list, limits, error: loadError } = state.memories
  const [text, setText] = useState(draft)
  const [editing, setEditing] = useState<{ memory: Memory; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<{ failed: boolean; words: string } | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const panel = useKeepFocus<HTMLElement>(() => heading.current)
  const box = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    // With text to check, start in the box.
    if (draft) box.current?.focus()
    else heading.current?.focus()
    void store.loadMemories()
  }, [store, draft])

  const run = async (action: () => ReturnType<ChatStore['removeMemory']>, done: string, failed: string) => {
    setBusy(true)
    setStatus(null)
    const code = await action()
    setBusy(false)
    setStatus(code ? { failed: true, words: `${failed} ${MEMORY_REASONS[code]}` } : { failed: false, words: done })
    return code === null
  }

  const max = limits?.maxChars
  const tooLong = (value: string) => max !== undefined && value.trim().length > max
  const full = !!limits && (list?.length ?? 0) >= limits.maxMemories
  const unusable = (value: string) => busy || value.trim() === '' || tooLong(value)

  const add = async () => {
    if (await run(() => store.saveMemory(text.trim()), 'Saved.', 'Not saved.')) setText('')
  }
  const change = async () => {
    const { memory, text: next } = editing!
    if (await run(() => store.saveMemory(next.trim(), memory), 'Saved.', 'Not saved.')) setEditing(null)
  }
  const remove = (memory: Memory) => {
    if (!window.confirm('Delete this memory? This cannot be undone.')) return
    void run(() => store.removeMemory(memory.id), 'Deleted.', 'Delete not confirmed.')
  }
  const removeAll = () => {
    if (!window.confirm(`Delete all ${count(list!.length)}? This cannot be undone.`)) return
    setEditing(null)
    void run(store.removeMemories, 'All deleted.', 'Delete not confirmed.')
  }

  return (
    <aside
      ref={panel}
      className="saved"
      aria-labelledby="memory-heading" onKeyDown={(e) => {
        if (e.key !== 'Escape') return
        // This panel only, not also the one over the message box.
        e.stopPropagation()
        onClose()
      }}
    >
      <div className="saved-header">
        <h2 id="memory-heading" className="title" tabIndex={-1} ref={heading}>
          Memory
        </h2>
        <button type="button" className="button" onClick={onClose}>
          Close
        </button>
      </div>
      <p className="message-status">
        Only you add memories. They are sent to the model with each message, and their tokens are part of each reply’s
        cost.
      </p>
      <label className="memory-switch">
        <input type="checkbox" checked={state.memoryOn} onChange={store.toggleMemory} /> Use in this conversation
      </label>

      {loadError && (
        <>
          <p className="save-status save-status-failed" role="alert">
            Couldn't load memories. {MEMORY_REASONS[loadError]}
          </p>
          {loadError !== 'saving_unavailable' && (
            <button type="button" className="button" onClick={() => void store.loadMemories()}>
              Try again
            </button>
          )}
        </>
      )}
      {!loadError && !list && <p className="message-status">Loading…</p>}

      {list && (
        <form
          className="memory-form"
          onSubmit={(event) => {
            event.preventDefault()
            void add()
          }}
        >
          <label htmlFor="memory-new">New memory</label>
          <textarea id="memory-new" aria-describedby="memory-count" ref={box} rows={3} value={text} onChange={(e) => setText(e.target.value)} />
          {state.retention === 'on' && (
            <p className="message-status">
              Zero Data Retention is on. A memory is still saved, encrypted with your key, until you delete it.
            </p>
          )}
          {full && <p className="message-status">{MEMORY_REASONS.limit_reached}</p>}
          <div className="memory-row">
            <span id="memory-count" className="message-status">
              {text.trim().length} of {max} characters{tooLong(text) && ': too long'}
            </span>
            <button type="submit" className="button button-primary button-small" disabled={full || unusable(text)}>
              Save memory
            </button>
          </div>
        </form>
      )}
      {/* Always present, so that a new message is announced. */}
      <p
        className={!status ? 'visually-hidden' : status.failed ? 'save-status save-status-failed' : 'save-status'}
        role="status"
      >
        {status?.words}
      </p>

      {list?.length === 0 && <p className="message-status">Nothing is remembered.</p>}
      <ul className="saved-list" aria-label="Memories">
        {list?.map((memory, index) => {
          const label = `memory ${index + 1}`
          if (editing?.memory.id === memory.id) {
            return (
              <li key={memory.id} className="memory-form">
                <textarea
                  rows={3}
                  aria-label={`Edit ${label}`}
                  autoFocus
                  value={editing.text}
                  onChange={(e) => setEditing({ memory, text: e.target.value })}
                />
                <button type="button" className="button button-small" disabled={unusable(editing.text)} onClick={() => void change()}>
                  Save changes
                </button>
                <button type="button" className="button button-small" onClick={() => setEditing(null)}>
                  Cancel
                </button>
              </li>
            )
          }
          return (
            <li key={memory.id}>
              <p className="memory-text">{memory.text === null ? 'Its text can’t be read.' : visible(memory.text)}</p>
              <p className="message-status">
                Added {day(memory.createdAt)}
                {memory.updatedAt !== memory.createdAt && ` · Edited ${day(memory.updatedAt)}`}
              </p>
              {!memory.verified && (
                <p className="save-status save-status-failed">
                  Not verified: this app did not save it as it is now. It is never sent to the model.
                </p>
              )}
              {memory.verified && memory.text !== null && (
                <button
                  type="button"
                  className="button button-small"
                  disabled={busy}
                  aria-label={`Edit ${label}`}
                  onClick={() => setEditing({ memory, text: memory.text! })}
                >
                  Edit
                </button>
              )}
              <button
                type="button"
                className="button button-small"
                disabled={busy}
                aria-label={`Delete ${label}`}
                onClick={() => remove(memory)}
              >
                Delete
              </button>
            </li>
          )
        })}
      </ul>
      {!!list?.length && (
        <button type="button" className="button button-small" disabled={busy} onClick={removeAll}>
          Delete all
        </button>
      )}
    </aside>
  )
}
