import { AuiIf, ComposerPrimitive } from '@assistant-ui/react'
import type { ReactNode } from 'react'
import { MAX_USER_CHARS } from '../chat/history'

/** The message box, with `controls` inside it under the text, `above` over it and `below` under it. */
export function Composer({ controls, above, below }: { controls: ReactNode; above: ReactNode; below: ReactNode }) {
  return (
    <div className="dock">
      <div className="dock-above">{above}</div>
      <ComposerPrimitive.Root className="composer">
        <ComposerPrimitive.Input
          id="composer-input"
          className="composer-input"
          aria-label="Message"
          aria-describedby="composer-hint"
          placeholder="Write a message"
          maxLength={MAX_USER_CHARS}
          rows={1}
          maxRows={6}
        />
        <div className="composer-bar">
          {controls}
          <AuiIf condition={(state) => !state.thread.isRunning}>
            <ComposerPrimitive.Send className="button button-primary composer-send">Send</ComposerPrimitive.Send>
          </AuiIf>
          <AuiIf condition={(state) => state.thread.isRunning}>
            <ComposerPrimitive.Cancel className="button composer-send">Stop</ComposerPrimitive.Cancel>
          </AuiIf>
        </div>
      </ComposerPrimitive.Root>
      <p id="composer-hint" className="visually-hidden">
        Enter sends, Shift+Enter adds a line, up to 4,000 characters.
      </p>
      <div className="dock-below">{below}</div>
    </div>
  )
}
