# Reviewed configuration

`models.json` holds the rules for which models are offered (#162, #171). **No model is picked by hand:** the list is what the [daily check](#daily-check) passed. The chat function, its IAM policy (`infra/dev/chat.tf`), the check, and the web app all read this file. A browser can name only a model and effort level the last check offers; the server checks it.

## Tools

`tools.json` lists the MCP servers and the only tools that may be called on them (#150). For each tool: the description and input schema the model will see, and arguments added to every call, such as 3 search results. The Gateway (`infra/dev/tools.tf`) makes one target for each server, and `npm run tools:check` compares the file with what the Gateway offers. The chat function enforces the same list: only these tools reach the model or are run, with arguments that fit the schema. A user turns a server on for one conversation, with the **Tools** button, shown when the chosen model can use tools.

[Web search](../docs/web-search-design.md) is not listed in these files: it is defined in the API's code, and its server id, `web-search`, is reserved.

### Your own servers

`config/tools.local.json` holds servers for your deployment only; Git ignores it. From `src/api`, after `npm ci`:

```bash
npm run tools:add -- <id> <https address>                            # lists its tools, writes nothing
npm run tools:add -- <id> <https address> --tools a,b --name "Name"  # adds those tools
```

Then run `bash infra/deploy.sh`. To remove a server, delete its entry and deploy again. **You are adding it at your own risk:** read its terms, and read every description the script prints, because the model sees it. Only servers that need no sign-in work, and only add tools that change nothing: there is no single-use approval yet. The file exists only on your computer, so deploying from another one removes those servers.

The review rule below is for servers committed to `tools.json`. Adding a server or a tool needs the owner's approval: review its [threats and terms](../docs/mcp-tools-review.md). A tool that changes anything also needs [single-use approval](../docs/mcp-tools-design.md#approval-with-no-state), which is not designed.

## Which models are offered

Each check lists the Bedrock models in the Region and asks those that meet every rule below (a new one must also pass the [price rule for new models](#a-new-model-must-not-cost-much-more-than-the-default)). A model is offered **only after it answers**, under its publisher.

| Rule | Set by |
| --- | --- |
| ID starts with an approved family: Nemotron, gpt-oss, Qwen3, Gemma, Ministral 3, GLM, DeepSeek, Kimi, MiniMax | `discovery.families` |
| ID contains none of `guard`, `embed`, `-max` (safety classifiers, embeddings, closed Qwen) | `discovery.exclude` |
| Text in, streamed text out, callable directly in the Region, not marked Legacy | Bedrock's listing |
| AWS's [public price list](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonBedrock/current/us-east-1/index.json) has a Standard price (a model already found may [miss one briefly](#a-price-missing-from-the-list)), and the [largest request](#the-price-limit) with 4,096 output tokens costs at most USD 0.03 | `discovery.maxModelUsdPerChat` |

The price limit keeps the chat cap meaningful, so dearer open models (DeepSeek V3.2, Kimi, MiniMax, the large Qwen3 and GLM) are left out although their families are listed. Amazon Ergo is left out: it needs cross-Region inference and is far above the limit.

### The price limit

The largest request is counted as 121,582 input tokens, at most one for each byte:

| Part | Bytes |
| --- | --- |
| A request that continues a tool reply, as the browser sends it | 65,536 |
| New tool results | 24,576 |
| 20 memories of 500 characters (the defaults), with the instruction around them | 30,591 |
| The definitions of the tools in `tools.json` | 879 |

[Web search](../docs/web-search-design.md)'s definition is not counted: no memory is sent while it is on, so such a request is smaller than this one. `discovery.ts` works this out from the code's own limits, so adding a tool to `tools.json` raises it. It is counted **with tools on or off**: with them off, chat refuses tools and real requests are smaller, but the setting does not change which models are offered.

**The limit is not the most a chat can cost.** It does not count:

- memory settings above the defaults (`memory_max_count`, `memory_max_chars`), up to about 151,000 bytes of memory,
- your own tool servers (`tools.local.json`), whose definitions have no size limit,
- tokens a model adds itself, such as its chat template.

The [worst month](../docs/cost.md#worst-month-at-the-cap) shows what it means at the chat cap.

### A new model must not cost much more than the default

A model in an approved family is added with **no approval**, if it costs about the same as the default (#179). A new model is held back if its [largest chat](#the-price-limit) costs more than `discovery.newModelMaxPercentAboveDefault` (10) percent above the default's, as the default was before that check. The price limit of USD 0.03 still applies to every model.

- **Models already offered stay.** The rule judges a model once. One it has let in is not judged again, even after a price rise or a time away.
- **A held-back model stays held**, and is never called. It is compared with the default it was first compared with, so a dearer default later does not let it in. It gets in if its price falls far enough, if you raise the percent, or if you name it below.
- **To let one in**, add its exact ID to `discovery.allowDearer` in `models.json` and run `bash infra/deploy.sh --check-models`. The check's log shows each one: `model_check: <id> held_back 18% over the default, limit 10%`. Nothing alerts you.
- **With no default yet** (a new account's first check), every model within the price limit is let in. The rule also steps aside if it would leave no model at all.
- **The bar can rise in steps.** Each new default may be up to 10% dearer than the one before, and the next new model is compared with it. The USD 0.03 limit is where that stops.
- **The default can be a cheaper stand-in.** If the usual default is hidden during a check, new models are compared with the model that stands in for it, so one may be held back that would otherwise get in.
- The newest Nemotron still takes over as default by itself, unless it is too dear under this rule.

## The default model

The default starts selected, and answers a request that names no model (#173). `defaultOrder` says what to prefer:

1. NVIDIA Nemotron Super
2. NVIDIA Nemotron Ultra
3. NVIDIA Nemotron Nano
4. OpenAI gpt-oss
5. The first model offered

The first line with a model on offer wins, and within it the newest by Bedrock's release date. So **a newer Nemotron Super takes over by itself** once it passes the check, and the default returns to a preferred model when that model passes again. There is no default only when no model is offered. A line matches model IDs by prefix and a word in them, so check it if NVIDIA changes how it names models.

**Licenses and data terms are not reviewed model by model.** By the owner's choice (2027-01-01, #179), approving a family accepts the license and data retention terms of the new models Bedrock later lists under it, without reading them first. The models offered today other than those named below are likewise **accepted without review**. Using a model accepts [AWS's terms for its provider](https://aws.amazon.com/legal/bedrock/third-party-models/); no model is bought through AWS Marketplace, and the policy has no permission to subscribe. Reviewed earlier (#148): the [NVIDIA Nemotron Open Model License](https://www.nvidia.com/en-us/agreements/enterprise-software/nvidia-nemotron-open-model-license/) (includes an indemnity), gpt-oss's [Apache 2.0](https://huggingface.co/openai/gpt-oss-120b/blob/main/LICENSE) and [usage policy](https://huggingface.co/openai/gpt-oss-120b/blob/main/USAGE_POLICY), and Qwen3 Next's [Apache 2.0](https://huggingface.co/Qwen/Qwen3-Next-80B-A3B-Instruct/blob/main/LICENSE).

The Zero Data Retention note and the welcome (#167) rely on AWS's [abuse detection](https://docs.aws.amazon.com/bedrock/latest/userguide/abuse-detection.html) page, which names the models whose traffic it keeps: on 2026-12-31 it named none in any approved family. It exempts the gpt-oss models by name and keeps traffic flagged on every other OpenAI model, so a new `openai.gpt-oss` model it does not name may not be exempt. **Check it before approving a family** ([how](#changing-the-rules)).

These families are also the models a [saved reply](../src/api/README.md#saved-format-schema-2-to-5) may name. **Do not remove a family** that saved conversations may name, or they can no longer be saved. To stop offering one, add its prefix to `discovery.exclude`.

## Effort

`effortLevels` gives levels to families, by ID prefix. A model outside them has no effort menu. Each level is sent as `reasoning_effort` in `additionalModelRequestFields`, and the function discards reasoning output whatever the level.

| Prefix | Levels |
| --- | --- |
| `nvidia.nemotron-super` | Off, Low, Medium, High |
| `nvidia.nemotron-nano-3` | Off, Low, Medium, High |
| `openai.gpt-oss` | Low, Medium, High |

Medium is selected (#158), or the closest level that passed. The check tries each level, and one is offered only once it has passed. Replies may use up to 4,096 output tokens (`chat_max_output_tokens`), with reasoning assumed to count toward that; the chat function has 180 seconds to write one. If a model spends it all reasoning, or finishes with no text, the reply says so.

- The model cards list those levels for Nemotron 3 Super, Nemotron Nano 3 30B (read 2026-12-28) and gpt-oss. Other models get no menu.
- **Not confirmed:** no AWS page read shows the `reasoning_effort` field in a Converse call to these models. The [OpenAI parameters page](https://docs.aws.amazon.com/bedrock/latest/userguide/model-parameters-openai.html) says to put other chat-completion fields in `additionalModelRequestFields`. A pass shows the call was accepted, not that the level changed anything.

## Probe

From `src/api`, with your AWS credentials, after `npm ci`:

```bash
npm run probe
```

It lists the models as the daily check does, and asks each at every level (one level at a time for each model, the models side by side), Medium included, to "say hello in 5 words" with the 4,096-token output limit, through the same `ConverseStream` call as chat, and passes only if the reply has text. `reasoning=yes` means the model sent reasoning. It cannot show that a level changed how hard the model thought. Set `MAX_OUTPUT_TOKENS` if you changed `chat_max_output_tokens`.

It uses your permissions, not the function's, so it does not test the IAM policy.

### Tool use

`npm run probe:tools` asks every discovered model, at every level, to use a made-up tool through the same call (#150). It is billed, for the owner, and changes nothing in the app. How to run it, what it costs and what AWS's docs say are in [`docs/tool-use-results.md`](../docs/tool-use-results.md).

## Daily check

A function runs the probe once a day (EventBridge Scheduler) and when you run `bash infra/deploy.sh --check-models` (also, without the flag, on the deploy that creates it), with the deployed output limit, time limit, and one retry, under its own role, which may invoke only the approved families ([`infra/dev/model-check.tf`](../infra/dev/model-check.tf)). Every call starts with a 100-token budget and 30 seconds; a model that only reasoned is asked again with the full limit. Opening the picker never calls a model. The app reads the result from `GET /models` when it loads.

| Result for a level | Effect |
| --- | --- |
| Passes | Offered, at once, even if it was hidden |
| Fails, and has never passed | Not offered |
| Access denied or model not found | Hidden at once |
| Anything else (throttle, timeout, service error, broken reply, no text) | Hidden after 3 checks in a row |

### Which models get tools

With `tools_enabled` or `web_search_enabled`, the check also tests tool use (#150, #242): the model asks for a made-up tool, answers from its result, and leaves it alone on a plain question, sent as chat will send it (reasoning left out, the result as text). Nothing is executed. A level is tested once, after it passes the check above; a model gets tools only if **every offered level** passes. A first failure is tried again on the next check before it is saved as "no". A throttle or timeout saves nothing. The tests run in the time the ordinary check leaves, so a slow run finishes them another day. To test everything again, raise `TOOL_TEST_VERSION` in [`status.ts`](../src/api/src/models/status.ts). `GET /models` reports `"tools": true`, and chat refuses tools for any other model.

IAM allows each approved family and denies the excluded name parts. It cannot express a price, so a role could still call a model the price rules left out; only the code prevents that.

Only the failing level is hidden; a model goes when none of its levels is left. A model no longer listed goes at once. If Bedrock or the price list cannot be read, or they leave no candidate at all, the models already found are asked again and none is added. A check in which nothing passed counts against no level.

### A price missing from the list

A gap or a renamed row in AWS's price list does not remove a working model at once (#216). **A model already found keeps its last known price for 2 checks in a row without one, and is dropped at the 3rd** (about 2 to 3 days at one check a day; a check run by a deploy counts too). When the price is found again, it is used and the count starts again. A model dropped this way returns only once it has a price and answers.

- The limit is applied to the last known price. **The real price may have changed**, so during those checks a model that became dearer can still be offered, and the app's cost estimate uses the old price.
- It never adds a model that was not already found. A model no longer listed, marked Legacy, excluded, or with a price over the limit still goes at once.
- A check that cannot read Bedrock or the price list does not count.
- **The 3 checks do not apply if no model at all qualifies** (every price gone, for example). The last list is then kept, as described below, until a check finds one that does.

**A price that was read and is over the limit drops its model**, even if that leaves none and chat stops (#179). Raising the limit, or a lower price, brings it back at the next check. Chat and the app also apply the current limit to each model's stored price on every request, so a lowered limit works at once, with no price lookup.

**If the price list or a price cannot be read**, the last list and its last known prices are used, as above. The real price may then be higher than the limit until a check reads it. A model that never had a known price is not offered.

**The last list is otherwise kept however old it is**, so that a stopped check does not end chat. **Before any check has passed, there is no model**, and the app says chat is not ready. If the app or the chat function cannot read the result, nothing can be sent.

Limits:

- A check run from a deploy counts like a daily one, so three of them during a long throttle can hide a level until it next passes.
- A tab already open keeps the list it loaded.
- No alarm watches the check, because the free alarm allowance is used up. The app shows when the models were last checked; an old date means the check has stopped.
- With `chat_enabled = false` it calls no model, and the list is left as it was.

## Changing the rules

Adding a family or raising the price limit needs the owner's approval. New models inside a family do not. To add a family:

1. Review its license and terms.
2. **Read AWS's [abuse detection](https://docs.aws.amazon.com/bedrock/latest/userguide/abuse-detection.html) page** (#176). If it names a model the prefix would match as one whose inputs or outputs are kept, do not add the family: the app tells users what is kept, and that wording would no longer be true. Record the date you read it above.
3. Update this page and [`docs/cost.md`](../docs/cost.md).

The page changes without notice, and nothing re-reads it for families already approved. With many more levels per model, check the check still fits its 900 seconds (a test does).
