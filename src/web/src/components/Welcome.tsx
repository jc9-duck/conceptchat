// The welcome for testers (#167). Every sentence describes what the app does;
// change it when that changes, and keep the README's short version in step.
import { useEffect, useRef, useState } from 'react'
import { MODELS } from '../chat/catalog'
import { remember, welcomeHidden } from './welcomeChoice'

const REPOSITORY = 'https://github.com/jc9-duck/openchat'
const ABUSE_DETECTION = 'https://docs.aws.amazon.com/bedrock/latest/userguide/abuse-detection.html'
/** A modal dialog: the browser keeps focus inside it and closes it on Escape. */
export function Welcome({ onClose }: { onClose: () => void }) {
  const [hide, setHide] = useState(welcomeHidden)
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    if (dialog.current!.open) return
    dialog.current!.showModal()
    // Start at the top, not at the first link, which a small screen would scroll to.
    heading.current!.focus()
  }, [])

  return (
    <dialog
      ref={dialog}
      className="welcome"
      aria-labelledby="welcome-title"
      onClose={() => {
        remember(hide)
        onClose()
      }}
    >
      <div className="welcome-text">
        <h2 id="welcome-title" ref={heading} tabIndex={-1}>
          Welcome to OpenChat
        </h2>

        <h3>What this is</h3>
        <p>
          An open-source proof of concept: a ChatGPT- or Claude-style chat built on AWS serverless services. It is not a
          commercial product.
        </p>

        <h3>Why only open-weight models</h3>
        <p>
          Open-weight means the model itself can be downloaded. The closed models behind ChatGPT, Claude, and Gemini are
          not offered. Open-weight is not always open source: some licenses restrict how a model may be used, as the
          license for Google’s Gemma 3 does.
        </p>

        <h3>Why not every open model</h3>
        <p>
          Expensive models are left out to keep this demo’s cost down. {MODELS.length} models were picked by hand. Others
          are added automatically, from approved model families on Amazon Bedrock, if they are under a price limit and
          answer a short test. The licenses of those have not been reviewed one by one.
        </p>

        <h3>What happens to your data</h3>
        <p>
          Zero Data Retention is on for every new conversation. While it is on, this app does not save your messages:
          reloading, starting a new chat, or signing out discards them.
        </p>
        <p>
          Some things are still kept: your sign-in record (including your name and email address), request details such
          as times and error codes, and a count of chats. The website’s firewall also keeps a short sample of web
          requests, including IP addresses.
        </p>
        <p>
          Amazon Bedrock processes every message. AWS may store and review content it flags as possible child sexual
          abuse material. AWS does not list the hand-picked models among those whose prompts and replies it keeps for{' '}
          <a href={ABUSE_DETECTION} target="_blank" rel="noreferrer">
            abuse detection
          </a>
          ; we have not checked the models added automatically.
        </p>
        <p>
          If you turn Zero Data Retention off, the conversation is saved, encrypted with a key for your account. This is
          not end-to-end encryption: the server reads your messages, and whoever runs this copy of OpenChat could change
          who has access. Turning it back on deletes the saved copy, after asking you.
        </p>

        <h3>Shared limits</h3>
        <p>
          Everyone shares one limit on chats: 100 a day and 2,000 a month (UTC), unless whoever runs this copy has
          changed it. Regenerated, stopped, and failed replies can count too.
        </p>

        <h3>Models can be wrong</h3>
        <p>Replies can be wrong or made up, even when they sound sure. Check anything that matters.</p>

        <p>
          <a href={REPOSITORY} target="_blank" rel="noreferrer">
            Read the code on GitHub
          </a>
        </p>
      </div>

      <div className="welcome-actions">
        <label className="welcome-hide">
          <input type="checkbox" checked={hide} onChange={(event) => setHide(event.target.checked)} />
          Don’t show again on this browser
        </label>
        <button type="button" className="button button-primary" onClick={() => dialog.current!.close()}>
          Close
        </button>
      </div>
    </dialog>
  )
}
