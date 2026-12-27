// The current conversation: its messages, the reply in flight, and whether it
// is saved. Held in memory. A conversation is written only while Zero Data
// Retention is Off, which only the user can choose (docs/adr/0001).
import type { Code, ConversationsApi, Result, SavedMessage } from '../conversations/api'
import { NOTICES, streamReply } from './client'
import { recentTurns, type ChatMessage } from './history'

export interface Snapshot {
  id: string
  messages: ChatMessage[]
  running: boolean
  /** 'removing': a delete was asked for and the API has not confirmed it. */
  retention: 'on' | 'off' | 'removing'
  busy: 'saving' | 'deleting' | 'opening' | null
  /** The messages the API last confirmed as saved, as JSON. */
  saved: string | null
  problem: { during: 'save' | 'delete'; code: Code } | null
  /** Why Zero Data Retention is On again. */
  notice: 'deleted' | 'deleted_elsewhere' | 'unavailable' | null
}

/** A request refused with one of these wrote nothing. After any other failure it may have. */
const NOTHING_WRITTEN: readonly Code[] = [
  'unauthorized',
  'saving_unavailable',
  'invalid_request',
  'throttled',
  'limit_reached',
  'unavailable',
  'version_conflict',
  'delete_incomplete',
]

const CONFIRM_DELETE =
  'Turn Zero Data Retention on and delete the saved copy of this conversation? This cannot be undone.'

/** What a save would send. A reply still arriving, or with no text, is left out. */
export const toSave = (messages: ChatMessage[]): SavedMessage[] =>
  messages
    .filter((message) => !message.pending && message.text.trim() !== '')
    .map(({ role, text }) => ({ role, content: text }))

/** True while leaving the conversation would lose something the user chose to save. */
export const hasUnsaved = ({ retention, running, saved, messages }: Snapshot) => {
  if (retention === 'on') return false
  if (retention === 'removing') return true
  const current = toSave(messages)
  return running || (current.length > 0 && JSON.stringify(current) !== saved)
}

const fresh = (): Snapshot => ({
  id: crypto.randomUUID(),
  messages: [],
  running: false,
  retention: 'on',
  busy: null,
  saved: null,
  problem: null,
  notice: null,
})

export type ChatStore = ReturnType<typeof createChatStore>

