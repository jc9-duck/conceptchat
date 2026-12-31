// The web search switch and its notice (#243, docs/web-search-design.md). Off for
// every new or opened conversation.
import { canSearch, searchOn, type ChatStore, type Snapshot } from '../chat/store'
import { SEARCH_ID } from '../chat/tools'

/** Shown only where search is offered and the chosen model can use it. */
export function SearchSwitch({ store, state }: { store: ChatStore; state: Snapshot }) {
  if (!canSearch(state)) return null
  return (
    <button
      type="button"
      role="switch"
      aria-checked={searchOn(state)}
      className="switch"
      onClick={() => store.toggleTool(SEARCH_ID)}
    >
      <span className="switch-track" aria-hidden="true" />
      Web search
    </button>
  )
}

/** Stays in view while search is on. */
export function SearchNotice({ state }: { state: Snapshot }) {
  if (!searchOn(state)) return null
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
