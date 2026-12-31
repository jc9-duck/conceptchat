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
function merge(branch, message = `${branch} 2`) {
  git('switch', '-c', branch)
  commit(`${branch} 1`)
  commit(message)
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

// From here on a merge is a patch unless it says otherwise (#251).
const fix = merge('fix')
const feature = merge('feature', 'feature 2\n\nRelease: minor\n\nCo-Authored-By: Test <test@example.com>')
const later = merge('later', 'docs: say what "Release: minor" does')
commit('direct')
const direct = head()

// The owner's marker for 1.0.0 and later (#42).
const mentioned = merge('mentioned', 'docs: say what "Release: major" does')
const major = merge('major', 'release\n\nRelease: minor\nRelease: major\n\nCo-Authored-By: Test <test@example.com>')
const afterFix = merge('after-fix')
const afterFeature = merge('after-feature', 'after-feature 2\n\nRelease: minor')
commit('next major\n\nRelease: major')
const nextMajor = head()

const at = (revision) => {
  git('switch', '--detach', revision)
  const result = computeVersion(repo, baseline, second)
  git('switch', 'main')
  return result
}

test('two merges in a row give consecutive minor numbers, whatever each branch holds', () => {
  assert.equal(at(first).version, '0.1.0')
  assert.equal(at(second).version, '0.2.0')
})

test('after the change-over a merge raises the patch number', () => {
  assert.equal(at(fix).version, '0.2.1')
})

test('a marked commit in a merge raises the minor number and resets the patch, once', () => {
  assert.equal(at(feature).version, '0.3.0')
  assert.equal(at(later).version, '0.3.1')
  assert.equal(at(direct).version, '0.3.2')
})

test('only the marker alone on a line raises the major number, resetting the others, once', () => {
  assert.equal(at(mentioned).version, '0.3.3')
  assert.equal(at(major).version, '1.0.0')
  assert.equal(at(afterFix).version, '1.0.1')
  assert.equal(at(afterFeature).version, '1.1.0')
  assert.equal(at(nextMajor).version, '2.0.0')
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
  assert.deepEqual(computeVersion(shallow, baseline), { version: null, commit: nextMajor, date: '2026-12-28' })
})

test('a shallow clone that does reach the baseline has no number either', () => {
  const shallow = join(root, 'deep-shallow')
  // Every first-parent commit back to the baseline, and not the one before it.
  const depth = String(Number(git('rev-list', '--first-parent', '--count', `${baseline}..HEAD`)) + 1)
  execFileSync('git', ['clone', '-q', '--depth', depth, pathToFileURL(repo).href, shallow], { stdio: 'ignore' })
  assert.equal(computeVersion(shallow, baseline, second).version, null)
})

test('a copy without Git history has no version, commit, or date', () => {
  const plain = mkdtempSync(join(root, 'plain-'))
  process.env.GIT_CEILING_DIRECTORIES = root
  assert.deepEqual(computeVersion(plain, baseline), { version: null, commit: null, date: null })
  delete process.env.GIT_CEILING_DIRECTORIES
})
