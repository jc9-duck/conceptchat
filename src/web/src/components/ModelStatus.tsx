import type { Offer } from '../chat/store'

/** Says when the check changed the choice, and when the models were last checked (#154). */
export function ModelStatus({ offer }: { offer: Offer }) {
  const { moved, checkedAt } = offer
  return (
    <div className="model-status">
      {/* Always present, so that a new message is announced. */}
      <p role="status" className="model-moved">
        {moved}
      </p>
      {checkedAt && (
        <p className="model-checked">
          Models last checked{' '}
          <time dateTime={checkedAt}>
            {new Date(checkedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
          </time>
          .
        </p>
      )}
    </div>
  )
}
