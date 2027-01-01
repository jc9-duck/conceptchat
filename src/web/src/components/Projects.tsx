// Projects (#284): a named group of chats with its own instructions. Only the
// user writes them. Text is always plain.
import { useEffect, useRef, useState } from 'react'
import { projectOf, searchOn, type ChatStore, type Snapshot } from '../chat/store'
import { visible } from '../chat/tools'
import type { Code, ConversationsApi, Project, Summary } from '../conversations/api'
import { PROJECT_REASONS, REASONS } from '../conversations/messages'
import { MoveChat } from './MoveChat'
import { useKeepFocus } from './useKeepFocus'

const NAME_CHARS = 60

const nameOf = (project: Project) => (project.name === null ? 'Name can’t be read' : visible(project.name))

/** Above the message box: which project this chat is in, and what that does now. */
export function ProjectLine({ state, onShow }: { state: Snapshot; onShow: (id: string) => void }) {
  const project = projectOf(state)
  if (!project) return null
  return (
    <p className="memory-note project-line">
      Project:{' '}
      <button type="button" className="button button-small" onClick={() => onShow(project.id)}>
        {nameOf(project)}
      </button>
      {!!project.instructions && searchOn(state) && ' Its instructions are off while searching.'}
      {state.retention === 'on' && ' Not saved, so this chat is not listed in the project.'}
    </p>
  )
}

interface Fields {
  name: string
  instructions: string
}

function ProjectForm({
  initial,
  max,
  submit,
  disabled,
  onSubmit,
}: {
  initial: Fields
  max: number
  submit: string
  disabled: boolean
  /** True once saved. */
  onSubmit: (fields: Fields) => Promise<boolean>
}) {
  const [fields, setFields] = useState(initial)
  const tooLong = fields.instructions.trim().length > max
  const unchanged = fields.name === initial.name && fields.instructions === initial.instructions
  return (
    <form
      className="memory-form"
      onSubmit={(event) => {
        event.preventDefault()
        void onSubmit({ name: fields.name.trim(), instructions: fields.instructions.trim() }).then(
          (saved) => saved && initial.name === '' && setFields(initial),
        )
      }}
    >
      <label htmlFor="project-name">Name</label>
      <input
        id="project-name"
        maxLength={NAME_CHARS}
        value={fields.name}
        onChange={(e) => setFields({ ...fields, name: e.target.value })}
      />
      <label htmlFor="project-instructions">Instructions (optional)</label>
      <textarea
        id="project-instructions"
        aria-describedby="project-count"
        rows={6}
        value={fields.instructions}
        onChange={(e) => setFields({ ...fields, instructions: e.target.value })}
      />
      <div className="memory-row">
        <span id="project-count" className="message-status">
          {fields.instructions.trim().length} of {max} characters{tooLong && ': too long'}
        </span>
        <button
          type="submit"
          className="button button-primary button-small"
          disabled={disabled || tooLong || unchanged || fields.name.trim() === ''}
        >
          {submit}
        </button>
      </div>
    </form>
  )
}

/** The saved chats of one project. Loaded only while it is shown. */
function ProjectChats({
  api,
  store,
  state,
  project,
  onOpened,
}: {
  api: ConversationsApi
  store: ChatStore
  state: Snapshot
  project: string
  onOpened: () => void
}) {
  const [items, setItems] = useState<Summary[] | null>(null)
  const [archived, setArchived] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [moved, setMoved] = useState('')
  // Counts moves made here, to load the list again after each.
  const [moves, setMoves] = useState(0)

  // Again after a save or delete in the open conversation.
  useEffect(() => {
    let current = true
    void api.list().then((result) => {
      if (!current) return
      if (result.ok) {
        const here = result.value.filter((item) => item.projectId === project)
        setItems(here.filter((item) => !item.archived))
        setArchived(here.filter((item) => item.archived).length)
      }
      setError(result.ok ? null : `Couldn't load its chats. ${REASONS[result.code]}`)
    })
    return () => {
      current = false
    }
  }, [api, project, state.saved, state.id, moves])

  const open = async (item: Summary) => {
    setError(null)
    const code: Code | null = await store.open(item.id)
    if (code) setError(`Couldn't open that chat. ${REASONS[code]}`)
    else if (store.getState().id === item.id) onOpened()
  }

  return (
    <>
      <h3 className="title">Chats</h3>
      {error && (
        <p className="save-status save-status-failed" role="alert">
          {error}
        </p>
      )}
      <p className={moved ? 'save-status' : 'visually-hidden'} role="status">
        {moved}
      </p>
      {!error && items === null && <p className="message-status">Loading…</p>}
      {items?.length === 0 && archived === 0 && (
        <p className="message-status">No saved chats. A chat is listed here once it is saved.</p>
      )}
      {archived > 0 && (
        <p className="message-status">
          {archived} archived {archived === 1 ? 'chat is' : 'chats are'} listed under Saved conversations.
        </p>
      )}
      <ul className="saved-list" aria-label="Chats in this project">
        {items?.map((item) => {
          const title = item.title ?? 'Untitled (title unavailable)'
          return (
            <li key={item.id}>
              <p className="saved-title">{title}</p>
              <p className="message-status">
                {new Date(item.updatedAt).toLocaleString()}
                {item.id === state.id && ' · Open now'}
              </p>
              {item.state === 'saved' && (
                <button
                  type="button"
                  className="button button-small"
                  disabled={state.busy !== null}
                  aria-label={`Open ${title}`}
                  onClick={() => void open(item)}
                >
                  Open
                </button>
              )}
              {item.state === 'saved' && (
                <MoveChat
                  store={store}
                  state={state}
                  item={item}
                  name={title}
                  disabled={state.busy !== null}
                  onMoved={(words) => {
                    setMoved(words)
                    setMoves((count) => count + 1)
                  }}
                />
              )}
            </li>
          )
        })}
      </ul>
    </>
  )
}

