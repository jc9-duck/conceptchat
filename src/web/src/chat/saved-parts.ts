// A reply with tool calls (#150): between what this tab shows and the parts
// that are saved, in order with the text.
import { textOf, type SavedMessage, type SavedPart } from '../conversations/api'
import type { ChatMessage } from './history'
import { SEARCH_ID, type ToolResult, type ToolStep } from './tools'

/** The API's limit on the reason a call was not run. */
const MAX_REFUSED_CHARS = 1_000

/** Text written before and after tool calls is shown as separate paragraphs. */
const joined = (texts: string[]) => texts.filter(Boolean).join('\n\n')

/** The text after the last tool call, or all of it. */
export const tailOf = ({ text, steps = [] }: Pick<ChatMessage, 'text' | 'steps'>) =>
  text.slice(joined(steps.map((step) => step.text)).length)

/** Gives every call that has no result this one: a saved call always has an outcome. */
export const settle = (steps: ToolStep[], status: ToolResult['status'], text: string): ToolStep[] =>
  steps.map((step) => ({
    ...step,
    results: step.calls.map(
      (call) => step.results.find((result) => result.id === call.id) ?? { id: call.id, status, text },
    ),
  }))

export function toParts(message: ChatMessage): SavedPart[] {
  const { text, steps } = message
  if (!steps) return [{ type: 'text', text }]
  const textPart = (value: string): SavedPart[] => (value ? [{ type: 'text', text: value }] : [])
  const parts = steps.flatMap((step) => [
    ...textPart(step.text),
    ...step.calls.map(({ id, server, tool, input, refused }): SavedPart => {
      const { status, text: result, truncated, sources } = step.results.find((entry) => entry.id === id)!
      // A search keeps its links and titles, and nothing else it returned: AWS's
      // terms do not allow storing results, and the API refuses them (#242).
      const search = server === SEARCH_ID
      return {
        type: 'tool',
        server,
        tool,
        input,
        status,
        result: search ? '' : result,
        ...(truncated && !search && { truncated }),
        ...(refused !== undefined && { refused: refused.slice(0, MAX_REFUSED_CHARS) }),
        ...(search && { sources: (sources ?? []).map(({ url, title }) => ({ url, title })) }),
      }
    }),
  ])
  const tail = tailOf(message)
  // Less the paragraph break that joins it to what came before.
  return [...parts, ...textPart(steps.some((step) => step.text) ? tail.replace(/^\n\n/, '') : tail)]
}

/** The reply's text, and its tool calls if it has any. */
export function fromParts(saved: SavedMessage): Pick<ChatMessage, 'text' | 'steps'> {
  if (!saved.parts.some((part) => part.type === 'tool')) return { text: textOf(saved) }
  const steps: ToolStep[] = []
  let text = ''
  let calls = 0
  let step: ToolStep | null = null
  for (const part of saved.parts) {
    if (part.type === 'text') {
      text = joined([text, part.text])
      step = null
      continue
    }
    if (!step) {
      step = { text, calls: [], results: [] }
      steps.push(step)
      text = ''
    }
    const id = `saved-${calls++}`
    const { server, tool, input, status, result, truncated, refused, sources } = part
    step.calls.push({ id, server, tool, input, ...(refused !== undefined && { refused }) })
    step.results.push({ id, status, text: result, ...(truncated && { truncated }), ...(sources && { sources }) })
  }
  return { text: joined([...steps.map((entry) => entry.text), text]), steps }
}
