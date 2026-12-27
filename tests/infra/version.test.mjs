import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { computeVersion } from '../../infra/version.mjs'

const root = mkdtempSync(join(tmpdir(), 'openchat-version-'))
after(() => rmSync(root, { recursive: true, force: true }))

// Fixed identity and dates, and none of the machine's own Git settings.
Object.assign(process.env, {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
  GIT_COMMITTER_DATE: '2026-12-27T23:30:00-04:00',
})

const repo = join(root, 'repo')
const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
const commit = (message) => git('commit', '--allow-empty', '-m', message)
const head = () => git('rev-parse', 'HEAD')

/** A pull request: several commits on a branch, merged with a merge commit. */
function merge(branch) {
  git('switch', '-c', branch)
  commit(`${branch} 1`)
  commit(`${branch} 2`)
  git('switch', 'main')
  git('merge', '--no-ff', '-m', `Merge ${branch}`, branch)
  return head()
}

execFileSync('git', ['init', '-q', '-b', 'main', repo])
commit('before')
commit('baseline')
const baseline = head()
const first = merge('first')
const second = merge('second')

const at = (revision) => {
  git('switch', '--detach', revision)
  const result = computeVersion(repo, baseline)
  git('switch', 'main')
  return result
}

test('two merges in a row give consecutive minor numbers, whatever each branch holds', () => {
  assert.equal(at(first).version, '0.1.0')
  assert.equal(at(second).version, '0.2.0')
})

test('the same commit always gives the same answer, with the commit date in UTC', () => {
  assert.deepEqual(at(first), { version: '0.1.0', commit: first, date: '2026-12-28' })
  assert.deepEqual(at(first), at(first))
})

test('the baseline itself and anything older have no number', () => {
  assert.equal(at(baseline).version, null)
  assert.equal(at(`${baseline}~1`).version, null)
})

test('a shallow clone that does not reach the baseline has no number', () => {
  const shallow = join(root, 'shallow')
  execFileSync('git', ['clone', '-q', '--depth', '1', pathToFileURL(repo).href, shallow], { stdio: 'ignore' })
  assert.deepEqual(computeVersion(shallow, baseline), { version: null, commit: second, date: '2026-12-28' })
})

test('a copy without Git history has no version, commit, or date', () => {
  const plain = mkdtempSync(join(root, 'plain-'))
  process.env.GIT_CEILING_DIRECTORIES = root
  assert.deepEqual(computeVersion(plain, baseline), { version: null, commit: null, date: null })
  delete process.env.GIT_CEILING_DIRECTORIES
})
