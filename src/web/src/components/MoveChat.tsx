// Moving one saved chat into a project, to another, or out (#297). A choice and
// then a button, so that arrowing through the list moves nothing.
import { useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import type { ChatStore, Snapshot } from '../chat/store'
import { visible } from '../chat/tools'
import type { Summary } from '../conversations/api'
import { PROJECT_REASONS } from '../conversations/messages'

export function MoveChat({
  store,
  state,
  item,
  name,
  disabled,
  onMoved,
}: {
  store: ChatStore
  state: Snapshot
  item: Summary
  /** The chat's title, as shown. */
  name: string
  disabled: boolean
  /** Moved, with words to say so. The caller reloads its list. */
  onMoved: (words: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [chosen, setChosen] = useState('')
  const [error, setError] = useState('')
  const opener = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLSelectElement>(null)
  const projects = state.projects.list ?? []
  // A deleted project's ID counts as none.
  const current = projects.some((project) => project.id === item.projectId) ? item.projectId! : ''
  if (state.projects.error || (projects.length === 0 && !current)) return null

  const close = () => {
    flushSync(() => setOpen(false))
    opener.current?.focus()
  }

  const move = async () => {
    setBusy(true)
    setError('')
    const code = await store.move(item.id, chosen || null)
    flushSync(() => setBusy(false))
    if (code) {
      setError(`Not moved. ${code === 'not_found' ? 'That chat no longer exists.' : PROJECT_REASONS[code]}`)
      list.current?.focus()
      return
    }
    const target = projects.find((project) => project.id === chosen)
    close()
    onMoved(
      target
        ? `Moved “${name}” to ${target.name === null ? 'the project' : `“${visible(target.name)}”`}. Its next message follows that project’s instructions.`
        : `Removed “${name}” from its project. Its next message follows no project’s instructions.`,
    )
  }

  if (!open) {
    return (
      <button
        type="button"
        className="button button-small"
        ref={opener}
        disabled={disabled}
        aria-label={`Move ${name}`}
        onClick={() => {
          setChosen(current)
          setError('')
          setOpen(true)
        }}
      >
        Move
      </button>
    )
  }

  return (
    <form
      className="memory-row"
      // Cancels this form only, not the whole section of the menu (#39).
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return
        event.stopPropagation()
        if (!busy) close()
      }}
      onSubmit={(event) => {
        event.preventDefault()
        void move()
      }}
    >
      <label>
        Project{' '}
        <select ref={list} autoFocus value={chosen} onChange={(e) => setChosen(e.target.value)}>
          <option value="">No project</option>
          {projects.map((project) => (
            <option key={project.id} value={project.id}>
              {project.name === null ? 'Name can’t be read' : visible(project.name)}
            </option>
          ))}
        </select>
      </label>
      <button type="submit" className="button button-primary button-small" disabled={disabled || busy || chosen === current}>
        {busy ? 'Moving…' : 'Move here'}
      </button>
      <button type="button" className="button button-small" disabled={busy} onClick={close}>
        Cancel
      </button>
      {error && (
        <p className="save-status save-status-failed" role="alert">
          {error}
        </p>
      )}
    </form>
  )
}
