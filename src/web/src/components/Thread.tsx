import { ActionBarPrimitive, AuiIf, MessagePrimitive, ThreadPrimitive } from '@assistant-ui/react'
import { Composer } from './Composer'
import { CopyButton } from './CopyButton'
import { Markdown } from './Markdown'

export function Thread() {
  return (
    <ThreadPrimitive.Root className="thread">
      {/* Focusable so keyboard users can scroll the message history. */}
      <ThreadPrimitive.Viewport
        className="viewport"
        role="log"
        aria-label="Messages"
        tabIndex={0}
      >
        <ThreadPrimitive.Messages>
          {({ message }) => {
            const { notice, waiting } = message.metadata.custom as { notice?: string; waiting?: boolean }
            const text = message.content.map((part) => (part.type === 'text' ? part.text : '')).join('')
            const reply = message.role === 'assistant'
            const arriving = reply && message.status?.type === 'running'
            return (
              <MessagePrimitive.Root className={`message message-${message.role}`}>
                <h2 className="message-author">{message.role === 'user' ? 'You' : 'Assistant'}</h2>
                {/* Never HTML: replies are markdown (see Markdown.tsx), the rest is text. */}
                {reply ? <Markdown text={text} /> : <div className="message-text">{text}</div>}
                {waiting && <p className="message-status">Waiting for the model…</p>}
                {notice && (
                  <p className="message-status" role="alert">
                    {notice}
                  </p>
                )}
                {!arriving && (
                  <div className="message-actions">
                    {text !== '' && <CopyButton label="Copy message" getText={() => text} />}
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
      <Composer />
    </ThreadPrimitive.Root>
  )
}
