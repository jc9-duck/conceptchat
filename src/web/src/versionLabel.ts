/**
 * The deployed version (#151). infra/deploy.sh sets these public values from
 * Git; any other build, such as `npm run dev`, has none of them.
 */
export function versionLabel() {
  const version = import.meta.env.VITE_APP_VERSION
  const commit = import.meta.env.VITE_APP_COMMIT
  if (!commit) return 'Development build'
  return `${version ? `v${version}` : 'Unknown version'} · ${commit.slice(0, 7)}`
}
