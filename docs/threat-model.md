# Threat model

What could go wrong with OpenChat, what stops it, and what does not (#37).

Written on 2026-12-28 from the code and OpenTofu on `main` at commit `2ed67cc`, not from the plan. It is a proof of concept's own review, not an independent audit (#168) or an IAM review (#38). Nothing was run against AWS to write it: "live" results below come from the repository's records.

The repository is public, so this page leaves out detail that would help someone attack a running copy. Report vulnerabilities as [SECURITY.md](../SECURITY.md) says.

## How to read the tables

| Tested | Meaning |
| --- | --- |
| **Live** | Tried against the deployed app and recorded |
| **Code** | An automated test covers it. It has not been tried live |
| **No** | Neither. The control is read from code or configuration only |

A test with simulated AWS shows what the code asks for, not what AWS enforces. The checks on the OpenTofu files (`conversations.test.ts`, "infrastructure") only match text.

Some code on `main` was not yet deployed according to the [README](../README.md#current-status): Markdown rendering, copy, regeneration, and the removal of the hand-picked model list. For those, "Code" is all there is.

## What is protected

- What people type and what models answer.
- Saved conversations.
- Sessions: access, ID and refresh tokens, and the temporary AWS credentials they unlock.
- Money: every model call is billed.
- The AWS account, the OpenTofu state (it holds the Google client secret and the allowed addresses), and the code that gets deployed.

## Who is trusted, and where the lines are

| Party | Trusted for | Not trusted for |
| --- | --- | --- |
| A stranger on the internet | Nothing | Everything |
| An approved user (one or two people) | Their own chats and saved data, within the caps | Another user's data; unlimited spending |
| Model output, and anything pasted into a chat | Nothing | Running code, loading content, choosing actions |
| The browser | Holding its own user's tokens | Naming a user, key, model setting or limit |
| The Lambda functions | Seeing plaintext while handling a request | Reaching saved data without the user's own token |
| The AWS account owner | Everything, in the end: they can change policies and code | |
| AWS, Google, npm and GitHub | Doing what they document | Not checked here |

Lines a request crosses: internet to CloudFront (the site), browser to Cognito and Google (sign-in), browser to API Gateway (the API), Lambda to Bedrock, DynamoDB, S3, KMS and STS, and the owner's computer to AWS (deployment).

## Sign-in and the allowlist

| Threat | What stops it today | What does not | Tested |
| --- | --- | --- | --- |
| Any Google user signs in | The pre-sign-up function denies unless the sign-up is from Google with a verified, listed address; a missing list or a failed function denies (`infra/dev/functions/pre-sign-up.mjs`, `tests/infra/pre-sign-up.test.mjs`) | It runs only when a user is created. Removing an address does not remove an existing user ([Removing access](../infra/README.md#removing-access)) | **Live** for one allowed and one unlisted account. Unverified email and removal: Code or No |
| Password sign-up or guessing | No local passwords: the app client offers only Google, and the SignUp API is off (`cognito.tf`) | Cognito cannot block federated sign-up by itself, so the function above is the control | **No** for the settings |
| A stolen authorization code or forged callback | PKCE (S256), `state` and `nonce`; exact callback addresses (`session.ts`, `auth.test.tsx`) | Cognito accepts PKCE but does not require it. `localhost` callbacks stay registered on the live app client for development | **Live** sign-in; the refusals are Code |
| An approved user's Google account is taken over | Google's own protection | The app adds no second factor and no sign-in alert | **No** |
| A removed or signed-out user keeps working | 15-minute access and ID tokens, rotating 7-day refresh token, revocation at sign-out (`cognito.tf`, `session.ts`) | An issued token stays valid until it expires, up to 15 minutes | Sign-out **Live**; refresh, ended session and two tabs are Code (#178) |

## The APIs

| Threat | What stops it today | What does not | Tested |
| --- | --- | --- | --- |
| Calling without a valid token | Cognito authorizer on every route but `/health` and preflight (`api.tf`, `conversations.tf`) | `/health` and preflight are open by design | **Live** (missing, malformed, expired, bad signature) |
| Using the wrong kind of token, or another app's | The route requires a scope, and the code requires an access token for this client (`claims.ts`, `handlers.test.ts`) | | ID token **Live**; another client is Code only |
| Naming another user in a request | Identity comes only from verified claims; unexpected fields are refused (`claims.ts`, `limits.ts`) | | **Code** |
| Another website calling the API in a user's browser | Each API allows one origin; tokens are sent as headers, not cookies (`http.ts`, `api.tf`) | CORS does not limit non-browser clients; tokens do | **Live** |
| Leaking detail in errors or logs | Fixed codes only; access logs hold no headers, bodies or addresses (`handle.ts`, `api.tf`, `chat.test.ts`) | | Access log **Live**; function logs are Code |
| Flooding the API | Per-method throttles (`api.tf`) | They are shared by everyone, so heavy traffic can affect real use, and they are [not a spending cap](cost.md#budgets-are-not-a-spending-cap). No WAF on the API (#36, #160) | **No** |

## Chat and its caps (denial of wallet)

| Threat | What stops it today | What does not | Tested |
| --- | --- | --- | --- |
| Endless chats | A shared daily and monthly count, taken before the model is called; if counting fails, nothing is called (`usage.ts`, `chat.test.ts`) | One user can use everyone's allowance. It counts chats, not money | **Code**; not live (#178) |
| One very expensive chat | 32 KB request, 20 messages, output limit set by the server, a price ceiling on offered models, 180-second timeout (`limits.ts`, `discovery.ts`, `api.tf`) | A reply that is stopped or abandoned still counts and may still be billed: [Lambda does not stop a streamed function when the client disconnects](https://docs.aws.amazon.com/lambda/latest/dg/configuration-response-streaming.html) | Limits **Code** |
| Choosing a model or setting the owner did not offer | Only a model and level from the last check; anything else is refused before counting (`handle.ts`, `discovery.test.ts`) | IAM is broader than the offered list: it allows each approved family (#179) | **Code** |
| Spending outside the cap | Only the daily model check and the owner's probe scripts call models otherwise (`model-check.tf`, AGENTS.md) | Their cost is not counted. Probes run with the owner's own rights | **No** |
| Nobody notices | Alarms on errors, throttles and chat volume; one account budget with email alerts | Alarms reach nobody until someone subscribes. Budgets only warn | Alarm delivery **No** (#178) |

A rough ceiling from the limits above: the largest chat is held to USD 0.01 in model charges, so 2,000 chats a month is about USD 20. It relies on AWS's price list being matched correctly, and on the assumption that a byte of input is at most one token. API, Lambda and log charges are separate ([cost.md](cost.md)).

## Saved conversations and per-user keys

| Threat | What stops it today | What does not | Tested |
| --- | --- | --- | --- |
| One user reads or changes another's data | Data is reachable only through a role unlocked by the caller's own ID token; its policy and each key policy test the token's `sub` (`conversations.tf`, `conversations.test.ts`) | **Two real users have never been tried** (#145) | **Live** with one user and a made-up second ID |
| A forged or swapped token | STS verifies the ID token, and its `sub` must match the access token's (`handle.ts`) | | **Live** |
| A bug in our function reaches data | Its own role may only write logs | While serving a request it holds the user's token and plaintext | Role **No**; refusals **Live** |
| An administrator reads saved data | Key policies give the account administration but not use; bucket and table refuse writes from anyone but a user session | The administrator can change those policies, the trust policy, or the code, and can delete or disable a key, which destroys access to the data. CloudTrail records changes; nothing alerts on them | Refusals **Live** |
| A stored copy is swapped or rolled back | A hash and version are sealed with the user's key; object versions are locked (`store.ts`) | Someone who can change the table policy could restore an older entry unnoticed | **Code** |
| "Delete" leaves a copy | Every version and the entry are removed and re-listed; no point-in-time recovery (`store.ts`) | A save racing a delete could leave an orphaned encrypted version (#180) | Delete **Live**; partial failures **Code** |
| Deleted or lost by mistake | `prevent_destroy` on keys, bucket and pool; table deletion protection | There is no backup. A lost key makes its data unreadable | **No** |
| An approved user skips the app's limits | Accepted in [ADR 0001](adr/0001-zero-data-retention.md): their own ID token gets credentials for their own data only | Through those credentials the app's size and count limits do not apply, so they can run up storage charges | Own-data limits **Live** |

### What the two keys do and do not show

There is one KMS key per user. This demonstrates separate keys, separate key policies and an audit trail of their use. It is **not** separation between two parties:

- Both keys are in the same account, under the same administrator, used through the same role and the same function.
- What keeps the users apart is the `sub` condition that AWS checks. An administrator can rewrite it.
- A compromised backend can use the tokens of people while they use it, until those tokens expire.
- The server sees plaintext. This is not end-to-end encryption.
- A user may name a key in their own account, which they can disable. A key from another account has not been tried.

## Zero Data Retention

With the toggle on, this app does not store messages or titles.

| Threat | What stops it today | What does not | Tested |
| --- | --- | --- | --- |
| The app writes content anyway | The chat role has no access to saved data, and the browser calls no save route (`chat.tf`, `saving.test.tsx`) | | **Code** |
| Content lands in logs | Fixed codes only; no error messages from Bedrock are logged | A change could add a log line; tests cover only today's paths | **Code** (#178) |
| Bedrock keeps content | No invocation logging is configured by this project; offered families are not on AWS's abuse-retention list (read 2026-12-28) | Neither account setting is enforced. AWS may store and review suspected child sexual abuse material whatever the setting (#176) | Logging checked once by hand, 2026-12-26 |
| People read more into the name | The app and ADR say what is still kept: sign-in record, request metadata, chat counts, CloudTrail key use | The browser still holds the conversation while the tab is open | **No** |

## Model discovery

| Threat | What stops it today | What does not | Tested |
| --- | --- | --- | --- |
| An unsuitable or costly model is offered | Approved families, exclusions, a price ceiling, and it must answer (`config/models.json`, `discovery.test.ts`, `models.test.ts`) | New models in a family arrive with no license or suitability review (#179) | **Code**; the no-hand-picked-list change was not yet deployed |
| Bad or missing data from AWS ends chat or widens the list | Previous results are kept; nothing is added without passing | The price ceiling is not re-applied to kept models if no candidate at all qualifies (#179) | **Code** |
| The stored list is tampered with | Only the check's role and account administrators can write it | | **No** |

## The web app, including model output

| Threat | What stops it today | What does not | Tested |
| --- | --- | --- | --- |
| Model output runs script or loads content | No raw HTML, no images, only `http`, `https` and `mailto` links (`Markdown.tsx`, `polish.test.tsx`) | | **Code** (#178) |
| Model output misleads the reader | Links open in a new tab and show their address on hover | A reply can still contain a convincing false link, fake instructions or harmful code. A link's address can carry text from the chat if clicked | **No** |
| Injected script steals a session | Strict Content Security Policy; access and ID tokens in memory only (`security-headers.js`, `session.ts`) | The refresh token is in `sessionStorage`. Script running in the page could read it and act as the user, including on their saved data. Error responses from CloudFront lack the policy | Policy **Live** (no console errors); no test |
| The site is framed, downgraded or its files read directly | Frame and transport headers; private bucket behind CloudFront (`frontend.tf`) | On the CloudFront address, TLS 1.0 is accepted | Custom domain **Live**; the other mode never deployed |
| A malicious dependency in the app or a function | Locked versions; CI installs from the lock files | No automated dependency or code scanning (#6) | **No**; `npm audit` clean on 2026-12-28 |

## Deployment and development

| Threat | What stops it today | What does not | Tested |
| --- | --- | --- | --- |
| Unreviewed code reaches `main` | A pull request is required, also for administrators; force pushes and deletion are blocked | No approval is required, and only the application checks are required to pass (#7) | Settings read 2026-12-28 |
| A coding agent merges, deploys or reads secrets | Rules in [AGENTS.md](../AGENTS.md); OpenCode also has permission rules | For Claude Code these are instructions, not technical limits, on a computer that also deploys | **No** |
| The wrong or a modified checkout is deployed | `deploy.sh` requires a clean, current `main` and shows the plan before applying | `--yes` skips the reading; the check is only as good as the reading | **No** automated test |
| A dependency runs with the owner's AWS rights | | `deploy.sh` installs and builds with the AWS session available (#177) | **No** |
| A pull request from a fork reaches secrets | Workflows get read-only access and no AWS credentials (`.github/workflows`) | One workflow uses a movable action tag (#177) | **No** |
| Secrets get into Git | Ignore rules; GitHub secret scanning and push protection are on | | **No** |
| State or saved plans expose secrets | Private, encrypted, versioned state bucket; `deploy.sh` removes its plan | Anyone allowed to read that bucket reads the secrets | **No** |
| A finder cannot report privately | `SECURITY.md` asks for private reporting | It was turned off in the repository settings (#175) | Checked 2026-12-28 |

## Tool support (#150): what it would add

Chat has no tools today. Tools change the model from something that only writes text into something that causes actions, so the review #150 requires should cover at least these.

| New threat | What the design needs | What exists to build on |
| --- | --- | --- |
| **Prompt injection**: a tool result, web page or pasted text tells the model to call another tool or send data out | Treat results as untrusted; a tool cannot widen its own permissions; the user approves each call and sees its exact input | Markdown rendering never loads content |
| Data leaves through a tool's input, to a server with its own retention rules | Off by default, chosen per conversation, naming where content goes | The Zero Data Retention notice, which would need new wording |
| **The browser forges history.** The chat route keeps nothing and trusts the turns it is sent, so it could be told a call was approved or a result came back | The server holds pending calls and results, or signs them; approval is checked on the server | Nothing. Today forged turns only affect the sender |
| A call to a server or tool that was not approved | An allowlist in the backend and in IAM, never taken from the browser or the model | The offered-model check is the same pattern |
| One user uses another's tool credentials | No credentials in the first version; later, keys resolved server-side per user | Token-derived identity |
| Loops that run up cost | A limit on calls per reply; every model call counts against the cap; size limits on results | The cap counts requests to chat, so each extra model call must be added |
| A tool that changes something runs twice or unasked | Read-only tools first; approval; no automatic retry | |
| Results in logs or saved conversations | Never log them; save only when the conversation is saved; a new saved part type | The saved format refuses parts that are not text |
| A server changes what its tool does or says | Pin the tool definitions that were reviewed | |
| A model that handles tools badly | Offer tools only to models that passed the [probe](tool-use-results.md), which had not been run | |

## Open follow-ups

| Issue | What |
| --- | --- |
| #145 | Test isolation with two real users. **The largest untested claim** |
| #6 | Secret, dependency, code and infrastructure scanning |
| #7 | Finish protecting `main` |
| #36, #160 | Abuse and spending controls |
| #175 | Turn on private vulnerability reporting |
| #176 | Check the Bedrock settings Zero Data Retention depends on |
| #177 | Keep AWS credentials away from install and build |
| #178 | Run the checks only tested in code |
| #179 | Tighten what discovery can offer and call |
| #180 | Delete racing a save |

## Keeping this current

Update it in the pull request that changes a control. Review it again before tool support (#150) is first deployed.
