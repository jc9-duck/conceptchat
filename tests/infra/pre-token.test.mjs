// #234: tests for the pre-token trigger that tags invited users. No dependencies:
//   node --test tests/infra/pre-token.test.mjs
// Every address here is a reserved example address.
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';

import { decide, handler } from '../../infra/dev/functions/pre-token.mjs';

const CLAIM = 'https://aws.amazon.com/tags/principal_tags/openchat_slot';
const invited = JSON.stringify({ 'user-3': 'Third@Example.com', 'user-4': 'fourth@example.com' });
const mapped = JSON.stringify(['mapped-sub']);

function event({ attributes, ...overrides } = {}) {
  return {
    version: '1',
    triggerSource: 'TokenGeneration_HostedAuth',
    userName: 'Google_100000000000000000001',
    request: {
      userAttributes: { sub: 'new-sub', email: 'third@example.com', email_verified: 'true', ...attributes },
    },
    response: { claimsOverrideDetails: null },
    ...overrides,
  };
}

let logged;
const realLog = console.log;

beforeEach(() => {
  logged = [];
  console.log = (line) => logged.push(line);
  process.env.INVITED_USERS = invited;
  process.env.MAPPED_SUBS = mapped;
});

afterEach(() => {
  console.log = realLog;
  delete process.env.INVITED_USERS;
  delete process.env.MAPPED_SUBS;
});

test('an invited address gets its slot, as one string claim', async () => {
  const output = await handler(event());

  assert.deepEqual(output.response.claimsOverrideDetails, { claimsToAddOrOverride: { [CLAIM]: 'user-3' } });
});

test('a token refresh is tagged too', async () => {
  const output = await handler(event({ triggerSource: 'TokenGeneration_RefreshTokens' }));

  assert.equal(output.response.claimsOverrideDetails.claimsToAddOrOverride[CLAIM], 'user-3');
});

test('a mapped sub is never tagged, even if its address is invited', async () => {
  const output = await handler(event({ attributes: { sub: 'mapped-sub' } }));

  assert.deepEqual(output, event({ attributes: { sub: 'mapped-sub' } }));
  assert.deepEqual(logged, ['{"tag":"none","reason":"mapped"}']);
});

const refused = [
  ['another address', { attributes: { email: 'other@example.com' } }, 'not_invited'],
  ['an unverified address', { attributes: { email_verified: 'false' } }, 'email_unverified'],
  ['no address', { attributes: { email: undefined } }, 'email_missing'],
  ['a look-alike address', { attributes: { email: 'th\u0130rd@example.com' } }, 'email_missing'],
  ['no sub', { attributes: { sub: undefined } }, 'sub_missing'],
  ['another provider', { userName: 'SignInWithApple_1' }, 'wrong_provider'],
  ['a local user', { userName: 'third@example.com' }, 'wrong_provider'],
];
for (const [name, overrides, reason] of refused) {
  test(`no tag for ${name}`, () => {
    assert.deepEqual(decide(event(overrides), invited, mapped), { reason });
  });
}

test('no tag when an address matches two slots', () => {
  const twice = JSON.stringify({ 'user-3': 'third@example.com', 'user-4': 'THIRD@example.com' });

  assert.deepEqual(decide(event(), twice, mapped), { reason: 'not_invited' });
});

test('no tag when the settings are missing or malformed', () => {
  for (const [a, b] of [[undefined, mapped], [invited, undefined], ['[]', mapped], ['null', mapped], [invited, '{}'], ['x', mapped]]) {
    assert.deepEqual(decide(event(), a, b), { reason: 'not_configured' });
  }
});

test('it never throws, so sign-in carries on', async () => {
  const broken = event();
  broken.response = null;

  assert.equal(await handler(broken), broken);
  assert.equal(logged.at(-1), '{"tag":"none","reason":"failed"}');
  assert.equal(await handler(undefined), undefined);
});

test('logs carry no address, username or sub', async () => {
  await handler(event());

  assert.deepEqual(logged, ['{"tag":"set","reason":"tagged"}']);
});
