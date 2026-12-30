// #234 test only: add the session tag claim to the ID token of two made-up
// users, on sign-in and on refresh. A third user gets none.
const SLOTS = { 'tagtest-a': 'slot-a', 'tagtest-b': 'slot-b' }
const TAGS = 'https://aws.amazon.com/tags'

export const handler = async (event) => {
  const slot = Object.hasOwn(SLOTS, event.userName) ? SLOTS[event.userName] : null
  if (!slot) return event

  if (event.version === '1') {
    // One string claim per tag.
    event.response.claimsOverrideDetails = {
      claimsToAddOrOverride: { [`${TAGS}/principal_tags/openchat_slot`]: slot },
    }
  } else {
    // The nested form, which needs the V2_0 event.
    event.response.claimsAndScopeOverrideDetails = {
      idTokenGeneration: {
        claimsToAddOrOverride: { [TAGS]: { principal_tags: { openchat_slot: [slot] } } },
      },
    }
  }
  return event
}
