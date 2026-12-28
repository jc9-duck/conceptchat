import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { byProvider, choiceFor, effortLabel, nameOf } from '../chat/catalog'
import type { ChatStore, Snapshot } from '../chat/store'

/** Chooses the model for the next reply, and for Regenerate. */
export function ModelPicker({ store, state }: { store: ChatStore; state: Snapshot }) {
  const { model, effort } = state.choice
  const { models } = state.offer
  const efforts = models.find((entry) => entry.id === model)?.efforts ?? []

  const [wanted, setOpen] = useState(false)
  const open = wanted && !state.running
  const root = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const current = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    current.current?.focus()
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [open])

  const close = () => {
    setOpen(false)
    button.current?.focus()
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || !open) return
    event.stopPropagation()
    close()
  }

  return (
    <div className="model">
      <div
        className="model-field model-choose"
        ref={root}
        onKeyDown={onKeyDown}
        // Tabbing away closes the list.
        onBlur={(event) => {
          if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false)
        }}
      >
        <span className="model-label" aria-hidden="true">
          Model
        </span>
        <button
          ref={button}
          type="button"
          className="model-select model-button"
          aria-label={`Model: ${nameOf(model) || 'none yet'}`}
          aria-expanded={open}
          disabled={state.running || !models.length}
          onClick={() => setOpen(!open)}
        >
          {nameOf(model) || 'No model'} <span aria-hidden="true">▾</span>
        </button>
        {open && (
          <div className="model-menu" role="group" aria-label="Choose a model">
            {byProvider(models).map(([provider, entries]) => (
              <details key={provider} open={entries.some((entry) => entry.id === model)}>
                <summary>{provider}</summary>
                <ul>
                  {entries.map((entry) => (
                    <li key={entry.id}>
                      <button
                        ref={entry.id === model ? current : undefined}
                        type="button"
                        data-model={entry.id}
                        aria-pressed={entry.id === model}
                        onClick={() => {
                          if (entry.id !== model) store.choose(choiceFor(entry.id, models))
                          close()
                        }}
                      >
                        {/* The heading already names the publisher. */}
                        {entry.name.startsWith(`${provider} `) ? entry.name.slice(provider.length + 1) : entry.name}
                      </button>
                    </li>
                  ))}
                </ul>
              </details>
            ))}
          </div>
        )}
      </div>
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
