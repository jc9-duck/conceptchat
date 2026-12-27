// #151: the deployed version, computed from Git. Prints one line of JSON,
// {"version":"0.<minor>.0","commit":"<full SHA>","date":"YYYY-MM-DD"}, for
// deploy.sh to stamp into the build. Anything Git cannot answer is null.
//
// <minor> is the number of first-parent commits since the commit named in
// version-baseline, which on main is one for each merged pull request.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export function computeVersion(cwd, baseline) {
  const git = (...args) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 }).trim()

  try {
    const [commit, seconds] = git('log', '-1', '--format=%H %ct', 'HEAD').split(' ')
    // Newest first, so the baseline's position is the number of commits since it.
    // A shallow clone that stops short of the baseline does not list it, and a
    // position of 0 is the baseline itself, which has no number.
    const minor = git('rev-list', '--first-parent', 'HEAD').split('\n').indexOf(baseline)
    return {
      version: minor > 0 ? `0.${minor}.0` : null,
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
