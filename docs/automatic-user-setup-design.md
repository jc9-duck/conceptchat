# Saving and memory for new users (#234): design

**Status: option D is built, with pinning (#234). It is deployed to the owner's copy (version 0.59.1, 2027-01-01) with nobody invited, so it has not been tried with an invited user.** The owner chose one key per person on 2026-12-29, and accepted option D's weaker key check for invited users on 2027-01-01, after the [tag test](../infra/tag-test/README.md) passed every check ([record](https://github.com/jc9-duck/conceptchat/issues/234)). [What was built](#what-was-built) says where it differs from the proposal below, which is kept as written. AWS facts were read from AWS's documentation and price page on 2026-12-29. What could not be confirmed is listed under [Unverified](#unverified).

## What was built

- **Invite:** add `"user-3" = "<address>"` to `invited_users` and deploy once ([runbook](../infra/README.md#add-a-tester)). The address may sign in, the slot gets a key, and saving works at the first sign-in.
- **The tag:** [`pre-token.mjs`](../infra/dev/functions/pre-token.mjs) adds `openchat_slot` to the ID token of a Google sign-in with a verified address that matches exactly one slot. The trigger is attached to the pool only while a slot needs it. It never throws, and its role may only write its logs.
- **Pinning (optional):** later, put their `sub` in the same slot in `conversation_users`. Their key then checks `sub`, as before #234, and the trigger stops tagging them. It is the same key, so nothing moves. Nothing requires this step.
- **Mapped users:** their trust, key and bucket statements are unchanged. A mapped `sub` is never tagged.
- **Slots:** `terraform_data.invited_slot` keeps a hash of each slot's first address, and the plan fails if the slot is given to another. A removed person keeps their line, with `null`.
- **Cap:** `max_user_keys`, 10 by default, counts every slot with a key, removed people included. Sign-in stays limited to 10 addresses.
- **Checked:** the tag test (a separate test pool, not the app), unit tests of the trigger and of key selection, and tests that read the policy text. The OpenTofu expressions have only been through `tofu validate`; the first plan evaluates them. The bucket rule that tests the tag has not been tried.

## In short

- Today a new user chats at once, but saving and memory need their `sub` in `conversation_users` and a second deploy.
- **Recommended: make the key when the person is invited (option D).** You add one line with their address and deploy once. Saving and memory work at their first sign-in.
- It keeps one key per user and gives the app no new AWS permission.
- One thing changes in [ADR 0001](adr/0001-zero-data-retention.md): an invited user's key policy checks a tag in their sign-in token, not their `sub`.
- Cost: about USD 1 a month for each invited person.
- Sign-in was limited to two addresses when this was written; #228 raised the limit of `allowed_sign_in_emails` to 10.

## The options

| | What it is | In one line |
| --- | --- | --- |
| A | Key created at first sign-in | The app gets permission to create keys and write their policies |
| B | Spare keys made ahead, claimed at first sign-in | You pay for empty keys |
| C | One shared key for new users | Cheapest and smallest, but no key of their own |
| D | Key made at invite, matched by a token tag | **Recommended** |

In all four, the data role's policy still limits S3 and DynamoDB to the folder and entries of the token's `sub`. The chat and conversations functions still have no access of their own to saved data. Nothing is stored by default, only a user's session can write or delete, and versioning and delete work as today.

### What a user and the owner see

| | New user | Owner, for each new person |
| --- | --- | --- |
| A | Saving works after a short setup at first sign-in | Allow the address and deploy (the allowlist is deploy-time today) |
| B | Works at first sign-in | Allow the address and deploy, while spare keys last |
| C | Works at first sign-in | Allow the address and deploy |
| D | Works at first sign-in | Add one line and deploy |

Avoiding that one deploy would mean moving the allowlist into stored data that something can edit at run time. None of these options does that. The issue asks for no `conversation_users` edit and no *second* deploy.

### New AWS permissions and resources

| | Needed |
| --- | --- |
| A | A new function that may call `kms:CreateKey` (on `*`), `kms:TagResource` and `kms:CreateAlias`, and also `kms:PutKeyPolicy` unless it skips KMS's lockout check. A table mapping `sub` to key. A limit on keys, enforced in our code |
| B | Spare keys in OpenTofu, a table of claims, and a function that claims. Claiming needs either `kms:PutKeyPolicy` on the spare keys, or the tag method of D |
| C | One key. No new runtime permission |
| D | One pre-token-generation function with **no** permissions except its own logs. `sts:TagSession` in the data role's trust policy. One key for each invited slot |

A and C must drop the list of `sub` values from the data role's trust policy, or something must edit it at run time. They would trust any signed-in user of the pool, so the sign-up allowlist becomes the only gate on who gets a session.

### What happens to ADR 0001's guarantees

| Guarantee | A | B | C | D |
| --- | --- | --- | --- | --- |
| The backend cannot use one user's access for another | Weaker: our code writes key policies | **Broken** if claiming rewrites policies; kept with tags | Kept | Kept |
| AWS checks who may use a key | By `sub`, written by our code | By `sub` or tag | By `sub` in the encryption context | By tag, set by our trigger |
| One key per user | Kept | Kept | **Lost** for new users | Kept |
| A write into a user's folder must use that user's key | **Lost** for new users: the bucket policy cannot name keys made later | Kept with tags | Changes to "the shared key" | Kept |
| Bring your own key | Kept | Kept | Kept, as the exception | Kept |

- **A.** Whoever may call `CreateKey` sets the key's first policy, and [can give themselves use of it](https://docs.aws.amazon.com/kms/latest/developerguide/create-keys.html). No [KMS condition key](https://docs.aws.amazon.com/kms/latest/developerguide/conditions-kms.html) was found that limits what that policy says. The function would still have no access to S3 or the table, but the second lock on new users' data would be only as good as its code.
- **B with policy rewriting.** `kms:PutKeyPolicy` on pool keys lets that function rewrite the policy of a key someone already uses.
- **C.** One key policy can serve everyone by matching the [encryption context to a policy variable](https://docs.aws.amazon.com/kms/latest/developerguide/conditions-kms.html): our `sub` field for direct calls, and the [object ARN](https://docs.aws.amazon.com/AmazonS3/latest/userguide/UsingKMSEncryption.html) (`users/<sub>/*`) for S3. Users stay apart, but you cannot disable or destroy one person's key, and losing the one key loses everyone's data.

### Cost, removal, migration and size

Each [KMS key](https://aws.amazon.com/kms/pricing/) is USD 1 a month, USD 2 after its first rotation and USD 3 after its second and from then on. Our keys rotate yearly. Keys pending deletion are not billed. The first 20,000 requests a month are free. Today's two keys cost USD 2 a month, idle or not. Other costs (the functions, small tables) are by use and round to nothing at this size.

| | New cost each month | At idle | Removed user's key | Existing users and data | Build |
| --- | --- | --- | --- | --- | --- |
| A | USD 1 to 3 per person who has signed in | Same | Stays and bills until deleted by our code or by hand. Teardown must find keys OpenTofu does not know | Keys stay in OpenTofu; new table holds only new users | Large |
| B | USD 1 to 3 per key, used **or not** | All spares | Stays. A used key should not be given to someone else | As D | Medium to large |
| C | USD 1 to 3 once, for any number of new users | The one key, plus today's two | Nothing to delete. Their data cannot be made unreadable on its own | Keep their own keys, so nothing is re-encrypted | Small |
| D | USD 1 to 3 per invited person | Same | Stays and bills until you delete it | No change for a mapped user; nothing re-encrypted | Small to medium |

## Recommended: option D

```text
you: invited_users = { "user-3" = "<address>" }, then deploy
          │
          ├──> KMS key for user-3; its policy allows only sessions tagged openchat_slot = user-3
          └──> sign-in functions learn: this address may sign in, and is user-3

sign-in ──> Cognito ──> our pre-token function adds the tag claim ──> signed ID token
request ──> our function ──> STS checks the token, the session carries the tag ──> AWS checks the key
```

- **The tag.** The [pre-token-generation trigger](https://docs.aws.amazon.com/cognito/latest/developerguide/user-pool-lambda-pre-token-generation.html) adds the claim `https://aws.amazon.com/tags/principal_tags/openchat_slot` to the ID token, on sign-in and on every refresh. STS turns it into a [session tag](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_session-tags.html). The one-string form of the claim works with the trigger's basic event version.
- **Matching.** By the address, and only when Cognito marks it verified. Users cannot edit their own attributes: that [needs a scope](https://docs.aws.amazon.com/sdk-for-python/v4/reference/clients/cognito-identity-provider/operations/update_user_attributes/) (`aws.cognito.signin.user.admin`) the app client does not grant.
- **Trust policy.** One statement for today's mapped `sub` values, as now. One for tokens that carry a listed slot. Both allow `sts:TagSession`.
- **Key and bucket policies.** A new slot's key policy and its bucket rule test `aws:PrincipalTag/openchat_slot`.
- **The app.** It reads the slot from the token only to pick the key. A wrong or forged value is refused by STS or KMS.
- **Limit.** At most 10 users, configurable. Much beyond that, Lambda's 4 KB of settings and S3's [20 KB bucket policy](https://docs.aws.amazon.com/AmazonS3/latest/userguide/Welcome.html) need a different design.

**What gets weaker, plainly.** Today two AWS rules test the same `sub`: the data policy and the key policy. For an invited user the key policy would test a slot that our trigger assigned. A faulty trigger could give one person another's slot, and so use of their key. It could **not** give them the other's data: the data policy still tests `sub`, which the trigger [cannot change](https://docs.aws.amazon.com/cognito/latest/developerguide/user-pool-lambda-pre-token-generation.html). An administrator can change the trigger, as they can change policies today. Also, if the trigger [fails or times out](https://repost.aws/knowledge-center/cognito-lambda-trigger-errors), sign-in and token refresh fail for everyone, chat included.

**Removing someone.** Remove their address (keeping the slot name), and disable and sign out the user as [today](../infra/README.md#removing-access). The key and data stay. To stop paying, delete the key by hand (removing it from OpenTofu first, since it is protected): after a [7 to 30 day wait](https://docs.aws.amazon.com/kms/latest/APIReference/API_ScheduleKeyDeletion.html) their data is unreadable for good. Never give a used slot name to another person. Tracked with #224.

**Existing users.** A slot with a `sub` in `conversation_users` works exactly as now: same key, policy and data. A slot that has a key but no `sub` (the unused second one) is matched by adding its address to `invited_users`. A bring-your-own key still needs the `sub`, because its owner writes its policy.

**Build.** The new function and its tests, `invited_users` and the raised sign-in limit, the trust, key and bucket policies, reading the slot in `session.ts`, the smoke scripts, and docs (ADR 0001, threat model, cost, runbook). No web change. #232 still covers what an unmapped user sees.

**Order.** First prove the tag with a [throwaway test](../infra/tag-test/README.md), away from the live user pool. Then deploy the trust policy before the trigger, because a tagged token is refused by a role without `sts:TagSession`.

## Decisions for the owner

| # | Decision | Recommended |
| --- | --- | --- |
| 1 | Use option D, so an invited user's key is guarded by a tag our sign-in code adds instead of by their `sub`. | Yes |
| 2 | Accept that inviting someone still takes one added line and one deploy. | Yes |
| 3 | Accept about USD 1 a month for each invited person, rising to USD 3 after two years, whether or not they use it. | Yes |
| 4 | Raise the number of people who can sign in from 2 to a configurable 10. | Yes |
| 5 | Keep a removed person's key and data until you delete them by hand. | Yes |
| 6 | Run a one-account live test of the tag before the rest is built. | Yes |

If USD 1 per person matters more than a key each, choose C.

## Unverified

The [tag test](../infra/tag-test/README.md) is meant to settle the first two. It has not been run.

- **That STS accepts the tag claim from a Cognito user pool token.** AWS documents the claim format and the trigger separately, and an [AWS blog](https://aws.amazon.com/blogs/security/saas-tenant-isolation-with-abac-using-aws-sts-support-for-tags-in-jwt/) shows Cognito with the nested form, which needs the version 2 trigger event (our Essentials plan has it). The one-string form from Cognito has not been tried. The nested form is the fallback.
- That a session tag reaches the key check on the calls S3 makes for us. The `sub` condition did in the [live test](../infra/README.md#live-smoke-test); a tag has not been tried.
- C's policy variable in a key policy with our Cognito `sub` has not been tried.
- That no IAM condition can limit a new key's policy (A) rests on the pages linked above, not on every AWS control.
- The size limit of 10 and the build sizes are estimates.
