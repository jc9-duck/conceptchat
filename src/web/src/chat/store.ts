// The current conversation: its messages, the reply in flight, and whether it
// is saved. Held in memory. A conversation is written only while Zero Data
// Retention is Off, which only the user can choose (docs/adr/0001).
import {
  textOf,
  type Code,
  type ConversationsApi,
  type InstructionFields,
  type Instructions,
  type Memory,
  type MemoryList,
  type Project,
  type ProjectList,
  type Result,
  type SavedMessage,
} from '../conversations/api'
import { fetchAvailability, type Availability } from './availability'
import { choiceFor, offered, type Choice, type Model } from './catalog'
import { NOTICES, streamReply } from './client'
import { recentTurns, versionOf, type Approval, type ChatMessage } from './history'
import { fromParts, settle, toParts } from './saved-parts'
import { asked, SEARCH_ID, toolRun, type Decision, type ToolCall, type ToolRun, type ToolServer } from './tools'
import { requestTitle, type Exchange } from './title'
import type { Spend, Tokens } from './usage'

/** What the picker may show, from the daily model check (#154). */
export interface Offer {
  models: Model[]
  checkedAt: string | null
  /** The model that starts selected. */
  default?: string
  toolServers?: ToolServer[]
  /** What the server records of a chat (#254), for the wording by the switch. */
  usageRecords?: Availability['usageRecords']
  webSearch?: boolean
  /** Saved conversations are named by a model (#56). */
  titles?: boolean
  /** The user's spending budget (#228), if their account has one. */
  budget?: Availability['budget']
  /** 'unset': there is no API to ask. */
  list: 'loading' | 'ready' | 'failed' | 'unset'
}

/** The user's memories (#165), as last read. Not per conversation. */
export interface Memories {
  /** Null until they have been read once. */
  list: Memory[] | null
  limits: MemoryList['limits'] | null
  error: Code | null
}

/** The user's projects (#284), as last read. */
export interface Projects {
  /** Null until they have been read once. */
  list: Project[] | null
  limits: ProjectList['limits'] | null
  error: Code | null
}

/** The project this chat is in, if it still exists. */
export const projectOf = ({ project, projects }: Pick<Snapshot, 'project' | 'projects'>) =>
  (project && projects.list?.find((entry) => entry.id === project)) || null

/**
 * The records a model is given, as the server picks them: the oldest verified
 * ones up to the limit, less any it cannot read or that are now too long.
 */
export const memoriesInUse = ({ list, limits }: Memories) =>
  (list ?? [])
    .filter((memory) => memory.verified)
    .slice(0, limits?.maxMemories)
    .filter((memory) => memory.text !== null && memory.text.length <= (limits?.maxChars ?? Infinity))

/** The user's custom instructions (#285), as last read. Not per conversation. */
export interface CustomInstructions {
  /** Undefined until they have been read once; null if none are saved. */
  value: Instructions | null | undefined
  maxChars: number | null
  error: Code | null
}

/** True if the next reply should be asked to follow them. */
export const instructionsOn = ({ value, maxChars }: CustomInstructions) =>
  Boolean(
    value?.verified && value.enabled && value.text !== null && value.text.length + value.about.length <= (maxChars ?? Infinity),
  )

/**
 * One message asked of two models (#199). Held only in this tab: nothing in it
 * is saved, and it joins the conversation only when the user picks a reply.
 */
export interface Comparison {
  message: ChatMessage
  turns: Approval['turns']
  /** As for a normal chat, when it was sent. */
  memory: boolean
  project?: string
  sides: [Side, Side]
}

export interface Side {
  choice: Choice
  reply: ChatMessage
}

export interface Snapshot {
  offer: Offer
  memories: Memories
  instructions: CustomInstructions
  /** The switch for this conversation. On for each new one; never saved. */
  memoryOn: boolean
  id: string
  /**
   * Groups this conversation's usage records (#254). Unlike `id`, it stays when
   * a saved copy is deleted. A saved conversation's is its ID.
   */
  session: string
  /** The model for the next reply. Kept across conversations; never saved. */
  choice: Choice
  /** While compare is on (#199): the second model. Off for each new conversation. */
  compare: Choice | null
  /** Two replies waiting for the user to pick one. */
  comparison: Comparison | null
  /** MCP servers on for this conversation, and web search. All off for each new one. */
  tools: string[]
  /** The ID of the project this chat is in (#284). It may since be deleted. */
  project: string | null
  projects: Projects
  messages: ChatMessage[]
  /**
   * Every request to a model in this conversation that this tab knows of. Only
   * what a saved reply records is saved, and none of it is used for limits.
   */
  spent: Spend[]
  /** Opened from a saved copy, which records only the replies it holds. */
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
  /** Changes when a saved title is set (#56), so that a list reads them again. */
  renamed: number
}

