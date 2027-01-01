# ConceptChat API functions

The Lambda functions behind the REST API (F-16, F-17, F-29). Infrastructure: [`infra/dev/api.tf`](../../infra/dev/api.tf) and [`chat.tf`](../../infra/dev/chat.tf); runbook: [`infra/README.md`](../../infra/README.md#base-api-f-16-f-17).

| Route | Authorization | Answer |
| --- | --- | --- |
| `GET /health` | None | `{"status":"ok"}` |
| `GET /me` | Cognito access token | `{"sub":"..."}`, the caller's tenant identifier and nothing else |
| `GET /models` | Cognito access token | The models on offer, which may use tools, and the tool servers a user may turn on (see [Model check](#model-check)) |
| `POST /chat` | Cognito access token | The chosen model's reply, streamed (see [Chat](#chat)) |
| `GET /conversations` | Access and ID token | The caller's saved conversations (see [Saved conversations](#saved-conversations)) |
| `GET`, `PUT`, `DELETE /conversations/{id}` | Access and ID token | Read, save, [move](#projects), [rename](#titles-56) or [archive](#archive-61), or delete one |
| `GET`, `DELETE /memories` | Access and ID token | List the caller's memories, or delete them all (see [Memory](#memory)) |
| `PUT`, `DELETE /memories/{id}` | Access and ID token | Add or edit one, or delete it |
| `GET`, `PUT`, `DELETE /instructions` | Access and ID token | Read, save or delete the caller's [custom instructions](#custom-instructions) |
| `GET /projects` | Access and ID token | List the caller's [projects](#projects) |
| `PUT`, `DELETE /projects/{id}` | Access and ID token | Create or edit one, or delete it |

## Commands

Node.js 22 LTS. Run from `src/api`: `npm ci`, `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`. The build writes one bundled ES module per function to `dist/`, which OpenTofu zips. The chat, conversations, model list, and model check functions bundle the AWS SDK clients they use; the others have no dependencies.

## How a request is checked

1. API Gateway's Cognito authorizer checks the token's signature, issuer, and expiry, and, because the method requires the `openid` scope, that it is an access token. Failures are answered with 401 and never reach a function. The authorizer reports some of them, such as a bad signature, as access denied (403 by default), so the API overrides that gateway response to 401.
2. AWS does not document a client ID check for access tokens, so [`claims.ts`](src/claims.ts) requires `client_id` to be this app's client, `token_use` to be `access`, and a `sub`. Otherwise it answers 401.
3. Identity comes only from those claims. Nothing in headers, query, or body names a user.

A locally verified token stays valid until it expires (15 minutes), even if it was revoked at Cognito in the meantime.

Responses carry `Access-Control-Allow-Origin` from the API's stage variable, never from the request, and `Access-Control-Expose-Headers: x-amzn-RequestId` so that the web app's [error report](../web/README.md#error-report-233) can name the request. Functions log only fixed codes: never a prompt, a reply, a token, a claim, or an error message from AWS.

## Chat

Request body, and nothing else is accepted (no system prompt or token limit):

```json
{ "messages": [{ "role": "user", "content": "Hello" }], "model": "openai.gpt-oss-20b-1:0", "effort": "low" }
```

`"memory": true`, with the ID token in `X-Id-Token`, uses the caller's saved [memories](#memory). No memory text or other instruction is accepted from the browser.

`"instructions": true`, with the same header, uses the caller's saved [custom instructions](#custom-instructions). Their text is not accepted from the browser.

`model` and `effort` are optional. Without them the [default model](../../config/README.md#the-default-model) and Medium, or the closest level, apply. Both must be offered by the last [model check](../../config/README.md#daily-check); this is checked before the chat is counted. `effort` is refused for a model with no levels.

Turns start and end with the user and alternate. At most 20 messages, 4,000 characters for a user message, 20,000 for an assistant one, and 32 KB in all. No content is stored: the browser resends recent turns, so a user could alter earlier "assistant" text. That affects only their own chat.

**A title (#56).** The same route takes `{"title": {"user": "…", "reply": "…"}, "session": "<uuid>"}` (each at most 4,000 characters, `session` optional) and answers one JSON object: `{"title","model","effort","usage","costUsd"}`. The server picks the model: `TITLE_MODEL` if offered, else the cheapest offered, at its least effort. It passes the budget, the chat caps and the usage record first, as a reply does, and stops after `TITLE_TIMEOUT_MS`. Errors are `{"code"}`: 400, 402 `budget_used`, 429 (a cap), 502 (the model failed, timed out, or wrote nothing), 503 (`disabled`, or no model). The web app asks once, after the first saved exchange, and ignores any failure.

Success is status 200 with `application/x-ndjson`, one JSON object per line:

| Line | Meaning |
| --- | --- |
| `{"type":"memory","count":2}` | First, when memory was asked for: how many the model was given. `"unavailable":true` if some or all could not be read |
| `{"type":"instructions","applied":true}` | Before the reply, when instructions were asked for: whether the model was given them. `"unavailable":true` if they could not be read |
| `{"type":"delta","text":"..."}` | The next piece of the reply |
| `{"type":"done","stopReason":"..."}` | The reply finished |
| `{"type":"error","code":"..."}` | It failed partway; the status is already 200 |

A stream with neither `done` nor `error` is broken. A failure before the reply starts is an error status with `{"code":"..."}`:

| Status | Codes |
| --- | --- |
| 400 | `invalid_request` (including an unknown level), `model_unavailable` (not offered by the last check) |
| 402 | `budget_used` (what is left of the user's budget is less than the request could cost) |
| 401 | `unauthorized` (API Gateway's own 401 and 429 carry `message`, not `code`) |
| 429 | `day_limit`, `month_limit`, `throttled` |
| 500, 502 | `failed`, `model_unavailable` (Bedrock refused or did not find it), `broken` |
| 503, 504 | `disabled`, `unavailable` (also when the model list cannot be read), `timeout` |

Order of work: check the caller, then whether chat is on, then the body; read memory if asked; take the most the request could cost from the user's [spending budget](#spending-budgets) ([`budget.ts`](src/budget/budget.ts)); count the chat in DynamoDB ([`usage.ts`](src/chat/usage.ts)); unless the mode is `strict`, write the [usage record](#usage-records); then call Bedrock `ConverseStream` ([`model.ts`](src/chat/model.ts)). If the count cannot be written, the model is not called. Two chats at once can collide on the two count items; DynamoDB then cancels one transaction, having written nothing, and the SDK does not retry it. The function does, up to three more times with a short random wait (under 0.4 seconds in all), and only for that reason. If the counts are still busy, the answer is 429 `throttled` (try again), no model is called, and it is logged as `chat_refused: throttled`, so it raises no alarm. Reasoning output is discarded.

The final `done` event carries `"usage": {"inputTokens": 12, "outputTokens": 34}`, the counts Bedrock reports after the reply stops (cached input, if any were reported, counts as input), and `"costUsd"`, the server's estimate for this request with any searches in it. Both are left out when Bedrock does not report counts. Neither is logged.

The body may also hold `"session"`, a random ID in UUID form that groups usage records, and `"zdr"`, whether Zero Data Retention is on. Both go into the usage record only.

**Stop does not stop the model.** Lambda does not interrupt a streaming function when the client disconnects, so generation can continue, and be billed, up to the output limit. A stopped chat also counts toward the cap.

### Spending budgets

Each user has a one-time budget (#228, [runbook](../../infra/README.md#spending-budgets-228)). `BUDGET_TABLE` and `TESTER_BUDGET_USD` must both be set, or chat answers 503. The most a request could cost (every byte of input as a token, 1,000 more for what Bedrock adds, a full-length reply, and any approved search) is taken before anything is called; the unused part is given back before `done`, or when the request ends. With no token counts, the most is kept. `GET /models` adds `"budget": {"leftUsd": 4.99, "ofUsd": 5}` for the caller, and leaves it out for an exempt account.

The owner lists and changes budgets with `npm run budget -- <table name> <command>` ([`budget-admin.ts`](src/budget-admin.ts)).

### Usage records

[`audit/record.ts`](src/audit/record.ts) keeps one record per reply and a running total per user, without content ([what is kept](../../docs/data-kept.md)). Before any tool or model is called, it writes the most the request could cost, in one transaction; if that fails the answer is `503 unavailable` and `chat_failed: audit` is logged. Afterwards it lowers both to the real figure; if that fails, the higher one stays and `chat_audit: not_corrected` is logged. A reply that continues after tool approval carries its ID inside the server's signature, so it stays one record. An approval signed before this change is refused once, and the user asks again. `AUDIT_MODE=strict` writes nothing. Items are `sub` + `reply#<id>` (with `expiresAt`) and `sub` + `total`.

The owner reads them with `npm run usage -- <table name>`, run with AWS credentials ([`usage-report.ts`](src/usage-report.ts)).

### Tools

With `tools_enabled` (or `web_search_enabled`, [below](#web-search)), `POST /chat` also accepts `tools` (server IDs turned on) and `toolRun` (the half-finished reply, the user's decisions, and the server's signature), up to 64 KB with `toolRun` ([request and stream](../../docs/mcp-tools-design.md#request-and-stream)). The stream adds `tool_result` and `tool_calls` events, and `done` can carry `stopReason` `tool_use`, `tool_limit` or `tool_refused`. A model that has not passed the tool test is refused with `400 tools_unavailable`. A request that continues a reply answers 200 before the model is asked, so a refusal from the model then arrives as an `error` line.

The code is in [`chat/tool-loop.ts`](src/chat/tool-loop.ts). Only tools in [`config/`](../../config/README.md#tools) can be reached; at most 5 calls a reply; nothing runs without the user's decision; and each request is counted before anything runs. Arguments and results are never logged.

### Web search

With `web_search_enabled`, `tools` may also hold `web-search`, no memory is read for that request, and the model is told the current date and time (UTC) in the system text ([why](../../docs/web-search-design.md#the-date-and-time)). A search's `tool_result` carries `sources`, built by [`web-search.ts`](src/tools/web-search.ts) from the results, or `limit` when a search cap is reached ([contract](../../docs/web-search-design.md#the-contract)). Each search is counted per user per day and for everyone per month before it is sent. Queries, results, and AWS's error text are never logged.

Before that, [`domain-check.ts`](src/tools/domain-check.ts) checks the results' sites ([design](../../docs/web-search-design.md#the-check-of-the-sites-245)): a blocked result is dropped and counted in `dropped`, and a source that passed has `checked: true`. `npm run domains:check` runs the same check from your machine, with no AWS.

[`blocked.ts`](src/tools/blocked.ts) refuses a request that names a blocked site ([#262](../../docs/web-search-design.md#refusing-a-blocked-site-262)): `done` with `stopReason` `blocked_site` and `message`, before anything is counted or called.

## Model check

[`model-check.ts`](src/model-check.ts) is not behind the API. With tools or web search on it also tests tool use ([which models get tools](../../config/README.md#which-models-get-tools)). Scheduler and `deploy.sh --check-models` run it ([rules](../../config/README.md#daily-check)). `GET /models` answers, for any signed-in user:

```json
{ "checkedAt": "2026-12-28T09:00:00.000Z", "default": "openai.gpt-oss-20b-1:0",
  "added": [{ "id": "openai.gpt-oss-20b-1:0", "name": "OpenAI gpt-oss-20b", "provider": "OpenAI", "price": { "inputUsdPerMillion": 0.07, "outputUsdPerMillion": 0.3 }, "efforts": ["low", "medium", "high"] }],
  "released": { "openai.gpt-oss-20b-1:0": "2025-08-05T00:00:00.000Z" } }
```

`usageRecords` is `metadata` or `strict`, for the app's wording. With tools or web search on, a model that passed the tool test also has `"tools": true`. With tools on the body has `toolServers`, each with `id` and `name`; with web search on it has `"webSearch": true`, and search is not among the servers.

`default` is the [default model](../../config/README.md#the-default-model), or null when none is offered. `added` is every model on offer; `efforts` is left out for a model with no levels. `priceMissed` (1 or 2) is present only while the price list has no price for a model, and `price` is then the [last known one](../../config/README.md#a-price-missing-from-the-list). `released` is when models arrived on Bedrock, for ordering. `checkedAt` is null before the first check, and `added` is then empty. It answers 503 if the result cannot be read, and the app then says the list could not be loaded.

## Custom instructions

Who the user is and how they want replies written (#285, #298): one set per user, applied to every reply while it is on. `GET /instructions` answers `{"instructions":{"text","about","style","enabled","updatedAt","verified"},"limits":{"maxChars"}}`, with `instructions` null if none are saved. `text` is "How to reply", `about` is "About you", and `style` is `concise`, `detailed`, `plain` or `""` for none. `PUT` takes `{"text","about","style","enabled"}` to save the first time, and adds the `updatedAt` last seen to change them; a mismatch is `409 version_conflict`. At least one of the three must be set. `DELETE` removes them and needs no key. `text` and `about` together are at most `instruction_max_chars` (2,000 by default) and take the same characters a memory does. A `PUT` without `about` or `style`, as from a tab loaded before #298, keeps what is saved, if that verifies.

**Storage.** One item in the conversations table under the sort key `instructions`, with the fields and the switch encrypted with the user's key and signed as memories are, under a label of its own. It has `state: deleted` so that an earlier version of the app skips it instead of failing on it. A record from before #298 reads with no About you and no style. An earlier version reads `text` and the switch only, and a save from it drops the other two.

**In chat.** Read with the same read-only session as memory. The model is told them first, quoted, before the memory notes: About you, then the style's fixed sentence ([`instructions.ts`](src/chat/instructions.ts)), then How to reply, so that the user's own words win over a style. They take room inside the request limits: the oldest exchanges are left out until the messages and instructions fit, so the largest request, and with it the model price limit, is unchanged. **They are not read while web search is on**, as with memory. With a tool on, the model is told not to put them into a call or link, and the app does not make the reply's links clickable. If they cannot be read, the reply goes on without them and says so.

## Memory

Things the user asks to have remembered (#165), sent to the model with each message. **Only a request from the signed-in user to `/memories` writes one.** The chat route only reads, and the model and tools have no way to these routes.

`PUT /memories/{id}` takes `{"text":"..."}` to add one (`{id}` is a new lowercase UUID), or `{"text":"...","updatedAt":"..."}` to edit, with the `updatedAt` last seen. By default at most 20 memories of 500 characters ([settings](../../infra/README.md#memory-165)). Text with control, formatting or blank characters, such as direction overrides, is refused. A variation selector is accepted only as an emoji uses it (U+FE0E or U+FE0F), and the two joiners (U+200C, U+200D) are accepted. The check is made when a memory is saved. `GET` answers `{"memories":[{"id","createdAt","updatedAt","text","verified"}],"limits":{...}}`. Refusals use the codes below, and `not_verified`.

**Storage.** One item per memory in the conversations table, under a `memory#` sort key, with the text encrypted with the user's key. No object versions and no point-in-time recovery, so a delete removes every stored copy. Encryption and delete do not depend on Zero Data Retention.

**Signing.** The server signs each record (HMAC-SHA256, its own key) over the user, the record's ID, its dates, and the encrypted text. A record whose signature does not match is listed as `"verified": false`, can only be deleted, and is never sent to the model.

| A record that is | Result |
| --- | --- |
| Unsigned, or altered in its text or dates | Not verified |
| Copied from another user, or to another ID | Not verified |
| **Put back after it was deleted** | **Accepted: signing cannot stop this** |
| **Replaced by an earlier copy of itself** | **Accepted** |
| **Removed outside the app** | **Not noticed** |

Also not stopped: someone holding the user's session can add a memory through this API (it shows in the list), and whoever can read the function settings or the OpenTofu state holds the key and can forge one. This is tamper detection, not tamper proofing.

**In chat.** The function trades the ID token for a session narrowed to `dynamodb:Query`, `dynamodb:GetItem` and `kms:Decrypt`, checks signatures, and puts the text in the system prompt, oldest first. A model that takes no system message gets it before the first message instead. If memory cannot be read, the reply goes on without it and says so.

**"Remember this".** Every message, with memory or without, tells the model that it cannot save one and to point to **Add to memory** (#206). Without memories that note is all the system prompt holds, and a model that refuses it is asked again without it. A model may still not follow it.

## Projects

A named group of chats with instructions (#284). [The design](../../docs/projects-design.md) has the data model, routes, limits and threats. `PUT /projects/{id}` takes `{"name","instructions"}` to create one (`{id}` is a new lowercase UUID), with `updatedAt` added to edit. By default at most 20 projects, names of 60 characters and instructions of 2,000 (`project_max_count`, `instruction_max_chars`). A save (`PUT /conversations/{id}`) accepts `projectId`, kept from the first save only. To [move a saved chat](../../docs/projects-design.md#moving-a-chat-297), send `{"projectId": "<id>"}` or `{"projectId": null}` and nothing else to the same route.

`POST /chat` accepts `"project": "<id>"` with the ID token. The instructions are read with the same read-only session as memory, checked against their signature, and put in the system prompt. The reply starts with `{"type":"project","applied":true}`, or `false` if they could not be used. While web search is on they are not read. The conversation and the instructions together stay within the request's size limit, so the oldest exchanges are left out to make room ([`instructions.ts`](src/chat/instructions.ts)).

**Rolling back** to the version before projects: saved chats list as before, and projects stay in the table unused. A tab of the new web app cannot save a new chat into a project against the old API.

## Saved conversations

Infrastructure: [`conversations.tf`](../../infra/dev/conversations.tf). Design: [ADR 0001](../../docs/adr/0001-zero-data-retention.md). The [web app](../web/README.md#saving-and-zero-data-retention) calls them only when a user turns Zero Data Retention off, opens the saved list, or deletes.

Send the access token in `Authorization` and the ID token in `X-Id-Token`. The function trades the ID token for credentials limited to that user; its own role can reach no data.

`{id}` is a lowercase UUID that the caller chooses. `PUT` takes only this, with `version` 0 to create and otherwise the version last seen:

```json
{ "version": 0, "messages": [
  { "id": "<uuid>", "role": "user", "parts": [{ "type": "text", "text": "Hello" }] },
  { "id": "<uuid>", "role": "assistant", "parts": [{ "type": "text", "text": "Hi" }],
    "reply": { "status": "complete", "model": "qwen.qwen3-next-80b-a3b", "usage": { "inputTokens": 12, "outputTokens": 3 } } }
] }
```

The first message is the user's. Anything not listed here is refused.

### Titles (#56)

A conversation's title is the start of its first message until one is set. `PUT /conversations/{id}` also takes, alone, `{"title": "…"}` (the user's own) or `{"generatedTitle": "…"}`, each 1 to 60 characters. A generated title never replaces a title already set, by either; the answer `{"id","title"}` gives the title the conversation now has. Neither changes the version or date. The title is stored only in the entry's encrypted `sealed` field; the entry's `named` (`manual` or `generated`) tells a later save to keep it.

**Rolling back** to the version before titles: the next save of a conversation puts back the start of its first message.

### Archive (#61)

`PUT /conversations/{id}` also takes, alone, `{"archived": true}` or `{"archived": false}`, and answers `{"id","archived"}`. The flag is kept only inside the entry's encrypted `sealed` field, so the table does not show which conversations are archived. It needs one KMS decrypt and, if it changes, one encrypt; no content is read, and the version and date stay. A save writes `sealed` without it, so a saved conversation that is added to is restored. The list marks an archived one with `"archived": true`; one whose `sealed` field cannot be decrypted is listed unmarked. Reading, deleting and the saved limit treat it as any other. There is no search route: the [web app searches](../web/README.md#search-and-archive) what these routes return.

**Rolling back** to the version before archive: archived conversations are listed with the rest. The flag stays, until that conversation is next saved.

### Saved format (schema 2 to 5)

| Field | Rule |
| --- | --- |
| `role` | `user` or `assistant` |
| `parts` | 1 to 16, in order, each a text part `{ "type": "text", "text" }`, not empty, or for an assistant message a tool part (below). Without a tool part the text together is not blank. At most 4,000 characters of text for a user message or 64,000 for an assistant one |
| `id` | Optional UUID, unique in the conversation |
| `parentMessageId` | Optional `id` of an earlier message |
| `attempt` | Optional: `{ "number": 1 to 1000 }`. On a user message, which version of an [edited](#edited-messages-schema-5-60) message it is; the web app sets it only there and keeps what it opens. It does not set `parentMessageId` |
| `earlier` | Optional, user only: an edited message's other versions (below) |
| `reply` | Optional, assistant only. `status`: `complete` (also a reply cut at the length limit), `stopped`, or `failed`. `model`, optional `effort` (`none`, `low`, `medium`, `high`), optional `memories` (how many the model was given, 1 to 50), and optional `usage` with both `inputTokens` and `outputTokens`, whole numbers from 0 to 1,000,000 |

A **tool part** (#150) is one call and what came of it: `{ "type": "tool", "server", "tool", "input", "status", "result" }`, with `truncated: true` if the result was cut and `refused` (the reason) if it was not run.

| Field | Rule |
| --- | --- |
| `server`, `tool` | Names: letters, digits and hyphens (`tool` also `_`), at most 64 characters. Not checked against the configured servers, so a reply outlives its server |
| `input` | An object, at most 2 KB as JSON |
| `status` | `ran`, `denied` or `failed`. A call still waiting for approval is never saved |
| `result` | Text, may be empty, at most 8 KB as JSON; 25 KB for all of a reply's results |
| `refused` | At most 1,000 characters |

A **web search** (#242) is a tool part with `server` `web-search` and `tool` `WebSearch`. Its `result` must be `""`, so that no snippet is stored, and it must have `sources`: up to 10 of `{ "url", "title" }`, `http` or `https` with no user name, at most 1,000 and 200 characters, 8 KB together, counted in the 25 KB. No other tool part may have `sources`.

At most 5 tool parts in a reply. **A tool part is what the browser says**, like `reply`: shown as plain text, never used for permissions or limits, and never sent to a model again.

The heaviest reply (five calls at these limits and 8,000 characters of text) is about 43 KB, so the default request size holds **nine**; a save over it is refused whole and the earlier copy stays.

- **`reply` is what the browser says**, so it is display data only. No cap or bill reads it.
- **`model` must be in an [approved family](../../config/README.md#which-models-are-offered).** This is wider than what chat accepts, so that a reply outlives its model: this function does not read the model list, and an invented ID inside a family passes. Nothing calls it.
- **Schema 1** (`{ "role", "content" }`) objects are still read, returned as one text part each. Opening does not rewrite them; the next save adds a schema 2 version. `PUT` also still takes `content` in place of `parts`, for a tab loaded before this format.
- **Schema 3 is written only for a conversation with a tool part, schema 4 only for one with a web search, and schema 5 only for one with an edited message**; all others are still schema 2.
- An object with any other schema number is not returned (`500 failed`).

#### Edited messages (schema 5, #60)

`messages` is the conversation as last shown. An edited user message in it has `earlier`: a list of its other versions, each a list of messages that starts with that version's wording and holds everything that followed it. So titles and anything reading `messages` see one conversation. Each message in a version follows the rules above; an `id` is used once in the whole document, a `parentMessageId` names an earlier message on the same path, and a version's first message has no `earlier` of its own (later ones may). The deployment's message limit counts every version, and the size limit covers the whole request. Nothing in `earlier` is sent to a model.

**Rolling back** to the version before schema 5: conversations with an edited message stay listed and can be deleted, but cannot be opened until it is deployed again. A tab loaded before edits that opens one afterwards (only possible if another tab saved it) would drop the earlier versions when it next saves; reload such tabs after deploying. Earlier saved object versions still hold them until the conversation is deleted.

**Rolling back** to the version before delete markers (#214): see [ADR 0001](../../docs/adr/0001-zero-data-retention.md#consequences). Saved conversations are unaffected.

**Rolling back** to the version before memory (#165): it refuses to save a conversation whose replies record `memories`.

**Rolling back** to the version before schema 4: conversations with a web search stay listed and can be deleted, but cannot be opened until it is deployed again.

**Rolling back** to the version before schema 3: only conversations that used a tool are affected. They stay listed and can be deleted, but cannot be opened until schema 3 is deployed again. A tab still running the newer app gets `400` on saving such a conversation.

**Rolling back** to the version before schema 2: new saves are written as schema 1 again. Conversations already saved as schema 2 stay listed and can be deleted, but that web app cannot open them (it stays on opening until a reload, and writes nothing). Deploying schema 2 again restores them. A tab still running the newer app gets `400` on saving until reloaded.

| Success (200) | Body |
| --- | --- |
| List | `{"conversations":[{"id","title","version","state","createdAt","updatedAt"}]}`, newest first. `title` is null if it cannot be decrypted. `archived: true` marks an [archived](#archive-61) one |
| Read | The same fields plus `messages` as above, in the order saved |
| Save | The same fields without `messages` |
| Delete | `{"id","deleted":true}`, also when there was nothing to delete. The ID can never be saved again |

`state` is `saved`, `incomplete` (a first save did not finish: retry with `version` 0, or delete), or `deleting` (delete again).

| Status | `code` |
| --- | --- |
| 400 | `invalid_request` |
| 401 | `unauthorized` |
| 403 | `saving_unavailable` (no key is mapped to this user) |
| 404 | `not_found` |
| 409 | `version_conflict`, `limit_reached`, `delete_incomplete` |
| 500, 502, 503 | `failed`, `integrity_failed`, `delete_incomplete`, `unavailable` |

| Limit (OpenTofu variable) | Default |
| --- | --- |
| `conversation_max_count`, per user | 100 |
| `conversation_max_messages` | 200 |
| `conversation_max_bytes`, per request | 393,216 |
| `conversation_max_versions`, saves of one conversation | 200 |

**Order of a save:** record a new conversation first, so no content is ever unlisted; write the object; then point the entry at that version, only if the entry is unchanged. **Order of a delete:** mark the entry, creating it if there is none, remove every version, then replace the entry with a marker holding only the ID. A save that raced a delete can leave a version behind, so listing also removes anything stored under a deleted ID. A failure there is logged as `conversations: orphan_version` and does not fail the list. Saving a deleted ID gives `404 not_found`, or `409` while the delete is still running ([why](../../docs/adr/0001-zero-data-retention.md)).

## Adding a route

Add the handler in `src/`, its name in [`build.mjs`](build.mjs), and an entry in `local.api_routes` in `api.tf`, which sets the method, authorization, streaming, size, and timeout.
