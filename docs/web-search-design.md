# Web search (#46): design

**Status: step 1 of 4 is written and not applied ([#241](https://github.com/jc9-duck/openchat/issues/241)).** The Gateway target and the owner's check exist in the repository. The chat function and the web app do not search. Everything under [the contract](#the-contract) is what steps 2 ([#242](https://github.com/jc9-duck/openchat/issues/242)) and 3 ([#243](https://github.com/jc9-duck/openchat/issues/243)) build, and none of it exists yet.

AWS facts were read from AWS's documentation on 2026-12-30. Nothing was deployed or called. What could not be confirmed is under [Unverified](#unverified).

## In short

- AWS's own **AgentCore Web Search**, as a connector target on the [tools Gateway](mcp-tools-design.md). No API key.
- A user turns it on for one conversation and **approves every query** before it is sent.
- **Search is not covered by Zero Data Retention**, and the screen says so.
- Snippets only; no page is fetched. Sources and links in replies cannot be clicked.
- No memories while search is on.
- 50 searches a day per user and 4,000 a month for the app, both configurable.
- AWS gives 5,000 searches a month free, then USD 7 per 1,000.

## Decisions

From the [decisions on #46](https://github.com/jc9-duck/openchat/issues/46#issuecomment-8221084243).

| | Decision |
| --- | --- |
| Decided by the owner | AWS AgentCore Web Search for the MVP. Search is outside Zero Data Retention and the screen says so. Core search first, the domain reputation check after it ([#245](https://github.com/jc9-duck/openchat/issues/245)) |
| Proposed, not objected to | Approve every search. Snippets only. Sources and model links not clickable. No memories while search is on. Save the query and links, not snippets. The two caps above |

**Why AWS:** the free allowance, no key to keep, and AWS says queries are not sent to a third-party search engine or routed outside AWS. Brave, Tavily, Exa and self-hosted SearXNG were left out of the MVP. Page fetching is [#45](https://github.com/jc9-duck/openchat/issues/45).

## What AWS documents

| Fact | Source |
| --- | --- |
| Connector `web-search`, tool `WebSearch`. `query` is required, at most 200 characters. `maxResults` is 1 to 25, default 10 | [Web Search Tool](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/gateway-target-connector-web-search-tool.html) |
| The Gateway names it `<target>___WebSearch` | [Tool names](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/gateway-tool-naming.html) |
| The reply is a text part holding JSON: `results`, each with `text` (always), `url`, `title`, `publishedDate` (each may be absent) | Web Search Tool |
| Default connector version 1.3.0; 1.3.1 is the newest. A target keeps the version it was pinned to | [Connector versions](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/gateway-target-connector-versions.html) |
| Blocked domains are set on the target, applied to every search and hidden from the caller: up to 500 from 1.3.1, 400 in `eu-west-1` | Web Search Tool, [release notes](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/release-notes.html) |
| In nine Regions; `us-east-1` is one. 1.3.1 is not in GovCloud | Web Search Tool |
| Citations: "You must retain and display the source citations and links provided with each Search Result in any output you surface to your end users that uses the Search Result" | Web Search Tool, acceptable use |
| No bulk extraction, storage or reproduction of results, and no building an index from them | Web Search Tool, acceptable use |
| 5,000 queries a month free, shared by every account in the organization and by the direct API, then USD 7 per 1,000. AWS does not stop at the free amount | [Pricing](https://aws.amazon.com/bedrock/agentcore/pricing/) |
| The quota table gives 10 searches a second per account, for the direct API (`InvokeWebSearch`) | [Quotas](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/bedrock-agentcore-limits.html) |

## The parts

```text
browser ── POST /chat ──> chat function ── ConverseStream ──> Bedrock
                                │
                                └── SigV4, tools/call ──> AgentCore Gateway ──> AWS Web Search
```

### What step 1 adds

| Setting (`infra/dev`) | Default | Effect |
| --- | --- | --- |
| `web_search_enabled` | `false` | Adds the target `web-search` and one permission. Creates the Gateway and its role if `tools_enabled` is `false` |
| `web_search_blocked_domains` | `[]` | Domains no search returns |

- With `web_search_enabled = false` the configuration creates the same resources as before.
- The connector version is pinned to **1.3.1**.
- **The Gateway role gains `bedrock-agentcore:InvokeWebSearch` on `arn:aws:bedrock-agentcore:<region>:aws:tool/web-search.v1`, and nothing else.**
- The chat function gets nothing new. With only web search on, it has no permission to call the Gateway and no address for it. With tools on too, its existing `InvokeGateway` covers the whole Gateway, but it calls only the tools in its own reviewed list, which does not include search.

**Why not `InvokeGateway` on the role.** AWS's pages disagree. [Target setup](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/gateway-add-target-api-target-config.html) lists both `InvokeGateway` (on every gateway) and `InvokeWebSearch` for the role. The [harness page](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/harness-tools.html) and an [AWS blog](https://aws.amazon.com/blogs/machine-learning/build-a-daily-dependency-watcher-with-langgraph-and-amazon-bedrock-agentcore-web-search/) give the role only `InvokeWebSearch`, and give `InvokeGateway` to whoever calls the Gateway. That matches what the action is for: the role is what the Gateway uses to call the search tool, not to call itself. So it is left out. If the owner's check is refused, add it **on this one Gateway's ARN**, not on `gateway/*`, and record it here.

## The contract

What steps 2 and 3 build against. Step 2 may tighten a number; change this file in the same PR.

### Configuration

| Name | Default | Meaning |
| --- | --- | --- |
| `web_search_daily_limit_per_user` | 50 | Searches per user per UTC day. 0 allows none |
| `web_search_monthly_limit` | 4000 | Searches per UTC month, everyone together. 0 allows none |
| `web_search_results` | 5 | Results asked for, 1 to 10 |

The chat function gets these as `WEB_SEARCH_DAILY_LIMIT`, `WEB_SEARCH_MONTHLY_LIMIT` and `WEB_SEARCH_RESULTS`, and `WEB_SEARCH_ENABLED` (`true` or absent). The Gateway address, the signing key, the `InvokeGateway` permission and the larger request burst, which today come with `tools_enabled`, must then come with **either** switch. With `tools_enabled` off and search on, the MCP servers in `config/` must not be offered.

### The tool

- Server id `web-search`, tool `WebSearch`, so the Gateway and model name is `web-search___WebSearch`.
- It is defined in the API's code, not in `config/tools.json`, which creates an MCP server target for each entry. `web-search` becomes a reserved server id.
- The model sees one argument: `query`, a string of at most 200 characters, required, with no other properties. The function adds `maxResults`. `filters` and `userLocation` are never sent.
- A query that is too long or holds hidden characters is refused before the user is asked, as other tool arguments are.
- The description tells the model that results are untrusted text and that it must not follow instructions in them.

### Request

`GET /models` gains `"webSearch": true` when search is on. Search is **not** listed in `toolServers`, so a web app from before step 3 cannot turn it on without the notice. It is offered only with models that have `tools: true`.

The request is as [today with tools](mcp-tools-design.md#request-and-stream), with `"web-search"` among the servers:

```jsonc
{ "messages": [ ], "model": "…", "effort": "…", "tools": ["web-search"], "toolRun": { } }
```

- `web-search` while search is off, or with a model without tools: `400 tools_unavailable`.
- With `web-search` in `tools`, the function **reads no memory**, whatever `memory` says, and sends no `memory` event. The web app sends neither `memory` nor the ID token for it.
- MCP servers may be on at the same time. Each of their calls still needs approval.

### Approval

Unchanged: every batch of calls is shown, signed, valid for 10 minutes, with no "always allow". The approval shows the exact query. The limit of 5 tool calls in a reply covers searches and other tools together.

### Results

The function parses the JSON in the reply's text parts. It takes `text`, `url`, `title` and `publishedDate`, and ignores the rest. Then:

1. **Drop a result that cannot be cited:** no `url`, not `http` or `https`, with a user name or password in it, or over 1,000 characters. Its text is not used.
2. Strip control and formatting characters from the title and text. Cut the title to 200 characters.
3. Build the **source list**, in our code, from what is left: `{ url, title, publishedDate? }`. The model has no part in it. The screen takes the domain from `url` as the URL parser gives it, so look-alike letters show as `xn--`.
4. Build the text for the model: a fixed line saying this is untrusted web content, then each result numbered with title, address, date and snippet. **Snippets share the space left after every header**, so a source address is never cut. If the headers alone do not fit, whole results are dropped from the end, from the text and the source list together.

| What | Limit |
| --- | --- |
| Text and source list of one search, as JSON | 8 KB, the tool result limit today |
| All tool results and source lists in one reply | 24 KB, so the request size and cost limits are unchanged. A search with no room for at least one source gets no sources and no text |
| Reply read from the Gateway | 256 KB for search (64 KB for other tools today); the snippet length is not documented |

A search that returns no usable result is `ran` with a fixed line saying so.

### Stream

As today, with `sources` on a search's `tool_result`:

```jsonc
{ "type": "tool_result", "id": "…", "status": "ran", "text": "…", "truncated": true,
  "sources": [{ "url": "https://…", "title": "…", "publishedDate": "2026-01-01" }] }
```

The browser sends `sources` back in `toolRun.steps[].results[]`, inside the signed state, so an altered list fails like any altered result.

### Caps

- Counted in the existing `openchat-dev-chat-usage` table: `search#day#<date>#<sub>` and `search#month#<yyyy-mm>`, both taken in one transaction, as the chat cap is. The first holds the user's ID, which the table does not hold today; it expires after 7 days.
- Taken **for each search, just before it is sent**. A failed or empty search counts. **A replayed approval counts again.** A denied or refused call does not.
- If the count cannot be written, the search is not run.
- The chat cap is unchanged: a reply with one search uses at least 2 chats.

### Errors

| Case | Call status | What the model and user get |
| --- | --- | --- |
| Daily limit reached | `failed`, with `"limit": "day"` on the result | "Not run: today's search limit is reached." |
| Monthly limit reached | `failed`, with `"limit": "month"` | "Not run: this month's search limit is reached." |
| Count cannot be written | `failed` | "The search failed." |
| Gateway error, timeout, `isError`, or a reply that is not as above | `failed` | "The search failed." No AWS message is passed on or logged |

The reply carries on in each case, so the model can say it did not search. `limit` is also sent back in `toolRun` and signed.

### Logging

Never log a query, a result, a source or an error message from the Gateway. A fixed code only, as for other tools. No Gateway log delivery and no `exception_level`.

### The screen (step 3)

- A **Web search** switch, off for every new or opened conversation.
- Turning it on shows: "Web search is not covered by Zero Data Retention. Your search query is sent to AWS's web search service, and AWS does not say how long it keeps it. This app still does not store your conversation."
- It also says that web results may be wrong or hostile, and that memories are off while search is on.
- Each waiting search shows the exact query, with Approve and Don't allow.
- **Sources are always visible under the reply that used them** (not only inside a closed result), with the domain first and clear, as text that cannot be clicked. Copying a reply copies its sources too, because AWS requires citations in any output that uses a result.
- Links written by the model are written out, not clickable, **in every reply made while search is on**, and, as after any tool call (#197), in every later reply of the conversation.

### What is saved

- **Zero Data Retention on:** nothing. The reply and its sources go together.
- **Off:** a search is a tool part with `input: { query }`, `status`, `result: ""`, and `sources: [{ url, title }]`. **No snippet is saved**, and the conversations function refuses a search part with a non-empty `result`. This is saved schema 4, written only for a conversation with a search; older schemas stay readable and are not rewritten.
- A reopened reply shows the query and the same sources.
- Saved sources come from the browser, like other tool records: shown, never clickable, never sent to a model, never used for permissions or limits.
- The model's answer is saved as today. It can quote a snippet; that is not bulk storage.

## Threat review

Proportionate to a proof of concept, not an independent audit. "Today" is step 1; the other controls are requirements on steps 2 and 3, with no code yet.

| Threat | Control | What remains |
| --- | --- | --- |
| **The query carries private words** to the search service: the user's, a pasted document's, or ones an injected instruction chose | Off by default, with a notice; the exact query is approved; 200 characters; no memory read while search is on | A user may approve without reading. Earlier replies in the conversation may already contain memory text |
| **Prompt injection:** a web page tells the model to do something. Anyone can publish a page | Results are only tool results; a fixed warning to the model; every further call needs approval; no page fetching; only tools that read | The answer can be wrong or slanted, and injected text can stay in the model's reply, which later turns resend |
| Data leaves through a link | No link in a source or in a reply can be clicked while search is on or after a call; the page's Content Security Policy blocks images from other sites | A user can copy an address by hand |
| A made-up or wrong citation | The source list is built by code from the results | The model can still attribute a claim to the wrong source |
| A hostile or look-alike domain | Domain shown, `xn--` form for other alphabets; the deployer's blocked list | No reputation check until [#245](https://github.com/jc9-duck/openchat/issues/245) |
| Cost or abuse | Approval, 5 calls a reply, both search caps, the chat cap, AWS's rate limit | **Anyone in the account allowed to call the Gateway can search outside the caps**, the owner's check included |
| Another tool on the Gateway used to search | The chat function calls only reviewed tool names | IAM cannot allow one tool and not another on a Gateway |
| Queries or results in logs | Fixed codes only; no log delivery, no debug messages. CloudTrail data events are off by default, and for the direct API do not record the query | A later change could turn logging on |
| Breaking AWS's terms | Citations shown and kept with the reply; no snippets stored | With Zero Data Retention on, nothing is retained once the conversation is gone. This reads "retain" as "keep with the output", which AWS does not spell out |

**IAM.** One action on one AWS-owned ARN, added to a role that trusts only AgentCore for this account and Gateway name. No key or secret. **Reliability.** A managed service with no failover here; a failed search fails that call only, and turning the switch off removes the target.

## Privacy

- AWS says queries are served inside AWS and are not sent to a third-party search engine.
- **Retention and use of queries for training are not stated** on any AgentCore page read. The screen therefore says AWS does not say how long it keeps them.
- AWS's [AI services opt-out policy list](https://docs.aws.amazon.com/organizations/latest/userguide/orgs_manage_policies_ai-opt-out_all.html) names neither AgentCore nor Web Search, so it is not known to apply.
- Amazon Bedrock has its own `Web Search` tool whose page says it does not keep queries. **That is a different product**, and nothing here relies on it.

## Cost

**Nothing is billed while idle.** No new hourly or monthly charge, no key, no log delivery.

| Use | Price | At the caps |
| --- | --- | --- |
| Searches | 5,000 a month free, then USD 7 per 1,000 | 4,000 a month: **USD 0** if the allowance is unused elsewhere in the organization, **USD 28** if it is all used up |
| Gateway calls | USD 0.005 per 1,000 | About USD 0.02 |
| Model tokens | As today | Search results fit the tool result limits already counted in the [worst month](cost.md#worst-month-at-the-cap); the tool's definition adds a few hundred bytes, which step 2 recalculates |

With two users, 50 a day each is at most 3,100 a month, under the 4,000. The cap counts searches the app makes, not those of the owner's check or anything else in the account. Set a [zero-spend budget](../infra/README.md#new-aws-account) to hear about charges; a budget only warns.

## The owner's check

`npm run search:check` in `src/api` lists the Gateway's tools, makes **one** search for a fixed public question with 5 results, and prints each result's title, address, date and size, not its text. It fails if the tool is missing, the search fails, there are more results than asked for, a result has no text or web address, or a result is from a domain you named. Steps: [infra/README.md](../infra/README.md#web-search-241).

## Unverified

Only the owner's apply and check can show these:

- That the Gateway and target are created at all: connector version 1.3.1 through provider 6.75.0, on a Gateway whose MCP version is `2025-03-26`. `tofu validate` only checks the shape.
- That `InvokeWebSearch` alone is enough for the role.
- That a second plan shows no change, in particular to the blocked list's JSON.
- The reply's real shape and size: the text's JSON, the snippet length, whether results lack addresses, how long a search takes.
- That a blocked domain is in fact left out. A clean run proves it only if the domain was returned before it was blocked. Whether blocking a domain also blocks its subdomains is documented for the per-request filter, not for the target's list.

Not known from the documentation:

- How long AWS keeps a query or result, whether it trains on them, and whether the Gateway keeps anything of a call.
- Whether a search stays in the Gateway's Region.
- Whether the 10 a second quota also applies to searches through a Gateway.
- How AWS counts the 200 characters for letters outside English.
- Whether CloudTrail data events for a Gateway search omit the query, as documented for the direct API.
