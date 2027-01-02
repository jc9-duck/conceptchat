import { useId } from 'react'
import type { Code } from '../conversations/api'
import { REASONS } from '../conversations/messages'
import { toSave, type ChatStore, type Snapshot } from '../chat/store'
import { cannotSave, saveAttention } from './panels'

const DATA_KEPT = 'https://github.com/jc9-duck/conceptchat/blob/main/docs/data-kept.md'
const ABUSE_DETECTION = 'https://docs.aws.amazon.com/bedrock/latest/userguide/abuse-detection.html'

/** By the switch: what is recorded of a chat, by the deployment's setting (#254). */
const RECORDS = {
  metadata: 'Usage details are recorded even when this is On: who, when, model, tokens and cost. Not your messages.',
  strict: 'Per-reply usage records are off. Sign-in, counts and AWS logs are still kept.',
  unknown: 'Usage details, not your messages, may be recorded even when this is On.',
}

/** Retrying these unchanged cannot succeed. */
const NO_RETRY: readonly Code[] = ['saving_unavailable', 'version_conflict', 'invalid_request']

const NOTICES = {
  deleted: 'The saved copy was deleted. This conversation is not saved.',
  deleted_elsewhere: 'The saved copy was deleted elsewhere. This conversation is not saved.',
  unavailable: `Nothing was saved. ${REASONS.saving_unavailable}`,
}

/** Says what the API has confirmed, and nothing more. */
function describe(state: Snapshot): string {
  const { retention, busy, saved, problem, notice, running, messages } = state
  if (busy === 'deleting') return 'Deleting the saved copy…'
  if (retention === 'removing') {
    return `Delete not confirmed: a saved copy may still be stored. New messages are not being saved. ${problem ? REASONS[problem.code] : ''}`
  }
  if (retention === 'on') {
    const said = notice ? NOTICES[notice] : 'Not saved.'
    // The 'unavailable' notice already gives the reason.
    return cannotSave(state) && notice !== 'unavailable' ? `${said} ${REASONS.saving_unavailable}` : said
  }
  if (busy === 'saving') return 'Saving…'

  const current = toSave(messages)
  const matches = saved !== null && saved === JSON.stringify(current)
  if (problem) {
    const unknown = problem.code === 'network' || problem.code === 'failed' || problem.code === 'integrity_failed'
    let what = unknown ? "Couldn't confirm whether this was saved." : 'Not saved.'
    if (saved !== null) {
      what = unknown
        ? "Couldn't confirm the latest save. An earlier copy is stored."
        : 'The latest messages are not saved. An earlier copy is.'
    }
    return `${what} ${REASONS[problem.code]}`
  }
  // A reply being compared (#199) is saved only if it is picked, not when it ends.
  if (matches) return running && !state.comparison ? 'Saved so far. This reply is saved when it ends.' : 'Saved.'
  if (saved !== null) return 'The latest messages are not saved yet.'
  return 'Not saved yet. It is saved as you chat.'
}

/**
 * The privacy panel. A problem with saving is shown even while it is closed, and
 * the status is always there to be announced.
 */
export function Retention({ store, state, open }: { store: ChatStore; state: Snapshot; open: boolean }) {
  const { retention, busy, problem, id } = state
  const failed = problem !== null && busy === null
  const statusId = useId()
  const blocked = cannotSave(state)
  const attention = saveAttention(state)
  const status = failed ? 'save-status save-status-failed' : 'save-status'

  return (
    <div className={open ? 'retention panel' : 'retention'} tabIndex={-1}>
      <div className="retention-row">
        <span hidden={!open}>
          <button
            type="button"
            role="switch"
            aria-checked={retention === 'on'}
            className="switch"
            disabled={busy !== null || blocked}
            aria-describedby={blocked ? statusId : undefined}
            onClick={store.toggleRetention}
          >
            <span className="switch-track" aria-hidden="true" />
            Zero Data Retention
          </button>
        </span>
        <p
          id={statusId}
          className={open || attention ? status : `${status} visually-hidden`}
          role="status"
          aria-label="Save status"
        >
          {describe(state)}
        </p>
        {failed && !NO_RETRY.includes(problem.code) && (
          <button type="button" className="button" onClick={store.retry}>
            {problem.during === 'delete' ? 'Try deleting again' : 'Try saving again'}
          </button>
        )}
        {failed && problem.code === 'version_conflict' && (
          <button type="button" className="button" onClick={() => void store.open(id)}>
            Load the saved version
          </button>
        )}
      </div>
      {retention === 'off' && (
        <p className="memory-note" hidden={!open}>
          Off: this chat is saved, encrypted with your key, until you delete it.
          {state.offer.titles && ' A model also reads its first exchange, once, to give it a title.'}
        </p>
      )}
      {state.memories.error !== 'saving_unavailable' && (
        <>
          <p className="memory-note" hidden={!open}>Memories you add are saved, even when this is On.</p>
          <p className="memory-note" hidden={!open}>So are your projects’ names and instructions.</p>
        </>
      )}
      {state.instructions.value && (
        <p className="memory-note" hidden={!open}>So are your custom instructions.</p>
      )}
      <p className="memory-note" hidden={!open}>
        {RECORDS[state.offer.usageRecords ?? 'unknown']}{' '}
        <a href={DATA_KEPT} target="_blank" rel="noreferrer">
          What is and is not kept
        </a>
      </p>
      <details className="kept" hidden={!open}>
        <summary>What is still kept when this is On</summary>
        <p>
          Your messages and title are not stored by this app. It still keeps your sign-in record (including your name,
          email address, and the address of your Google picture), request details such as times and error codes, and
          counts of chats and searches, and your user ID with what is left of your spending budget. {state.offer.usageRecords === 'strict'
            ? 'This copy writes no per-reply usage record; earlier ones, if any, stay until they expire. '
            : 'It records each reply’s usage: your user ID, a random conversation ID, the time, model, token counts, whether a tool or search ran, whether this was On, and an estimated cost, plus a running total for you that does not expire. '}
          AWS’s own logs (CloudTrail) record each model call with its token counts, and each use of your saving key. The
          website’s firewall also keeps a short sample of web requests, including IP addresses.
          Amazon Bedrock processes every message:{' '}
          <a href={ABUSE_DETECTION} target="_blank" rel="noreferrer">
            AWS does not list this model among those whose prompts and replies it keeps for abuse detection
          </a>
          , but it may store and review content flagged as possible child sexual abuse material. With a tool on, what the
          model asks for, which can include your words and your memories, is also sent to that tool's server once you
          approve it. This setting does not cover what that server keeps. With web search on, each query you approve is
          sent to AWS's web search service, and AWS does not say how long it keeps it. Website names in your
          message and in the results may be sent to Cloudflare and to domain registries, to check them. Memories, custom
          instructions and projects you save are kept, encrypted, until you delete them, whether this is On or Off.
        </p>
      </details>
    </div>
  )
}
