/**
 * The deployed version (#151). infra/deploy.sh sets these three public values
 * from Git; any other build, such as `npm run dev`, has none of them.
 */
export function Version() {
  const version = import.meta.env.VITE_APP_VERSION
  const commit = import.meta.env.VITE_APP_COMMIT
  const date = import.meta.env.VITE_APP_COMMIT_DATE

  if (!commit) return <span className="version">Development build</span>
  return (
    <span className="version" title={date ? `Committed ${date}` : undefined}>
      {version ? `v${version}` : 'Unknown version'} · {commit.slice(0, 7)}
    </span>
  )
}
