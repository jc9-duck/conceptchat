import { versionLabel } from './versionLabel'

/**
 * The deployed version (#151). infra/deploy.sh sets these three public values
 * from Git; any other build, such as `npm run dev`, has none of them.
 */
export function Version() {
  const commit = import.meta.env.VITE_APP_COMMIT
  const date = import.meta.env.VITE_APP_COMMIT_DATE

  if (!commit) return <span className="version">{versionLabel()}</span>
  return (
    <span className="version" title={date ? `Committed ${date}` : undefined}>
      {versionLabel()}
    </span>
  )
}
