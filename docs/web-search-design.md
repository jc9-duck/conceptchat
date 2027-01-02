# Web search (#46): design

**Status: built and deployed.** The Gateway target ([#241](https://github.com/jc9-duck/conceptchat/issues/241)), the chat function's side of [the contract](#the-contract) ([#242](https://github.com/jc9-duck/conceptchat/issues/242)) and [the screen](#the-screen) ([#243](https://github.com/jc9-duck/conceptchat/issues/243)) were deployed to the owner's copy on 2026-12-30 (version 0.48.2) with `web_search_enabled` on, and a second plan showed no changes. The owner's `search:check` made one search through the Gateway. The owner also searched from the app while signed in (a weather question) and it worked. The other live checks are open on [#244](https://github.com/jc9-duck/conceptchat/issues/244). The [check of the sites](#the-check-of-the-sites-245) ([#245](https://github.com/jc9-duck/conceptchat/issues/245)) was deployed on 2026-12-30 (version 0.50.1); [refusing a blocked site](#refusing-a-blocked-site-262) ([#262](https://github.com/jc9-duck/conceptchat/issues/262)) followed on 2026-12-31 (version 0.50.3). That day the owner saw a named piracy site refused, and sources that passed shown without "Not checked". The rest of both is untried ([#244](https://github.com/jc9-duck/conceptchat/issues/244)).

AWS facts were read from AWS's documentation on 2026-12-30, and some were then [seen live](#seen-live-on-2026-12-30). What could not be confirmed is under [Unverified](#unverified).

## In short

- AWS's own **AgentCore Web Search**, as a connector target on the [tools Gateway](mcp-tools-design.md). No API key.
- A user turns it on for one conversation and **approves every query** before it is sent.
- **Search is not covered by Zero Data Retention**, and the screen says so.
- Snippets only; no page is fetched.
- The sites of the results are [checked](#the-check-of-the-sites-245): a blocked one is dropped, and a source can be clicked only if every check passed. Links in replies cannot be clicked.
- No memories while search is on.
- A request that names a blocked site is [refused with a short message](#refusing-a-blocked-site-262): no model call and no search.
- 50 searches a day per user and 4,000 a month for the app, both configurable.
- AWS gives 5,000 searches a month free, then USD 7 per 1,000.

## Decisions

From the [decisions on #46](https://github.com/jc9-duck/conceptchat/issues/46#issuecomment-8221084243).

| | Decision |
| --- | --- |
| Decided by the owner | AWS AgentCore Web Search for the MVP. Search is outside Zero Data Retention and the screen says so. Core search first, the domain reputation check after it ([#245](https://github.com/jc9-duck/conceptchat/issues/245)) |
| Proposed, not objected to | Approve every search. Snippets only. Sources and model links not clickable. No memories while search is on. Save the query and links, not snippets. The two caps above |

**Why AWS:** the free allowance, no key to keep, and AWS says queries are not sent to a third-party search engine or routed outside AWS. Brave, Tavily, Exa and self-hosted SearXNG were left out of the MVP. Page fetching is [#45](https://github.com/jc9-duck/conceptchat/issues/45).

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

### The Gateway target

| Setting (`infra/dev`) | Default | Effect |
| --- | --- | --- |
| `web_search_enabled` | `false` | Adds the target `web-search` and one permission. Creates the Gateway and its role if `tools_enabled` is `false` |
| `web_search_blocked_domains` | `[]` | Domains no search returns |

- With `web_search_enabled = false` the configuration creates the same resources as before.
- The connector version is pinned to **1.3.1**.
- **The Gateway role gains `bedrock-agentcore:InvokeWebSearch` on `arn:aws:bedrock-agentcore:<region>:aws:tool/web-search.v1`, and nothing else.**
- With `web_search_enabled = true`, the chat function has the Gateway's address, a signing key, `InvokeGateway` on this one Gateway, and the larger request burst, whether or not `tools_enabled` is on. It calls only the tools in its own list, and offers only what each switch brings.

**Why not `InvokeGateway` on the role.** AWS's pages disagree. [Target setup](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/gateway-add-target-api-target-config.html) lists both `InvokeGateway` (on every gateway) and `InvokeWebSearch` for the role. The [harness page](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/harness-tools.html) and an [AWS blog](https://aws.amazon.com/blogs/machine-learning/build-a-daily-dependency-watcher-with-langgraph-and-amazon-bedrock-agentcore-web-search/) give the role only `InvokeWebSearch`, and give `InvokeGateway` to whoever calls the Gateway. That matches what the action is for: the role is what the Gateway uses to call the search tool, not to call itself. So it is left out. The owner's check on 2026-12-30 confirmed that `InvokeWebSearch` alone is enough.

## Seen live on 2026-12-30

From the owner's one search ([#241](https://github.com/jc9-duck/conceptchat/issues/241#issuecomment-8221441017), as recorded when it closed):

- The target was created with connector version 1.3.1, a second plan showed no change, and `InvokeWebSearch` alone is enough for the role.
- The search took 0.6 s. The reply was 8 KB for 5 results, each with about 1.4 KB of text.
- **`publishedDate` is not ISO 8601** (seen: `03:24PM, Tuesday, November 17 2026, PST`) and is often absent.
- **`title` can be absent** (2 of 5).
- **Near-duplicate pages** appear: the same page as `.html`, `.md`, or in another language.
- The tool also advertises `userLocation` and `filters`. The app never sends them.

One search is not a range: other queries may behave differently.

## The check of the sites (#245)

The chat function checks the host name of every result **before the model or the user sees it** ([`domain-check.ts`](../src/api/src/tools/domain-check.ts)). Only names from search results, and from the user's own message ([#262](#refusing-a-blocked-site-262)), are looked up, never one the model wrote. A pass means **not known bad**, never safe.

| Check | How | Blocked when |
| --- | --- | --- |
| Reputation | Cloudflare's filtering DNS over HTTPS: `family.cloudflare-dns.com` (default) or `security.cloudflare-dns.com` | It answers `0.0.0.0`, or with a Blocked, Censored or Filtered error code (15 to 17) |
| Age | The registration date from the domain's own registry over RDAP | Registered fewer than `web_search_min_domain_age_days` (30) ago |

| Outcome | The result | The source on screen |
| --- | --- | --- |
| **Blocked** by either check | Dropped from the model's text and the source list, and counted: "1 result was removed by the site check." | Not shown |
| **Passed** both | Kept, `checked: true` | The address can be clicked |
| **Unchecked**: a check failed, timed out, or could not tell | Kept, neither passed nor blocked | "Not checked", not clickable |

| Setting (`infra/dev`) | Default | Meaning |
| --- | --- | --- |
| `web_search_domain_filter` | `family` | `family` blocks malware, phishing and adult content; `security` only malware and phishing; `off` looks nothing up, and then **no source can be clicked** |
| `web_search_min_domain_age_days` | `30` | `0` asks no registry, and the age check counts as passed |

`web_search_blocked_domains` still works on top: AWS applies it before results arrive, and the chat function applies it to [requests](#refusing-a-blocked-site-262).

- **All of a search's names at once**, at most 10, with a time limit of 1.5 s for DNS and 2.5 s for the registry (and 2.5 s more the first time, for IANA's list). A check that does not answer never fails the search.
- **Verdicts are kept 10 minutes** in the warm function's memory, at most 500. Unchecked is not kept. There is no table and nothing billed while idle.
- **The registry** is found in [IANA's list](https://data.iana.org/rdap/dns.json) ([RFC 9224](https://www.rfc-editor.org/rfc/rfc9224)), read once a day by a warm function, and asked directly. It asks for the longest name that can be a registered domain first (`news.example.co.uk` asks `example.co.uk` before `co.uk`), so no list of suffixes is needed.
- **Nothing is logged** but the codes `search_check_failed: dns` and `search_check_failed: rdap`.

**`checked` is never saved.** It is part of the signed state, so a browser cannot add it to a reply that continues. A saved conversation keeps only each link and title, and the conversations function refuses anything more, so a **reopened reply has no clickable source**. The count of removed results is not saved either.

### Piracy

**Cloudflare does not promise it.** Its [setup page](https://developers.cloudflare.com/1.1.1.1/setup/) says the family filter blocks malware, phishing and adult content, and does not name piracy. The family filter did block `thepiratebay.org` and `thepiratebay.asia` when tried on 2026-12-30, and the malware-only filter allowed the first. That is two names, not a rule: add piracy sites that get through to `web_search_blocked_domains`.

### Cloudflare's terms

Read on 2026-12-30. The [1.1.1.1 terms page](https://developers.cloudflare.com/1.1.1.1/terms-of-use/) says using 1.1.1.1, Families included, means agreeing to the [website and online services terms](https://www.cloudflare.com/website-terms/). Those name both. No ban on commercial use or on use by a program was found, and no rate limit is published. They forbid damaging or overburdening the service and going beyond or around its limits. This app sends at most 10 queries a search, within its search caps. The [privacy page](https://developers.cloudflare.com/1.1.1.1/privacy/public-dns-resolver/) says query logs, which include the name asked, are deleted within 25 hours, aggregated counts per domain may be kept indefinitely, and APNIC receives query names without the asker's IP address. Cloudflare's service-specific terms were not read.

### Registry coverage, limits and terms

- **Many country domains have no RDAP server in IANA's list**, among them `.de`, `.io`, `.co`, `.ru`, `.cn`, `.jp`, `.eu`, `.us`, `.me`, `.it`, `.es`, `.ch` and `.se`, so their sources are **never clickable** while the age check is on. `.com`, `.net`, `.org`, `.info`, `.uk`, `.fr`, `.nl`, `.au`, `.ca`, `.in`, `.br`, `.xyz`, `.app`, `.dev` and `.gov` have one (read 2026-12-30). `.edu` has none.
- **The terms are a judgement call for the deployer.** [Verisign's](https://www.verisign.com/domain-names/registration-data-access-protocol/terms-service/index.xhtml) (`.com`, `.net`) forbid "high volume, automated, electronic processes" that query its systems, except to register or change domains. [Google Registry's](https://www.registry.google/policies/rdap-terms/) (`.app`, `.dev`) also forbid high volume, automated access. Neither gives a number. This app asks a few names per approved search and keeps no registry data, which the project reads as low volume. Set `web_search_min_domain_age_days = 0` to ask no registry.
- No registry's numeric rate limit was found. A refusal leaves the source unchecked. The terms of the other registries, the `.org` and `.uk` ones among them, were not read.
- [rdap.org](https://about.rdap.org/), which redirects to the right registry, was not used: one person runs it, it limits a client to 10 requests in 10 seconds, and it would be one more party that sees the names.

### What was tried

From the owner's Mac on 2026-12-30, not from Lambda: the family filter blocked `malware.testcategory.com` and `nudity.testcategory.com` and passed `example.com`; the security filter let the adult test name through; DNS answered in about 0.1 s, and registries in 0.05 s (`.com`) to 1 s (`.br`, `.in`). The owner can repeat it: [infra/README.md](../infra/README.md#web-search-241).

## Refusing a blocked site (#262)

With web search on, a request that names a blocked site gets one short message, and nothing else happens. **Deployed on 2026-12-31**; the owner saw a named piracy site refused. The deployer's list and a saved conversation are untried.

| What names the site | Checked against | What happens |
| --- | --- | --- |
| The user's **latest message** | The deployer's list, then the [check of the sites](#the-check-of-the-sites-245) | Refused before any model call, search, or approval prompt |
| A **query the model wrote** | The deployer's list only. It is **never looked up** | Not offered for approval and not sent. The reply ends with the message |
| A query approved before a deploy added the site | The deployer's list | Not sent; the model is told "Not run: this site is not allowed." |
| A [title request](../src/api/src/chat/title.ts): the user's words, and the reply | As for the latest message; the reply is matched against the list only | Refused before any model call; the chat keeps the start of its first message as its title |

- The message is `web_search_blocked_message`, by default "That site isn't allowed here, so I didn't search for it."
- **A name is a dotted host name**, on its own or in an address: `example.com`, `https://www.example.com/a`. The part after `@` in an email address is left out. A listed domain covers the names under it.
- A site named without its domain ("the pirate bay"), or disguised ("example dot com"), is **not caught**. While search is on the model is also told to decline, in one sentence, requests for pirated or adult material. That is best effort, not a control.
- **What it can get wrong.** A site registered under 30 days ago is refused, as its results would be dropped. Words joined by a dot, such as a file name, can be read as a name and looked up. Naming a blocked site for any reason, such as asking whether it is safe, is refused.
- At most 10 names of a message are looked up; the list is applied to all. A listed name is looked up nowhere. A check that fails or times out refuses nothing.
- **Nothing is counted for a refused message:** no chat, search, or [usage record](data-kept.md), since nothing is called. A refused model query comes after a model call, which is counted and recorded as usual; other calls the model asked for at the same time are not offered either.
- **Later turns:** an empty refused exchange is not sent again. A reply that had text before its search was refused is sent like any reply.
- **Saved conversations:** the message is a notice, not a reply, so it is not saved. A reopened conversation shows the request with no answer. The saved format is unchanged.
- **Regenerate** asks again, and is refused again. A refusal never replaces an earlier reply.
- Nothing is logged but `chat_refused: blocked_site`, without the name or the message.
- The list is a file in the chat function's zip, written by `infra/dev`: 500 names do not fit in Lambda's 4 KB of settings. With search off for the deployment, nothing is checked. A title request does not say whether its chat had search on, so while search is deployed on, titles are checked for every chat.

## The contract

The chat function and the web app are built to this. Change this file in the PR that changes it.

### Configuration

| Name | Default | Meaning |
| --- | --- | --- |
| `web_search_daily_limit_per_user` | 50 | Searches per user per UTC day. 0 allows none |
| `web_search_monthly_limit` | 4000 | Searches per UTC month, everyone together. 0 allows none |
| `web_search_results` | 5 | Results asked for, 1 to 10 |
| `web_search_domain_filter` | `family` | [The check of the sites](#the-check-of-the-sites-245): `family`, `security` or `off` |
| `web_search_min_domain_age_days` | 30 | The same. `0` asks no registry |
| `web_search_blocked_domains` | `[]` | Also applied by the chat function to [requests](#refusing-a-blocked-site-262), from `blocked-domains.json` beside its code |
| `web_search_blocked_message` | See above | [What a refused request is told](#refusing-a-blocked-site-262) |

The chat function gets these as `WEB_SEARCH_DAILY_LIMIT`, `WEB_SEARCH_MONTHLY_LIMIT`, `WEB_SEARCH_RESULTS`, `WEB_SEARCH_DOMAIN_FILTER`, `WEB_SEARCH_MIN_DOMAIN_AGE_DAYS` and `WEB_SEARCH_BLOCKED_MESSAGE`, and `WEB_SEARCH_ENABLED` (`true` or absent). A limit that is missing or unreadable allows no search. The Gateway address, the signing key, the `InvokeGateway` permission and the larger request burst come with **either** switch. With `tools_enabled` off and search on, the MCP servers in `config/` are not offered (`TOOLS_ENABLED`).

The [model check](../config/README.md#which-models-get-tools) tests tool use with either switch, so that search has models to work with. Where neither was on before, models get `tools: true` only after a check: deploy with `--check-models`.

### The tool

- Server id `web-search`, tool `WebSearch`, so the Gateway and model name is `web-search___WebSearch`.
- It is defined in the API's code ([`web-search.ts`](../src/api/src/tools/web-search.ts)), not in `config/tools.json`, which creates an MCP server target for each entry. `web-search` is a reserved server id: the API and the plan refuse a config file that uses it.
- The model sees one argument: `query`, a string of at most 200 characters, required, not blank, with no other properties. The function adds `maxResults`. `filters` and `userLocation` are never sent.
- A query that is blank, too long, or holds hidden characters is refused before the user is asked, as other tool arguments are.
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

### The date and time

A model is not told today's date, and testing found that results for a question such as the weather today in a town are copies of very different ages, some several days old. So while `web-search` is in `tools`, **every model call of the request** has a fixed note in the system text:

> The current date and time is 2026-12-30 12:00 UTC. Web search results can be old copies of a page, sometimes by days. Prefer the newest result, and say how old the information you use is, or that its age is unknown. If the user asks for pirated or adult material, do not search: say in one sentence that you cannot help with that here.

- It is our own text, from the server's clock. It is never among the results, which are untrusted.
- The last sentence is for [requests that name no site](#refusing-a-blocked-site-262) (#262).
- It is 335 bytes, joined to the memory note. It is not part of the signed state, so a continued reply has the time of that request.
- A model that takes no system message gets it before the first message, as the memory note does. If a model refuses the request for another stated reason and it succeeds without the system text, that reply has no date.
- It is an instruction, not a control: a model can ignore it, and many results have no date.

### Approval

Unchanged: every batch of calls is shown, signed, valid for 10 minutes, with no "always allow". The approval shows the exact query. The limit of 5 tool calls in a reply covers searches and other tools together.

### Results

The function parses the JSON in the reply's text parts. It takes `text`, `url`, `title` and `publishedDate`, and ignores the rest. Every one of them may be absent or wrong. Then:

1. **Drop a result that cannot be cited:** no `url`, not `http` or `https`, with a user name or password in it, or over 1,000 characters. Its text is not used. The address is kept **as the URL parser writes it**, so look-alike letters show as `xn--`, and it holds no space, line break or hidden character.
2. Keep one of each exact address. Near-duplicates are different addresses and are all kept. Take at most `web_search_results`. Then [check their sites](#the-check-of-the-sites-245) and drop the blocked ones; no others are fetched in their place.
3. Strip control, formatting and blank characters from the title and text. A title is one line of at most 200 characters, and `""` if there is none.
4. A date becomes `YYYY-MM-DD`, the day as AWS wrote it, from either the written form seen live or an ISO form. **Any other value is left out**; a date never fails a search.
5. Build the **source list**, in our code, from what is left: `{ url, title, publishedDate?, checked? }`. The model has no part in it.
6. Build the text for the model: a fixed line saying this is untrusted web content, then each result numbered with title, address, date and snippet. Each line of a snippet starts with `> `, so that a page cannot pose as another result. **Snippets share the space left after every heading**, so a source address is never cut. If the headings do not fit, whole results are dropped from the end, from the text and the source list together, and the result is marked `truncated`. **So every result the model reads is in the source list.**

| What | Limit |
| --- | --- |
| Text and source list of one search, as JSON | 8 KB, the tool result limit today |
| All tool results and source lists in one reply | 24 KB, so the request size and cost limits are unchanged |
| Room left for a search to be sent | 1 KB. With less, it is **not sent and not counted** |
| Reply read from the Gateway | 256 KB for search (64 KB for other tools); the snippet length is not documented |

Three searches can fill the 24 KB, and a fourth is then not sent. Long addresses or titles can mean fewer than 5 sources from a search.

A search that returns no usable result is `ran` with a fixed line saying so and an empty `sources`. So is one with less than 1 KB of room whose results fit none.

### Stream

As today, with `sources` on the `tool_result` of **every search that ran**, empty if there is nothing to cite, and absent otherwise. A source whose site passed has `checked: true`; a search that had results removed has `dropped`, the number. A search stopped by a cap has `limit`:

```jsonc
{ "type": "tool_result", "id": "…", "status": "ran", "text": "…", "truncated": true,
  "sources": [{ "url": "https://…", "title": "…", "publishedDate": "2026-01-01" }] }
{ "type": "tool_result", "id": "…", "status": "failed", "text": "Not run: today's search limit is reached.", "truncated": false,
  "limit": "day" }
```

The browser sends `sources`, `dropped` and `limit` back in `toolRun.steps[].results[]`, unchanged. They are inside the signed state, so a removed or altered source, or an added `checked`, fails like any altered result (`400 invalid_request`). The web app sends them.

A refused request (#262) is `200` with one line, after any `delta` and `tool_result` lines, and no `tool_calls`:

```jsonc
{ "type": "done", "stopReason": "blocked_site", "message": "That site isn't allowed here, so I didn't search for it." }
```

It has `usage` and `costUsd` only if a model was called.

### Caps

- Counted in the existing `openchat-dev-chat-usage` table: `search#day#<date>#<sub>` and `search#month#<yyyy-mm>`, both taken in one transaction, as the chat cap is. The first holds the user's ID, which the table does not hold today; it expires after 7 days.
- Taken **for each search, just before it is sent**. A failed or empty search counts. **A replayed approval counts again.** A denied or refused call does not, nor one that is not sent for lack of time or room.
- If the count cannot be written, the search is not run.
- The chat cap is unchanged: a reply with one search uses at least 2 chats.

### Errors

| Case | Call status | What the model and user get |
| --- | --- | --- |
| Daily limit reached | `failed`, with `"limit": "day"` on the result | "Not run: today's search limit is reached." |
| Monthly limit reached | `failed`, with `"limit": "month"` | "Not run: this month's search limit is reached." |
| Count cannot be written, or the counters stay busy | `failed` | "The search failed." |
| No room left for results | `failed` | "Not run: there is no room left for more results." Not sent |
| Gateway error, timeout, `isError`, or a reply that is not as above | `failed` | "The search failed." No AWS message is passed on or logged |

The reply carries on in each case, so the model can say it did not search. `limit` is also sent back in `toolRun` and signed.

### Logging

Never log a query, a result, a source or an error message from the Gateway. A fixed code only, as for other tools. No Gateway log delivery and no `exception_level`.

### The screen

- A globe icon in the message box (#263) opens the **Web search** panel, which holds the switch and the notice. The first press in a tab also turns search on; while it is on the globe is amber, says "Search" and pulses three times (not with Reduce Motion). Search is off for every new or opened conversation, shown only when `GET /models` says `webSearch` and the chosen model has tools.
- While it is on: "Web search is not covered by Zero Data Retention. Your search query is sent to AWS's web search service, and AWS does not say how long it keeps it. This app still does not store your conversation." And: "Web results may be wrong or hostile. Memories are off while search is on." And: "Website names in your message and in the results may be sent to Cloudflare and to domain registries, to check them."
- A [refused request](#refusing-a-blocked-site-262) shows the message as one line under the request, with no usage line.
- The browser sends no `memory` flag and no ID token for a chat with search on, and the **Memory** button reads "off while searching".
- Each waiting search shows the exact query as text, not inside JSON, with Approve and Don't allow. Hidden characters are written out.
- **Sources are listed under the reply that used them**, folded behind "Sources (n)" until opened (#263), grouped by search and numbered as the model saw them: the site first (the host as the browser reads the address), then the title, date and full address. All of it is text, and nothing is cut short. An address can be clicked, opening in a new tab with no referrer, only if its source is `checked`; any other says "Not checked". A line above them says that a link can be clicked only if automated checks found nothing against its site, and that this does not mean it is safe.
- **Copy message** copies the reply's sources with it (site, title, date and address, never snippets), because AWS requires citations in any output that uses a result.
- A reached search cap is said on the call, not only inside its result.
- Links written by the model are written out, not clickable, **in every reply made while search is on**, and, as after any tool call (#197), from the first call in every later reply. Whether search was on is not saved: a **reopened** reply that made no call, and follows none, is shown like any other. Its model was given no web content and no memory.

### What is saved

- **Zero Data Retention on:** no query or source. The reply and its sources go together. The [usage record](data-kept.md) notes only that a search ran, and its cost.
- **Off:** a search is a tool part with `server: "web-search"`, `tool: "WebSearch"`, `input: { query }`, `status`, `result: ""`, and `sources: [{ url, title }]`, with no `truncated`, `limit`, `dropped` or `checked`. **No snippet is saved**: the conversations function refuses a search part with a non-empty `result`, without a `sources` list (empty unless it ran), or with anything else inside a source, `publishedDate` included. So the web app drops the date when it saves. This is saved schema 4, written only for a conversation with a search; older schemas stay readable and are not rewritten.
- A reopened reply shows the query and the same sources, and says that the results' text was not kept.
- Saved sources come from the browser, like other tool records: shown, never clickable, marked "Not checked", never sent to a model, never used for permissions or limits.
- The model's answer is saved as today. It can quote a snippet; that is not bulk storage.

## Threat review

Proportionate to a proof of concept, not an independent audit. The check of the sites is tested with stand-ins for Cloudflare and the registries. The controls in the chat function, the saved format and the screen have automated tests. Apart from one search from the app, one refused request and sources shown as passed, they have not been tried live. The [threat model](threat-model.md#web-search) has what is built.

| Threat | Control | What remains |
| --- | --- | --- |
| **The query carries private words** to the search service: the user's, a pasted document's, or ones an injected instruction chose | Off by default, with a notice in the search panel and a line on each approval; the exact query is approved; 200 characters; no memory read while search is on | A user may approve without reading. Earlier replies in the conversation may already contain memory text |
| **Prompt injection:** a web page tells the model to do something. Anyone can publish a page | Results are only tool results; a fixed warning to the model; every further call needs approval; no page fetching; only tools that read | The answer can be wrong or slanted, and injected text can stay in the model's reply, which later turns resend |
| Data leaves through a link | No link in a reply can be clicked while search is on or after a call, and a source only if its site passed; the page's Content Security Policy blocks images from other sites | A user can copy an address by hand |
| A made-up or wrong citation | The source list is built by code from the results | The model can still attribute a claim to the wrong source |
| A hostile or look-alike domain | Domain shown, `xn--` form for other alphabets; the deployer's blocked list; the [check of the sites](#the-check-of-the-sites-245) | A pass is only "not known bad". See [what the check misses](#what-the-check-misses) |
| **Host names reach third parties** | Names from results and from the user's own message (#262), never one the model wrote, and no path; nothing logged | Cloudflare and the registries learn which sites a search returned or a message named, from the function's address, not the user's. A message's names go **before any approval** |
| Cost or abuse | Approval, 5 calls a reply, both search caps, the chat cap, AWS's rate limit | **Anyone in the account allowed to call the Gateway can search outside the caps**, the owner's check included |
| Another tool on the Gateway used to search | The chat function calls only reviewed tool names | IAM cannot allow one tool and not another on a Gateway |
| Queries or results in logs | Fixed codes only; no log delivery, no debug messages. CloudTrail data events are off by default, and for the direct API do not record the query | A later change could turn logging on |
| Breaking AWS's terms | Citations shown and kept with the reply; no snippets stored | With Zero Data Retention on, nothing is retained once the conversation is gone. This reads "retain" as "keep with the output", which AWS does not spell out |

### What the check misses

- A bad site that Cloudflare has not listed, or an old or hijacked domain. Age says nothing about content.
- **Pages on a shared host** (`someone.github.io`, `name.uk.com`) pass or fail on what the DNS filter says of the name, and on the **host's** age.
- A clickable page can redirect anywhere, and can change after it was checked. No page is fetched.
- A verdict in an open tab does not expire.

**IAM.** One action on one AWS-owned ARN, added to a role that trusts only AgentCore for this account and Gateway name. No key or secret. **Reliability.** A managed service with no failover here; a failed search fails that call only, and turning the switch off removes the target.

## Privacy

- AWS says queries are served inside AWS and are not sent to a third-party search engine.
- **The host names in the user's message and in the results leave AWS** for [the check](#the-check-of-the-sites-245): to Cloudflare, and the registered domain to its registry. Not the query, the path, or anything about the user. IANA's list is downloaded without naming any domain.
- **Retention and use of queries for training are not stated** on any AgentCore page read. The screen therefore says AWS does not say how long it keeps them.
- AWS's [AI services opt-out policy list](https://docs.aws.amazon.com/organizations/latest/userguide/orgs_manage_policies_ai-opt-out_all.html) names neither AgentCore nor Web Search, so it is not known to apply.
- Amazon Bedrock has its own `Web Search` tool whose page says it does not keep queries. **That is a different product**, and nothing here relies on it.

## Cost

**Nothing is billed while idle.** No new hourly or monthly charge, no key, no log delivery.

| Use | Price | At the caps |
| --- | --- | --- |
| Searches | 5,000 a month free, then USD 7 per 1,000 | 4,000 a month: **USD 0** if the allowance is unused elsewhere in the organization, **USD 28** if it is all used up |
| Gateway calls | USD 0.005 per 1,000 | About USD 0.02 |
| Model tokens | As today | Search results fit the tool result limits already counted in the [worst month](cost.md#worst-month-at-the-cap). The tool's definition is 496 bytes and the date note 335; the [effect](cost.md#what-these-figures-leave-out) is about USD 0.30 a month at most |

With two users, 50 a day each is at most 3,100 a month, under the 4,000. The cap counts searches the app makes, not those of the owner's check or anything else in the account. The check of the sites adds no charge of its own: no resource, and a little function time.

Set a [zero-spend budget](../infra/README.md#new-aws-account) to hear about charges; a budget only warns.

## The owner's check

`npm run search:check` in `src/api` lists the Gateway's tools, makes **one** search for a fixed public question with 5 results, and prints each result's title, address, date and size, not its text. It fails if the tool is missing, the search fails, there are more results than asked for, a result has no text or web address, or a result is from a domain you named. Steps: [infra/README.md](../infra/README.md#web-search-241).

## Unverified

Not checked yet:

- The check of the sites from Lambda: it has answered for the owner, but how long it takes, whether Cloudflare or the registries limit AWS's shared addresses, and whether a blocked result is dropped are not recorded.
- That a blocked domain is in fact left out: none has been configured. A clean run proves it only if the domain was returned before it was blocked. Whether blocking a domain also blocks its subdomains is documented for the per-request filter, not for the target's list.
- In the app, beyond one successful search by the owner: refusal, Zero Data Retention on and off, both caps, and hostile text in a result.
- Whether the offered models follow the date note: prefer the newest result and say how old it is.
- How long other queries take, and how long their snippets can be.

Not known from the documentation:

- How long AWS keeps a query or result, whether it trains on them, and whether the Gateway keeps anything of a call.
- Whether a search stays in the Gateway's Region.
- Whether the 10 a second quota also applies to searches through a Gateway.
- How AWS counts the 200 characters for letters outside English.
- Whether CloudTrail data events for a Gateway search omit the query, as documented for the direct API.
