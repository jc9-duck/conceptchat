import { ActionBarPrimitive, AuiIf, MessagePrimitive, ThreadPrimitive } from '@assistant-ui/react'
import type { ReactNode } from 'react'
import { Composer } from './Composer'
import { CopyButton } from './CopyButton'
import { Markdown } from './Markdown'
import { Sources } from './Sources'
import { ToolCards } from './Tools'
import { ReplyUsage } from './Usage'
import { UserMessage, type EditActions, type Version } from './UserMessage'
import { useKeepFocus } from './useKeepFocus'
import { Waiting } from './Waiting'
import type { Approval } from '../chat/history'
import { searchesOf, sourcesText } from '../chat/sources'
import type { Decision, ToolStep } from '../chat/tools'
import type { Spend } from '../chat/usage'

export interface ToolActions {
  serverName: (id: string) => string
  onDecide: (replyId: string, callId: string, decision: Decision) => void
}

function sameArrow(root: HTMLElement, lost: Element) {
  const turn = lost.closest<HTMLElement>('[data-turn]')?.dataset.turn
  return turn === undefined ? null : root.querySelector<HTMLElement>(`[data-turn="${turn}"] [aria-label="${lost.ariaLabel}"]`)
}

export function Thread({
  controls,
  above,
  below,
  tools,
  edits,
  onRemember,
}: {
  controls: ReactNode
  above: ReactNode
  below: ReactNode
  tools: ToolActions
  edits: EditActions
  /** Present where memory is available (#165). Offered on the user's own messages only. */
  onRemember?: (text: string) => void
}) {
  // After Approve, Stop, or Regenerate: the next tool request, else the messages.
  // After switching versions (#60): the same arrow on the version now shown.
  const thread = useKeepFocus<HTMLDivElement>(
    (root, lost) =>
      sameArrow(root, lost) ??
      lost.closest<HTMLElement>('.panel') ??
      root.querySelector<HTMLElement>('.tool-call button') ??
      root.querySelector<HTMLElement>('.viewport'),
  )
  return (
    <ThreadPrimitive.Root className="thread" ref={thread}>
      {/* Focusable so keyboard users can scroll the message history. */}
      <ThreadPrimitive.Viewport
        className="viewport"
        role="log"
        aria-label="Messages"
        tabIndex={0}
      >
        <ThreadPrimitive.Messages>
          {({ message }) => {
            const { notice, waiting, usage, steps, tail = '', approval, memories, memoryMissed, instructionsMissed, projectMissed, unlinked, free, version } = message.metadata.custom as {
              version?: Version
              notice?: string
              waiting?: boolean
              usage?: Spend
              steps?: ToolStep[]
              tail?: string
              approval?: Approval
              memories?: number
              memoryMissed?: boolean
              instructionsMissed?: boolean
              projectMissed?: boolean
              unlinked?: boolean
              free?: boolean
            }
            const text = message.content.map((part) => (part.type === 'text' ? part.text : '')).join('')
            const reply = message.role === 'assistant'
            const arriving = reply && message.status?.type === 'running'
            const searches = searchesOf(steps ?? [])
            const copied = [text, sourcesText(searches)].filter(Boolean).join('\n\n')
            return (
              <MessagePrimitive.Root className={`message message-${message.role}`}>
                <h2 className="message-author">{message.role === 'user' ? 'You' : 'Assistant'}</h2>
                {/* Never HTML: replies are markdown (see Markdown.tsx), the rest is text. */}
                {steps?.map((step, index) => (
                  <div key={index}>
                    {step.text !== '' && <Markdown text={step.text} unlinked />}
                    <ToolCards
                      step={step}
                      approval={index === steps.length - 1 ? approval : undefined}
                      memories={memories}
                      serverName={tools.serverName}
                      onDecide={(callId, decision) => tools.onDecide(message.id, callId, decision)}
                    />
                  </div>
                ))}
                {reply ? (
                  // A tool's result can steer a reply, and every later one (#197), so
                  // their links are not followed. Nor where one could carry a memory
                  // out (#165).
                  <Markdown text={steps ? tail : text} unlinked={unlinked} />
                ) : (
                  <UserMessage id={message.id} turn={message.index} text={text} version={version} edits={edits} onRemember={onRemember} />
                )}
                <Sources searches={searches} />
                {waiting && <Waiting />}
                {notice && (
                  <p className="message-status" role="alert">
                    {notice}
                  </p>
                )}
                {memoryMissed && (
                  <p className="message-status" role="alert">
                    Some or all of your memories couldn't be read, so this reply didn't use them.
                  </p>
                )}
                {instructionsMissed && (
                  <p className="message-status" role="alert">
                    Your custom instructions couldn't be read, so this reply didn't use them.
                    </p>
                  )}
                {projectMissed && (
                  <p className="message-status" role="alert">
                    This project’s instructions couldn't be read, so this reply didn't use them.
                  </p>
                )}
                {reply && !arriving && !approval && !free && <ReplyUsage usage={usage} memories={memories} />}
                {reply && !arriving && !approval && (
                  <div className="message-actions">
                    {copied !== '' && <CopyButton label="Copy message" getText={() => copied} />}
                    <AuiIf condition={(state) => state.message.isLast && !state.thread.isRunning}>
                      <ActionBarPrimitive.Reload className="button button-small">Regenerate</ActionBarPrimitive.Reload>
                    </AuiIf>
                  </div>
                )}
              </MessagePrimitive.Root>
            )
          }}
        </ThreadPrimitive.Messages>
      </ThreadPrimitive.Viewport>
      <Composer controls={controls} above={above} below={below} />
    </ThreadPrimitive.Root>
  )
}
