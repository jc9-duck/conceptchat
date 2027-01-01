// The saved-conversation, memory and project routes (src/api/README.md). A
// success is reported only when the API's own reply confirms it. Server error
// text is never carried, and nothing is logged; a failure is noted for the
// user's own report (diagnostics/log.ts).
import { recordFailure, type Method, type Route } from '../diagnostics/log'

/** The conversations function stops at 20 seconds. */
const TIMEOUT_MS = 30_000

const SERVER_CODES = [
  'saving_unavailable',
  'not_found',
  'project_not_found',
  'version_conflict',
  'delete_incomplete',
  'limit_reached',
  'invalid_request',
  'unavailable',
  'integrity_failed',
  'not_verified',
] as const

export type Code = (typeof SERVER_CODES)[number] | 'unauthorized' | 'throttled' | 'network' | 'failed'

export type Result<T> = { ok: true; value: T } | { ok: false; code: Code }

/** One tool call of a reply, as saved (#150). */
export interface SavedToolPart {
  type: 'tool'
  server: string
  tool: string
  input: Record<string, unknown>
  status: 'ran' | 'denied' | 'failed'
  result: string
  truncated?: boolean
  refused?: string
  /** On a web search only, whose `result` is empty (#242). */
  sources?: { url: string; title: string }[]
}

export type SavedPart = { type: 'text'; text: string } | SavedToolPart

/** Saved format schema 2 to 5 (src/api/src/conversations/format.ts, which checks it). */
export interface SavedMessage {
  id?: string
  role: 'user' | 'assistant'
  parts: SavedPart[]
  parentMessageId?: string
  attempt?: { number: number }
  reply?: {
    status: 'complete' | 'stopped' | 'failed'
    model: string
    effort?: string
    usage?: { inputTokens: number; outputTokens: number }
    /** How many memories the model was given (#165). */
    memories?: number
  }
  /** On an edited user message (#60): its other versions, each with what followed it. */
  earlier?: SavedMessage[][]
}

/** One memory (#165). Only the user writes them. */
export interface Memory {
  id: string
  createdAt: string
  updatedAt: string
  /** Null if the server could not decrypt it. */
  text: string | null
  /** False if the server did not sign the record as it is. It is never sent to a model. */
  verified: boolean
}

export interface MemoryList {
  memories: Memory[]
  limits: { maxMemories: number; maxChars: number }
}

const isMemory = (value: unknown): value is Memory => {
  const { id, createdAt, updatedAt, text, verified } = (value ?? {}) as Partial<Memory>
  return (
    [id, createdAt, updatedAt].every((field) => typeof field === 'string') &&
    (text === null || typeof text === 'string') &&
    typeof verified === 'boolean'
  )
}

/** The ready-made reply styles (#298); the server has the words (chat/instructions.ts). */
export const REPLY_STYLES = [
  { id: '', label: 'None' },
  { id: 'concise', label: 'Concise' },
  { id: 'detailed', label: 'Detailed' },
  { id: 'plain', label: 'Plain language' },
] as const

export type ReplyStyle = (typeof REPLY_STYLES)[number]['id']

/** What the user saves about replies (#285, #298). '' means not set. */
export interface InstructionFields {
  text: string
  about: string
  style: ReplyStyle
}

/** The user's custom instructions. */
export interface Instructions {
  about: string
  style: ReplyStyle

  /** Null if the server could not decrypt them. */
  text: string | null
  enabled: boolean
  updatedAt: string
  /** False if the server did not sign the record as it is. It is never sent to a model. */
  verified: boolean
}

const isInstructions = (value: unknown): value is Instructions => {
  const { text, about, style, enabled, updatedAt, verified } = (value ?? {}) as Partial<Instructions>
  return (
    typeof about === 'string' &&
    REPLY_STYLES.some(({ id }) => id === style) &&
    (text === null || typeof text === 'string') &&
    typeof enabled === 'boolean' &&
    typeof updatedAt === 'string' &&
    typeof verified === 'boolean'
  )
}

/** One project (#284). Only the user writes them. */
export interface Project {
  id: string
  createdAt: string
  updatedAt: string
  /** Both null if the record is not verified or could not be decrypted. */
  name: string | null
  instructions: string | null
  /** False if the server did not sign the record as it is. It is never sent to a model. */
  verified: boolean
}

