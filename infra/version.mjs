// #151, #251: the deployed version, computed from Git. Prints one line of JSON,
// {"version":"<major>.<minor>.<patch>","commit":"<full SHA>","date":"YYYY-MM-DD"}, for
// deploy.sh to stamp into the build. Anything Git cannot answer is null.
//
// Each first-parent commit since the commit named in version-baseline, on main
// one for each merged pull request, moves the number. Up to PATCH_FROM each one
// raised <minor>. After it, one raises <patch>, unless a commit it brings in has
// the line "Release: minor", which raises <minor> and resets <patch>. The line
// "Release: major" raises <major> and resets both; <major> stays 0 until then,
// and only the owner decides to add it (#42).
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// 0.48.0, the last number counted as one minor for each merge.
const PATCH_FROM = '2a37bb1ebbcd68951706fef396ecbbe1a151b66d'

function versionNumber(git, baseline, patchFrom) {
  // A shallow clone can lack the branch commits that carry the marker.
  if (git('rev-parse', '--is-shallow-repository') === 'true') return null

  // Newest first, so a commit's position is the number of commits since it.
  // Position 0 of the baseline is the baseline itself, which has no number.
  const line = git('rev-list', '--first-parent', 'HEAD').split('\n')
  const sinceBaseline = line.indexOf(baseline)
  if (sinceBaseline <= 0) return null

  const later = line.slice(0, Math.max(line.indexOf(patchFrom), 0))
  let major = 0
  let minor = sinceBaseline - later.length
  let patch = 0
  for (const commit of later.reverse()) {
    // The commit itself and, for a merge, everything it brings in.
    const messages = git('log', '--format=%B', `${commit}^1..${commit}`)
    if (/^Release: major\s*$/m.test(messages)) {
      major += 1
      minor = 0
      patch = 0
    } else if (/^Release: minor\s*$/m.test(messages)) {
      minor += 1
      patch = 0
    } else {
      patch += 1
    }
  }
  return `${major}.${minor}.${patch}`
}

export function computeVersion(cwd, baseline, patchFrom = PATCH_FROM) {
  const git = (...args) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 }).trim()

  try {
    const [commit, seconds] = git('log', '-1', '--format=%H %ct', 'HEAD').split(' ')
    return {
      version: versionNumber(git, baseline, patchFrom),
      commit,
      date: new Date(Number(seconds) * 1000).toISOString().slice(0, 10),
    }
  } catch {
    return { version: null, commit: null, date: null }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const here = dirname(fileURLToPath(import.meta.url))
  const baseline = readFileSync(join(here, 'version-baseline'), 'utf8').trim()
  console.log(JSON.stringify(computeVersion(here, baseline)))
}
