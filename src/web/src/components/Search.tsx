// The web search panel: its switch and notice (#243, #263,
// docs/web-search-design.md). Off for every new or opened conversation.
import { canSearch, searchOn, type ChatStore, type Snapshot } from '../chat/store'
import { SEARCH_ID } from '../chat/tools'

/** Shown only where search is offered and the chosen model can use it. */
export function SearchPanel({ store, state, open }: { store: ChatStore; state: Snapshot; open: boolean }) {
  if (!canSearch(state)) return null
  const on = searchOn(state)
  return (
    <div className="panel" hidden={!open} tabIndex={-1}>
      <button type="button" role="switch" aria-checked={on} className="switch" onClick={() => store.toggleTool(SEARCH_ID)}>
        <span className="switch-track" aria-hidden="true" />
        Web search
      </button>
      {on ? (
        <SearchNotice />
      ) : (
        <p>Off. When on, each query you approve leaves Zero Data Retention and goes to AWS's web search service.</p>
      )}
    </div>
  )
}

function SearchNotice() {
  return (
    <div className="search-note" role="status" aria-label="Web search notice">
      <p>
        Web search is not covered by Zero Data Retention. Your search query is sent to AWS's web search service, and AWS
        does not say how long it keeps it. This app still does not store your conversation.
      </p>
      <p>Web results may be wrong or hostile. Memories are off while search is on.</p>
      <p>
        Website names in your message and in the results may be sent to Cloudflare and to domain registries, to check
        them.
      </p>
    </div>
  )
}