export interface ProjectList {
  projects: Project[]
  limits: { maxProjects: number; maxInstructionChars: number }
}

const isProject = (value: unknown): value is Project => {
  const { id, createdAt, updatedAt, name, instructions, verified } = (value ?? {}) as Partial<Project>
  return (
    [id, createdAt, updatedAt].every((field) => typeof field === 'string') &&
    [name, instructions].every((field) => field === null || typeof field === 'string') &&
    typeof verified === 'boolean'
  )
}

export const textOf = (message: SavedMessage) => message.parts.map((part) => (part.type === 'text' ? part.text : '')).join('')

const isSource = (value: unknown) => {
  const { url, title } = (value ?? {}) as { url?: unknown; title?: unknown }
  return typeof url === 'string' && typeof title === 'string'
}

const isPart = (part: Partial<SavedToolPart> | { type?: string; text?: unknown } | null, role: unknown) => {
  if (part?.type === 'text') return typeof (part as { text?: unknown }).text === 'string'
  if (part?.type !== 'tool' || role !== 'assistant') return false
  const { server, tool, input, status, result, refused, sources } = part as Partial<SavedToolPart>
  return (
    [server, tool, result].every((value) => typeof value === 'string') &&
    typeof input === 'object' &&
    input !== null &&
    (status === 'ran' || status === 'denied' || status === 'failed') &&
    (refused === undefined || typeof refused === 'string') &&
    (sources === undefined || (Array.isArray(sources) && sources.every(isSource)))
  )
}

/** Refuses a shape this build cannot show, such as an unknown part. */
const isMessage = (value: unknown): boolean => {
  const { role, parts, earlier } = (value ?? {}) as Partial<SavedMessage>
  return (
    (role === 'user' || role === 'assistant') &&
    Array.isArray(parts) &&
    parts.every((part) => isPart(part, role)) &&
    (earlier === undefined ||
      (Array.isArray(earlier) && earlier.every((version) => Array.isArray(version) && version.every(isMessage))))
  )
}

export interface Summary {
  id: string
  title: string | null
  version: number
  state: 'saved' | 'incomplete' | 'deleting'
  updatedAt: string
  /** The project it is in (#284), which may since be deleted. */
  projectId?: string
  /** Put away by the user (#61). A save restores it. */
  archived?: boolean
}

export type ConversationsApi = ReturnType<typeof createConversationsApi>

type Body = Record<string, unknown> | null

