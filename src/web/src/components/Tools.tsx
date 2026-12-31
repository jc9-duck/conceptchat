// Tools (#150): the switch for each server, and in a reply, what the model
// asked for, the user's decision, and the result. Results are plain text.
import { SEARCH_ID, visible, type Decision, type ToolCall, type ToolResult, type ToolStep } from '../chat/tools'
import { memoriesInUse, searchOn, type ChatStore, type Snapshot } from '../chat/store'
import type { Approval } from '../chat/history'

/** Shown only when the chosen model can use tools and there are servers. */
export function ToolMenu({ store, state }: { store: ChatStore; state: Snapshot }) {
  const { toolServers = [], models } = state.offer
  if (!toolServers.length || !models.find((model) => model.id === state.choice.model)?.tools) return null
  const on = toolServers.filter((server) => state.tools.includes(server.id))
  return (
    <details
      className="tool-menu"
      // Escape and tabbing away close it, or it would stay over the message box.
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !event.currentTarget.open) return
        event.stopPropagation()
        event.currentTarget.open = false
        event.currentTarget.querySelector('summary')?.focus()
      }}
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false
      }}
    >
      <summary className="button">{on.length ? `Tools: ${on.length} on` : 'Tools'}</summary>
      <div className="tool-menu-panel">
        {toolServers.map((server) => (
          <label key={server.id}>
            <input type="checkbox" checked={state.tools.includes(server.id)} onChange={() => store.toggleTool(server.id)} />{' '}
            {server.name}
          </label>
        ))}
        <ToolNotice state={state} />
      </div>
    </details>
  )
}

/** In the tool menu while a tool is on. */
function ToolNotice({ state }: { state: Snapshot }) {
  // No memory is read while search is on, for any call.
  const remembered = state.memoryOn && !searchOn(state) && memoriesInUse(state.memories).length > 0
  const { toolServers = [], models } = state.offer
  const on = toolServers.filter((server) => state.tools.includes(server.id))
  if (!on.length || !models.find((model) => model.id === state.choice.model)?.tools) return null
  return (
    <p className="model-note" role="status" aria-label="Tools notice">
      Each tool call you approve sends what the model asks for, which can include your words
      {remembered && ' and your saved memories'}, to{' '}
      {on.map((server) => server.name).join(' and ')}. Its own retention rules apply, not this app's Zero Data Retention.
    </p>
  )
}

const OUTCOME = { ran: 'Result', denied: 'Not allowed', failed: 'Failed' }

const LIMITS = { day: "Today's search limit is reached.", month: "This month's search limit is reached." }

/** For a search saved and reopened: its text was not kept. */
const NOT_KEPT = {
  ran: "Searched. The results' text is not kept in a saved conversation.",
  denied: 'Not allowed.',
  failed: 'The search failed or was not run.',
}

/** A search's query as it will be sent, not inside JSON. Anything unexpected is shown in full. */
function argumentsOf({ server, input, refused }: ToolCall) {
  const plain = server === SEARCH_ID && refused === undefined && Object.keys(input).length === 1
  return visible(plain && typeof input.query === 'string' ? input.query : JSON.stringify(input, null, 2))
}

function Outcome({ search, result }: { search: boolean; result: ToolResult }) {
  if (result.limit) return <p className="message-status">{LIMITS[result.limit]}</p>
  if (search && result.text === '') return <p className="message-status">{NOT_KEPT[result.status]}</p>
  return (
    <details className="tool-result">
      <summary>
        {OUTCOME[result.status]}
        {result.truncated ? ' (cut short)' : ''}
      </summary>
      <pre className="tool-text" tabIndex={0}>
        {visible(result.text)}
      </pre>
    </details>
  )
}

export function ToolCards({
  step,
  approval,
  serverName,
  onDecide,
  memories,
}: {
  /** How many memories the model was given for this reply (#165). */
  memories?: number
  step: ToolStep
  /** Present for the step that waits for the user. */
  approval?: Approval
  serverName: (id: string) => string
  onDecide: (callId: string, decision: Decision) => void
}) {
  return (
    <ul className="tool-calls" aria-label="Tool calls">
      {step.calls.map((call) => {
        const result = step.results.find((entry) => entry.id === call.id)
        const decided = approval?.decisions[call.id]
        const search = call.server === SEARCH_ID
        const tool = visible(call.tool.replace(/^.*___/, '').replaceAll('_', ' '))
        return (
          <li key={call.id} className="tool-call">
            <p className="tool-name">
              {search ? 'Web search' : `${visible(serverName(call.server))}: ${tool}`}
            </p>
            {(call.refused === undefined || Object.keys(call.input).length > 0) && (
              <pre className="tool-text" tabIndex={0}>
                {argumentsOf(call)}
              </pre>
            )}
            {search && approval && call.refused === undefined && !decided && (
              <p className="message-status">
                Goes to AWS's web search service, outside Zero Data Retention.
              </p>
            )}
            {!search && approval && call.refused === undefined && !decided && (
              <p className="message-status">
                Goes to {visible(serverName(call.server))}, outside Zero Data Retention.
              </p>
            )}
            {approval && call.refused === undefined && !decided && memories !== undefined && memories > 0 && (
              <p className="message-status">
                The model has your saved memories, so this can include them. Read it before you approve.
              </p>
            )}
            {call.refused !== undefined && <p className="message-status">Not run: {visible(call.refused)}.</p>}
            {approval && call.refused === undefined && !decided && (
              <div className="message-actions">
                <button type="button" className="button button-primary button-small" onClick={() => onDecide(call.id, 'approve')}>
                  Approve
                </button>
                <button type="button" className="button button-small" onClick={() => onDecide(call.id, 'deny')}>
                  Don't allow
                </button>
              </div>
            )}
            {approval && decided && <p className="message-status">{decided === 'approve' ? 'Approved.' : 'Not allowed.'}</p>}
            {result && call.refused === undefined && <Outcome search={search} result={result} />}
            {result?.dropped !== undefined && (
              <p className="message-status">
                {result.dropped === 1 ? '1 result was' : `${result.dropped} results were`} removed by the site check.
              </p>
            )}
          </li>
        )
      })}
    </ul>
  )
}
