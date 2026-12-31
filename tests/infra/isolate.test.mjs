// #177: what a dependency sees while deploy.sh installs and builds.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../..', import.meta.url))

// Runs `code` in src/web the way deploy.sh runs a build, from a pretend home
// directory that holds pretend AWS files and a session in the environment.
function isolated(t, code) {
  const home = mkdtempSync(join(tmpdir(), 'isolate-test-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  mkdirSync(join(home, '.aws'))
  writeFileSync(join(home, '.aws', 'credentials'), 'pretend')
  writeFileSync(join(home, 'elsewhere'), 'pretend')
  const run = spawnSync(
    '/bin/bash',
    ['infra/isolate.sh', 'src/web', `PRETEND_HOME=${home}`, 'node', '-e', code],
    {
      cwd: root,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        HOME: home,
        AWS_PROFILE: 'pretend',
        AWS_SECRET_ACCESS_KEY: 'pretend',
        AWS_SHARED_CREDENTIALS_FILE: join(home, 'elsewhere'),
        TF_VAR_google_client_secret: 'pretend',
      },
    },
  )
  return { ...run, home }
}

test('the build gets none of the caller environment', (t) => {
  const run = isolated(t, 'console.log(JSON.stringify(process.env))')
  assert.equal(run.status, 0, run.stdout)
  const env = JSON.parse(run.stdout.split('\n').find((line) => line.startsWith('{')))
  assert.deepEqual(
    Object.keys(env).filter((name) => /^(AWS|TF)_/.test(name)),
    [],
  )
  assert.notEqual(env.HOME, run.home)
})

test('a failed command fails the script', (t) => {
  assert.equal(isolated(t, 'process.exit(3)').status, 3)
})

test('on macOS the build cannot read AWS files or write outside its output', { skip: process.platform !== 'darwin' }, (t) => {
  const stray = join(root, 'src', 'web', 'isolate-test-stray')
  t.after(() => rmSync(stray, { force: true }))
  const run = isolated(
    t,
    `const fs = require('node:fs')
     const attempt = (name, act) => { try { act(); console.log(name, 'allowed') } catch (e) { console.log(name, e.code) } }
     attempt('credentials', () => fs.readFileSync(process.env.PRETEND_HOME + '/.aws/credentials'))
     attempt('named-file', () => fs.readFileSync(process.env.PRETEND_HOME + '/elsewhere'))
     attempt('infra', () => fs.readFileSync('../../infra/deploy.sh'))
     attempt('source', () => fs.writeFileSync('isolate-test-stray', ''))`,
  )
  assert.equal(run.status, 0, run.stdout)
  for (const name of ['credentials', 'named-file', 'infra', 'source']) {
    assert.match(run.stdout, new RegExp(`^${name} EPERM$`, 'm'))
  }
  assert.equal(existsSync(stray), false)
})
