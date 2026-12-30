// Closed until opened, and absent until a request has failed (#233).
import { useSyncExternalStore } from 'react'
import { CopyButton } from '../components/CopyButton'
import { versionLabel } from '../versionLabel'
import { getFailures, reportOf, subscribeFailures } from './log'

export function Diagnostics() {
  const failures = useSyncExternalStore(subscribeFailures, getFailures)
  if (!failures.length) return null
  const report = reportOf(versionLabel(), failures)

  return (
    <details className="diagnostics">
      <summary>Recent errors ({failures.length})</summary>
      <p>
        The last failed requests to this app’s server, without their contents. This list stays in this tab until the page
        reloads or closes, and goes nowhere unless you copy it.
      </p>
      <pre tabIndex={0}>{report}</pre>
      <CopyButton label="Copy report" getText={() => report} />
    </details>
  )
}
