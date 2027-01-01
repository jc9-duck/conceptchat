import { useEffect, useRef, useState } from 'react'
import type { ConversationsApi, Project } from '../conversations/api'
import { collect, download, type Format } from '../conversations/export'
import { REASONS } from '../conversations/messages'

/** Export of every saved conversation (#62). Closing the list cancels it. */
export function ExportSaved({
  api,
  projects,
  disabled,
}: {
  api: ConversationsApi
  projects: Project[] | null
  disabled: boolean
}) {
  const [running, setRunning] = useState(false)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const current = useRef<AbortController | null>(null)

  useEffect(() => () => current.current?.abort(), [])

  const start = async (format: Format) => {
    const controller = new AbortController()
    current.current = controller
    setRunning(true)
    setError('')
    setStatus('Preparing the export…')
    const result = await collect(api, {
      signal: controller.signal,
      projects,
      onProgress: (done, total) => {
        if (!controller.signal.aborted) setStatus(`Reading conversation ${done + 1} of ${total}…`)
      },
    })
    // Cancelled: the words were set by Cancel, or the list is gone.
    if (!result || controller.signal.aborted) return
    setRunning(false)
    if (!result.ok) {
      setStatus('')
      setError(`Nothing was downloaded. ${REASONS[result.code]}`)
      return
    }
    download(result.value, format)
    const { conversations, notExported } = result.value
    const missed = notExported.length
    setStatus(
      `Download started: ${conversations.length} of ${conversations.length + missed} conversations.` +
        (missed ? ' The file lists what is missing.' : ''),
    )
  }

  return (
    <div className="export">
      <p className="message-status">Export all. The file is not encrypted.</p>
      {running ? (
        <button
          type="button"
          className="button"
          onClick={() => {
            current.current?.abort()
            setRunning(false)
            setStatus('Export cancelled.')
          }}
        >
          Cancel export
        </button>
      ) : (
        <>
          <button type="button" className="button" disabled={disabled} onClick={() => void start('markdown')}>
            Export as Markdown
          </button>
          <button type="button" className="button" disabled={disabled} onClick={() => void start('json')}>
            Export as JSON
          </button>
        </>
      )}
      {/* Always present, so that a new message is announced. */}
      <p className={status ? 'message-status' : 'visually-hidden'} role="status" aria-label="Export status">
        {status}
      </p>
      {error && (
        <p className="save-status save-status-failed" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
