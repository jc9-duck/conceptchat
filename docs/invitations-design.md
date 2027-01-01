# Invitations and access requests (#238): design

**Status: proposed. Stages 1 and 2 of the [build order](#staged-build-order) are built (#234), with the invite list in `terraform.tfvars`; nothing else is.** AWS, Google and OpenTofu pages were read on 2026-12-29. Nothing was run against AWS or Google. See [Unverified](#unverified).

It builds on [option D](automatic-user-setup-design.md) (#234): one key for each person, guarded by a tag our sign-in code adds. The owner [chose one key per person, set up automatically](https://github.com/jc9-duck/conceptchat/issues/234), starting with a one-account test of the tag.

## In short

- **Keep option D: each invite is one deploy.** No key is made at run time, and the backend gets no KMS, Cognito or S3 permission.
- **Inviting is one command** on your computer. It records the person, runs the deploy (you still approve the plan) and prints a message to send them.
- **Invitations carry no secret.** The message holds the site address. Only the invited Google address gets in.
- **Request access is a single-use link that expires.** It only adds a request for you to approve. It never lets anyone in.
- **Every person has a small record** with a status: requested, invited, active or removed.
- New cost: about USD 1 a month per invited person ([more after key rotations](automatic-user-setup-design.md#cost-removal-migration-and-size)). Nothing else is billed while idle.

## Flow

```text
you know their Google address            you do not
            │                                  │
            │                  request-link ──> you send https://<site>/request#<token>
            │                                  │ they type their Google address
            │                                  ▼
            │                        record: requested ──> you: deny (deleted)
            ▼                                  │
        you: invite <address>  <── you: approve
            │  writes the invite, runs deploy: key + permissions
            ▼
     record: invited ──> you send the site address
            │  first Google sign-in
            ▼
     record: active (saving and memory work) ──> you: remove ──> record: removed
```

## Deploy at invite, or keys at run time?

| | Approve without a deploy | What the backend gains | Extra cost |
| --- | --- | --- | --- |
| **D (recommended)** | No | DynamoDB writes to one new table (below) | None beyond the invited person's key |
| Spare keys, handed out from the table | Yes | D's, plus the sign-in functions read the table to decide who gets in. No KMS permission | About USD 1 to 3 a month for each spare, used or not |
| Keys made at run time | Yes | `kms:CreateKey` on `*`, plus tagging, alias and possibly policy writes. [IAM conditions](https://docs.aws.amazon.com/kms/latest/developerguide/conditions-kms.html) limit some settings of a new key, but none found limits what its policy says | Per key, plus teardown of keys OpenTofu does not know |

A deploy for each of a few people is cheap effort, and every new key and permission shows in a plan you read. If that becomes a nuisance, move to spare keys, not run-time key creation.

## Invitations

- **The list.** `invited_users = { "user-3" = "<address>" }` in an ignored `infra/dev/invited.auto.tfvars.json`, which OpenTofu [loads by itself](https://opentofu.org/docs/language/values/variables/) and the command can edit safely. It sets who may sign in and which key is theirs.
- **The limit.** At most 10 addresses can sign in (raised by #228, in the variable and in the pre-sign-up function).
- **Delivery.** Recommended: you copy the message into whatever you already use. Sending email would need [Amazon SES](https://docs.aws.amazon.com/ses/latest/dg/request-production-access.html): a verified sender, and until AWS grants production access it sends only to verified addresses.
- **Who the owner is.** Whoever can run the commands with your AWS sign-in. There is no admin page and no admin role in the app. A page would need both, and still could not deploy.
- **Google.** The app asks only for `openid email profile`. For that, [Google says](https://support.google.com/cloud/answer/15549945) a project in Testing needs no test user entry and authorizations do not expire after 7 days. Its [100-user cap](https://support.google.com/cloud/answer/7454865) is for unapproved sensitive or restricted scopes. So there is nothing to do in Google for each person.

## Request access

A hidden address alone is not access control: links get forwarded and saved. So:

| Limit | How |
| --- | --- |
| Only people you gave a link | 256 random bits, made by your command. The table holds only its hash |
| Once, and not for long | One conditional write consumes it. Expires after 7 days (configurable) |
| Not logged on the way | The token is after `#`, which browsers do not send to the server. The page sends it in the request body, which is not logged |
| No flooding the list | One request per link, and at most 10 unused links (configurable) |
| No information back | The same reply for a good, wrong, used or expired link. You tell the person if nothing arrived |
| Throttled | Its own low limit, about 1 request each 10 seconds. API Gateway limits are [targets, not guarantees](https://docs.aws.amazon.com/apigateway/latest/developerguide/api-gateway-request-throttling.html), and are not a spending cap. Junk traffic is billed by use |

- **The address is only a claim.** Approve it only if you recognize it. Approval admits whoever signs in to Google with that verified address, nobody else.
- **No notice is sent.** You sent the link, so run the list command. An email alert can come later.
- **What it buys you.** Over asking them to reply with their address, not much: one list to approve from. Build it last.

## The user record

A new on-demand DynamoDB table, `openchat-dev-users`, with one item per person. It is a register, **not the authority**: the invite list and Cognito decide who gets in, so a wrong or altered record grants nothing. It cannot live in the conversations table, which is keyed by `sub` (unknown before first sign-in) and refuses writes from anything but the user's own session.

| Status | Item key | Holds | Written by |
| --- | --- | --- | --- |
| (unused link) | `link#<hash>` | expiry | Your command |
| requested | `link#<hash>` | address, date, expiry | The request function, once |
| invited | slot, such as `user-3` | date | Your command |
| active | slot | adds `sub` and date | A post confirmation function at first sign-in |
| removed | slot | dates, `sub` until their data is deleted | Your command |

- **Approving** moves a request to a slot item and deletes the request. **Denying** deletes it.
- **First sign-in.** Cognito calls [post confirmation for a new federated user](https://docs.aws.amazon.com/cognito/latest/developerguide/cognito-user-pools-working-with-lambda-triggers.html). The function may only update items in this table and write its logs. It changes `invited` to `active`, and on any error it logs a code and lets the sign-in continue. A stub exists even before this, from the invite.
- **The request function** may only update `link#` items (an IAM leading-key condition) and write its logs. It cannot touch anyone's record.
- **The browser, chat and conversations functions** get no access. The pre-token function keeps only its logs.
- **Existing users** get a record from a one-time command.

## Removing someone

`remove` blanks their address but keeps the slot name, runs the deploy, disables and signs out their Cognito user, and marks the record `removed`. Issued tokens work for [up to 15 minutes](../infra/README.md#removing-access).

Their saved data, memories and key stay until you delete them by hand (#224), and the key bills until then. The record keeps the `sub` so you can find the data. After deleting it, drop the `sub` and keep the item, so the slot is never reused.

## Personal data

| Where | What | How long |
| --- | --- | --- |
| Request item | Address | Until you approve or deny. Otherwise expires 14 days after it was sent; DynamoDB [deletes expired items within a few days](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/TTL.html) |
| Person's record | Slot, `sub`, status, dates. No address or name | Kept, as above |
| Invite file, OpenTofu state, sign-in functions' settings | Invited addresses | Until removed. Older state versions are kept |
| Cognito | Address, name, picture address | Until you delete the user |

No point-in-time recovery, and no address or token in any log. The request page says what it stores and for how long.

## Cost and budgets

- Each invited person: a KMS key, about USD 1 a month, USD 3 after two yearly rotations, used or not. An unused existing slot (such as `user-2`, if you are not keeping it for #145) costs nothing extra.
- The table, two functions and one route are billed by use. No new alarm, email service or firewall.
- Chat limits stay shared: one person can use everyone's daily allowance (#160). Each account also has a one-time [spending budget](../infra/README.md#spending-budgets-228) (#228, built), in its own table rather than in this record.

## Staged build order

1. **Tag test** with one account: trust policy first, then the trigger.
2. **Option D**: invite list, pre-token function, key and bucket policies, limit of 10. Invite by editing the file and deploying.
3. **Records and commands**: table, post confirmation function, `invite`, `list`, `remove`, backfill.
4. **Request link**: route, `/request` page, `request-link`, `approve`, `deny`.
5. **Only if wanted**: email, alerts, spare keys.

Each stage updates the runbook, threat model, cost page and ADR 0001 where it changes them.

## Decisions for the owner

| # | Decision | Recommended |
| --- | --- | --- |
| 1 | Keep one deploy per invite (option D). | Yes |
| 2 | Approve and invite by command on your computer, with no admin page. | Yes |
| 3 | Send invitations and links yourself, with no email service. | Yes |
| 4 | Allow up to 10 people. | Yes |
| 5 | Request links: one use, 7 days, and build them last. | Yes |
| 6 | Keep a removed person's data and key until you delete them. | Yes |

## Unverified

- That STS accepts the tag claim from a Cognito token. AWS documents the [one-string claim format](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_session-tags.html) and the [pre-token trigger](https://docs.aws.amazon.com/cognito/latest/developerguide/user-pool-lambda-pre-token-generation.html), not the two together for our setup. Stage 1 settles it.
- That post confirmation runs for our Google sign-ups. The federated trigger table lists it, but the [trigger's own page](https://docs.aws.amazon.com/cognito/latest/developerguide/user-pool-lambda-post-confirmation.html) describes only password-style confirmation. If it does not run, the sign-in record stays `invited`, and the `list` command can fill it from Cognito.
- The leading-key condition on `link#` items has not been tried.
- Your Google project's current audience and publishing status were not looked at. A work or school account may still be blocked by its own administrator.
- The limits (10 people, 7 and 14 days, the throttle) are proposals, not measurements.