export function createConversationsApi(
  apiUrl: string | null | undefined,
  getAccessToken: () => string | undefined,
  getIdToken: () => string | undefined,
) {
  /** `route` is the shape of the address, and `id` what fills it. */
  async function call<T>(
    method: Method,
    route: Route,
    read: (body: Body) => T | null,
    { id: item = '', body }: { id?: string; body?: object } = {},
  ): Promise<Result<T>> {
    if (!apiUrl) return { ok: false, code: 'saving_unavailable' }
    const access = getAccessToken()
    const id = getIdToken()
    if (!access || !id) return { ok: false, code: 'unauthorized' }

    let response: Response | undefined
    let reply: Body
    const fail = (code: Code): Result<T> => {
      recordFailure(method, route, code, response)
      return { ok: false, code }
    }
    try {
      response = await fetch(`${apiUrl}${route.replace('{id}', item)}`, {
        method,
        headers: {
          authorization: `Bearer ${access}`,
          'x-id-token': id,
          ...(body && { 'content-type': 'application/json' }),
        },
        ...(body && { body: JSON.stringify(body) }),
        // No cache mode: 'no-store' also stops the browser reusing the preflight.
        // The API's answers say no-store themselves.
        credentials: 'omit',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
      reply = (await response.json().catch(() => null)) as Body
    } catch {
      return fail('network')
    }

    if (response.status === 401) return fail('unauthorized')
    if (response.status === 429) return fail('throttled')
    if (!response.ok) return fail(SERVER_CODES.find((code) => code === reply?.code) ?? 'failed')
    const value = read(reply)
    return value === null ? fail('failed') : { ok: true, value }
  }

  const deleted = (body: Body) => (body?.deleted === true ? true : null)
  const version = (body: Body) => (typeof body?.version === 'number' ? { version: body.version } : null)

  return {
    list: () =>
      call('GET', '/conversations', (body) => (Array.isArray(body?.conversations) ? (body.conversations as Summary[]) : null)),
    read: (id: string) =>
      call('GET', '/conversations/{id}', (body) =>
        typeof body?.version === 'number' && Array.isArray(body.messages) && body.messages.every(isMessage)
          ? {
              version: body.version,
              messages: body.messages as SavedMessage[],
              ...(typeof body.projectId === 'string' && { projectId: body.projectId }),
              ...(body.moved === true && { moved: true }),
            }
          : null,
        { id },
      ),
    /** `projectId` is kept by the first save only. */
    save: (id: string, expected: number, messages: SavedMessage[], projectId?: string) =>
      call('PUT', '/conversations/{id}', version, {
        id,
        body: { version: expected, messages, ...(projectId && expected === 0 && { projectId }) },
      }),
    /** Into a project, or with null out of one. */
    move: (id: string, projectId: string | null) =>
      call('PUT', '/conversations/{id}', (body) => (body?.id === id ? true : null), { id, body: { projectId } }),
    /** The user's own title (#56). It stays through later saves. */
    rename: (id: string, title: string) =>
      call('PUT', '/conversations/{id}', (body) => (body?.id === id ? true : null), { id, body: { title } }),
    /** A generated title (#56), which never replaces one already set. */
    nameGenerated: (id: string, generatedTitle: string) =>
      call('PUT', '/conversations/{id}', (body) => (body?.id === id ? true : null), { id, body: { generatedTitle } }),
    /** Archives a saved conversation, or restores it (#61). */
    archive: (id: string, archived: boolean) =>
      call('PUT', '/conversations/{id}', (body) => (body?.archived === archived ? true : null), { id, body: { archived } }),
    remove: (id: string) => call('DELETE', '/conversations/{id}', deleted, { id }),
    memories: () =>
      call('GET', '/memories', (body) => {
        const { memories, limits } = (body ?? {}) as Partial<MemoryList>
        return Array.isArray(memories) && memories.every(isMemory) && typeof limits?.maxChars === 'number'
          ? { memories, limits }
          : null
      }),
    /** `updatedAt` is what was last seen, for an edit. */
    saveMemory: (id: string, text: string, updatedAt?: string) =>
      call('PUT', '/memories/{id}', (body) => (isMemory(body) ? body : null), {
        id,
        body: { text, ...(updatedAt !== undefined && { updatedAt }) },
      }),
    removeMemory: (id: string) => call('DELETE', '/memories/{id}', deleted, { id: encodeURIComponent(id) }),
    removeMemories: () => call('DELETE', '/memories', deleted),
    instructions: () =>
      call('GET', '/instructions', (body) => {
        const { instructions, limits } = (body ?? {}) as { instructions?: unknown; limits?: { maxChars?: unknown } }
        const maxChars = limits?.maxChars
        return (instructions === null || isInstructions(instructions)) && typeof maxChars === 'number'
          ? { instructions, maxChars }
          : null
      }),
    /** `updatedAt` is what was last seen, and absent for the first save. */
    saveInstructions: (fields: InstructionFields, enabled: boolean, updatedAt?: string) =>
      call('PUT', '/instructions', (body) => (isInstructions(body) ? body : null), {
        body: { ...fields, enabled, ...(updatedAt !== undefined && { updatedAt }) },
      }),
    removeInstructions: () => call('DELETE', '/instructions', deleted),
    projects: () =>
      call('GET', '/projects', (body) => {
        const { projects, limits } = (body ?? {}) as Partial<ProjectList>
        return Array.isArray(projects) && projects.every(isProject) && typeof limits?.maxInstructionChars === 'number'
          ? { projects, limits }
          : null
      }),
    /** `updatedAt` is what was last seen, for an edit. */
    saveProject: (id: string, fields: { name: string; instructions: string }, updatedAt?: string) =>
      call('PUT', '/projects/{id}', (body) => (isProject(body) ? body : null), {
        id,
        body: { ...fields, ...(updatedAt !== undefined && { updatedAt }) },
      }),
    removeProject: (id: string) => call('DELETE', '/projects/{id}', deleted, { id: encodeURIComponent(id) }),
  }
}
