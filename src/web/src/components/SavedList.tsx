import { useCallback, useEffect, useRef, useState } from 'react'
import type { ChatStore, Snapshot } from '../chat/store'
import type { Code, ConversationsApi, Summary } from '../conversations/api'
import { REASONS } from '../conversations/messages'
import { ExportSaved } from './ExportSaved'
import { MoveChat } from './MoveChat'
import { RenameChat } from './RenameChat'
import { useKeepFocus } from './useKeepFocus'

const STATES = { saved: '', incomplete: ' · First save did not finish', deleting: ' · Delete did not finish' }

const nameOf = (item: Summary) => item.title ?? 'Untitled (title unavailable)'

/** The saved conversations. Loaded only while this panel is open. */
export function SavedList({
  api,
  store,
  state,
  deleting,
  setDeleting,
  onClose,
}: {
  api: ConversationsApi
  store: ChatStore
  state: Snapshot
  /** The ID being deleted from this list. */
  deleting: string | null
  setDeleting: (id: string | null) => void
  onClose: () => void
}) {
  const [items, setItems] = useState<Summary[] | null>(null)
  const [loadError, setLoadError] = useState<Code | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [moved, setMoved] = useState('')
  const heading = useRef<HTMLHeadingElement>(null)
  const latest = useRef(0)
  const panel = useKeepFocus<HTMLElement>(() => heading.current)

  const load = useCallback(
    () => {
      const mine = ++latest.current
      return api.list().then((result) => {
        // Only the newest request counts.
        if (mine !== latest.current) return
        setLoadError(result.ok ? null : result.code)
        if (result.ok) setItems(result.value)
      })
    },
    [api],
  )

  useEffect(() => heading.current?.focus(), [])
  // Again after a save or delete in the open conversation.
  useEffect(() => {
    void load()
  }, [load, state.saved, state.id, state.renamed])

  const open = async (item: Summary) => {
    setError(null)
    const code = await store.open(item.id)
    if (code) {
      setError(`Couldn't open “${nameOf(item)}”. ${REASONS[code]}`)
      void load()
    } else if (store.getState().id === item.id) {
      onClose()
    }
  }

  const remove = async (item: Summary) => {
    if (!window.confirm(`Delete the saved conversation “${nameOf(item)}”? This cannot be undone.`)) return
    setError(null)
    setDeleting(item.id)
    const code = await store.remove(item.id)
    setDeleting(null)
    if (code) setError(`Delete of “${nameOf(item)}” not confirmed. ${REASONS[code]}`)
    else setItems((all) => all?.filter((other) => other.id !== item.id) ?? null)
    void load()
  }

  const busy = state.busy !== null || deleting !== null
  const projectName = (item: Summary) => state.projects.list?.find((project) => project.id === item.projectId)?.name

  return (
    <aside
      ref={panel}
      className="saved"
      aria-labelledby="saved-heading" onKeyDown={(e) => {
        if (e.key !== 'Escape') return
        // This panel only, not also the one over the message box.
        e.stopPropagation()
        onClose()
      }}
    >
      <div className="saved-header">
        <h2 id="saved-heading" className="title" tabIndex={-1} ref={heading}>
          Saved conversations
        </h2>
        <button type="button" className="button" disabled={deleting !== null} onClick={onClose}>
          Close
        </button>
      </div>
      {error && (
        <p className="save-status save-status-failed" role="alert">
          {error}
        </p>
      )}
      {loadError && (
        <>
          <p className="save-status save-status-failed" role="alert">
            Couldn't load saved conversations. {REASONS[loadError]}
          </p>
          <button type="button" className="button" onClick={() => void load()}>
            Try again
          </button>
        </>
      )}
      {/* Always present, so that a new message is announced. */}
      <p className={moved ? 'save-status' : 'visually-hidden'} role="status">
        {moved}
      </p>
      {!loadError && items === null && <p className="message-status">Loading…</p>}
      {!loadError && items?.length === 0 && <p className="message-status">No saved conversations.</p>}
      {!!items?.length && <ExportSaved api={api} projects={state.projects.list} disabled={deleting !== null} />}
      <ul className="saved-list">
        {items?.map((item) => (
          <li key={item.id} aria-current={item.id === state.id ? 'true' : undefined}>
            <p className="saved-title">{nameOf(item)}</p>
            <p className="message-status">
              {new Date(item.updatedAt).toLocaleString()}
              {projectName(item) && ` · ${projectName(item)}`}
              {STATES[item.state]}
              {item.id === state.id && ' · Open now'}
            </p>
            {item.state === 'saved' && (
              <button
                type="button"
                className="button"
                disabled={busy}
                aria-label={`Open ${nameOf(item)}`}
                onClick={() => void open(item)}
              >
                Open
              </button>
            )}
            <button
              type="button"
              className="button"
              disabled={busy}
              aria-label={`Delete ${nameOf(item)}`}
              onClick={() => void remove(item)}
            >
              {deleting === item.id ? 'Deleting…' : 'Delete'}
            </button>
            {item.state === 'saved' && item.title !== null && (
              <RenameChat store={store} id={item.id} title={item.title} disabled={busy} />
            )}
            {item.state === 'saved' && (
              <MoveChat
                store={store}
                state={state}
                item={item}
                name={nameOf(item)}
                disabled={busy}
                onMoved={(words) => {
                  setMoved(words)
                  void load()
                }}
              />
            )}
          </li>
        ))}
      </ul>
    </aside>
  )
}
