import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { byProvider, choiceFor, effortLabel, nameOf, type Model } from '../chat/catalog'
import type { ChatStore, Snapshot } from '../chat/store'

/** The offered models under their publishers, one of them pressed. */
function ModelList({
  models,
  chosen,
  current,
  onChoose,
}: {
  models: Model[]
  chosen: string
  current: RefObject<HTMLButtonElement | null>
  onChoose: (id: string) => void
}) {
  return byProvider(models).map(([provider, entries]) => (
    <details key={provider} open={entries.some((entry) => entry.id === chosen)}>
      <summary>{provider}</summary>
      <ul>
        {entries.map((entry) => (
          <li key={entry.id}>
            <button
              ref={entry.id === chosen ? current : undefined}
              type="button"
              data-model={entry.id}
              aria-pressed={entry.id === chosen}
              onClick={() => onChoose(entry.id)}
            >
              {/* The heading already names the publisher. */}
              {entry.name.startsWith(`${provider} `) ? entry.name.slice(provider.length + 1) : entry.name}
            </button>
          </li>
        ))}
      </ul>
    </details>
  ))
}

/**
 * Chooses the model for the next reply, and for Regenerate. Compare is turned on
 * here too (#199), so that the message box gets no button for it.
 */
export function ModelPicker({ store, state }: { store: ChatStore; state: Snapshot }) {
  const { model, effort } = state.choice
  const { models } = state.offer
  const { compare } = state
  const efforts = models.find((entry) => entry.id === model)?.efforts ?? []
  const secondEfforts = models.find((entry) => entry.id === compare?.model)?.efforts ?? []
  /** A comparison waiting for a pick keeps the models it was asked with. */
  const locked = state.running || state.comparison !== null

  const [wanted, setOpen] = useState(false)
  const open = wanted && !locked
  /** The list is asking for the second model. */
  const [picking, setPicking] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const current = useRef<HTMLButtonElement>(null)

  // Opening, and turning to the second model's list, puts the focus on the model in use.
  useEffect(() => {
    if (open) current.current?.focus()
  }, [open, picking])

  useEffect(() => {
    if (!open) return
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [open])

  const toggle = () => {
    setPicking(false)
    setOpen(!open)
  }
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
          className={compare ? 'model-select model-button comparing' : 'model-select model-button'}
          aria-label={`Model: ${nameOf(model) || 'none yet'}${compare ? `, compared with ${nameOf(compare.model)}` : ''}`}
          aria-expanded={open}
          disabled={locked || !models.length}
          onClick={toggle}
        >
          {nameOf(model) || 'No model'}
          {compare && ` vs ${nameOf(compare.model)}`} <span aria-hidden="true">▾</span>
        </button>
        {compare && (
          <button
            type="button"
            className="button button-small compare-off"
            aria-label="Turn compare off"
            title="Turn compare off"
            disabled={locked}
            onClick={() => {
              store.setCompare(null)
              button.current?.focus()
            }}
          >
            ✕
          </button>
        )}
        {open && (
          <div className="model-menu" role="group" aria-label={picking ? 'Choose the second model' : 'Choose a model'}>
            {picking ? (
              <>
                <p className="model-menu-title">Choose the second model</p>
                <ModelList
                  models={models}
                  chosen={compare?.model ?? model}
                  current={current}
                  onChoose={(id) => {
                    const choice = choiceFor(id, models)
                    store.setCompare(choice)
                    setPicking(false)
                    // With a level to set, the list stays for it.
                    if (!choice.effort) close()
                  }}
                />
              </>
            ) : (
              <>
                <ModelList
                  models={models}
                  chosen={model}
                  current={current}
                  onChoose={(id) => {
                    if (id !== model) store.choose(choiceFor(id, models))
                    close()
                  }}
                />
                <div className="model-compare">
                  {compare ? (
                    <>
                      <p className="model-menu-title">Compared with {nameOf(compare.model)}</p>
                      {secondEfforts.length > 0 && (
                        <label className="model-field">
                          <span className="model-label">Its effort</span>
                          <select
                            className="model-select"
                            value={compare.effort}
                            onChange={(event) => store.setCompare({ model: compare.model, effort: event.target.value })}
                          >
                            {secondEfforts.map(({ level }) => (
                              <option key={level} value={level}>
                                {effortLabel(level)}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}
                      <button type="button" className="button button-small" onClick={() => setPicking(true)}>
                        Change second model
                      </button>
                    </>
                  ) : (
                    <>
                      <button type="button" className="button button-small" onClick={() => setPicking(true)}>
                        Compare two models
                      </button>
                      <p className="model-note">Each message then counts as two chats.</p>
                    </>
                  )}
                </div>
              </>
            )}
          </div>
        )}
      </div>
      {efforts.length > 0 && (
        <label className="model-field">
          <span className="model-label">Effort</span>
          <select
            className="model-select"
            value={effort}
            disabled={locked}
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
