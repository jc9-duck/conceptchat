import { AssistantRuntimeProvider } from '@assistant-ui/react'
import { useRef, useState } from 'react'
import { ApiStatus } from './api/ApiStatus'
import type { Account } from './auth/AuthGate'
import type { Availability } from './chat/availability'
import { toRemember } from './chat/remember'
import { useChatRuntime } from './chat/useChatRuntime'
import { Avatar } from './components/Avatar'
import { MemoryButton, MemoryPanel } from './components/Memory'
import { ModelPicker } from './components/ModelPicker'
import { ModelStatus } from './components/ModelStatus'
import { Retention } from './components/Retention'
import { SavedList } from './components/SavedList'
import { SearchNotice, SearchSwitch } from './components/Search'
import { ThemeButton } from './components/ThemeButton'
import { Thread } from './components/Thread'
import { ToolMenu, ToolNotice } from './components/Tools'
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
  // The list stays open during a delete from it, so its outcome is always seen.
  const [deleting, setDeleting] = useState<string | null>(null)
  const openMemory = (draft = '') => {
    if (deleting) return
    setListOpen(false)
    setMemory((was) => ({ draft, opened: (was?.opened ?? 0) + 1 }))
  }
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
  const closeList = () => {
    if (deleting) return
    setListOpen(false)
    listButton.current?.focus()
  }
  const closeMemory = () => {
    setMemory(null)
    memoryButton.current?.focus()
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
              setListOpen((open) => !open)
            }}
          >
            Saved<span className="wide-only"> conversations</span>
          </button>
          <button type="button" className="button" disabled={state.busy !== null} onClick={store.newChat}>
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
        <div className={listOpen || memory ? 'body body-with-list' : 'body'}>
          {memory && (
            <MemoryPanel key={memory.opened} store={store} state={state} draft={memory.draft} onClose={closeMemory} />
          )}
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
                  <SearchSwitch store={store} state={state} />
                </>
              }
              tools={{
                serverName: (id) => state.offer.toolServers?.find((server) => server.id === id)?.name ?? id,
                onDecide: (replyId, callId, decision) => void store.decide(replyId, callId, decision),
              }}
              below={
                <>
                  <SearchNotice state={state} />
                  <ToolNotice state={state} />
                  {apiUrl && (
                    <MemoryButton
                      ref={memoryButton}
                      state={state}
                      expanded={memory !== null}
                      onClick={() => (memory ? closeMemory() : openMemory())}
                    />
                  )}
                  <ModelStatus offer={state.offer} />
                  <Retention store={store} state={state} />
                  <BudgetLeft budget={state.offer.budget} />
                  <ConversationUsage state={state} />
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