export function ProjectsPanel({
  api,
  store,
  state,
  initial,
  onChat,
}: {
  api: ConversationsApi
  store: ChatStore
  state: Snapshot
  /** The project to start on, if any. */
  initial: string | null
  /** A chat was started or opened from here. */
  onChat: () => void
}) {
  const { list, limits, error: loadError } = state.projects
  const [shown, setShown] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<{ failed: boolean; words: string } | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const panel = useKeepFocus<HTMLDivElement>((root) => heading.current ?? root)
  const project = list?.find((entry) => entry.id === shown) ?? null

  useEffect(() => {
    void store.loadProjects()
  }, [store])
  // The project's name if one is shown, or the section itself.
  useEffect(() => (heading.current ?? panel.current)?.focus({ preventScroll: true }), [shown, panel])

  const show = (id: string | null) => {
    setStatus(null)
    setShown(id)
  }

  const save = async (fields: Fields, existing?: Project) => {
    setBusy(true)
    setStatus(null)
    const result = await store.saveProject(fields, existing)
    setBusy(false)
    if ('code' in result) {
      setStatus({ failed: true, words: `Not saved. ${PROJECT_REASONS[result.code]}` })
      return false
    }
    setStatus({ failed: false, words: 'Saved.' })
    setShown(result.id)
    return true
  }

  const remove = async (target: Project) => {
    const question = `Delete the project “${nameOf(target)}”? Its saved chats are kept and are no longer in a project. This cannot be undone.`
    if (!window.confirm(question)) return
    setBusy(true)
    setStatus(null)
    const code = await store.removeProject(target.id)
    setBusy(false)
    if (code) return setStatus({ failed: true, words: `Delete not confirmed. ${PROJECT_REASONS[code]}` })
    setShown(null)
    setStatus({ failed: false, words: 'Deleted. Its chats are kept.' })
  }

  const full = !!limits && (list?.length ?? 0) >= limits.maxProjects
  const max = limits?.maxInstructionChars ?? 0

  return (
    <div ref={panel} className="menu-panel" role="group" aria-label="Projects" tabIndex={-1}>
      {project && (
        <h2 className="title" tabIndex={-1} ref={heading}>
          {nameOf(project)}
        </h2>
      )}

      {loadError && (
        <>
          <p className="save-status save-status-failed" role="alert">
            {loadError !== 'saving_unavailable' && "Couldn't load projects. "}
            {PROJECT_REASONS[loadError]}
          </p>
          {loadError !== 'saving_unavailable' && (
            <button type="button" className="button" onClick={() => void store.loadProjects()}>
              Try again
            </button>
          )}
        </>
      )}
      {!loadError && !list && <p className="message-status">Loading…</p>}
      {/* Always present, so that a new message is announced. */}
      <p
        className={!status ? 'visually-hidden' : status.failed ? 'save-status save-status-failed' : 'save-status'}
        role="status"
      >
        {status?.words}
      </p>

      {list && !loadError && project && (
        <>
          <button type="button" className="button button-small" onClick={() => show(null)}>
            All projects
          </button>
          <button
            type="button"
            className="button button-primary"
            disabled={state.busy !== null}
            onClick={() => {
              if (store.newChat(project.id)) onChat()
            }}
          >
            New chat in this project
          </button>
          {!project.verified && (
            <p className="save-status save-status-failed">
              Not verified: this app did not save it as it is now. Its instructions are never sent to the model.
            </p>
          )}
          {project.name !== null && project.instructions !== null && (
            <ProjectForm
              // A fresh form for each saved state.
              key={`${project.id} ${project.updatedAt}`}
              initial={{ name: project.name, instructions: project.instructions }}
              max={max}
              submit="Save changes"
              disabled={busy}
              onSubmit={(fields) => save(fields, project)}
            />
          )}
          <button type="button" className="button button-small" disabled={busy} onClick={() => void remove(project)}>
            Delete project
          </button>
          <ProjectChats key={project.id} api={api} store={store} state={state} project={project.id} onOpened={onChat} />
        </>
      )}

      {list && !loadError && !project && (
        <>
          <p className="message-status">
            A project groups chats and gives them instructions. Its name and instructions are saved, encrypted with your
            key, even while Zero Data Retention is on. Instructions are sent to the model with each message.
          </p>
          {list.length === 0 && <p className="message-status">No projects yet.</p>}
          <ul className="saved-list picker-list" aria-label="Projects">
            {list.map((entry) => (
              <li key={entry.id}>
                <button type="button" onClick={() => show(entry.id)}>
                  {nameOf(entry)}
                </button>
              </li>
            ))}
          </ul>
          <h2 className="title">New project</h2>
          {full ? (
            <p className="message-status">{PROJECT_REASONS.limit_reached}</p>
          ) : (
            <ProjectForm
              initial={{ name: '', instructions: '' }}
              max={max}
              submit="Create project"
              disabled={busy}
              onSubmit={(fields) => save(fields)}
            />
          )}
        </>
      )}
    </div>
  )
}
