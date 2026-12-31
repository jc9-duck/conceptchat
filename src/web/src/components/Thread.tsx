import { ActionBarPrimitive, AuiIf, MessagePrimitive, ThreadPrimitive } from '@assistant-ui/react'
import type { ReactNode } from 'react'
import { Composer } from './Composer'
import { CopyButton } from './CopyButton'
import { Markdown } from './Markdown'
import { Sources } from './Sources'
import { ToolCards } from './Tools'
import { ReplyUsage } from './Usage'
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

export function Thread({
  controls,
  above,
  below,
  tools,
  onRemember,
}: {
  controls: ReactNode
  above: ReactNode
  below: ReactNode
  tools: ToolActions
  /** Present where memory is available (#165). Offered on the user's own messages only. */
  onRemember?: (text: string) => void
}) {
  // After Approve, Stop, or Regenerate: the next tool request, else the messages.
  const thread = useKeepFocus<HTMLDivElement>(
    (root, lost) =>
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
            const { notice, waiting, usage, steps, tail = '', approval, memories, memoryMissed, instructionsMissed, projectMissed, unlinked, free } = message.metadata.custom as {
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
                  <div className="message-text">{text}</div>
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
                {!arriving && !approval && (
                  <div className="message-actions">
                    {copied !== '' && <CopyButton label="Copy message" getText={() => copied} />}
                    {!reply && onRemember && (
                      <button type="button" className="button button-small" onClick={() => onRemember(text)}>
                        Add to memory
                      </button>
                    )}
                    {reply && (
                      <AuiIf condition={(state) => state.message.isLast && !state.thread.isRunning}>
                        <ActionBarPrimitive.Reload className="button button-small">Regenerate</ActionBarPrimitive.Reload>
                      </AuiIf>
                    )}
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
