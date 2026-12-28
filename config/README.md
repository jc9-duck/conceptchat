# Reviewed configuration

`models.json` is the list of models OpenChat offers (#148, #27). The chat function, its IAM policy (`infra/dev/chat.tf`), and the picker in the web app all read this file. A browser can name a model and effort level from it and nothing else; the server checks both.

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

It asks every model at every level, Medium included, to "say hello in 5 words" with the 4,096-token output limit, through the same `ConverseStream` call as chat, and passes only if the reply has text. `reasoning=yes` means the model sent reasoning. It cannot show that a level changed how hard the model thought. Set `MAX_OUTPUT_TOKENS` if you changed `chat_max_output_tokens`.

It uses your permissions, not the function's, so it does not test the IAM policy.

## Changing the list

Review the model's license and price first, then update this page and [`docs/cost.md`](../docs/cost.md), and run the probe. Remove any model or level that fails. `defaultEffort` must be `medium`, or `null` when the model has no levels. Also check the Zero Data Retention note against AWS's [abuse detection](https://docs.aws.amazon.com/bedrock/latest/userguide/abuse-detection.html) page: on 2026-12-27 none of these four models was listed there.
