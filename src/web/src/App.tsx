import { AssistantRuntimeProvider } from '@assistant-ui/react'
import { useCallback, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { ApiStatus } from './api/ApiStatus'
import type { Account } from './auth/AuthGate'
import type { Availability } from './chat/availability'
import { toRemember } from './chat/remember'
import { useChatRuntime } from './chat/useChatRuntime'
import { Avatar } from './components/Avatar'
import { DetailsButton, PrivacyButton, SearchButton } from './components/DockButtons'
import { InstructionsButton, InstructionsPanel } from './components/Instructions'
import { useClosePanel, type Panel } from './components/panels'
import { MemoryButton, MemoryPanel } from './components/Memory'
import { ModelPicker } from './components/ModelPicker'
import { ModelChecked, ModelStatus } from './components/ModelStatus'
import { ProjectLine, ProjectsPanel } from './components/Projects'
import { Retention } from './components/Retention'
import { SavedList } from './components/SavedList'
import { SearchPanel } from './components/Search'
import { ThemeButton } from './components/ThemeButton'
import { Thread } from './components/Thread'
import { ToolMenu } from './components/Tools'
import { BudgetLeft, ConversationUsage } from './components/Usage'
import { Welcome } from './components/Welcome'
import { welcomeHidden } from './components/welcomeChoice'
import { Diagnostics } from './diagnostics/Diagnostics'
import { Version } from './Version'

export function App({
  account,
  apiUrl,
  models,
}: {
  account: Account
  apiUrl?: string | null
  /** A model list already in hand, for tests. */
  models?: Availability
}) {
  const [listOpen, setListOpen] = useState(false)
  const listButton = useRef<HTMLButtonElement>(null)
  // The memory panel, in the same place as the list, so one is open at a time.
  // `opened` starts a fresh panel for each new draft.
  const [memory, setMemory] = useState<{ draft: string; opened: number } | null>(null)
  const memoryButton = useRef<HTMLButtonElement>(null)
  // Projects (#284), in that place too. `id` is the one being shown, if any.
  const [projects, setProjects] = useState<{ id: string | null; opened: number } | null>(null)
  const projectsButton = useRef<HTMLButtonElement>(null)
  const openProjects = (id: string | null = null) => {
    if (deleting) return
    setListOpen(false)
    setMemory(null)
    setInstructionsOpen(false)
    setProjects((was) => ({ id, opened: (was?.opened ?? 0) + 1 }))
  }
  const closeProjects = () => {
    setProjects(null)
    projectsButton.current?.focus()
  }
  // Custom instructions (#285), in that place too.
  const [instructionsOpen, setInstructionsOpen] = useState(false)
  const instructionsButton = useRef<HTMLButtonElement>(null)
  // The list stays open during a delete from it, so its outcome is always seen.
  const [deleting, setDeleting] = useState<string | null>(null)
  const openMemory = (draft = '') => {
    if (deleting) return
    setListOpen(false)
    setProjects(null)
    setInstructionsOpen(false)
    setMemory((was) => ({ draft, opened: (was?.opened ?? 0) + 1 }))
  }
  // One panel over the message box at a time (#263).
  const [panel, setPanel] = useState<Panel | null>(null)
  const [seen, setSeen] = useState<Partial<Record<Panel, boolean>>>({})
  const { runtime, store, state, api } = useChatRuntime(
    apiUrl,
    account.getAccessToken,
    account.getIdToken,
    models,
    (text) => {
      const words = toRemember(text)
      if (words) openMemory(words)
    },
  )
  // Shown after sign-in until the user asks not to see it (#167).
  const [welcome, setWelcome] = useState(() => !welcomeHidden())
  const aboutButton = useRef<HTMLButtonElement>(null)
  const closeWelcome = () => {
    setWelcome(false)
    aboutButton.current?.focus()
  }
  const press = (which: Panel) => {
    setPanel((was) => (was === which ? null : which))
    setSeen((was) => ({ ...was, [which]: true }))
  }
  useClosePanel(
    panel !== null,
    useCallback(() => setPanel(null), []),
  )
  const closeList = () => {
    if (deleting) return
    setListOpen(false)
    listButton.current?.focus()
  }
  // Its opener is in the panel over the message box, and on a narrow screen the
  // chat is hidden until this renders, so render before moving focus back.
  const closeMemory = () => {
    flushSync(() => {
      setMemory(null)
      setPanel('details')
    })
    memoryButton.current?.focus()
  }
  const openInstructions = () => {
    if (deleting) return
    setListOpen(false)
    setMemory(null)
    setProjects(null)
    setInstructionsOpen(true)
  }
  const closeInstructions = () => {
    flushSync(() => {
      setInstructionsOpen(false)
      setPanel('details')
    })
    instructionsButton.current?.focus()
  }
  const backToChat = () => {
    flushSync(() => setProjects(null))
    // The messages, not the message box, which would raise a phone's keyboard.
    document.querySelector<HTMLElement>('[role="log"]')?.focus()
  }

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <a className="skip-link" href="#composer-input">
        Skip to message input
      </a>
      <div className="app">
        <header className="header">
          <div>
            <div className="brand-row">
              <h1 className="brand">ConceptChat</h1>
              {/* Beside the title, so that a phone's header stays one row. */}
              <button
                type="button"
                className="about"
                ref={aboutButton}
                aria-haspopup="dialog"
                aria-label="About ConceptChat"
                title="About ConceptChat"
                onClick={() => setWelcome(true)}
              >
                ?
              </button>
            </div>
            <Version />
          </div>
          <button
            type="button"
            className="button"
            ref={listButton}
            aria-expanded={listOpen}
            aria-label="Saved conversations"
            disabled={deleting !== null}
            onClick={() => {
              setMemory(null)
              setProjects(null)
              setInstructionsOpen(false)
              setListOpen((open) => !open)
            }}
          >
            Saved<span className="wide-only"> conversations</span>
          </button>
          <button
            type="button"
            className="button"
            ref={projectsButton}
            aria-expanded={projects !== null}
            disabled={deleting !== null}
            onClick={() => (projects ? closeProjects() : openProjects())}
          >
            Projects
          </button>
          <button type="button" className="button" disabled={state.busy !== null} onClick={() => store.newChat()}>
            New chat
          </button>
          <div className="account">
            <Avatar name={account.label} src={account.picture} />
            <span className="account-label">{account.label}</span>
            <button type="button" className="button" onClick={account.onSignOut}>
              Sign out
            </button>
            <ThemeButton />
          </div>
        </header>
        <div className={listOpen || memory || projects || instructionsOpen ? 'body body-with-list' : 'body'}>
          {projects && (
            <ProjectsPanel
              key={projects.opened}
              api={api}
              store={store}
              state={state}
              initial={projects.id}
              onClose={closeProjects}
              // Back to the chat, so that it can be seen on a narrow screen.
              onChat={backToChat}
            />
          )}
          {memory && (
            <MemoryPanel key={memory.opened} store={store} state={state} draft={memory.draft} onClose={closeMemory} />
          )}
          {instructionsOpen && <InstructionsPanel store={store} state={state} onClose={closeInstructions} />}
          {listOpen && (
            <SavedList
              api={api}
              store={store}
              state={state}
              deleting={deleting}
              setDeleting={setDeleting}
              onClose={closeList}
            />
          )}
          <main className="main">
            <Thread
              onRemember={apiUrl && state.memories.error !== 'saving_unavailable' ? openMemory : undefined}
              controls={
                <>
                  <ModelPicker store={store} state={state} />
                  <ToolMenu store={store} state={state} />
                  <SearchButton
                    store={store}
                    state={state}
                    open={panel === 'search'}
                    seen={!!seen.search}
                    onPress={() => press('search')}
                  />
                  <PrivacyButton
                    store={store}
                    state={state}
                    open={panel === 'privacy'}
                    seen={!!seen.privacy}
                    onPress={() => press('privacy')}
                  />
                  <DetailsButton open={panel === 'details'} onPress={() => press('details')} />
                </>
              }
              tools={{
                serverName: (id) => state.offer.toolServers?.find((server) => server.id === id)?.name ?? id,
                onDecide: (replyId, callId, decision) => void store.decide(replyId, callId, decision),
              }}
              above={
                <>
                  <ProjectLine state={state} onShow={openProjects} />
                  <SearchPanel store={store} state={state} open={panel === 'search'} />
                  <Retention store={store} state={state} open={panel === 'privacy'} />
                  <div className={panel === 'details' ? 'panel' : undefined} hidden={panel !== 'details'}>
                    {apiUrl && (
                      <MemoryButton
                        ref={memoryButton}
                        state={state}
                        expanded={memory !== null}
                        onClick={() => (memory ? closeMemory() : openMemory())}
                      />
                    )}
                    {apiUrl && (
                      <InstructionsButton
                        ref={instructionsButton}
                        state={state}
                        expanded={instructionsOpen}
                        onClick={() => (instructionsOpen ? closeInstructions() : openInstructions())}
                      />
                    )}
                    <BudgetLeft budget={state.offer.budget} />
                    <ConversationUsage state={state} />
                    <ModelChecked offer={state.offer} />
                  </div>
                </>
              }
              below={
                <>
                  <ModelStatus offer={state.offer} />
                  {apiUrl && <ApiStatus apiUrl={apiUrl} getAccessToken={account.getAccessToken} />}
                  <Diagnostics />
                </>
              }
            />
          </main>
        </div>
      </div>
      {welcome && <Welcome onClose={closeWelcome} />}
    </AssistantRuntimeProvider>
  )
}
