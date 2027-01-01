// #38: the only lifecycle rule on saved conversations removes unfinished
// uploads. It reads infra/dev/conversations.tf, with no AWS or OpenTofu.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const source = readFileSync(new URL('../../infra/dev/conversations.tf', import.meta.url), 'utf8')
const blocks = source.match(/^resource "aws_s3_bucket_lifecycle_configuration" [\s\S]*?^}$/gm) ?? []

test('saved conversations have one lifecycle configuration', () => {
  assert.equal(blocks.length, 1)
})

test('it removes unfinished uploads after 7 days', () => {
  assert.match(blocks[0], /abort_incomplete_multipart_upload\s*{\s*days_after_initiation\s*=\s*7\s*}/)
  assert.match(blocks[0], /status\s*=\s*"Enabled"/)
})

test('it expires and moves no saved object or version', () => {
  assert.doesNotMatch(blocks[0], /expiration|transition/)
})
