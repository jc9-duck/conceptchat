import { useCallback, useEffect, useRef, useState } from 'react'
import type { ChatStore, Snapshot } from '../chat/store'
import type { Code, ConversationsApi, Summary } from '../conversations/api'
import { REASONS } from '../conversations/messages'
import { useSavedSearch } from '../conversations/useSavedSearch'
import { ExportSaved } from './ExportSaved'
import { MoveChat } from './MoveChat'
import { RenameChat } from './RenameChat'
import { SearchSaved } from './SearchSaved'
import { useKeepFocus } from './useKeepFocus'

const STATES = { saved: '', incomplete: ' · First save did not finish', deleting: ' · Delete did not finish' }

const nameOf = (item: Summary) => item.title ?? 'Untitled (title unavailable)'

/** The saved conversations. Loaded only while this section of the menu is open. */
export function SavedList({
  api,
  store,
  state,
  deleting,
  setDeleting,
  onOpened,
  onFailed,
}: {
  api: ConversationsApi
  store: ChatStore
  state: Snapshot
  /** The ID being deleted from this list. */
  deleting: string | null
  setDeleting: (id: string | null) => void
  /** A chat was opened from here. */
  onOpened: () => void
  /** Something here failed, and should be seen even if the menu was closed. */
  onFailed: () => void
}) {
  const [items, setItems] = useState<Summary[] | null>(null)
  const [loadError, setLoadError] = useState<Code | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState('')
  const [archiving, setArchiving] = useState(false)
  const [showArchived, setShowArchived] = useState(false)
  const search = useSavedSearch(api, items)
  const latest = useRef(0)
  const panel = useKeepFocus<HTMLDivElement>((root) => root)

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

  useEffect(() => panel.current?.focus({ preventScroll: true }), [panel])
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
      onOpened()
    }
  }

  const remove = async (item: Summary) => {
    if (!window.confirm(`Delete the saved conversation “${nameOf(item)}”? This cannot be undone.`)) return
    setError(null)
    setDeleting(item.id)
    const code = await store.remove(item.id)
    setDeleting(null)
    if (code) {
      setError(`Delete of “${nameOf(item)}” not confirmed. ${REASONS[code]}`)
      onFailed()
    } else setItems((all) => all?.filter((other) => other.id !== item.id) ?? null)
    void load()
  }

  const archive = async (item: Summary) => {
    const archived = !item.archived
    setError(null)
    setDone('')
    setArchiving(true)
    const code = await store.archive(item.id, archived)
    setArchiving(false)
    if (code) {
      setError(`“${nameOf(item)}” was not ${archived ? 'archived' : 'restored'}. ${REASONS[code]}`)
    } else {
      setDone(archived ? `Archived “${nameOf(item)}”. Adding to it restores it.` : `Restored “${nameOf(item)}”.`)
      setItems((all) => all?.map((other) => (other.id === item.id ? { ...other, archived } : other)) ?? null)
    }
    void load()
  }

  const busy = state.busy !== null || deleting !== null || archiving
  const archivedCount = items?.filter((item) => item.archived).length ?? 0
  // A search looks everywhere; otherwise the archive is a list of its own.
  const shown = search.searching
    ? search.matching(items ?? [])
    : (items?.filter((item) => Boolean(item.archived) === showArchived) ?? [])
  const projectName = (item: Summary) => state.projects.list?.find((project) => project.id === item.projectId)?.name

  return (
    <div ref={panel} className="menu-panel" role="group" aria-label="Saved conversations" tabIndex={-1}>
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
      <p className={done ? 'save-status' : 'visually-hidden'} role="status">
        {done}
      </p>
      {!loadError && items === null && <p className="message-status">Loading…</p>}
      {!loadError && items?.length === 0 && <p className="message-status">No saved conversations.</p>}
      {!!items?.length && (
        <>
          <SearchSaved search={search} found={shown.length} disabled={deleting !== null} />
          {!search.searching && (archivedCount > 0 || showArchived) && (
            <button
              type="button"
              className="button"
              aria-pressed={showArchived}
              onClick={() => setShowArchived(!showArchived)}
            >
              Show archived ({archivedCount})
            </button>
          )}
          {!search.searching && shown.length === 0 && (
            <p className="message-status">
              {showArchived ? 'Nothing is archived.' : 'All saved conversations are archived.'}
            </p>
          )}
        </>
      )}
      <ul className="saved-list">
        {shown.map((item) => (
          <li key={item.id} aria-current={item.id === state.id ? 'true' : undefined}>
            <p className="saved-title">{nameOf(item)}</p>
            <p className="message-status">
              {new Date(item.updatedAt).toLocaleString()}
              {projectName(item) && ` · ${projectName(item)}`}
              {item.archived && ' · Archived'}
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
              <button
                type="button"
                className="button button-small"
                disabled={busy}
                aria-label={`${item.archived ? 'Restore' : 'Archive'} ${item.title}`}
                onClick={() => void archive(item)}
              >
                {item.archived ? 'Restore' : 'Archive'}
              </button>
            )}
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
                  setDone(words)
                  void load()
                }}
              />
            )}
          </li>
        ))}
      </ul>
      {!!items?.length && <ExportSaved api={api} projects={state.projects.list} disabled={deleting !== null} />}
    </div>
  )
}