export function createChatStore(options: {
  apiUrl: string | null | undefined
  getAccessToken: () => string | undefined
  api: ConversationsApi
}) {
  const { apiUrl, getAccessToken, api } = options
  let state = fresh()
  /** The saved version to build on, or 0 for none. */
  let version = 0
  /** A copy may exist on the server, confirmed or not. */
  let mayExist = false
  /** Changes when another conversation replaces this one. */
  let epoch = 0
  let request: AbortController | null = null
  let queue: Promise<unknown> = Promise.resolve()
  let saving = 0
  let nextMessage = 0
  const listeners = new Set<() => void>()

  const set = (change: Partial<Snapshot>) => {
    state = { ...state, ...change }
    listeners.forEach((listener) => listener())
  }
  const update = (id: string, change: (message: ChatMessage) => ChatMessage) =>
    set({ messages: state.messages.map((message) => (message.id === id ? change(message) : message)) })

  /** The server has no copy. Any later save starts a new one under a new ID. */
  const forgetCopy = (notice: Snapshot['notice']) => {
    version = 0
    mayExist = false
    set({ id: crypto.randomUUID(), retention: 'on', saved: null, problem: null, notice })
  }

  const replace = (next: Snapshot) => {
    epoch++
    request?.abort()
    request = null
    set(next)
  }

  const reset = () => {
    version = 0
    mayExist = false
    replace(fresh())
  }

  /**
   * After a conflict: if the saved copy holds nothing that is not here, such as
   * when the reply to an earlier save was lost, build on it.
   */
  const reconcile = async (messages: SavedMessage[]): Promise<Result<{ version: number }>> => {
    const found = await api.read(state.id)
    if (!found.ok) return found
    const theirs = found.value.messages
    const contained =
      theirs.length <= messages.length &&
      theirs.every((message, i) => message.role === messages[i].role && message.content === messages[i].content)
    if (!contained) return { ok: false, code: 'version_conflict' }
    if (theirs.length === messages.length) return { ok: true, value: { version: found.value.version } }
    return api.save(state.id, found.value.version, messages)
  }

  const runSave = async (of: number) => {
    if (of !== epoch || state.retention !== 'off') return
    const messages = toSave(state.messages)
    const signature = JSON.stringify(messages)
    if (messages.length === 0 || signature === state.saved) return

    let existed = mayExist
    mayExist = true
    set({ problem: null })
    let result = await api.save(state.id, version, messages)
    if (!result.ok && result.code === 'version_conflict') {
      existed = true
      result = await reconcile(messages)
    }
    if (of !== epoch) return
    if (result.ok) {
      version = result.value.version
      return set({ saved: signature })
    }

    if (NOTHING_WRITTEN.includes(result.code)) mayExist = existed
    // Deleted on another device: it must not come back by itself.
    if (result.code === 'not_found') return forgetCopy('deleted_elsewhere')
    if (result.code === 'saving_unavailable' && !mayExist) return forgetCopy('unavailable')
    set({ problem: { during: 'save', code: result.code } })
  }

  /** Saves run one at a time, each building on the version the last one got. */
  const save = () => {
    if (state.retention !== 'off') return
    const of = epoch
    saving++
    set({ busy: 'saving' })
    queue = queue
      .then(() => runSave(of))
      .finally(() => {
        saving--
        if (saving === 0 && state.busy === 'saving') set({ busy: null })
      })
  }

  /** Deletes the saved copy. Resolves true only once the API confirms it. */
  const deleteCopy = async () => {
    set({ retention: 'removing', busy: 'deleting', problem: null, notice: null })
    const result = await api.remove(state.id)
    set({ busy: null })
    if (result.ok) forgetCopy('deleted')
    else set({ problem: { during: 'delete', code: result.code } })
    return result.ok
  }

  const mayLeave = () =>
    !hasUnsaved(state) ||
    window.confirm(
      state.retention === 'removing'
        ? 'The delete was not confirmed, so a saved copy may still be stored. Leave this conversation anyway?'
        : 'This conversation has messages that are not saved yet. Leave and lose them?',
    )

  const busy = () => state.busy !== null

  return {
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },

    async send(text: string) {
      const of = epoch
      const number = ++nextMessage
      const replyId = `message-${number}-reply`
      const turns = recentTurns(state.messages, text)
      const controller = new AbortController()
      request = controller
      set({
        running: true,
        messages: [
          ...state.messages,
          { id: `message-${number}-user`, role: 'user', text },
          { id: replyId, role: 'assistant', text: '', pending: true },
        ],
      })

      const notice = apiUrl
        ? await streamReply({
            apiUrl,
            token: getAccessToken(),
            turns,
            signal: controller.signal,
            onText: (piece) => update(replyId, (reply) => ({ ...reply, text: reply.text + piece })),
          })
        : 'not_configured'
      if (of !== epoch) return
      update(replyId, (reply) => ({ ...reply, pending: false, notice: notice ? NOTICES[notice] : undefined }))
      // A newer request may have started while this one was ending.
      if (request !== controller) return
      set({ running: false })
      save()
    },

    stop: () => request?.abort(),

    /** The Zero Data Retention toggle. */
    toggleRetention() {
      if (busy()) return
      if (state.retention === 'on') {
        set({ retention: 'off', notice: null })
        save()
      } else if (!mayExist) {
        // Nothing was ever written, so there is nothing to delete.
        set({ retention: 'on', problem: null })
      } else if (window.confirm(CONFIRM_DELETE)) {
        void deleteCopy()
      }
    },

    retry() {
      if (busy()) return
      if (state.problem?.during === 'delete') void deleteCopy()
      else save()
    },

    newChat() {
      if (!busy() && mayLeave()) reset()
    },

    /** Replaces this conversation with a saved one. Returns the failure, if any. */
    async open(id: string): Promise<Code | null> {
      if (busy() || !mayLeave()) return null
      set({ busy: 'opening' })
      const result = await api.read(id)
      if (!result.ok) {
        set({ busy: null })
        return result.code
      }
      version = result.value.version
      mayExist = true
      const messages: ChatMessage[] = result.value.messages.map(({ role, content }) => ({
        id: `message-${++nextMessage}-saved`,
        role,
        text: content,
      }))
      replace({ ...fresh(), id, messages, retention: 'off', saved: JSON.stringify(toSave(messages)) })
      return null
    },

    /**
     * Deletes a conversation from the list. The caller has confirmed. Returns
     * the failure, if any; the open conversation is cleared once it is gone.
     */
    async remove(id: string): Promise<Code | null> {
      if (id !== state.id) {
        const result = await api.remove(id)
        return result.ok ? null : result.code
      }
      if (busy()) return 'unavailable'
      request?.abort()
      if (await deleteCopy()) {
        reset()
        return null
      }
      return state.problem?.code ?? 'failed'
    },
  }
}
