// Export of the user's saved conversations (#62). The file is built in this tab
// from the routes the user already reads through: nothing new is stored or sent.
import { visible } from '../chat/tools'
import type { Code, ConversationsApi, Project, SavedMessage, SavedToolPart, Summary } from './api'

export type Format = 'markdown' | 'json'

export interface ExportedConversation {
  id: string
  title: string | null
  updatedAt: string
  projectId?: string
  project?: string
  messages: SavedMessage[]
}

export interface Export {
  format: 'conceptchat-conversations'
  version: 1
  exportedAt: string
  conversations: ExportedConversation[]
  /** Listed but not included, so that a gap is never silent. */
  notExported: { id: string; title: string | null; reason: string }[]
}

/** Waits before each further try of one read, in milliseconds. */
export const RETRY_DELAYS = [1_000, 2_000, 4_000, 8_000]

/** These pass with time. The API allows each route only a few requests a second. */
const RETRY: readonly Code[] = ['throttled', 'network', 'unavailable']
/** These are about one conversation. Any other failure ends the whole export. */
const SKIP: Partial<Record<Code, string>> = {
  not_found: 'It no longer exists.',
  delete_incomplete: 'A delete of it has not finished.',
  integrity_failed: 'The stored copy failed a safety check.',
  failed: 'The server could not return it.',
}
const NOT_SAVED = { incomplete: 'Its first save did not finish.', deleting: 'A delete of it has not finished.' }

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/**
 * Reads every listed conversation, one at a time. The deployment's limits on
 * saved conversations, messages and bytes bound the size. Null if cancelled.
 */
export async function collect(
  api: Pick<ConversationsApi, 'list' | 'read'>,
  {
    signal,
    onProgress,
    projects,
    wait = pause,
    now = () => new Date(),
  }: {
    signal: AbortSignal
    onProgress?: (done: number, total: number) => void
    projects?: Project[] | null
    wait?: (ms: number) => Promise<void>
    now?: () => Date
  },
): Promise<{ ok: true; value: Export } | { ok: false; code: Code } | null> {
  const attempt = async <T>(request: () => Promise<{ ok: true; value: T } | { ok: false; code: Code }>) => {
    let result = await request()
    for (const delay of RETRY_DELAYS) {
      if (signal.aborted || result.ok || !RETRY.includes(result.code)) break
      await wait(delay)
      if (signal.aborted) break
      result = await request()
    }
    return result
  }

  const listed = await attempt<Summary[]>(() => api.list())
  if (signal.aborted) return null
  if (!listed.ok) return listed

  const out: Export = {
    format: 'conceptchat-conversations',
    version: 1,
    exportedAt: now().toISOString(),
    conversations: [],
    notExported: [],
  }
  const total = listed.value.length
  for (const [done, { id, title, state, updatedAt, projectId }] of listed.value.entries()) {
    onProgress?.(done, total)
    if (state !== 'saved') {
      out.notExported.push({ id, title, reason: NOT_SAVED[state] })
      continue
    }
    const read = await attempt(() => api.read(id))
    if (signal.aborted) return null
    if (!read.ok) {
      const reason = SKIP[read.code]
      if (!reason) return read
      out.notExported.push({ id, title, reason })
      continue
    }
    const project = projects?.find((entry) => entry.id === projectId)?.name
    out.conversations.push({
      id,
      title,
      updatedAt,
      ...(projectId && { projectId }),
      ...(project && { project }),
      messages: read.value.messages,
    })
  }
  return { ok: true, value: out }
}

// Everything in a conversation was written by the user, a model, a tool's server
// or a stranger's web page. In Markdown it goes only inside code, so that a
// viewer renders no image, link or HTML from it: an image alone could send data
// to whoever wrote it. Hidden and reordering characters are written out.

const longestRun = (text: string) => Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length))

function block(text: string): string {
  const safe = visible(text.replace(/\r\n?/g, '\n'))
  const fence = '`'.repeat(Math.max(3, longestRun(safe) + 1))
  return `${fence}text\n${safe}\n${fence}`
}

function inline(text: string): string {
  const safe = visible(text.replace(/\s+/g, ' ').trim())
  const fence = '`'.repeat(longestRun(safe) + 1)
  const space = safe.startsWith('`') || safe.endsWith('`') ? ' ' : ''
  return `${fence}${space}${safe}${space}${fence}`
}

const STATUS = { ran: 'ran', denied: 'not allowed', failed: 'failed' }

function toolText({ server, tool, input, status, result, truncated, refused, sources }: SavedToolPart): string[] {
  return [
    `Tool call ${inline(`${server} / ${tool}`)}: ${STATUS[status]}. Sent:`,
    block(JSON.stringify(input, null, 2)),
    ...(refused !== undefined ? ['Why it was not run:', block(refused)] : []),
    ...(result ? [truncated ? 'Result (cut short):' : 'Result:', block(result)] : []),
    // AWS requires the citations in any output that uses a search result.
    ...(sources?.length
      ? ['Sources:', block(sources.map(({ url, title }, at) => `${at + 1}. ${title}\n   ${url}`).join('\n'))]
      : []),
  ]
}

function messageText({ role, parts, attempt, reply, earlier }: SavedMessage): string[] {
  const about = reply && [
    `Model ${inline(reply.model)}`,
    reply.effort && `effort ${inline(reply.effort)}`,
    reply.status !== 'complete' && `reply ${reply.status}`,
  ]
  return [
    `### ${role === 'user' ? 'You' : 'Assistant'}${attempt ? ` (${role === 'user' ? 'version' : 'attempt'} ${attempt.number})` : ''}`,
    ...(about ? [`${about.filter(Boolean).join(', ')}.`] : []),
    ...parts.flatMap((part) => (part.type === 'text' ? [block(part.text)] : toolText(part))),
    // An edited message's other versions (#60), each marked off from what follows.
    ...(earlier ?? []).flatMap((version) => {
      const name = `version ${version[0]?.attempt?.number ?? 1} of the message above`
      return [`_Start of ${name}, which the chat did not continue from._`, ...version.flatMap(messageText), `_End of ${name}._`]
    }),
  ]
}

export function toMarkdown({ exportedAt, conversations, notExported }: Export): string {
  const name = (title: string | null) => inline(title || 'Untitled')
  const out = [
    '# ConceptChat conversations',
    `Exported ${exportedAt}. ${conversations.length} included. Messages are shown as plain text.`,
    ...conversations.flatMap(({ title, updatedAt, project, messages }) => [
      `## ${name(title)}`,
      `Last saved ${updatedAt}.${project ? ` Project ${inline(project)}.` : ''}`,
      ...messages.flatMap(messageText),
    ]),
    ...(notExported.length
      ? ['## Not included', notExported.map(({ title, reason }) => `- ${name(title)}: ${reason}`).join('\n')]
      : []),
  ]
  return `${out.join('\n\n')}\n`
}

/** Hands the file to the browser. The name holds only the date. */
export function download(data: Export, format: Format): void {
  const [text, type, extension] =
    format === 'markdown'
      ? [toMarkdown(data), 'text/markdown', 'md']
      : [`${JSON.stringify(data, null, 2)}\n`, 'application/json', 'json']
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }))
  const link = document.createElement('a')
  link.href = url
  link.download = `conceptchat-conversations-${data.exportedAt.slice(0, 10)}.${extension}`
  link.click()
  // Not at once: some browsers read the address after the click returns.
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
