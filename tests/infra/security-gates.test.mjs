// #6: what the CI security gates rely on, and the response headers set outside
// the functions. Reads files only: node --test tests/infra/security-gates.test.mjs
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')
const workflows = readdirSync(new URL('../../.github/workflows', import.meta.url)).map((name) => ({
  name,
  text: read(`.github/workflows/${name}`),
}))

test('every action is pinned to a full commit', () => {
  for (const { name, text } of workflows) {
    for (const [, used] of text.matchAll(/^\s*(?:- )?uses:\s*(\S+)/gm)) {
      assert.match(used, /@[0-9a-f]{40}$/, `${name}: ${used}`)
    }
  }
})

test('no workflow runs with a pull request’s target, and each states its permissions', () => {
  for (const { name, text } of workflows) {
    assert.doesNotMatch(text, /pull_request_target/, name)
    assert.match(text, /^permissions:/m, name)
    assert.doesNotMatch(text, /write-all/, name)
  }
})

test('the downloaded tools are checked before they run', () => {
  const checks = read('.github/workflows/security-checks.yml')
  assert.match(checks, /SHA256: [0-9a-f]{64}\n/)
  assert.match(checks, /sha256sum -c/)
  assert.match(checks, /bridgecrew\/checkov:[\d.]+@sha256:[0-9a-f]{64}/)
})

test('the accepted IaC findings name one resource and check each', () => {
  const { failed_checks: files } = JSON.parse(read('infra/.checkov.baseline'))
  assert.ok(files.length)
  for (const { file, findings } of files) {
    for (const { resource, check_ids: ids } of findings) {
      assert.ok(file.startsWith('/') && resource && ids.length, file)
    }
  }
  assert.doesNotMatch(read('.github/workflows/security-checks.yml'), /--skip-check|--soft-fail/)
})

test('the site sends its security headers', () => {
  const source = read('infra/dev/functions/security-headers.js').replaceAll(/\$\{\w+\}/g, '')
  const { headers } = runInNewContext(`${source};handler({ response: { headers: {} } })`)
  assert.equal(headers['cross-origin-opener-policy'].value, 'same-origin')
  for (const feature of ['camera', 'microphone', 'geolocation', 'payment', 'usb']) {
    assert.ok(headers['permissions-policy'].value.includes(`${feature}=()`), feature)
  }
  // The copy buttons need the clipboard.
  assert.doesNotMatch(headers['permissions-policy'].value, /clipboard/)
})

test('answers API Gateway writes itself carry the same headers as the functions', () => {
  const api = read('infra/dev/api.tf')
  const local = api.match(/api_security_headers = \{([^}]*)\}/)[1]
  const set = Object.fromEntries(
    [...local.matchAll(/"([\w-]+)"\s*=\s*"([^"]*)"/g)].map(([, name, value]) => [name.toLowerCase(), value]),
  )
  const functions = read('src/api/src/http.ts').match(/securityHeaders[^=]*=\s*\{([^}]*)\}/)[1]
  assert.deepEqual(
    set,
    Object.fromEntries([...functions.matchAll(/'([\w-]+)': '([^']*)'/g)].map(([, name, value]) => [name, value])),
  )
  // Every preflight and gateway response takes them.
  for (const text of [api, read('infra/dev/conversations.tf')]) {
    const blocks = text.split(/^resource /m).filter((block) =>
      /^"aws_api_gateway_(method_response|integration_response|gateway_response)"/.test(block),
    )
    assert.ok(blocks.length)
    for (const block of blocks.filter((block) => block.includes('Access-Control-Allow-Origin'))) {
      assert.match(block, /local\.api_security_headers/, block.split('\n')[0])
    }
  }
})
