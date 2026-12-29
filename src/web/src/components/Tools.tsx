// Tools (#150): the switch for each server, and in a reply, what the model
// asked for, the user's decision, and the result. Results are plain text.
import { visible, type Decision, type ToolStep } from '../chat/tools'
import type { ChatStore, Snapshot } from '../chat/store'
import type { Approval } from '../chat/history'

/** Shown only when the chosen model can use tools and there are servers. */
export function ToolMenu({ store, state }: { store: ChatStore; state: Snapshot }) {
  const { toolServers = [], models } = state.offer
  if (!toolServers.length || !models.find((model) => model.id === state.choice.model)?.tools) return null
  const on = toolServers.filter((server) => state.tools.includes(server.id))
  return (
    <details className="tool-menu">
      <summary className="button">{on.length ? `Tools: ${on.length} on` : 'Tools'}</summary>
      <div className="tool-menu-panel">
        {toolServers.map((server) => (
          <label key={server.id}>
            <input type="checkbox" checked={state.tools.includes(server.id)} onChange={() => store.toggleTool(server.id)} />{' '}
            {server.name}
          </label>
        ))}
      </div>
    </details>
  )
}

/** Stays in view while a tool is on. */
export function ToolNotice({ state }: { state: Snapshot }) {
  const { toolServers = [], models } = state.offer
  const on = toolServers.filter((server) => state.tools.includes(server.id))
  if (!on.length || !models.find((model) => model.id === state.choice.model)?.tools) return null
  return (
    <p className="model-note" role="status" aria-label="Tools notice">
      Each tool call you approve sends what the model asks for, which can include your words, to{' '}
      {on.map((server) => server.name).join(' and ')}. Its own retention rules apply, not this app's Zero Data Retention.
    </p>
  )
}

const OUTCOME = { ran: 'Result', denied: 'Not allowed', failed: 'Failed' }

export function ToolCards({
  step,
  approval,
  serverName,
  onDecide,
}: {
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
        const tool = visible(call.tool.replace(/^.*___/, '').replaceAll('_', ' '))
        return (
          <li key={call.id} className="tool-call">
            <p className="tool-name">
              {visible(serverName(call.server))}: {tool}
            </p>
            {(call.refused === undefined || Object.keys(call.input).length > 0) && (
              <pre className="tool-text" tabIndex={0}>
                {visible(JSON.stringify(call.input, null, 2))}
              </pre>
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
            {result && call.refused === undefined && (
              <details className="tool-result">
                <summary>
                  {OUTCOME[result.status]}
                  {result.truncated ? ' (cut short)' : ''}
                </summary>
                <pre className="tool-text" tabIndex={0}>
                  {visible(result.text)}
                </pre>
              </details>
            )}
          </li>
        )
      })}
    </ul>
  )
}
