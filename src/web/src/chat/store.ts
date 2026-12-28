// The current conversation: its messages, the reply in flight, and whether it
// is saved. Held in memory. A conversation is written only while Zero Data
// Retention is Off, which only the user can choose (docs/adr/0001).
import type { Code, ConversationsApi, Result, SavedMessage } from '../conversations/api'
import type { Availability } from './availability'
import { choiceFor, MODELS, movedNotice, moveToOffered, offered, type Choice, type Model } from './catalog'
import { NOTICES, streamReply } from './client'
import { recentTurns, type ChatMessage, type Turn } from './history'
import type { Spend, Tokens } from './usage'

/** What the picker may show, from the daily model check (#154). */
export interface Offer {
  models: Model[]
  checkedAt: string | null
  /** Set when the check moved the choice, until the user chooses. */
  moved: string | null
}

export interface Snapshot {
  offer: Offer
  id: string
  /** The model for the next reply. Kept across conversations; never saved. */
  choice: Choice
  messages: ChatMessage[]
  /** Every request to a model in this conversation, kept or not. Never saved. */
  spent: Spend[]
  /** Opened from a saved copy, which does not record what it used. */
  reopened: boolean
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

const KEPT = 'Your previous reply is kept.'

/**
 * What a save would send. A reply still arriving, or with no text, is left out.
 * While one is being regenerated, the reply it would replace stands in for it.
 */
export const toSave = (messages: ChatMessage[]): SavedMessage[] =>
  messages
    .map((message) => (message.pending && message.replaces) || message)
    .filter((message) => !message.pending && message.text.trim() !== '')
    .map(({ role, text }) => ({ role, content: text }))

/** True while leaving the conversation would lose something the user chose to save. */
export const hasUnsaved = ({ retention, running, saved, messages }: Snapshot) => {
  if (retention === 'on') return false
  if (retention === 'removing') return true
  const current = toSave(messages)
  return running || (current.length > 0 && JSON.stringify(current) !== saved)
}

const sameMessages = (a: SavedMessage[], b: SavedMessage[]) =>
  a.length === b.length && a.every((message, i) => message.role === b[i].role && message.content === b[i].content)

const fresh = (choice: Choice = choiceFor()): Omit<Snapshot, 'offer'> => ({
  id: crypto.randomUUID(),
  choice,
  messages: [],
  spent: [],
  reopened: false,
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
  let state: Snapshot = { ...fresh(), offer: { models: MODELS, checkedAt: null, moved: null } }
  /** The saved version to build on, or 0 for none. */
  let version = 0
  /** A copy may exist on the server, confirmed or not. */
  let mayExist = false
  /** Saves since the last confirmed one. Any of them may have been written. */
  let unconfirmed: SavedMessage[][] = []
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
    unconfirmed = []
    set({ id: crypto.randomUUID(), retention: 'on', saved: null, problem: null, notice })
  }

  const replace = (next: Omit<Snapshot, 'offer'>) => {
    epoch++
    request?.abort()
    request = null
    set(next)
  }

  const reset = () => {
    version = 0
    mayExist = false
    unconfirmed = []
    replace(fresh(state.choice))
  }

  /**
   * After a conflict: build on the saved copy if it holds nothing that is not
   * here, or if it is a save from here whose reply was lost. The latter may
   * hold a reply that has since been regenerated.
   */
  const reconcile = async (messages: SavedMessage[]): Promise<Result<{ version: number }>> => {
    const found = await api.read(state.id)
    if (!found.ok) return found
    const theirs = found.value.messages
    if (sameMessages(theirs, messages)) return { ok: true, value: { version: found.value.version } }
    const ours =
      sameMessages(theirs, messages.slice(0, theirs.length)) || unconfirmed.some((sent) => sameMessages(theirs, sent))
    if (!ours) return { ok: false, code: 'version_conflict' }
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
      unconfirmed = []
      return set({ saved: signature })
    }
    unconfirmed.push(messages)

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

  /**
   * Asks the model for the reply with this ID, then saves. A regenerated reply
   * replaces the previous one only if it completes; otherwise that one stays.
   */
  const receive = async (replyId: string, turns: Turn[]) => {
    const of = epoch
    const controller = new AbortController()
    request = controller
    const { choice } = state
    let tokens: Tokens | null = null
    const notice = apiUrl
      ? await streamReply({
          apiUrl,
          token: getAccessToken(),
          turns,
          choice,
          signal: controller.signal,
          onText: (piece) => update(replyId, (reply) => ({ ...reply, text: reply.text + piece })),
          onUsage: (counts) => {
            tokens = counts
          },
        })
      : 'not_configured'
    if (of !== epoch) return
    // Counted even if the reply is discarded below: it was billed.
    const usage: Spend = { model: choice.model, tokens }
    set({ spent: [...state.spent, usage] })
    update(replyId, ({ replaces, ...reply }) => {
      const words = notice ? NOTICES[notice] : undefined
      const complete = notice === null || notice === 'max_tokens'
      if (!complete && replaces && replaces.text.trim() !== '') return { ...replaces, notice: `${words} ${KEPT}` }
      return { ...reply, pending: false, notice: words, usage }
    })
    // A newer request may have started while this one was ending.
    if (request !== controller) return
    set({ running: false })
    save()
  }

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
      const number = ++nextMessage
      const replyId = `message-${number}-reply`
      const turns = recentTurns(state.messages, text)
      set({
        running: true,
        messages: [
          ...state.messages,
          { id: `message-${number}-user`, role: 'user', text },
          { id: replyId, role: 'assistant', text: '', pending: true },
        ],
      })
      await receive(replyId, turns)
    },

    /**
     * Asks again for the latest reply, without repeating the user's message. It
     * is a new chat request, so it counts toward the cap.
     */
    async regenerate() {
      const [asked, reply] = state.messages.slice(-2)
      if (state.running || state.busy === 'opening') return
      if (asked?.role !== 'user' || reply?.role !== 'assistant') return
      const turns = recentTurns(state.messages.slice(0, -2), asked.text)
      set({ running: true })
      // The same ID, so the reply is replaced where it is.
      update(reply.id, () => ({ id: reply.id, role: 'assistant', text: '', pending: true, replaces: reply }))
      await receive(reply.id, turns)
    },

    stop: () => request?.abort(),

    /** The model picker. A reply already on its way keeps the model it was asked with. */
    choose(choice: Choice) {
      set({ choice, offer: { ...state.offer, moved: null } })
    },

    /** Applies the daily check, and moves the choice if it is no longer offered. */
    setAvailability({ checkedAt, hidden, added, released }: Availability) {
      const models = offered(hidden, added, released)
      const choice = moveToOffered(state.choice, models)
      const moved = choice === state.choice ? state.offer.moved : movedNotice(state.choice, choice)
      set({ choice, offer: { models, checkedAt, moved } })
    },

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
      unconfirmed = []
      const messages: ChatMessage[] = result.value.messages.map(({ role, content }) => ({
        id: `message-${++nextMessage}-saved`,
        role,
        text: content,
      }))
      // Loading the open conversation again keeps what this tab has counted.
      const spent = id === state.id ? state.spent : []
      const saved = JSON.stringify(toSave(messages))
      replace({ ...fresh(state.choice), id, messages, spent, reopened: true, retention: 'off', saved })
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
