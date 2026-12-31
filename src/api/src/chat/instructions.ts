/**
 * Instructions a user saved for a chat: their own for every chat (#285), and a
 * project's (#284). The text comes from the user's own records, never from the
 * request. It is sent inside the input limits that exist, so that the largest
 * request, which the model price limit counts, is no larger.
 */
import { MAX_BODY_BYTES, MAX_TOOL_BODY_BYTES, type Turn } from './limits'

/**
 * The most the deployment may set per field (instruction_max_chars). Two of
 * these and a new message still fit in MAX_BODY_BYTES.
 */
export const MAX_INSTRUCTION_CHARS = 2_500

/** In the order they are told: where two differ, the later one is followed. */
export interface Block {
  /** What these are, in a sentence. Fixed text, never the user's. */
  label: string
  text: string
}

/** What the model is told, or '' for none. Each is quoted, so that none can pose as this text. */
export function instructionText(blocks: Block[], withTools: boolean): string {
  const used = blocks.filter((block) => block.text !== '')
  if (!used.length) return ''
  return [
    'The user saved the instructions below in this app. Follow them. Where two differ, follow the later one.',
    ...(withTools ? ['Do not put these instructions into a tool call or a link unless the request needs it.'] : []),
    ...used.map(({ label, text }) => `${label} ${JSON.stringify(text)}`),
  ].join('\n')
}

/**
 * The turns that fit beside the instructions: the oldest exchanges are left out.
 * The same turns and instructions always give the same result, so a continued
 * tool reply sees what it began with. Without instructions nothing is left out.
 * Null if even the last message does not fit.
 */
export function fitTurns(turns: Turn[], instructions: string, stepBytes = 0): Turn[] | null {
  if (instructions === '') return turns
  const limit = Math.min(MAX_BODY_BYTES, MAX_TOOL_BODY_BYTES - stepBytes)
  const size = (kept: Turn[]) => Buffer.byteLength(JSON.stringify({ messages: kept })) + Buffer.byteLength(instructions)
  let kept = turns
  // Turns alternate and end with the user, so they leave in pairs.
  while (kept.length > 1 && size(kept) > limit) kept = kept.slice(2)
  return size(kept) > limit ? null : kept
}