/** True if the chosen model can be given web search (#243). */
export const canSearch = ({ offer, choice }: Pick<Snapshot, 'offer' | 'choice'>) =>
  Boolean(offer.webSearch && offer.models.find((model) => model.id === choice.model)?.tools)

/** True if the next message is sent with web search on. Never while comparing (#199). */
export const searchOn = (state: Pick<Snapshot, 'offer' | 'choice' | 'tools' | 'compare'>) =>
  !state.compare && canSearch(state) && state.tools.includes(SEARCH_ID)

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
/** A saved copy records that a reply failed, not why. */
export const DID_NOT_FINISH = 'This reply did not finish.'

/** The most versions of one message (format.ts, MAX_ATTEMPT). */
const MAX_VERSION = 1_000

function toSaved(held: ChatMessage): SavedMessage {
  const { id, role, status, usage, lineage, memories, earlier } = held
  const message: SavedMessage = { id, role, parts: toParts(held), ...lineage }
  if (earlier) message.earlier = earlier.map(toSave)
  if (!status || !usage) return message
  const { model, effort, tokens } = usage
  message.reply = {
    status,
    model,
    ...(effort !== undefined && { effort }),
    ...(tokens && { usage: { inputTokens: tokens.input, outputTokens: tokens.output } }),
    ...(memories && { memories }),
  }
  return message
}

/** A saved message as this tab holds it. A schema 1 message has no ID yet. */
function fromSaved(saved: SavedMessage): ChatMessage {
  const { id = crypto.randomUUID(), role, parentMessageId, attempt, reply, earlier } = saved
  const lineage = { ...(parentMessageId && { parentMessageId }), ...(attempt && { attempt }) }
  const message: ChatMessage = { id, role, ...fromParts(saved), lineage }
  if (earlier) message.earlier = earlier.map((version) => version.map(fromSaved))
  if (!reply) return message
  const { status, model, effort, usage, memories } = reply
  const tokens = usage ? { input: usage.inputTokens, output: usage.outputTokens } : null
  const notice = status === 'stopped' ? NOTICES.stopped : status === 'failed' ? DID_NOT_FINISH : undefined
  // Whether a tool was on is not saved, so it is taken to have been.
  const remembered = memories ? { memories, unlinked: true } : {}
  return { ...message, ...remembered, status, notice, usage: { replyId: id, model, effort, tokens } }
}

/** A reply nobody will continue: its calls were not run. */
const abandon = ({ approval, ...message }: ChatMessage): ChatMessage => {
  if (!approval) return message
  if (message.replaces) return message.replaces
  const steps = settle(message.steps!, 'denied', 'Not run: a new message was sent instead.')
  return { ...message, steps, status: 'stopped', notice: 'The tool call was not run.' }
}

/**
 * What a save would send. A reply still arriving, waiting for approval, or with
 * neither text nor a tool call, is left out.
 * While one is being regenerated, the reply it would replace stands in for it.
 */
export const toSave = (messages: ChatMessage[]): SavedMessage[] =>
  messages
    .map((message) => ((message.pending || message.approval) && message.replaces) || message)
    .filter((message) => !message.pending && !message.approval && (message.text.trim() !== '' || message.steps))
    .map(toSaved)

/** True while leaving the conversation would lose something the user chose to save. */
export const hasUnsaved = ({ retention, running, saved, messages, comparison }: Snapshot) => {
  if (retention === 'on') return false
  if (retention === 'removing' || comparison) return true
  const current = toSave(messages)
  return running || (current.length > 0 && JSON.stringify(current) !== saved)
}

/** Every message, those of earlier versions included. */
const everyMessage = <T extends { earlier?: T[][] }>(messages: T[]): T[] =>
  messages.flatMap((message) => [message, ...(message.earlier ?? []).flatMap((version) => everyMessage(version))])

/** What a message says, the tools it used, and its other versions. */
const said = (message: SavedMessage): string =>
  JSON.stringify([
    textOf(message),
    message.parts.filter((part) => part.type === 'tool'),
    message.earlier?.map((version) => version.map((other) => [other.role, said(other)])),
  ])

/** The same turns, whatever is recorded about them. */
const sameTurns = (a: SavedMessage[], b: SavedMessage[]) =>
  a.length === b.length && a.every((message, i) => message.role === b[i].role && said(message) === said(b[i]))

/** The same turns and records. IDs are left out, and so is the order of fields. */
const sameMessages = (a: SavedMessage[], b: SavedMessage[]) => {
  const recorded = ({ reply, attempt, earlier }: SavedMessage): string =>
    JSON.stringify([
      earlier?.map((version) => version.map(recorded)),
      reply?.status,
      reply?.model,
      reply?.effort,
      reply?.usage?.inputTokens,
      reply?.usage?.outputTokens,
      attempt?.number,
      reply?.memories,
    ])
  return sameTurns(a, b) && a.every((message, i) => recorded(message) === recorded(b[i]))
}

