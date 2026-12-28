# Reviewed configuration

`models.json` holds the reviewed catalog (#148, #27) and the rules for [discovered models](#discovered-models) (#162). The chat function, its IAM policy (`infra/dev/chat.tf`), the [daily check](#daily-check), and the picker in the web app all read this file. The picker leaves out what the check finds not working. A browser can name a catalog model and effort level, or a discovered model the last check offers; the server checks it.

## Catalog

| Model | ID | License | Context | Effort levels (default in bold) |
| --- | --- | --- | --- | --- |
| NVIDIA Nemotron 3 Super 120B (default) | `nvidia.nemotron-super-3-120b` | [NVIDIA Nemotron Open Model License](https://www.nvidia.com/en-us/agreements/enterprise-software/nvidia-nemotron-open-model-license/) | 256K | Off, Low, **Medium**, High |
| OpenAI gpt-oss-120b | `openai.gpt-oss-120b-1:0` | [Apache 2.0](https://huggingface.co/openai/gpt-oss-120b/blob/main/LICENSE) and a [usage policy](https://huggingface.co/openai/gpt-oss-120b/blob/main/USAGE_POLICY) | 128K | Low, **Medium**, High |
| OpenAI gpt-oss-20b | `openai.gpt-oss-20b-1:0` | [Apache 2.0](https://huggingface.co/openai/gpt-oss-20b/blob/main/LICENSE) and the same usage policy | 128K | Low, **Medium**, High |
| Qwen3 Next 80B A3B | `qwen.qwen3-next-80b-a3b` | [Apache 2.0](https://huggingface.co/Qwen/Qwen3-Next-80B-A3B-Instruct/blob/main/LICENSE) | 256K | None |

IDs, context sizes, and Converse streaming support are from each model's [Bedrock model card](https://docs.aws.amazon.com/bedrock/latest/userguide/model-cards.html), read 2026-12-27. All four are sold by AWS, so none needs an AWS Marketplace subscription, and using them accepts [AWS's terms for each provider](https://aws.amazon.com/legal/bedrock/third-party-models/). Prices and their sources are in [`docs/cost.md`](../docs/cost.md#chat-f-29-f-30).

The gpt-oss usage policy asks you to comply with applicable law. The NVIDIA license was not re-read in full for #148; it includes an indemnity.

Not chosen: Mistral Large 3 and DeepSeek V3.2 cost enough that 2,000 of the largest chats would pass the USD 20 budget, and GLM 5 is marked Legacy.

## Effort

Each level's `request` is sent as `additionalModelRequestFields`. The function discards reasoning output whatever the level.

Every model with levels defaults to Medium (#158), and a test fails if one does not. A user can pick any other level the model offers. Replies may use up to 4,096 output tokens (`chat_max_output_tokens`), with reasoning assumed to count toward that; the chat function has 180 seconds to write one. If a model spends it all reasoning, or finishes with no text, the reply says so. The worst-case cost is in [`docs/cost.md`](../docs/cost.md#chat-f-29-f-30).

- Nemotron's card lists `none`, `low`, `medium`, `high`, and the gpt-oss cards list `low`, `medium`, `high`.
- **Not confirmed:** no AWS page read shows the `reasoning_effort` field in a Converse call to these models. The [OpenAI parameters page](https://docs.aws.amazon.com/bedrock/latest/userguide/model-parameters-openai.html) says to put other chat-completion fields in `additionalModelRequestFields`.
- Qwen3 Next's card says it supports reasoning but lists no levels, and Qwen says the Instruct model does not think, so it has none.

## Probe

From `src/api`, with your AWS credentials, after `npm ci`:

```bash
npm run probe
```

It asks every catalog model at every level (one level at a time for each model, the models side by side), Medium included, to "say hello in 5 words" with the 4,096-token output limit, through the same `ConverseStream` call as chat, and passes only if the reply has text. `reasoning=yes` means the model sent reasoning. It cannot show that a level changed how hard the model thought. Set `MAX_OUTPUT_TOKENS` if you changed `chat_max_output_tokens`.

It uses your permissions, not the function's, so it does not test the IAM policy.

### Tool use

`npm run probe:tools` asks every catalog and discovered model, at every level, to use a made-up tool through the same call (#150). It is billed, for the owner, and changes nothing in the app. How to run it, what it costs and what AWS's docs say are in [`docs/tool-use-results.md`](../docs/tool-use-results.md).

## Discovered models

Each check also lists the Bedrock models in the Region and asks those that meet every rule below. A model is offered **only after it answers**, under its publisher, with no effort menu.

| Rule | Set by |
| --- | --- |
| ID starts with an approved family: Nemotron, gpt-oss, Qwen3, Gemma, Ministral 3, GLM, DeepSeek, Kimi, MiniMax | `discovery.families` |
| ID contains none of `guard`, `embed`, `-max` (safety classifiers, embeddings, closed Qwen) | `discovery.exclude` |
| Text in, streamed text out, callable directly in the Region, not marked Legacy | Bedrock's listing |
| AWS's [public price list](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonBedrock/current/us-east-1/index.json) has a Standard price, and the largest chat costs at most USD 0.01 in model charges | `discovery.maxModelUsdPerChat` |

The price limit keeps the chat cap meaningful, so dearer open models (DeepSeek V3.2, Kimi, MiniMax, the large Qwen3 and GLM) are left out although their families are listed. Amazon Ergo is left out: it needs cross-Region inference and is far above the limit.

**The licenses of discovered models have not been reviewed one by one.** Approving a family approves what Bedrock lists under it. The Zero Data Retention note and the welcome (#167) rely on AWS's [abuse detection](https://docs.aws.amazon.com/bedrock/latest/userguide/abuse-detection.html) page, which names the models whose traffic it keeps: on 2026-12-28 it named none in any approved family. **Check it before approving a family.**

These families, with the catalog, are also the models a [saved reply](../src/api/README.md#saved-format-schema-2) may name. **Do not remove a family** that saved conversations may name, or they can no longer be saved. To stop offering one, add its prefix to `discovery.exclude`.

## Daily check

A function runs the probe once a day (EventBridge Scheduler) and after each `deploy.sh`, with the deployed output limit, time limit, and one retry, under its own role, which may invoke only the catalog's models and the approved families ([`infra/dev/model-check.tf`](../infra/dev/model-check.tf)). Every call starts with a 100-token budget and 30 seconds; a model that only reasoned is asked again with the full limit. Opening the picker never calls a model. The app reads the result from `GET /models` when it loads.

| Result for a level | Effect |
| --- | --- |
| Passes | Offered, at once, even if it was hidden |
| Access denied or model not found | Hidden at once |
| Anything else (throttle, timeout, service error, broken reply, no text) | Hidden after 3 checks in a row |

Only the failing level is hidden; a model goes when none of its levels is left. If the default or the chosen model or level is hidden, the app selects the closest one offered and says so.

A discovered model that fails hides the same way, and one no longer listed goes at once. If Bedrock or the price list cannot be read, the models already found are asked again and none is added.

**Only the whole catalog is offered** if there is no result, the last one is more than 3 days old, nothing passed in the last check, everything would be hidden, or the app cannot read the result. A check in which nothing passed counts against no level. A model added to the catalog is offered until a check says otherwise.

Limits:

- A check after a deploy counts like a daily one, so three deploys during a long throttle can hide a level until it next passes.
- The server still accepts any catalog model. A discovered one is accepted only while the check offers it.
- A tab already open keeps the list it loaded.
- No alarm watches the check, because the free alarm allowance is used up. The app shows when the models were last checked.
- With `chat_enabled = false` it calls no model, so results age out.

## Changing the list

Review the model's license and price first, then update this page and [`docs/cost.md`](../docs/cost.md), and run the probe. Remove any model or level that fails. A catalog model appears only after it is added here, reviewed. With many more levels per model, check the check still fits its 900 seconds (a test does). `defaultEffort` must be `medium`, or `null` when the model has no levels. Also check the Zero Data Retention note against AWS's [abuse detection](https://docs.aws.amazon.com/bedrock/latest/userguide/abuse-detection.html) page: on 2026-12-27 none of these four models was listed there.
