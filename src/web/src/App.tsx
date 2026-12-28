import { AssistantRuntimeProvider } from '@assistant-ui/react'
import { useRef, useState } from 'react'
import { ApiStatus } from './api/ApiStatus'
import type { Account } from './auth/AuthGate'
import { useChatRuntime } from './chat/useChatRuntime'
import { ModelPicker } from './components/ModelPicker'
import { ModelStatus } from './components/ModelStatus'
import { Retention } from './components/Retention'
import { SavedList } from './components/SavedList'
import { Thread } from './components/Thread'
import { ConversationUsage } from './components/Usage'
import { Version } from './Version'

export function App({ account, apiUrl }: { account: Account; apiUrl?: string | null }) {
  const { runtime, store, state, api } = useChatRuntime(apiUrl, account.getAccessToken, account.getIdToken)
  const [listOpen, setListOpen] = useState(false)
  const listButton = useRef<HTMLButtonElement>(null)
  // The list stays open during a delete from it, so its outcome is always seen.
  const [deleting, setDeleting] = useState<string | null>(null)
  const closeList = () => {
    if (deleting) return
    setListOpen(false)
    listButton.current?.focus()
  }

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <a className="skip-link" href="#composer-input">
        Skip to message input
      </a>
      <div className="app">
        <header className="header">
          <div>
            <h1 className="brand">OpenChat</h1>
            <Version />
          </div>
          <button
            type="button"
            className="button"
            ref={listButton}
            aria-expanded={listOpen}
            aria-label="Saved conversations"
            disabled={deleting !== null}
            onClick={() => setListOpen((open) => !open)}
          >
            Saved<span className="wide-only"> conversations</span>
          </button>
          <button type="button" className="button" disabled={state.busy !== null} onClick={store.newChat}>
            New chat
          </button>
          <div className="account">
            <span className="account-label">{account.label}</span>
            <button type="button" className="button" onClick={account.onSignOut}>
              Sign out
            </button>
          </div>
        </header>
        <div className={listOpen ? 'body body-with-list' : 'body'}>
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
              controls={<ModelPicker store={store} state={state} />}
              below={
                <>
                  <ModelStatus offer={state.offer} />
                  <Retention store={store} state={state} />
                  <ConversationUsage state={state} />
                  {apiUrl && <ApiStatus apiUrl={apiUrl} getAccessToken={account.getAccessToken} />}
                </>
              }
            />
          </main>
        </div>
      </div>
    </AssistantRuntimeProvider>
  )
}
