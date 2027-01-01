/**
 * What to send with a new message. The chat route reads nothing stored, so the
 * browser resends recent turns. These limits mirror the server's
 * (src/api/src/chat/limits.ts), which enforces them.
 */
import type { SavedMessage } from '../conversations/api'
import type { Choice } from './catalog'
import type { Decision, ToolStep } from './tools'
import type { Spend } from './usage'

/** A reply that waits for the user to decide on tool calls (#150). */
export interface Approval {
  /** The server's signature over the reply so far. */
  state: string
  decisions: Record<string, Decision>
  /** What the reply was asked with; a continuation must send the same. */
  turns: Turn[]
  choice: Choice
  servers: string[]
  /** Whether it was asked with memory (#165). */
  memory: boolean
  /** The project it was asked in (#284). */
  project?: string
}

export const MAX_USER_CHARS = 4_000
const MAX_ASSISTANT_CHARS = 20_000
const MAX_MESSAGES = 20
const MAX_BODY_BYTES = 32 * 1024
/** Left for the model and effort names sent beside the messages. */
const CHOICE_BYTES = 200

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  /** Still waiting for, or receiving, this reply. */
  pending?: boolean
  /** A fixed message about how the reply ended. Never server or model text. */
  notice?: string
  /** How an ended reply ended. Saved with what it used. */
  status?: NonNullable<SavedMessage['reply']>['status']
  /** What this reply used. Absent on a reply saved before this was recorded. */
  usage?: Spend
  /** Refused before any model call (#262): there is no usage to show. */
  free?: boolean
  /** Lineage from a saved copy, kept so that saving again does not drop it. */
  lineage?: Pick<SavedMessage, 'parentMessageId' | 'attempt'>
  /** Tool calls in this reply, in order. Not saved yet. */
  steps?: ToolStep[]
  approval?: Approval
  /** How many memories the model was given for this reply (#165). */
  memories?: number
  /** Memory was asked for, and some or all of it could not be read. */
  memoryMissed?: boolean
  /** The custom instructions could not be read for this reply (#285). */
  instructionsMissed?: boolean
  /** Its project's instructions could not be used (#284). */
  projectMissed?: boolean
  /** Its links could carry a memory or a tool's result out, so they are only written out. */
  unlinked?: boolean
  /** While regenerating: the reply this one will replace if it completes. */
  replaces?: ChatMessage
  /**
   * On an edited user message (#60): its other versions, each with everything
   * that followed it, in the order they were written. None is sent to a model.
   */
  earlier?: ChatMessage[][]
}

/** Which version of an edited message this is: `lineage.attempt`, or the first. */
export const versionOf = (message: ChatMessage) => message.lineage?.attempt?.number ?? 1

/**
 * From the first tool call on, a reply's links are only written out (#197):
 * later turns resend that reply's text, so any later reply can carry what a
 * tool's result told the model, even with tools off or once that turn is no
 * longer sent. Derived from the calls, which are saved, so it holds when a
 * conversation is reopened.
 */
export function unlinkAfterTools(messages: ChatMessage[]): ChatMessage[] {
  const first = messages.findIndex((message) => message.steps)
  return first < 0 ? messages : messages.map((message, i) => (i < first ? message : { ...message, unlinked: true }))
}

export interface Turn {
  role: 'user' | 'assistant'
  content: string
}

/**
 * Earlier exchanges that got at least some reply, then the new message. The
 * oldest exchanges are left out to stay inside the limits. The latest reply is
 * shortened before it is left out.
 */
export function recentTurns(messages: ChatMessage[], text: string): Turn[] {
  const turns: Turn[] = []
  // A saved conversation leaves out empty replies, so pair by role, not place.
  for (let i = 0; i + 1 < messages.length; i++) {
    const [asked, answered] = [messages[i], messages[i + 1]]
    if (asked.role !== 'user' || answered.role !== 'assistant' || answered.text.trim() === '') continue
    turns.push(
      { role: 'user', content: asked.text.slice(0, MAX_USER_CHARS) },
      { role: 'assistant', content: answered.text.slice(0, MAX_ASSISTANT_CHARS) },
    )
  }
  turns.push({ role: 'user', content: text })

  const tooBig = () =>
    turns.length > MAX_MESSAGES || new TextEncoder().encode(JSON.stringify({ messages: turns })).length > MAX_BODY_BYTES - CHOICE_BYTES
  while (turns.length > 3 && tooBig()) turns.splice(0, 2)
  // One exchange left: keep as much of its reply as fits.
  while (turns.length === 3 && tooBig() && turns[1].content.length > 1_000) {
    turns[1].content = turns[1].content.slice(0, Math.floor(turns[1].content.length * 0.9))
  }
  if (tooBig()) turns.splice(0, turns.length - 1)
  return turns
}
