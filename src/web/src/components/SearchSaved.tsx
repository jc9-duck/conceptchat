// The search box of the saved list (#61). Titles are searched as listed. Message
// text is read only when asked for.
import type { useSavedSearch } from '../conversations/useSavedSearch'

export function SearchSaved({
  search,
  found,
  disabled,
}: {
  search: ReturnType<typeof useSavedSearch>
  /** How many match, while there is something to search for. */
  found: number
  disabled: boolean
}) {
  const { query, setQuery, searching, progress, error, searched, total, unread } = search
  return (
    <div className="saved-search">
      <label>
        Search saved conversations
        <input
          type="search"
          value={query}
          autoComplete="off"
          onChange={(event) => setQuery(event.target.value)}
          // Clears the box first, not the whole section of the menu.
          onKeyDown={(event) => {
            if (event.key !== 'Escape' || !query) return
            event.stopPropagation()
            event.preventDefault()
            setQuery('')
          }}
        />
      </label>
      <p className="message-status">
        {searched === 0
          ? 'Searches titles only.'
          : `Searches titles, and the message text of ${searched} of ${total}. Not tool calls, results or sources. Earlier versions of edited messages are included.`}
      </p>
      {progress ? (
        <button type="button" className="button" onClick={search.cancel}>
          Cancel reading
        </button>
      ) : (
        unread > 0 && (
          <>
            <button type="button" className="button" disabled={disabled} onClick={() => void search.read()}>
              {searched === 0 ? 'Search message text too' : `Read ${unread} more to search`}
            </button>
            {searched === 0 && (
              <p className="message-status">
                Reads every saved conversation into this tab, until you close this list.
              </p>
            )}
          </>
        )
      )}
      {/* Always present, so that a new message is announced. */}
      <p className={progress || searching ? 'message-status' : 'visually-hidden'} role="status" aria-label="Search status">
        {progress ||
          (searching && (found ? `${found} ${found === 1 ? 'match' : 'matches'}.` : 'No conversation matches.'))}
      </p>
      {error && (
        <p className="save-status save-status-failed" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
