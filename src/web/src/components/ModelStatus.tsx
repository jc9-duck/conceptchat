import type { Offer } from '../chat/store'

const NOTES = {
  loading: 'Loading the model list…',
  failed: 'The model list couldn’t be loaded. Reload the page to try again.',
  unset: 'Chat isn’t set up for this copy of ConceptChat.',
  empty: 'Chat isn’t ready yet: no model has passed a check.',
}

/** Says why there is no model to use (#154). */
export function ModelStatus({ offer }: { offer: Offer }) {
  const { list, models } = offer
  const note = list !== 'ready' ? NOTES[list] : models.length ? null : NOTES.empty
  return (
    <div className="model-status">
      {/* Always present, so that a new message is announced. */}
      <p role="status" aria-label="Model list" className="model-note">
        {note}
      </p>
    </div>
  )
}

/** When the models were last checked (#154), in the chat details panel (#263). */
export function ModelChecked({ offer: { checkedAt } }: { offer: Offer }) {
  if (!checkedAt) return null
  return (
    <p className="model-checked">
      Models last checked{' '}
      <time dateTime={checkedAt}>
        {new Date(checkedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
      </time>
      .
    </p>
  )
}
