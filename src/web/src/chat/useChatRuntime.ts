import { useExternalStoreRuntime, type ThreadMessageLike } from '@assistant-ui/react'
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { createConversationsApi } from '../conversations/api'
import { fetchAvailability, type Availability } from './availability'
import { unlinkAfterTools, versionOf, type ChatMessage } from './history'
import { tailOf } from './saved-parts'
import { createChatStore, hasUnsaved, type Comparison } from './store'

/** Stands in the thread for the two replies being compared (#199). */
type Shown = ChatMessage & { comparison?: Comparison; comparing?: boolean }

const convertMessage = (message: Shown): ThreadMessageLike => ({
  id: message.id,
  role: message.role,
  content: [{ type: 'text', text: message.text }],
  ...(message.earlier && {
    metadata: {
      custom: {
        version: {
          number: 1 + message.earlier.filter(([other]) => versionOf(other) < versionOf(message)).length,
          total: 1 + message.earlier.length,
        },
      },
    },
  }),
  // The message being compared is not yet in the conversation, so it cannot be edited.
  ...(message.role === 'user' && message.comparing && { metadata: { custom: { comparing: true } } }),
  ...(message.role === 'assistant' && {
    status: message.pending ? { type: 'running' } : { type: 'complete', reason: 'stop' },
    metadata: {
      custom: {
        comparison: message.comparison,
        notice: message.notice,
        free: message.free,
        usage: message.approval ? undefined : message.usage,
        // Nothing new to read yet: before the first words, and after a tool call.
        waiting: message.pending && tailOf(message).trim() === '',
        steps: message.steps,
        tail: tailOf(message),
        approval: message.approval,
        memories: message.memories,
        memoryMissed: message.memoryMissed,
        instructionsMissed: message.instructionsMissed,
        projectMissed: message.projectMissed,
        unlinked: message.unlinked,
      },
    },
  }),
})

/** One conversation at a time, kept after a reload only if the user saves it. */
export function useChatRuntime(
  apiUrl: string | null | undefined,
  getAccessToken: () => string | undefined,
  getIdToken: () => string | undefined,
  initial?: Availability,
  /** Told of each message the user sends, where a memory can be saved. */
  onSend?: (text: string) => void,
) {
  const [{ api, store }] = useState(() => {
    const api = createConversationsApi(apiUrl, getAccessToken, getIdToken)
    return { api, store: createChatStore({ apiUrl, getAccessToken, getIdToken, api, initial }) }
  })
  const state = useSyncExternalStore(store.subscribe, store.getState)

  // Asked once. Until it answers there is no model, so nothing can be sent.
  useEffect(() => {
    const token = getAccessToken()
    if (!apiUrl || !token) return
    let current = true
    void fetchAvailability(apiUrl, token).then((found) => {
      if (current) store.setAvailability(found)
    })
    return () => {
      current = false
    }
  }, [apiUrl, getAccessToken, store])

  // Read once at the start, so that the chat can say how many are in use.
  useEffect(() => {
    if (!apiUrl || !getAccessToken()) return
    void store.loadMemories()
    void store.loadProjects()
    void store.loadInstructions()
  }, [apiUrl, getAccessToken, store])

  // Signing out removes the chat, so end any request with it.
  useEffect(() => () => store.stop(), [store])

  // Ask before a reload or close that would lose something meant to be saved.
  const unsaved = state.busy === 'saving' || state.busy === 'deleting' || hasUnsaved(state)
  useEffect(() => {
    if (!unsaved) return
    const warn = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [unsaved])

  const { comparison } = state
  const messages = useMemo(() => {
    const held: Shown[] = unlinkAfterTools(state.messages)
    if (!comparison) return held
    const replies: Shown = {
      id: 'comparison',
      role: 'assistant',
      text: '',
      pending: comparison.sides.some(({ reply }) => reply.pending),
      comparison,
    }
    return [...held, { ...comparison.message, comparing: true }, replies]
  }, [state.messages, comparison])
  const runtime = useExternalStoreRuntime({
    messages,
    convertMessage,
    isRunning: state.running,
    isDisabled: state.busy === 'opening' || !state.choice.model,
    // Typing is still possible; sending waits for a pick (#199).
    isSendDisabled: comparison !== null,
    onNew: (message) => {
      const text = message.content.map((part) => (part.type === 'text' ? part.text : '')).join('')
      if (apiUrl && state.memories.error !== 'saving_unavailable') onSend?.(text)
      return store.send(text)
    },
    onReload: () => store.regenerate(),
    onCancel: async () => store.stop(),
  })

  const edit = (messageId: string, text: string) => {
    // A new message like any other, so the same offer to remember it.
    if (apiUrl && state.memories.error !== 'saving_unavailable') onSend?.(text)
    void store.edit(messageId, text)
  }

  /** Drops both replies and puts the message back in the box, if the box is empty. */
  const discard = () => {
    const text = store.discardComparison()
    if (text === null) return
    const { composer } = runtime.thread
    if (!composer.getState().text) composer.setText(text)
    document.getElementById('composer-input')?.focus()
  }

  return { runtime, store, state, api, edit, discard }
}
