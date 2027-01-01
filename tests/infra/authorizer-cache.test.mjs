// #312: both API authorizers must not cache, from the first apply on. This reads
// infra/dev/api.tf and runs its command against a pretend AWS CLI: no AWS or
// OpenTofu is used.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

const config = readFileSync(new URL('../../infra/dev/api.tf', import.meta.url), 'utf8')
// A top-level block, from its header to the brace in the first column.
const block = (type, name) => config.match(new RegExp(`^resource "${type}" "${name}" \\{\\n[\\s\\S]*?^\\}`, 'm'))[0]
const patch = block('terraform_data', 'authorizer_no_cache')

test('the command turns the cache off for the authorizer it is given', (t) => {
  const bin = mkdtempSync(join(tmpdir(), 'authorizer-test-'))
  t.after(() => rmSync(bin, { recursive: true, force: true }))
  writeFileSync(join(bin, 'aws'), '#!/bin/sh\nprintf "%s\\n" "$@"\n')
  chmodSync(join(bin, 'aws'), 0o755)

  const command = JSON.parse(patch.match(/command = (".*")$/m)[1])
  const run = spawnSync('/bin/sh', ['-c', command], {
    encoding: 'utf8',
    env: { PATH: bin, REGION: 'eu-west-1', API_ID: 'api1', AUTHORIZER_ID: 'auth1' },
  })
  assert.equal(run.status, 0, run.stderr)
  assert.equal(
    run.stdout.trim().split('\n').join(' '),
    'apigateway update-authorizer --region eu-west-1 --rest-api-id api1 --authorizer-id auth1 ' +
      '--patch-operations op=replace,path=/authorizerResultTtlInSeconds,value=0 ' +
      '--query authorizerResultTtlInSeconds --output text',
  )
})

test('it runs for each new authorizer, before the API is deployed', () => {
  assert.match(block('aws_api_gateway_authorizer', 'cognito'), /authorizer_result_ttl_in_seconds = 0\n/)
  assert.match(patch, /for_each = local\.apis\n/)
  assert.match(patch, /triggers_replace = \[aws_api_gateway_authorizer\.cognito\[each\.key\]\.id\]/)
  assert.match(block('aws_api_gateway_deployment', 'main'), /depends_on = \[\n +terraform_data\.authorizer_no_cache,/)
})
