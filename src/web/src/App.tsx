import { AssistantRuntimeProvider } from '@assistant-ui/react'
import { useCallback, useRef, useState, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { ApiStatus } from './api/ApiStatus'
import type { Account } from './auth/AuthGate'
import type { Availability } from './chat/availability'
import { toRemember } from './chat/remember'
import { useChatRuntime } from './chat/useChatRuntime'
import { Avatar } from './components/Avatar'
import { DetailsButton, PrivacyButton, SearchButton } from './components/DockButtons'
import { InstructionsButton, InstructionsPanel } from './components/Instructions'
import { TIGHT, useMediaQuery, useSideMenu } from './components/menu'
import { useClosePanel, type Panel } from './components/panels'
import { MemoryButton, MemoryPanel } from './components/Memory'
import { ModelPicker } from './components/ModelPicker'
import { ModelChecked, ModelStatus } from './components/ModelStatus'
import { ProjectLine, ProjectsPanel } from './components/Projects'
import { Retention } from './components/Retention'
import { SavedList } from './components/SavedList'
import { SearchPanel } from './components/Search'
import { MenuButton, SideMenu } from './components/SideMenu'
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
  // The side menu (#302) holds the buttons that open the panels.
  const menu = useSideMenu()
  const tight = useMediaQuery(TIGHT)
  const menuButton = useRef<HTMLButtonElement>(null)
  /** Back to what opened something, or to the menu button if the menu is closed. */
  const returnTo = (opener: RefObject<HTMLButtonElement | null>) =>
    (menu.open ? opener : menuButton).current?.focus()
  /** On a phone, picking from the menu puts it away. */
  const putAway = () => {
    if (menu.phone) menu.setOpen(false)
  }
  const [listOpen, setListOpen] = useState(false)
  const listButton = useRef<HTMLButtonElement>(null)
  // The memory panel, in the same place as the list, so one is open at a time.
  // `opened` starts a fresh panel for each new draft.
  const [memory, setMemory] = useState<{ draft: string; opened: number } | null>(null)
  const memoryButton = useRef<HTMLButtonElement>(null)
  // Projects (#284), in that place too. `id` is the one being shown, if any.
  const [projects, setProjects] = useState<{ id: string | null; opened: number } | null>(null)
  const projectsButton = useRef<HTMLButtonElement>(null)
  // Custom instructions (#285), in that place too.
  const [instructionsOpen, setInstructionsOpen] = useState(false)
  const instructionsButton = useRef<HTMLButtonElement>(null)
  // The list stays open during a delete from it, so its outcome is always seen.
  const [deleting, setDeleting] = useState<string | null>(null)
  const openProjects = (id: string | null = null) => {
    if (deleting) return
    setListOpen(false)
    setMemory(null)
    setInstructionsOpen(false)
    setProjects((was) => ({ id, opened: (was?.opened ?? 0) + 1 }))
  }
  const closeProjects = () => {
    setProjects(null)
    returnTo(projectsButton)
  }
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
    returnTo(aboutButton)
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
    returnTo(listButton)
  }
  const closeMemory = () => {
    setMemory(null)
    returnTo(memoryButton)
  }
  const openInstructions = () => {
    if (deleting) return
    setListOpen(false)
    setMemory(null)
    setProjects(null)
    setInstructionsOpen(true)
  }
  const closeInstructions = () => {
    setInstructionsOpen(false)
    returnTo(instructionsButton)
  }
  const backToChat = () => {
    flushSync(() => setProjects(null))
    // The messages, not the message box, which would raise a phone's keyboard.
    document.querySelector<HTMLElement>('[role="log"]')?.focus()
  }
  /**
   * A panel's button in the menu. It opens and closes the panel, except on a
   * phone, where the panel is out of sight while the menu is open: there it only
   * shows it.
   */
  const pick = (shown: boolean, heading: string, open: () => void, close: () => void) => {
    if (!menu.phone) return shown ? close() : open()
    if (deleting && !shown) return
    flushSync(() => {
      menu.setOpen(false)
      if (!shown) open()
    })
    if (shown) document.getElementById(heading)?.focus()
  }
  const newChat = () => {
    store.newChat()
    // Where a panel would hide the new chat, close it.
    if (menu.phone || (menu.open && tight)) {
      setMemory(null)
      setProjects(null)
      setInstructionsOpen(false)
      if (!deleting) setListOpen(false)
    }
    if (menu.phone) {
      menu.setOpen(false)
      menuButton.current?.focus()
    }
  }
  const covered = menu.phone && menu.open
  const withPanel = listOpen || memory || projects || instructionsOpen

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      {!covered && (
        <a className="skip-link" href="#composer-input">
          Skip to message input
        </a>
      )}
      <div className="app">
        <header
          className="header"
          // A tap beside the menu closes it, here too.
          onClick={(event) => {
            if (covered && !menuButton.current?.contains(event.target as Node)) menu.setOpen(false)
          }}
        >
          <MenuButton ref={menuButton} open={menu.open} onClick={() => menu.setOpen(!menu.open)} />
          <h1 className="brand">ConceptChat</h1>
        </header>
        <div
          className={['body', menu.open && 'body-with-menu', withPanel && 'body-with-list'].filter(Boolean).join(' ')}
        >
          <SideMenu
            open={menu.open}
            phone={menu.phone}
            onDismiss={() => {
              menu.setOpen(false)
              menuButton.current?.focus()
            }}
          >
            <button type="button" className="button" disabled={state.busy !== null} onClick={newChat}>
              New chat
            </button>
            <button
              type="button"
              className="button"
              ref={listButton}
              aria-expanded={listOpen}
              disabled={deleting !== null}
              onClick={() =>
                pick(
                  listOpen,
                  'saved-heading',
                  () => {
                    setMemory(null)
                    setProjects(null)
                    setInstructionsOpen(false)
                    setListOpen(true)
                  },
                  () => setListOpen(false),
                )
              }
            >
              Saved conversations
            </button>
            <button
              type="button"
              className="button"
              ref={projectsButton}
              aria-expanded={projects !== null}
              disabled={deleting !== null}
              onClick={() => pick(projects !== null, 'projects-heading', openProjects, closeProjects)}
            >
              Projects
            </button>
            {apiUrl && (
              <MemoryButton
                ref={memoryButton}
                state={state}
                expanded={memory !== null}
                onClick={() => pick(memory !== null, 'memory-heading', openMemory, closeMemory)}
              />
            )}
            {apiUrl && (
              <InstructionsButton
                ref={instructionsButton}
                state={state}
                expanded={instructionsOpen}
                onClick={() => pick(instructionsOpen, 'instructions-heading', openInstructions, closeInstructions)}
              />
            )}
            <div className="menu-foot">
              <button
                type="button"
                className="button"
                ref={aboutButton}
                aria-haspopup="dialog"
                onClick={() => {
                  putAway()
                  setWelcome(true)
                }}
              >
                About ConceptChat
              </button>
              <ThemeButton labelled />
              <div className="account">
                <Avatar name={account.label} src={account.picture} />
                <span className="account-label" title={account.label}>
                  {account.label}
                </span>
              </div>
              <button type="button" className="button" onClick={account.onSignOut}>
                Sign out
              </button>
              <Version />
            </div>
          </SideMenu>
          <div className="content" inert={covered}>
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
      </div>
      {welcome && <Welcome onClose={closeWelcome} />}
    </AssistantRuntimeProvider>
  )
}
