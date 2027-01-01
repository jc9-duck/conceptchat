// #234: the shape of the policies for invited users, and that the ones for
// mapped users are as they were. This reads the text of infra/dev: no AWS or
// OpenTofu is used, and nothing is evaluated. The plan is the real check.
//   node --test tests/infra/invited-policies.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const read = (name) => readFileSync(new URL(`../../infra/dev/${name}`, import.meta.url), 'utf8')
const conversations = read('conversations.tf')
// A top-level block, from its header to the brace in the first column, with
// runs of spaces joined so that formatting does not matter.
const block = (config, type, name) =>
  config.match(new RegExp(`^resource "${type}" "${name}" \\{\\n[\\s\\S]*?^\\}`, 'm'))[0].replace(/ +/g, ' ')

const role = block(conversations, 'aws_iam_role', 'conversation_data')
const dataPolicy = block(conversations, 'aws_iam_role_policy', 'conversation_data')
const key = block(conversations, 'aws_kms_key', 'conversation')
const bucket = block(conversations, 'aws_s3_bucket_policy', 'conversations')

test('mapped users: trusted and given their key by sub, as before', () => {
  assert.match(role, /Action = "sts:AssumeRoleWithWebIdentity"\n/)
  assert.match(role, /:sub" = length\(local\.conversation_subs\) > 0 \? values\(local\.conversation_subs\) : \["unmapped"\]/)
  assert.match(key, /contains\(keys\(local\.conversation_subs\), each\.key\) \? \[\{\n Sid = "OwnerSessionOnly"/)
  assert.match(key, /:sub" = local\.conversation_subs\[each\.key\] \}/)
  assert.match(bucket, /Resource = "\$\{aws_s3_bucket\.conversations\[0\]\.arn\}\/users\/\$\{sub\}\/\*"/)
})

test('invited users: a tagged token is trusted only for a listed slot and this app', () => {
  assert.match(role, /length\(local\.tag_slots\) == 0 \? \[\] : \[\{/)
  assert.match(role, /Action = \["sts:AssumeRoleWithWebIdentity", "sts:TagSession"\]/)
  assert.match(role, /"aws:RequestTag\/openchat_slot" = sort\(local\.tag_slots\)/)
  assert.equal(role.match(/:aud" = aws_cognito_user_pool_client\.web\[0\]\.id/g).length, 2)
})

test('invited users: the data stays limited to the token’s own sub', () => {
  assert.doesNotMatch(dataPolicy, /openchat_slot|PrincipalTag/)
  assert.equal(dataPolicy.match(/\$\$\{\$\{local\.issuer_host\}:sub\}/g).length, 3)
})

test('invited users: their key and folder writes need their own slot tag', () => {
  assert.match(key, /contains\(local\.tag_slots, each\.key\) \? \[\{/)
  assert.match(key, /"aws:PrincipalTag\/openchat_slot" = each\.key/)
  assert.match(bucket, /StringEquals = \{ "aws:PrincipalTag\/openchat_slot" = slot \}/)
  assert.match(bucket, /kms-key-id" = local\.conversation_key_arns\[slot\] \}/)
})

test('a pinned or bring-your-own slot is never tagged', () => {
  assert.match(
    conversations.replace(/ +/g, ' '),
    /local\.conversation_slots\[slot\]\.sub == null && local\.conversation_slots\[slot\]\.kms_key_arn == null/,
  )
})

test('keys are capped and kept, and a slot remembers its first address', () => {
  assert.match(key, /prevent_destroy = true/)
  assert.match(key, /length\(local\.conversation_own_keys\) <= var\.max_user_keys/)
  const slot = block(conversations, 'terraform_data', 'invited_slot')
  assert.match(slot, /ignore_changes = \[input\]/)
  assert.match(slot, /prevent_destroy = true/)
})

test('the trigger may only write its logs, and is attached only when needed', () => {
  const trigger = read('pre-token.tf')
  assert.match(block(trigger, 'aws_iam_role_policy', 'pre_token'), /Action = \["logs:CreateLogStream", "logs:PutLogEvents"\]\n/)
  assert.equal(trigger.match(/resource "aws_iam_role_policy/g).length, 1)
  assert.match(read('cognito.tf'), /for_each = length\(local\.tag_slots\) > 0 \? \[1\] : \[\]/)
})
