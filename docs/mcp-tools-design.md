# Tools from MCP servers (#150): design

**Status: proposed. Only build step 1 is written (the Gateway, off by default, and the owner's check), and it has not been applied.** Chat has no tools today. The [threat review and DeepWiki's terms](mcp-tools-review.md) are recorded separately. This design follows the [decisions on #150](https://github.com/jc9-duck/openchat/issues/150) and the [probe results](tool-use-results.md). AWS facts were read from AWS's documentation on 2026-12-28; nothing was deployed or called in an AWS account. What could not be confirmed is listed under [Unverified](#unverified).

## In short

- Two servers: AWS's documentation, and DeepWiki, which answers questions about public GitHub repositories.
- A user turns each one on for one conversation. The screen names where the content will go.
- The model asks for a tool. **Nothing runs until the user approves that call.**
- The chat function calls an Amazon Bedrock AgentCore Gateway with its IAM role. The tool loop is our code.
- The chat function still stores nothing. The browser holds the half-finished reply and sends it back, signed by the server.
- At most 5 tool calls in a reply. Every model call counts against the chat cap.
- Nothing is billed while idle. **The largest possible reply costs about twice as much** as today's, so the worst month at the cap roughly doubles ([cost](#cost)).

## For the owner to decide

| Question | Recommendation |
| --- | --- |
| Servers | Decided: the AWS Knowledge MCP server and DeepWiki ([details](#the-servers)) |
| Worst month rises from about USD 21 to about USD 42 | Keep the caps as they are for the demo; lower `chat_monthly_limit` to 1,000 if that is too much |
| Chat's request burst | Raise from 3 to 8, so approving calls one after another is not throttled. The steady rate stays at one every 10 seconds |

## The parts

```text
browser ── POST /chat ──> chat function ── ConverseStream ──> Bedrock
                                │
                                └── SigV4, tools/call ──> AgentCore Gateway ──> AWS Knowledge, DeepWiki
```

- **Gateway:** one, with IAM inbound authorization and no semantic search. One MCP server target for each server.
- **Tool list:** pinned in a new reviewed file, `config/tools.json`: server ID, the name shown to users, and each allowed tool's name, description, input schema and fixed argument limits. The model sees only what is in the file. A server that changes a description cannot change what the model is told.
- **Names:** the Gateway names a tool `<target>___<tool>`. The function maps between that and the plain name; the browser never sends a Gateway name.
- **Off switch:** `tools_enabled`, default `false`. While off, there is no Gateway, no permission, and no toggle on screen.

## The servers

**The owner chose both on 2026-12-28.** Both work without a key or an account.

### AWS Knowledge

**Server `aws-docs`: `https://knowledge-mcp.global.api.aws`, with no authorization, allowing only `aws___search_documentation` and `aws___read_documentation`.** It was chosen over the AWS MCP Server because the owner wants no sign-in. It is read-only and its results are easy to check.

Called directly from a laptop on 2026-12-28, with no credentials:

| | AWS Knowledge MCP server | AWS MCP Server (`https://aws-mcp.us-east-1.api.aws/mcp`) |
| --- | --- | --- |
| `initialize` | Answered, protocol `2025-03-26` | Answered, protocol `2025-06-18` |
| `tools/list` without initializing | Five knowledge tools | Eight tools, including ones that need sign-in |
| Documentation search without initializing | **Worked** | Refused: a session ID is required |

So the Knowledge server is the simpler one. Against it:

- No limit was found in AWS's docs, and third-party reports say it throttles hard. A throttled call is shown as failed, not retried.
- AWS [recommends the AWS MCP Server in its place](https://aws.amazon.com/blogs/networking-and-content-delivery/how-amazon-cloudfront-secures-and-accelerates-the-aws-mcp-server/), so it may be retired. Changing server is a change to `config/tools.json` and the Gateway target.

**That it works behind a Gateway is still not confirmed.** The direct calls show only that it needs no sign-in. On paper a Gateway [MCP server target](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/gateway-target-MCPservers.html) fits: it needs tool capability and a supported protocol version (`2025-03-26` is one), and allows no authorization, which AWS does not recommend but is acceptable for a public read-only server. The first PR proves it.

### DeepWiki

**Server `deepwiki`: `https://mcp.deepwiki.com/mcp`, with no authorization, allowing only `read_wiki_structure` (list a repository's documentation topics) and `ask_wiki_question` (ask about a repository).** It is run by a third party, not AWS.

Called directly with no credentials on 2026-12-28, using a public repository:

| Tool | Time | Size of reply | Allowed |
| --- | --- | --- | --- |
| `read_wiki_structure` | 0.4 s | 4 KB | Yes |
| `ask_wiki_question` | 8.5 s | 2 KB | Yes |
| `read_wiki_contents` | 0.6 s | 991 KB | **No**: far over the limits below |

- Its answers are written by another model. They can be wrong, and the screen shows them as DeepWiki's.
- One timed call each is not a guarantee. `ask_wiki_question` gets 45 seconds.
- Its terms [have been read](mcp-tools-review.md#deepwikis-terms). No document names DeepWiki, and Cognition's general terms may not allow passing it to other people. **Do not turn it on for users without Cognition's yes.**
- Only public repositories are meant to be asked about. A repository name or question typed by the user leaves AWS.

"No sign-in" is about the servers. Deploying the Gateway still takes the owner's AWS sign-in, and users still sign in to OpenChat.

## Which models get tools

The daily model check gains a tool test: the probe's three steps (ask for a made-up tool, answer from its result, leave it alone on a plain question), sent exactly as chat will send them, **with reasoning dropped**.

- It runs for a model and effort level that has passed the ordinary check and has no saved tool result. So each is tested when it first appears, not daily.
- The result is saved in the existing status item, with a test version number. Raising the number in code tests everything again.
- A failure is tried once more on the next check before it is saved as "no", because one odd answer can fail a model. A throttle or timeout saves nothing.
- A model gets tools only if **every offered level** passes.
- `GET /models` reports `tools: true` for those models. Chat reads the same item and refuses tools for any other model (`400 tools_unavailable`).

## Request and stream

Without the new fields, a request and its stream are exactly as today.

### Request

```jsonc
{
  "messages": [ /* as today, ending with the user */ ],
  "model": "…", "effort": "…",
  "tools": ["aws-docs", "deepwiki"], // servers turned on; absent means off
  "toolRun": {                    // only when continuing a reply
    "steps": [
      {
        "text": "I'll look that up.",
        "calls": [{ "id": "…", "name": "…", "input": { } }],
        "results": [{ "id": "…", "status": "ran", "text": "…" }]   // absent on the last step
      }
    ],
    "decisions": { "<call id>": "approve" },  // or "deny", one for each waiting call
    "state": "…"                               // the server's signature, below
  }
}
```

### Stream

| Event | When |
| --- | --- |
| `delta`, `error` | As today |
| `tool_result` `{id, status, text, truncated}` | After an approved or denied call, before the model is asked again |
| `tool_calls` `{calls, state}` | The model wants tools. Comes just before `done` |
| `done` with `stopReason: "tool_use"` | The reply is waiting for the user |

Each request is one model call with one `done` and its own token counts. The browser adds them up for the reply.

## Approval with no state

The chat function remembers nothing between requests, so the browser holds the reply and sends it back. That would let an edited request claim anything, so the function signs what it sends.

- `state` is an expiry time and an HMAC-SHA-256 over: the user's `sub`, model, effort, server IDs, `messages`, every step with its results, and the waiting calls.
- On the next request the function recomputes it. Any change to a call, a result, the history or the count fails with `400 invalid_request`. It expires after 10 minutes.
- **Order:** check the signature, check the model and tool are allowed, count the chat, run the approved calls, ask the model. A request that cannot be counted runs nothing.
- A denied call is not run; the model is told the user did not approve it.
- Replaying a request repeats read-only calls, and uses a chat from the cap each time. **A server with a tool that changes anything needs single-use approval, which needs storage.** Do not add one without designing that.
- The signing key is random, made by OpenTofu (this adds the `random` provider) and set as an environment variable of the chat function. No secret service, so no charge. It is in the OpenTofu state, and anyone who can read the function's settings can read it; they could also change the function.

**Limits.** At most 5 tool calls in a reply, counted from the signed steps, so at most 6 model calls. Calls past the fifth are not run. If the model asks again after that, the reply ends with a notice. The cap is 100 chats a day, so one reply can use 6 of them.

**Time.** Each request keeps today's 180 seconds. A tool call gets 20 of them, and `ask_wiki_question` 45. Several slow calls in one batch can use up the request; calls not started in time are marked failed.

**Reasoning** is dropped, as today. It never leaves the function, so the browser never holds it.

**Old turns.** Later messages send only the text of earlier replies, as today. A follow-up cannot see an earlier tool result, and may call again.

## Limits on size

Sizes are bytes of the JSON as sent, since escaping makes text longer.

| What | Limit |
| --- | --- |
| Arguments of one call | 2 KB; over this the call is refused before the user sees it |
| One result | 8 KB, cut at a character boundary and marked as cut |
| All results in one reply | 24 KB; later results get what is left |
| Request body with `toolRun` | 64 KB (today, and without it, 32 KB) |
| Request body from the Gateway | Read at most 64 KB, then stop |
| Documentation search | 3 results; page reads 6,000 characters (set by the function, not the model) |
| DeepWiki | One repository in each call; question up to 1,000 characters |

A call's input must match the pinned schema. Only text content from a result is used.

## The screen

- A **Tools** menu with a switch for each server, all off for every new or opened conversation. Shown only when tools are configured and the model can use them.
- Turning one on shows: "Tool calls send what the model asks for, which can include your words, to [the AWS Knowledge MCP server / DeepWiki, a third party]. Its own retention rules apply, not this app's Zero Data Retention."
- Each waiting call shows the server, the tool and **the full arguments**, with Approve and Don't allow. There is no "always allow".
- Results are shown closed, as plain text, never as Markdown or links.
- Sending a new message instead of answering abandons the call.
- "What is still kept when this is On" gains a line about tools.

## What is saved

- **Zero Data Retention on:** nothing, as today.
- **Off:** an assistant message gains a part, `{ type: "tool", server, tool, input, status, result }`, in order with its text parts. `status` is `ran`, `denied` or `failed`. This is saved schema 3; schemas 1 and 2 stay readable and are not rewritten.
- A reply waiting for approval is not saved.
- Five calls add at most about 34 KB to a reply. The existing conversation limits apply.
- Saved tool records come from the browser, like token counts: shown, never used for permissions or limits.

## IAM and logging

| Identity | Gains |
| --- | --- |
| Chat function role | `bedrock-agentcore:InvokeGateway` on this one Gateway's ARN |
| Gateway service role (new) | No permissions. Trusts `bedrock-agentcore.amazonaws.com`, limited by `aws:SourceAccount` and `aws:SourceArn` |
| Model check, conversations, other functions | Nothing |
| The owner's deploy identity | Create and manage gateways and targets, and pass the role above |

IAM cannot allow one tool and not another here: the function enforces the list.

- The function logs fixed codes only, never arguments or results.
- **Do not turn on Gateway log delivery**, which can record [request and response bodies](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/observability-gateway-metrics.html), and leave debug exception messages off.
- CloudTrail records Gateway management calls. Per-call data events are off by default and stay off.

## Cost

**Nothing is billed while idle.** A [Gateway](https://aws.amazon.com/bedrock/agentcore/pricing/) has no hourly or monthly charge. No semantic search means no tool indexing charge; no authorization means no stored credential and no secret; no KMS key or log delivery is added.

| New use | Price | At most |
| --- | --- | --- |
| Gateway calls | USD 0.005 per 1,000 | 10,000 a month at the cap: USD 0.05 |
| Model tokens | As today, per model | A larger request: up to about 66,000 input tokens instead of 32,000 |
| Lambda time | As today | Waiting for tools is billed function time |
| DeepWiki calls | Anonymous calls asked for no payment; no price was found in the [terms read](mcp-tools-review.md#deepwikis-terms) | |
| Tool test | A few cents at most | Only when a model or level first appears. The owner's probe of 16 models was about USD 0.0034 |

The largest reply-step on the default model goes from about USD 0.0081 to about USD 0.013. For a model at the price limit it can be about twice, so the [capped worst month](cost.md#chat-f-29-f-30) goes from about USD 21 to **about USD 42**. Typical chats are far smaller. These are calculations from list prices, not measurements.

## Threats

The threat model (#37) had not landed when this was written. These are the tool risks, for it to take in. They were [reviewed before the first deployment](mcp-tools-review.md), with more findings there.

| Threat | Control | What remains |
| --- | --- | --- |
| Text in a result tells the model to do something (prompt injection) | Results are only tool results to the model; every call needs approval; the list of tools is fixed | The model's answer can still be misled |
| The conversation leaks through arguments | Arguments shown in full before approval; 2 KB limit; two approved servers | A user may approve without reading |
| A link or page chosen by the model | The read tool is AWS's, limited to its allow-listed sites, which include some GitHub and Read the Docs projects | Those sites can see the URL |
| DeepWiki's answer, written by another model, carries wrong or hostile text | Handled as any result: it cannot call a tool without approval | The model may repeat it |
| The server changes its tools | Names, descriptions and schemas pinned here | Its behavior can still change |
| Forged or altered tool history | Signed state | Replay of read-only calls, bounded by the cap |
| Runaway loop or cost | 5 calls, a click for each batch, the cap | The worst month doubles |
| One user reaching another's data | No user data or credential is used by any tool | None while servers are public and keyless |

## Build order

Each is one PR, and each can ship without the next.

1. **Gateway, proved.** `infra/dev` behind `tools_enabled`, `config/tools.json`, and an owner's script that lists and calls the four tools. The owner applies it and runs the script. Answers most of the list below. No change to chat. Threat review comes first.
2. **Tool test in the model check.** Saved result, `GET /models` reports it. No change anyone sees.
3. **The loop in the chat function.** Request and stream changes, signing, limits, IAM, burst limit, tests for forged, altered, expired and over-limit requests.
4. **The screen.** Switch, notice, approval, results.
5. **Saving.** Schema 3 in the API, then the web app.
6. **Turn it on.** README, cost, architecture diagram and ADR 0001's consequences; then the owner sets `tools_enabled`.

## Unverified

Check these in PR 1 unless said otherwise. The owner's `npm run tools:check` answers the first and third once the Gateway is applied. Both servers' tool schemas and sample calls were checked directly, without a Gateway, on 2026-12-28.

- That the AWS Knowledge MCP server and DeepWiki each work as a Gateway target without authorization.
- What its rate limit is, and whether it is shared with other Gateway users through a common source address.
- Whether calling `tools/call` needs an MCP `initialize` first. AWS's [call example](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/gateway-using-mcp-call.html) has none.
- That the OpenTofu AWS provider can create a target with no credential provider, and that the role needs no permissions.
- Whether the Gateway keeps anything of a call, and what either server keeps of a query. No page read says. The screen claims nothing about it.
- Whether the Gateway calls the server while nobody is using it. It has no charge to us either way, as far as the price list shows.
- That Bedrock requires the tool definitions on any request whose history holds tool calls, so that they cannot be removed to force a final answer. The design assumes so (PR 3).
- That models other than Nemotron Super work with their reasoning dropped. PR 2's test shows it.
