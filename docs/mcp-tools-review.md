# Tools from MCP servers (#150): threat review and DeepWiki's terms

Recorded on 2026-12-28, before the first deployment. It reviews the [design](mcp-tools-design.md). **A coding agent did this review.** It is not an independent security review, and nothing had been deployed when it was written. The owner applied the Gateway and ran the check successfully later that day.

## Result

- **The Gateway (build step 1) can be deployed for the owner's test.** No app role may call it, no user data reaches it, and the owner's script sends fixed public questions.
- **Before users get tools (steps 3 to 6),** deal with findings 1 to 4.
- **DeepWiki is dropped.** The owner decided this on 2026-12-28, after reading [its terms question](#deepwikis-terms). Its findings stay below as the reason.

## Findings

These add to, or correct, the design's [threat table](mcp-tools-design.md#threats). The rest of that table holds as written, as a plan: its controls on the screen were not built then ([since built](#after-the-build-2026-12-28)). Build step 3 added the chat function's controls, including findings 2, 3 (the function keeps to the list; the Gateway still offers every tool), 4 (the call is refused), 5 and 6.

| # | Finding | What to do | When |
| --- | --- | --- | --- |
| 1 | **A link in the model's answer can carry the conversation out.** Text in a result tells the model to write a link with the user's words in its address. The call approval does not cover it. The app never loads images, but [follows web links](../src/web/src/components/Markdown.tsx), showing the address only on hover | In a reply that used a tool, show each link's full address, or do not make it clickable | Step 4 |
| 2 | **The documentation reader could fetch any page on its server's list,** which includes some GitHub and Read the Docs projects | Allow only `docs.aws.amazon.com` and `aws.amazon.com`. The pattern is in `config/tools.json`; the chat function must enforce it | Step 3 |
| 3 | **The Gateway offers every tool a server has.** Called directly on 2026-12-28, the AWS Knowledge server listed 5, of which 2 are allowed. Only our code keeps to the list, and an account identity allowed `InvokeGateway` can call any of them | Enforce the list in the chat function. Consider giving each target a [fixed tool schema](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/gateway-target-MCPservers.html) so the Gateway itself offers only these; not tried, and not known to work without authorization | Step 3 |
| 4 | **Hidden or right-to-left characters in arguments** can make the approval screen show something other than what is sent | Show such characters escaped, or refuse the call | Steps 3 and 4 |
| 5 | The signed state is only as good as what it covers | Sign one unambiguous encoding and compare in constant time. A user can restart the count of 5 by sending a new message; the chat cap still bounds it | Step 3 |
| 6 | A server decides how much it sends | Stop reading at the size limit before parsing. The owner's script stops at 1 MB; chat's limit is 64 KB | Step 3 |
| 7 | A third-party server may keep what is asked or train on it, as [DeepWiki's maker may](#deepwikis-terms) | Read a server's terms before adding it | Each new server |
| 8 | A direct call to the Gateway does not pass the chat cap | Accepted: it needs an IAM permission in the owner's account, and costs USD 0.005 per 1,000 calls | |

In the owner's script (built): it signs requests only for a Gateway address, follows no redirect, and strips control characters from server text before printing it.

## DeepWiki's terms

**No document read names DeepWiki or its MCP server.** Its [documentation page](https://docs.devin.ai/work-with-devin/deepwiki-mcp) calls it free, remote and needing no authentication, and links no terms. It is run by Cognition, whose general documents are the closest there is. Whether they cover anonymous DeepWiki calls is **inferred, not stated**. `deepwiki.com` answered HTTP 429, so terms that may be linked there were **not read**.

Read on 2026-12-28: the [Platform Terms of Service](https://cognition.com/terms-of-service) (updated 2026-11-16), [Acceptable Use Policy](https://cognition.com/legal/acceptable-use-policy) (2026-06-30) and [Privacy Policy](https://cognition.com/privacy-policy) (2026-10-26).

| Topic | What they say | For ConceptChat |
| --- | --- | --- |
| Who may use it | Access is for "your internal business purposes only"; you may not "make the Services or Documentation available to anyone other than Authorized Users" (ToS 2.1, 2.3) | **The main problem.** Passing DeepWiki to ConceptChat's users could break this |
| Reselling and competing | No reselling any portion, and no use "to compete with us or build a competitive product" (AUP) | ConceptChat sells nothing and is not meant to compete |
| Training | "Cognition may use Customer Data for model training purposes"; only paid tiers may opt out (ToS 3.3.1) | Assume questions and answers can be kept and used |
| Retention | As long as needed for the service, legal duties or interests; no period (Privacy Policy) | Nothing to promise a user |
| Output | Assigned to the user (ToS 3.1), provided as is, with no promise of accuracy (ToS 8) | Fine for showing it as DeepWiki's |
| Accounts | Agreement is "by accessing the Services", yet the ToS also says access needs registration | Conflicts with anonymous use of the MCP server |
| Age | 13 (ToS) and 18 (Privacy Policy) | Confirm both demo users are 18 or over |
| Limits and ending | No rate limit stated; access can be suspended without notice | A failed call is shown as failed |

**Decided: DeepWiki is not used.** Before it could be added again, Cognition would need to say in writing that another app may call the server for its own users, and what it keeps.

## After the build (2026-12-28)

Steps 1 to 5 are merged. **A coding agent wrote the code and this check of it**, so it is not an independent review. "Met" means the code does it and a test covers it; "live" means the owner also saw it in the deployed app. Test files are in `src/api/test` and `src/web/src`.

### #150's acceptance criteria

| Criterion | State | Evidence | Left |
| --- | --- | --- | --- |
| Only approved servers and tools can be called, enforced by the backend | **Met** | `toCall`, `allowedTools` ([`chat-tools.ts`](../src/api/src/tools/chat-tools.ts)), checked again in `runCalls` ([`tool-loop.ts`](../src/api/src/chat/tool-loop.ts)); `tool-loop.test.ts`: another tool, unknown server, tool not offered | The Gateway itself offers every tool (finding 3) |
| The user approves a call before it changes anything or sends data out | **Met, live** | Signed state, then `decisions` ([`approval.ts`](../src/api/src/chat/approval.ts)); `tool-loop.test.ts`: approve, deny, altered, expired, another user | Within 10 minutes an approval can be replayed; allowed only because every tool is read-only |
| Results are untrusted and cannot grant permissions | **Met** | A result is only a tool result to the model; every later call needs its own approval; plain text on screen; `tools.test.tsx`, `tool-saving.test.tsx` | Conversations saved before tool calls were saved; the rule for later replies (#197) is not tried live |
| Least access; no one reaches another's credentials or data | **Met in code, untested live** | Gateway role has no permissions, chat role only `InvokeGateway` on one Gateway ([`tools.tf`](../infra/dev/tools.tf)); no user credential reaches a tool; the signature includes `sub` | A second real user (#145, #196) |
| Timeouts, call limits and caps cover tool loops | **Met, timeouts partly untested** | `MAX_CALLS`, one `reserveChat` for each request, per-call timeout in `runTool`; `tool-loop.test.ts`: five calls, counting | No test of the "no time left" path or of a call timing out |
| With no servers configured, nothing changes and nothing extra is billed | **Met with `tools_enabled = false`** | `count = 0` in `tools.tf`; `tools_unavailable`; no tool tests (`models.test.ts`) | With tools on and no server listed, tool tests still run. Turning off has not been applied live |
| A threat review is recorded before the first deployment | **Met** | This document | Not independent (#168) |

### The findings

| # | State | Evidence | Left |
| --- | --- | --- | --- |
| 1 Links | **Met** for every reply from the first tool call on (#197) | [`Markdown.tsx`](../src/web/src/components/Markdown.tsx) `unlinked`; `unlinkAfterTools`; `tools.test.tsx`, `tool-saving.test.tsx` (also reopened and later replies) | Conversations whose tool replies were saved before step 5, which hold no record of the call; not tried live |
| 2 Reader's sites | **Met, live** | Pattern in [`config/tools.json`](../config/tools.json), enforced by `inputProblem`; `tool-loop.test.ts`: another site | What the server does with a redirect is unknown |
| 3 Every tool offered | **Met in the function; not at the Gateway** | As the first criterion | A fixed tool schema on the target was not tried |
| 4 Hidden characters | **Met** | `HIDDEN` refuses control, formatting and blank characters in arguments, and variation selectors other than an emoji's; `visible()` writes the same set out in arguments, reasons and results; `tool-loop.test.ts`, `tools.test.tsx` | The model's own prose is not rewritten |
| 5 Signed state | **Met** | Canonical encoding, `timingSafeEqual`; `tool-loop.test.ts` | |
| 6 Response size | **Met, wiring untested** | `readLimited`; chat passes 64 KB ([`chat.ts`](../src/api/src/chat.ts)); `tools.test.ts` tests the limit at its 1 MB default | No test that chat uses 64 KB |
| 7 Server's terms | **Not met** | DeepWiki's were read and it was dropped | The AWS Knowledge server's terms are not recorded |
| 8 Direct Gateway calls | **Accepted** | Needs an IAM permission in the owner's account | |

Also untested: that `GET /models` lists `toolServers` only while tools are on. What is left is filed in [#197](https://github.com/jc9-duck/conceptchat/issues/197); live checks are in [#196](https://github.com/jc9-duck/conceptchat/issues/196).
