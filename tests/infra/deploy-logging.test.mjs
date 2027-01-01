// #176: deploy.sh applies nothing while Bedrock model invocation logging is on,
// or when it cannot tell. It runs a copy of the script against pretend tools, so
// no AWS, OpenTofu or npm is used.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('../../infra/deploy.sh', import.meta.url))
const stamp = '{"version":"0.0.1","commit":"abc1234def","date":"2026-01-01"}'

const tools = {
  git: `case "$*" in
  "branch --show-current") echo main ;;
  "rev-parse "*) echo abc1234def ;;
esac`,
  npm: '',
  aws: `echo "aws $*" >>"$CALLS"
case "$1 $2" in
  "bedrock get-model-invocation-logging-configuration")
    [ -z "$AWS_FAILS" ] || { echo "AccessDeniedException" >&2; exit 254; }
    echo "$LOGGING" ;;
esac`,
  tofu: `echo "tofu $*" >>"$CALLS"
case "$2" in
  output) if [ "$3" = "-raw" ]; then echo https://example.test; else echo '{}'; fi ;;
  plan) : >infra/dev/deploy.tfplan; exit "$PLAN_CODE" ;;
  show) echo "$SHOWN" ;;
esac`,
  curl: `case "$*" in
  *version.json) printf '%s' '${stamp}' ;;
  *) printf 200 ;;
esac`,
}

// Runs `bash infra/deploy.sh --yes` in a pretend checkout.
function deploy(t, { logging = 'null', awsFails = '', planCode = '2', region = 'eu-west-1' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'deploy-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const folder of ['bin', 'infra/dev', 'src/api/dist', 'src/web/dist']) {
    mkdirSync(join(root, folder), { recursive: true })
  }
  copyFileSync(script, join(root, 'infra/deploy.sh'))
  writeFileSync(join(root, 'infra/isolate.sh'), '')
  writeFileSync(join(root, 'infra/version.mjs'), `console.log('${stamp}')\n`)
  writeFileSync(join(root, 'infra/backend.hcl'), '')
  symlinkSync(process.execPath, join(root, 'bin/node'))
  for (const [name, body] of Object.entries(tools)) {
    writeFileSync(join(root, 'bin', name), `#!/bin/bash\n${body}\n`)
    chmodSync(join(root, 'bin', name), 0o755)
  }
  const calls = join(root, 'calls')
  writeFileSync(calls, '')
  const run = spawnSync('/bin/bash', ['infra/deploy.sh', '--yes'], {
    cwd: root,
    encoding: 'utf8',
    env: {
      PATH: `${join(root, 'bin')}:/usr/bin:/bin`,
      HOME: root,
      CALLS: calls,
      LOGGING: logging,
      AWS_FAILS: awsFails,
      PLAN_CODE: planCode,
      SHOWN: JSON.stringify({ variables: region ? { aws_region: { value: region } } : {} }),
      TF_VAR_use_custom_domain: 'false',
    },
  })
  return {
    ...run,
    calls: readFileSync(calls, 'utf8'),
    planLeft: existsSync(join(root, 'infra/dev/deploy.tfplan')),
  }
}

const applied = (run) => /^tofu \S+ apply/m.test(run.calls)

test('applies when logging is off, and asks about the Region in the plan', (t) => {
  const run = deploy(t)
  assert.equal(run.status, 0, run.stderr)
  assert.ok(applied(run))
  assert.match(run.calls, /^aws bedrock get-model-invocation-logging-configuration --region eu-west-1 /m)
})

for (const [name, options, message] of [
  ['logging is on', { logging: 'object' }, /is on in eu-west-1, so nothing was applied/],
  ['the call fails', { awsFails: '1' }, /could not tell.*eu-west-1.*\n.*bedrock:GetModelInvocationLoggingConfiguration/],
  ['the answer is empty', { logging: '' }, /could not tell/],
  ['the plan names no Region', { region: '' }, /could not read the Region/],
]) {
  test(`applies nothing when ${name}, even with --yes`, (t) => {
    const run = deploy(t, options)
    assert.equal(run.status, 1, run.stdout)
    assert.match(run.stderr, message)
    assert.ok(!applied(run), run.calls)
    assert.ok(!run.planLeft, 'the saved plan was left behind')
  })
}

test('stops on logging with nothing to change too', (t) => {
  const run = deploy(t, { planCode: '0', logging: 'object' })
  assert.equal(run.status, 1, run.stdout)
  assert.match(run.stderr, /invocation logging is on/)
})

test('a failed plan is still reported as one', (t) => {
  const run = deploy(t, { planCode: '1' })
  assert.match(run.stderr, /deploy: plan failed/)
  assert.ok(!applied(run))
})