/** True for a reply that answered: not one that failed, was stopped or said nothing. */
const answered = ({ role, status, text }: ChatMessage) =>
  role === 'assistant' && status !== 'failed' && status !== 'stopped' && text.trim() !== ''

/** The first question with a complete answer, if there is one, as saved. */
const firstExchange = (messages: SavedMessage[]): Exchange | null => {
  const at = messages.findIndex(
    (message) => message.role === 'assistant' && message.reply?.status === 'complete' && textOf(message).trim() !== '',
  )
  const user = messages[at - 1]
  return user?.role === 'user' ? { user: textOf(user), reply: textOf(messages[at]) } : null
}

/** What does not belong to one conversation. */
type Shared = 'offer' | 'memories' | 'projects' | 'instructions' | 'renamed'

const fresh = (choice: Choice, id: string = crypto.randomUUID(), project: string | null = null): Omit<Snapshot, Shared> => ({
  project,
  memoryOn: true,
  id,
  session: id,
  choice,
  compare: null,
  comparison: null,
  tools: [],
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
  getIdToken: () => string | undefined
  api: ConversationsApi
  /** A list already in hand, for tests. */
  initial?: Availability
}) {
  const { apiUrl, getAccessToken, getIdToken, api, initial } = options
  const listed = (found: Availability): Offer => ({
    models: offered(found.added, found.released),
    checkedAt: found.checkedAt,
    list: 'ready',
    default: found.default,
    toolServers: found.toolServers,
    usageRecords: found.usageRecords,
    webSearch: found.webSearch,
    titles: found.titles,
    budget: found.budget,
  })
  const first: Offer = initial ? listed(initial) : { models: [], checkedAt: null, list: apiUrl ? 'loading' : 'unset' }
  const noMemories: Memories = { list: null, limits: null, error: null }
  const noProjects: Projects = { list: null, limits: null, error: null }
  const noInstructions: CustomInstructions = { value: undefined, maxChars: null, error: null }
  let state: Snapshot = {
    ...fresh(choiceFor('', first.models, first.default)),
    offer: first,
    memories: noMemories,
    projects: noProjects,
    instructions: noInstructions,
    renamed: 0,
  }
  /** Whether this conversation has had a title asked for, or is past it (#56). */
  let named = false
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
  const listeners = new Set<() => void>()

  const set = (change: Partial<Snapshot>) => {
    state = { ...state, ...change }
    listeners.forEach((listener) => listener())
  }
  /** A message of the conversation, or one of the two replies being compared. */
  const find = (id: string) =>
    state.comparison?.sides.find((side) => side.reply.id === id)?.reply ??
    state.messages.find((message) => message.id === id)
  const update = (id: string, change: (message: ChatMessage) => ChatMessage) => {
    const { comparison, messages } = state
    if (!comparison?.sides.some((side) => side.reply.id === id)) {
      return set({ messages: messages.map((message) => (message.id === id ? change(message) : message)) })
    }
    const sides = comparison.sides.map((side) => (side.reply.id === id ? { ...side, reply: change(side.reply) } : side))
    set({ comparison: { ...comparison, sides: sides as Comparison['sides'] } })
  }

  /** The server has no copy. Any later save starts a new one under a new ID. */
  const forgetCopy = (notice: Snapshot['notice']) => {
    version = 0
    mayExist = false
    unconfirmed = []
    named = false
    set({ id: crypto.randomUUID(), retention: 'on', saved: null, problem: null, notice })
  }

  const replace = (next: Omit<Snapshot, Shared>) => {
    epoch++
    request?.abort()
    request = null
    set(next)
  }

  const reset = (project: string | null = null) => {
    named = false
    version = 0
    mayExist = false
    unconfirmed = []
    replace(fresh(state.choice, undefined, project))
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
      sameTurns(theirs, messages.slice(0, theirs.length)) || unconfirmed.some((sent) => sameTurns(theirs, sent))
    if (!ours) return { ok: false, code: 'version_conflict' }
    return api.save(state.id, found.value.version, messages)
  }

  /**
   * Names a conversation from its first exchange (#56), after it is saved, and
   * beside anything else: nothing waits for it, and a failure is not shown.
   */
  const nameChat = async (id: string, exchange: Exchange) => {
    const token = getAccessToken()
    if (!apiUrl || !token) return
    const { session } = state
    const found = await requestTitle(apiUrl, token, exchange, session)
    void readBudget()
    if (!found) return
    if (found.spend && state.session === session) set({ spent: [...state.spent, found.spend] })
    // The server refuses a copy deleted since, and keeps a title the user set.
    const result = await api.nameGenerated(id, found.title)
    if (result.ok) set({ renamed: state.renamed + 1 })
  }

  const runSave = async (of: number) => {
    if (of !== epoch || state.retention !== 'off') return
    const messages = toSave(state.messages)
    const signature = JSON.stringify(messages)
    if (messages.length === 0 || signature === state.saved) return

    let existed = mayExist
    mayExist = true
    set({ problem: null })
    let result = await api.save(state.id, version, messages, state.project ?? undefined)
    if (!result.ok && result.code === 'version_conflict') {
      existed = true
      result = await reconcile(messages)
    }
    if (of !== epoch) return
    if (result.ok) {
      version = result.value.version
      unconfirmed = []
      set({ saved: signature })
      const exchange = named ? null : firstExchange(messages)
      if (exchange) {
        named = true
        if (state.offer.titles) void nameChat(state.id, exchange)
      }
      return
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

  /** The read in progress, so that a message sent meanwhile waits for it. */
  let reading: Promise<void> | null = null
  /** A change made here since a read began outdates what it returns. */
  let changes = 0

  const loadMemories = () => {
    const before = changes
    const mine: Promise<void> = api.memories().then((result) => {
      if (reading === mine) reading = null
      if (before !== changes) return loadMemories()
      if (!result.ok) return set({ memories: { ...state.memories, error: result.code } })
      set({ memories: { list: result.value.memories, limits: result.value.limits, error: null } })
    })
    reading = mine
    return mine
  }

  const changeMemories = (change: (list: Memory[]) => Memory[]) => {
    changes++
    set({ memories: { ...state.memories, list: change(state.memories.list ?? []), error: null } })
  }

  let readingProjects: Promise<void> | null = null
  let projectChanges = 0

  const loadProjects = () => {
    const before = projectChanges
    const mine: Promise<void> = api.projects().then((result) => {
      if (readingProjects === mine) readingProjects = null
      if (before !== projectChanges) return loadProjects()
      if (!result.ok) return set({ projects: { ...state.projects, error: result.code } })
      set({ projects: { list: result.value.projects, limits: result.value.limits, error: null } })
    })
    readingProjects = mine
    return mine
  }

  const changeProjects = (change: (list: Project[]) => Project[]) => {
    projectChanges++
    set({ projects: { ...state.projects, list: change(state.projects.list ?? []), error: null } })
  }

  /** The project to ask in, or none if it is gone. Unread, the server decides. */
  const stillThere = async (project: string | undefined) => {
    if (!project) return undefined
    await readingProjects
    const { list } = state.projects
    return list && !list.some((entry) => entry.id === project) ? undefined : project
  }

  /** The token to ask with, or none if there is nothing to use or it is switched off. */
  const memoryToken = async () => {
    await reading
    return state.memoryOn && memoriesInUse(state.memories).length > 0 ? getIdToken() : undefined
  }

  /** As for memories: the read in progress, and changes made since it began. */
  let readingInstructions: Promise<void> | null = null
  let instructionChanges = 0

  const loadInstructions = () => {
    const before = instructionChanges
    const mine: Promise<void> = api.instructions().then((result) => {
      if (readingInstructions === mine) readingInstructions = null
      if (before !== instructionChanges) return loadInstructions()
      if (!result.ok) return set({ instructions: { ...state.instructions, error: result.code } })
      const { instructions: value, maxChars } = result.value
      set({ instructions: { value, maxChars, error: null } })
    })
    readingInstructions = mine
    return mine
  }

  const changedInstructions = (value: Instructions | null) => {
    instructionChanges++
    set({ instructions: { ...state.instructions, value, error: null } })
  }

  const instructionsToken = async () => {
    await readingInstructions
    return instructionsOn(state.instructions) ? getIdToken() : undefined
  }

  /** Reads what is left again, after a request that may have used some. */
  const readBudget = async () => {
    const token = getAccessToken()
    if (!state.offer.budget || !apiUrl || !token) return
    const found = await fetchAvailability(apiUrl, token)
    if (found) set({ offer: { ...state.offer, budget: found.budget } })
  }

  /**
   * Asks the model for the reply with this ID, then saves. A regenerated reply
   * replaces the previous one only if it completes; otherwise that one stays.
   * With tools, one reply can take several requests, and waits between them.
   * One side of a comparison (#199) is given the controller both share; it is
   * not saved, and its caller says when the two have ended.
   */
  const receive = async (
    replyId: string,
    { turns, choice, servers, memory, project: inProject }: Pick<Approval, 'turns' | 'choice' | 'servers' | 'memory' | 'project'>,
    run?: { toolRun: ToolRun; approval: Approval },
    pair?: AbortController,
  ) => {
    const of = epoch
    const controller = pair ?? new AbortController()
    request = controller
    let tokens: Tokens | null = null
    let costUsd: number | undefined
    let waiting: { calls: ToolCall[]; state: string } | null = null
    let results = 0
    let written = ''
    let blockedWords: string | undefined
    // With search on, a query could carry a memory out, and so could a link in
    // the reply to what a web page asked for (#243).
    const searching = servers.includes(SEARCH_ID)
    if (searching) update(replyId, (reply) => ({ ...reply, unlinked: true }))
    const remember = memory && !searching ? await memoryToken() : undefined
    // Not sent while searching either (#285).
    const instructed = searching ? undefined : await instructionsToken()
    let followed: boolean | undefined
    const project = await stillThere(inProject)
    const idToken = project && !searching ? getIdToken() : undefined
    if (of !== epoch) return
    let given: number | undefined
    const notice = apiUrl
      ? await streamReply({
          apiUrl,
          token: getAccessToken(),
          turns,
          choice,
          session: state.session,
          zdr: state.retention !== 'off',
          tools: servers,
          toolRun: run?.toolRun,
          memoryToken: remember,
          instructionsToken: instructed,
          onInstructions: (applied, unavailable) => {
            followed = applied
            update(replyId, (reply) => ({
              ...reply,
              instructionsMissed: unavailable || reply.instructionsMissed,
              unlinked: reply.unlinked || (applied && servers.length > 0),
            }))
          },
          project: project && idToken ? { id: project, token: idToken } : undefined,
          onProject: (applied) => {
            update(replyId, (reply) => ({
              ...reply,
              projectMissed: !applied || reply.projectMissed,
              unlinked: reply.unlinked || (applied && servers.length > 0),
            }))
          },
          onMemory: (count, unavailable) => {
            given = count
            update(replyId, (reply) => ({
              ...reply,
              memories: Math.max(count, reply.memories ?? 0) || undefined,
              memoryMissed: unavailable || reply.memoryMissed,
              unlinked: reply.unlinked || (count > 0 && servers.length > 0),
            }))
          },
          signal: controller.signal,
          onText: (piece) =>
            update(replyId, (reply) => {
              // What came after a tool call starts a new paragraph.
              const gap = written === '' && reply.text !== '' ? '\n\n' : ''
              written += piece
              return { ...reply, text: reply.text + gap + piece }
            }),
          onBlocked: (message) => {
            blockedWords = message
          },
          onUsage: (counts, cost) => {
            tokens = counts
            costUsd = cost
          },
          onToolCalls: (calls, signature) => {
            waiting = { calls, state: signature }
          },
          onToolResult: (result) => {
            results++
            update(replyId, (reply) => {
              const last = reply.steps!.at(-1)!
              return { ...reply, steps: [...reply.steps!.slice(0, -1), { ...last, results: [...last.results, result] }] }
            })
          },
        })
      : 'not_configured'
    void readBudget()
    if (of !== epoch) return
    // Counted even if the reply is discarded below: it was billed. One entry for
    // each reply, whatever number of requests it took.
    const before = state.spent.find((spend) => spend.replyId === replyId)
    const sum = before
      ? before.tokens && tokens && { input: before.tokens.input + (tokens as Tokens).input, output: before.tokens.output + (tokens as Tokens).output }
      : tokens
    // The server's figure, which includes searches. A part without one leaves
    // the cost to be worked out from the tokens.
    const earlier = before ? before.costUsd : 0
    const cost = costUsd !== undefined && earlier !== undefined ? earlier + costUsd : undefined
    const usage: Spend = {
      replyId,
      model: choice.model,
      effort: choice.effort,
      tokens: sum,
      ...(cost !== undefined && { costUsd: cost }),
    }
    // A request refused for its site (#262) called no model: nothing to count.
    const blocked = notice === 'blocked_site'
    const free = blocked && !sum
    if (!free) set({ spent: [...state.spent.filter((spend) => spend.replyId !== replyId), usage] })

    // Refused before anything ran, so the same approval can be tried again.
    const again = run && results === 0 && (notice === 'throttled' || notice === 'unavailable' || notice === 'network')
    const asks = waiting as { calls: ToolCall[]; state: string } | null
    update(replyId, ({ replaces, ...reply }) => {
      const words = notice
        ? (blockedWords ?? NOTICES[run && notice === 'invalid_request' ? 'approval_lost' : notice])
        : undefined
      if (again) {
        return { ...reply, replaces, pending: false, notice: words, usage, approval: { ...run.approval, decisions: {} } }
      }
      if (asks && !notice) {
        const steps = [...(reply.steps ?? []), { text: written, calls: asks.calls, results: [] }]
        const approval = { state: asks.state, decisions: {}, turns, choice, servers, memory, project }
        return { ...reply, replaces, pending: false, notice: undefined, usage, steps, approval }
      }
      const complete =
        blocked || notice === null || notice === 'max_tokens' || notice === 'tool_limit' || notice === 'tool_refused'
      // A refusal never takes the place of an earlier reply.
      if ((blocked || !complete) && replaces && replaces.text.trim() !== '') return { ...replaces, notice: `${words} ${KEPT}` }
      const status = complete ? 'complete' : notice === 'stopped' ? 'stopped' : 'failed'
      // Stopped or failed partway: a call may have run without its result arriving.
      const steps = reply.steps && settle(reply.steps, 'failed', 'No result was received.')
      return { ...reply, ...(steps && { steps }), pending: false, notice: words, status, ...(free ? { free } : { usage }) }
    })
    // A newer request may have started while this one was ending.
    if (!pair) {
      if (request !== controller) return
      set({ running: false })
    }
    // Changed elsewhere since it was read here: show what the model is really given.
    if (given !== undefined && given !== memoriesInUse(state.memories).length) void loadMemories()
    // Switched off or removed elsewhere since it was read here.
    if (followed === false) void loadInstructions()
    // Deleted or changed elsewhere since it was read here.
    if (project && find(replyId)?.projectMissed) void loadProjects()
    if (pair) return
    // Nothing to ask the user about: the model is told why, and goes on.
    if (asks && !notice && asked(asks.calls).length === 0) return proceed(replyId)
    save()
  }

  /** Continues a reply once every call has a decision. */
  const proceed = async (replyId: string) => {
    const reply = state.messages.find((message) => message.id === replyId)
    const approval = reply?.approval
    if (!reply?.steps || !approval || state.running) return
    if (!asked(reply.steps.at(-1)!.calls).every((call) => approval.decisions[call.id])) return
    const run = toolRun(reply.steps, approval.decisions, approval.state)
    set({ running: true })
    update(replyId, (message) => ({ ...message, approval: undefined, pending: true, notice: undefined }))
    // Switching memory off while a call waits takes effect at once.
    await receive(replyId, { ...approval, memory: approval.memory && state.memoryOn }, { toolRun: run, approval })
  }

  /** The servers to ask with: none unless the model can use them. */
  const serversFor = (model: string) =>
    state.offer.models.find((entry) => entry.id === model)?.tools ? state.tools : []

  const busy = () => state.busy !== null

  /** A reply to one side of a comparison, before anything has arrived. */
  const blank = (before: ChatMessage[]): ChatMessage => ({
    id: crypto.randomUUID(),
    role: 'assistant',
    text: '',
    pending: true,
    // As unlinkAfterTools() has it for the conversation (#197).
    ...(before.some((message) => message.steps) && { unlinked: true }),
  })

  /** Asks for these sides at once. Tools and web search are off, so neither can wait for approval. */
  const askSides = async (sides: Side[]) => {
    const { turns, memory, project } = state.comparison!
    const controller = new AbortController()
    await Promise.all(
      sides.map(({ choice, reply }) =>
        receive(
          reply.id,
          { turns, choice, servers: [], memory: memory && state.memoryOn, project },
          undefined,
          controller,
        ),
      ),
    )
    if (request === controller) set({ running: false })
  }

  /** Sends one message to the chosen model and to `second` (#199). Two chat requests, each checked and counted. */
  const askBoth = async (message: ChatMessage, second: Choice) => {
    const messages = state.messages.map(abandon)
    const sides = [state.choice, second].map((choice) => ({ choice, reply: blank(messages) })) as Comparison['sides']
    const comparison: Comparison = {
      message,
      turns: recentTurns(messages, message.text),
      memory: state.memoryOn,
      project: state.project ?? undefined,
      sides,
    }
    set({ running: true, messages, comparison })
    await askSides(sides)
  }

  /** Adds the user's message to `before`, and asks for the reply to it. */
  const ask = async (before: ChatMessage[], message: ChatMessage) => {
    const replyId = crypto.randomUUID()
    const turns = recentTurns(before, message.text)
    const { choice } = state
    set({ running: true, messages: [...before, message, { id: replyId, role: 'assistant', text: '', pending: true }] })
    const project = state.project ?? undefined
    await receive(replyId, { turns, choice, servers: serversFor(choice.model), memory: state.memoryOn, project })
  }

  return {
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },

    async send(text: string) {
      // Nothing more is sent until a reply is picked, or both are discarded.
      if (!state.choice.model || state.comparison) return
      const message: ChatMessage = { id: crypto.randomUUID(), role: 'user', text }
      if (state.compare) return askBoth(message, state.compare)
      await ask(state.messages.map(abandon), message)
    },

    /** Turns compare on, with the second model, or off (#199). Nothing is sent. */
    setCompare(compare: Choice | null) {
      if (state.comparison) return
      set({ compare })
    },

    /** Keeps one reply as the turn, drops the other, and goes on with its model. */
    pick(replyId: string) {
      const { comparison, running, busy, messages } = state
      if (!comparison || running || busy === 'opening') return
      const side = comparison.sides.find(({ reply }) => reply.id === replyId)
      if (!side || !side.reply.text.trim()) return
      const { message } = comparison
      set({ comparison: null, compare: null, choice: side.choice, messages: [...messages, message, side.reply] })
      save()
    },

    /** Asks one side again. It is a new chat request, so it counts toward the cap. */
    async retrySide(replyId: string) {
      const { comparison, running, busy, messages } = state
      if (!comparison || running || busy === 'opening') return
      const at = comparison.sides.findIndex(({ reply }) => reply.id === replyId)
      if (at < 0) return
      const side = { choice: comparison.sides[at].choice, reply: blank(messages) }
      const sides = comparison.sides.map((other, i) => (i === at ? side : other)) as Comparison['sides']
      set({ running: true, comparison: { ...comparison, sides } })
      await askSides([side])
    },

    /** Drops both replies, and returns the message, so that it is not lost. */
    discardComparison() {
      const { comparison, running } = state
      if (!comparison || running) return null
      set({ comparison: null })
      return comparison.message.text
    },

    /**
     * Sends new wording for an earlier message (#60). The message and everything
     * after it are kept as an earlier version; only what came before is sent
     * with the new wording. It is a new chat request, so it counts toward the cap.
     */
    async edit(messageId: string, text: string) {
      if (state.running || state.comparison || state.busy === 'opening' || !state.choice.model || !text.trim()) return
      const messages = state.messages.map(abandon)
      const at = messages.findIndex((message) => message.id === messageId && message.role === 'user')
      if (at < 0) return
      const [{ earlier = [], ...original }, ...after] = messages.slice(at)
      const number = versionOf(original)
      const kept = [
        ...earlier,
        [{ ...original, lineage: { ...original.lineage, attempt: { number } } }, ...after],
      ].sort((a, b) => versionOf(a[0]) - versionOf(b[0]))
      const next = versionOf(kept.at(-1)![0]) + 1
      if (next > MAX_VERSION) return
      const lineage = { ...original.lineage, attempt: { number: next } }
      await ask(messages.slice(0, at), { id: crypto.randomUUID(), role: 'user', text, lineage, earlier: kept })
    },

    /**
     * Shows the version before (-1) or after (1) an edited message, with what
     * followed it. The chat continues from the version shown, and a saved one is
     * saved that way. Nothing is sent to a model.
     */
    showVersion(messageId: string, step: -1 | 1) {
      if (state.running || state.comparison || state.busy === 'opening') return
      const at = state.messages.findIndex((message) => message.id === messageId)
      if (at < 0) return
      const [{ earlier, ...shown }, ...after] = state.messages.slice(at)
      if (!earlier) return
      const versions = [...earlier, [shown, ...after]].sort((a, b) => versionOf(a[0]) - versionOf(b[0]))
      const next = versions[versions.findIndex((version) => version[0].id === messageId) + step]
      if (!next) return
      const [head, ...rest] = next
      const others = versions.filter((version) => version !== next)
      set({ messages: [...state.messages.slice(0, at), { ...head, earlier: others }, ...rest] })
      save()
    },

    /** Approve or refuse one call. The last decision continues the reply. */
    async decide(replyId: string, callId: string, decision: Decision) {
      if (state.running || state.comparison || state.busy === 'opening') return
      update(replyId, (reply) =>
        reply.approval
          ? { ...reply, approval: { ...reply.approval, decisions: { ...reply.approval.decisions, [callId]: decision } } }
          : reply,
      )
      await proceed(replyId)
    },

    toggleTool(id: string) {
      set({ tools: state.tools.includes(id) ? state.tools.filter((other) => other !== id) : [...state.tools, id] })
    },

    /**
     * Asks again for the latest reply, without repeating the user's message. It
     * is a new chat request, so it counts toward the cap.
     */
    async regenerate() {
      const [asked, reply] = state.messages.slice(-2)
      if (state.running || state.comparison || state.busy === 'opening' || !state.choice.model) return
      if (asked?.role !== 'user' || reply?.role !== 'assistant') return
      const turns = recentTurns(state.messages.slice(0, -2), asked.text)
      set({ running: true })
      // A new ID, since it is another reply. It takes the old one's place and parent.
      const replyId = crypto.randomUUID()
      const { parentMessageId } = reply.lineage ?? {}
      const lineage = parentMessageId ? { parentMessageId } : undefined
      update(reply.id, () => ({ id: replyId, role: 'assistant', text: '', pending: true, lineage, replaces: reply }))
      const { choice } = state
      const project = state.project ?? undefined
      await receive(replyId, { turns, choice, servers: serversFor(choice.model), memory: state.memoryOn, project })
    },

    stop: () => request?.abort(),

    /** The model picker. A reply already on its way keeps the model it was asked with. */
    choose(choice: Choice) {
      set({ choice })
    },

    /** The list from the daily check, or null if it could not be read. */
    setAvailability(found: Availability | null) {
      if (!found) {
        // A list already shown stays.
        if (state.offer.list === 'loading') set({ offer: { ...state.offer, list: 'failed' } })
        return
      }
      const offer = listed(found)
      const kept = offer.models.some((model) => model.id === state.choice.model)
      // A second model that is no longer offered turns compare off.
      const compare = offer.models.some((model) => model.id === state.compare?.model) ? state.compare : null
      set({ offer, compare, choice: kept ? state.choice : choiceFor(state.choice.model, offer.models, offer.default) })
    },

    loadMemories,
    loadInstructions,

    /** Only the user's actions call this. */
    async saveInstructions(fields: InstructionFields, enabled: boolean): Promise<Code | null> {
      const result = await api.saveInstructions(fields, enabled, state.instructions.value?.updatedAt)
      if (!result.ok) {
        void loadInstructions()
        return result.code
      }
      changedInstructions(result.value)
      return null
    },

    async removeInstructions(): Promise<Code | null> {
      const result = await api.removeInstructions()
      if (!result.ok) return result.code
      changedInstructions(null)
      return null
    },

    toggleMemory() {
      set({ memoryOn: !state.memoryOn })
    },

    /** Adds a memory, or changes `existing`. Only the user's actions call this. */
    async saveMemory(text: string, existing?: Memory): Promise<Code | null> {
      const result = await api.saveMemory(existing?.id ?? crypto.randomUUID(), text, existing?.updatedAt)
      if (!result.ok) {
        void loadMemories()
        return result.code
      }
      const saved = result.value
      changeMemories((list) =>
        existing ? list.map((memory) => (memory.id === saved.id ? saved : memory)) : [...list, saved],
      )
      return null
    },

    async removeMemory(id: string): Promise<Code | null> {
      const result = await api.removeMemory(id)
      if (!result.ok) return result.code
      changeMemories((list) => list.filter((memory) => memory.id !== id))
      return null
    },

    async removeMemories(): Promise<Code | null> {
      const result = await api.removeMemories()
      if (!result.ok) {
        void loadMemories()
        return result.code
      }
      changeMemories(() => [])
      return null
    },

    loadProjects,

    /** Creates a project, or changes `existing`. Only the user's actions call this. */
    async saveProject(
      fields: { name: string; instructions: string },
      existing?: Project,
    ): Promise<{ code: Code } | { id: string }> {
      const result = await api.saveProject(existing?.id ?? crypto.randomUUID(), fields, existing?.updatedAt)
      if (!result.ok) {
        void loadProjects()
        return { code: result.code }
      }
      const saved = result.value
      changeProjects((list) =>
        existing ? list.map((project) => (project.id === saved.id ? saved : project)) : [...list, saved],
      )
      return { id: saved.id }
    },

    /** Its chats are kept, and are no longer in a project. */
    async removeProject(id: string): Promise<Code | null> {
      const result = await api.removeProject(id)
      if (!result.ok) return result.code
      changeProjects((list) => list.filter((project) => project.id !== id))
      if (state.project === id) set({ project: null })
      return null
    },

    /** The user's own title for a saved chat (#56). Returns the failure, if any. */
    async rename(id: string, title: string): Promise<Code | null> {
      // After any save on its way, which for a first one creates the entry.
      await queue
      const result = await api.rename(id, title)
      if (!result.ok) return result.code
      set({ renamed: state.renamed + 1 })
      return null
    },

    /** Archives a saved chat, or restores it (#61). Returns the failure, if any. */
    async archive(id: string, archived: boolean): Promise<Code | null> {
      // After any save on its way, which would restore it.
      await queue
      const result = await api.archive(id, archived)
      return result.ok ? null : result.code
    },

    /**
     * Moves a saved chat into a project, or with null out of one (#297). The
     * open chat asks its next message in the new one. Returns the failure, if any.
     */
    async move(id: string, project: string | null): Promise<Code | null> {
      // After any save on its way, which for a first one creates the entry.
      await queue
      const result = await api.move(id, project)
      if (!result.ok) {
        if (result.code === 'project_not_found') void loadProjects()
        return result.code
      }
      if (id === state.id) set({ project })
      return null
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

    /** Starts a chat, in a project if given. False if the user stayed. */
    newChat(project?: string) {
      if (busy() || !mayLeave()) return false
      reset(project)
      return true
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
      const project = result.value.projectId ?? null
      // Whether instructions were used is not saved, so in a project, or once moved
      // between projects (#297), they are taken to have been.
      const followed = project !== null || result.value.moved === true
      const unlink = (message: ChatMessage): ChatMessage => ({
        ...message,
        ...(message.role === 'assistant' && { unlinked: true }),
        ...(message.earlier && { earlier: message.earlier.map((version) => version.map(unlink)) }),
      })
      const held = result.value.messages.map(fromSaved)
      const messages = followed ? held.map(unlink) : held
      // Loading the open conversation again keeps what this tab has counted, and
      // adds replies it has not seen, such as from another device.
      const counted = id === state.id ? state.spent : []
      const unseen = everyMessage(messages).flatMap(({ usage }) =>
        usage && !counted.some(({ replyId }) => replyId === usage.replyId) ? [usage] : [],
      )
      const spent = [...counted, ...unseen]
      const saved = JSON.stringify(toSave(messages))
      // One already answered keeps the title it has.
      named = everyMessage(messages).some(answered)
      // Made on another device since the list was read, perhaps.
      if (project && !state.projects.list?.some((entry) => entry.id === project)) void loadProjects()
      replace({ ...fresh(state.choice, id, project), messages, spent, reopened: true, retention: 'off', saved })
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
