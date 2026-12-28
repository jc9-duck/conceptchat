import { choiceFor, effortLabel } from '../chat/catalog'
import type { ChatStore, Snapshot } from '../chat/store'

/** Chooses the model for the next reply, and for Regenerate. */
export function ModelPicker({ store, state }: { store: ChatStore; state: Snapshot }) {
  const { model, effort } = state.choice
  const { models } = state.offer
  const efforts = models.find((entry) => entry.id === model)?.efforts ?? []

  return (
    <div className="model">
      <label className="model-field">
        <span className="model-label">Model</span>
        <select
          className="model-select"
          value={model}
          disabled={state.running}
          onChange={(event) => store.choose(choiceFor(event.target.value, models))}
        >
          {models.map((entry) => (
            <option key={entry.id} value={entry.id}>
              {entry.name}
            </option>
          ))}
        </select>
      </label>
      {efforts.length > 0 && (
        <label className="model-field">
          <span className="model-label">Effort</span>
          <select
            className="model-select"
            value={effort}
            disabled={state.running}
            onChange={(event) => store.choose({ model, effort: event.target.value })}
          >
            {efforts.map(({ level }) => (
              <option key={level} value={level}>
                {effortLabel(level)}
              </option>
            ))}
          </select>
        </label>
      )}
    </div>
  )
}
