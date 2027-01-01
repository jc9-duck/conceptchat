// #234: Cognito pre-token-generation trigger. For an invited user who is not yet
// mapped to a sub, it adds the session tag that their KMS key's policy asks for,
// on sign-in and on every refresh. Anyone else gets their token unchanged.
//
// It never throws, so that a fault here cannot stop sign-in, and it logs only a
// reason code: never an address, username, sub, or the event.

const CLAIM = 'https://aws.amazon.com/tags/principal_tags/openchat_slot';

// Printable ASCII only, as in pre-sign-up.mjs.
function normalize(email) {
  if (typeof email !== 'string' || !/^[!-~]+@[!-~]+$/.test(email)) return null;
  return email.toLowerCase();
}

// INVITED_USERS is {"user-3":"address"} and MAPPED_SUBS is ["sub"], both set by
// OpenTofu. Anything else gives no tag.
export function decide(event, rawInvited, rawMapped) {
  let invited;
  let mapped;
  try {
    invited = JSON.parse(rawInvited);
    mapped = JSON.parse(rawMapped);
  } catch {
    return { reason: 'not_configured' };
  }
  if (typeof invited !== 'object' || invited === null || Array.isArray(invited) || !Array.isArray(mapped)) {
    return { reason: 'not_configured' };
  }

  // Federated usernames are "<provider>_<subject>"; case can vary.
  if (!/^google_./i.test(event?.userName ?? '')) return { reason: 'wrong_provider' };

  const attributes = event.request?.userAttributes ?? {};
  if (typeof attributes.sub !== 'string' || attributes.sub === '') return { reason: 'sub_missing' };
  // A mapped user's key is checked against their sub, never against a tag.
  if (mapped.includes(attributes.sub)) return { reason: 'mapped' };

  const email = normalize(attributes.email);
  if (!email) return { reason: 'email_missing' };
  if (String(attributes.email_verified).toLowerCase() !== 'true') return { reason: 'email_unverified' };

  const slots = Object.keys(invited).filter((slot) => normalize(invited[slot]) === email);
  if (slots.length !== 1 || !/^user-[0-9]+$/.test(slots[0])) return { reason: 'not_invited' };

  return { reason: 'tagged', slot: slots[0] };
}

export async function handler(event) {
  try {
    const { reason, slot } = decide(event, process.env.INVITED_USERS, process.env.MAPPED_SUBS);
    console.log(JSON.stringify({ tag: slot ? 'set' : 'none', reason }));
    if (slot) {
      // Version 1 of the event: one string claim, added to the ID token only.
      event.response.claimsOverrideDetails = { claimsToAddOrOverride: { [CLAIM]: slot } };
    }
  } catch {
    console.log(JSON.stringify({ tag: 'none', reason: 'failed' }));
  }
  return event;
}
