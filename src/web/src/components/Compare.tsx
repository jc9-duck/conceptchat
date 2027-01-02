// One message, two models (#199): the note before sending, and the two replies
// side by side until the user picks one. Nothing here is saved.
import { effortLabel, nameOf, type Choice } from '../chat/catalog'
import type { Comparison, Side, Snapshot } from '../chat/store'
import { CopyButton } from './CopyButton'
import { Markdown } from './Markdown'
import { ReplyUsage } from './Usage'
import { Waiting } from './Waiting'

export interface CompareActions {
  running: boolean
  onPick: (replyId: string) => void
  onRetry: (replyId: string) => void
  onDiscard: () => void
}

/** What of the user's saved text a reply could not be given. */
export function Missed({ memory, instructions, project }: { memory?: boolean; instructions?: boolean; project?: boolean }) {
  return (
    <>
      {memory && (
        <p className="message-status" role="alert">
          Some or all of your memories couldn't be read, so this reply didn't use them.
        </p>
      )}
      {instructions && (
        <p className="message-status" role="alert">
          Your custom instructions couldn't be read, so this reply didn't use them.
        </p>
      )}
      {project && (
        <p className="message-status" role="alert">
          This project’s instructions couldn't be read, so this reply didn't use them.
        </p>
      )}
    </>
  )
}

/** Shown before sending, while compare is on. */
export function CompareNote({ state }: { state: Snapshot }) {
  if (!state.compare || state.comparison) return null
  return (
    <p className="compare-note">
      Compare is on: each message counts as two chats toward the limits and uses your budget twice, once for each model.
      If there is room for only one, only one reply arrives. Tools and web search are off.{' '}
      {state.retention === 'on'
        ? 'Zero Data Retention is On, so nothing is saved.'
        : 'Only your message and the reply you pick are saved, after you pick.'}
    </p>
  )
}

const titleOf = ({ model, effort }: Choice) =>
  `${nameOf(model)}${effort ? ` · effort ${effortLabel(effort)}` : ''}`

function Reply({ side: { choice, reply }, label, actions }: { side: Side; label: string; actions: CompareActions }) {
  const title = titleOf(choice)
  const answered = reply.text.trim() !== ''
  const failed = !answered || reply.status === 'failed' || reply.status === 'stopped'
  return (
    <section className="compare-side" aria-label={`${label}: ${title}`}>
      <h3 className="compare-title">{title}</h3>
      <Markdown text={reply.text} unlinked={reply.unlinked} />
      {reply.pending && !answered && <Waiting />}
      {reply.notice && (
        <p className="message-status" role="alert">
          {reply.notice}
        </p>
      )}
      <Missed memory={reply.memoryMissed} instructions={reply.instructionsMissed} project={reply.projectMissed} />
      {!reply.pending && (
        <>
          <ReplyUsage usage={reply.usage} memories={reply.memories} />
          <div className="message-actions">
            {answered && (
              <button
                type="button"
                className="button button-primary button-small"
                // Neither can be picked until both have ended.
                disabled={actions.running}
                aria-label={`Continue with this one: ${label}, ${title}`}
                onClick={() => actions.onPick(reply.id)}
              >
                Continue with this one
              </button>
            )}
            {failed && (
              <button
                type="button"
                className="button button-small"
                disabled={actions.running}
                aria-label={`Try again (one more chat): ${label}, ${title}`}
                onClick={() => actions.onRetry(reply.id)}
              >
                Try again (one more chat)
              </button>
            )}
            {answered && <CopyButton label="Copy message" getText={() => reply.text} />}
          </div>
        </>
      )}
    </section>
  )
}

/** Side by side with a divider, or one above the other where there is no room. */
export function CompareReplies({ comparison, actions }: { comparison: Comparison; actions: CompareActions }) {
  const [first, second] = comparison.sides
  return (
    <div className="message compare">
      <h2 className="message-author">Two replies</h2>
      <div className="compare-sides">
        <Reply key={first.reply.id} side={first} label="First reply" actions={actions} />
        <Reply key={second.reply.id} side={second} label="Second reply" actions={actions} />
      </div>
      <div className="compare-foot">
        <p role="status">
          {actions.running
            ? 'When both replies have ended, pick one to continue.'
            : 'Pick a reply to continue. You can send again after that. The other is not kept.'}
        </p>
        <button type="button" className="button button-small" disabled={actions.running} onClick={actions.onDiscard}>
          Discard both
        </button>
      </div>
    </div>
  )
}
