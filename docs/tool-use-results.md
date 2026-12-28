# Which models can use tools (#150, decision 5)

**Status: the probe has not been run.** Chat has no tools. This page records what AWS's docs say, how to test it, and what the answer changes.

## What AWS's docs say (read 2026-12-28)

**No model card read says whether a model supports tool use through `ConverseStream`**, the call chat makes. Each card lists client-side tool calling for the `bedrock-mantle` endpoint only. Its `bedrock-runtime` feature table has no tool calling row, as supported or as not supported.

| Model or family | Card read | Converse, response streaming | Tool use through `ConverseStream` | Card's lifecycle |
| --- | --- | --- | --- | --- |
| Nemotron 3 Super 120B (catalog, default) | [card](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-nvidia-nemotron-super-3-120b.html) | Yes | Not stated | Active |
| gpt-oss-120b (catalog) | [card](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-openai-gpt-oss-120b.html) | Yes | Not stated | Active |
| gpt-oss-20b (catalog) | [card](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-openai-gpt-oss-20b.html) | Yes | Not stated | Active |
| Qwen3 Next 80B A3B (catalog) | [card](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-qwen-qwen3-next-80b-a3b.html) | Yes | Not stated | Active |
| Nemotron, discovered | [Nano 3 30B](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-nvidia-nemotron-nano-3-30b.html) | Yes | Not stated | Active |
| Qwen3, discovered | [32B](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-qwen-qwen3-32b.html), [Coder Next](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-qwen-qwen3-coder-next.html) | Yes | Not stated | Active |
| MiniMax | [M2.5](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-minimax-minimax-m2-5.html) | Yes | Not stated | Active |
| DeepSeek | [V3.2](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-deepseek-deepseek-v3-2.html) | Yes | Not stated | V3.1 is Legacy; V3.2 not checked |
| Gemma 3 | [12B IT](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-google-gemma-3-12b-it.html) | Yes | Not stated | Legacy (4B, 12B, 27B) |
| Ministral 3 | [8B](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-mistral-ai-ministral-3-8b.html) | Yes | Not stated | Legacy (3B, 8B, 14B) |
| GLM | [4.7 Flash](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-zai-glm-4-7-flash.html) | Yes | Not stated | 4.7 Flash is Legacy |
| Kimi | [K2.5](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-moonshot-ai-kimi-k2-5.html) | Yes | Not stated | Legacy |

- Not read: the cards for Qwen3 Coder 30B, Coder 480B, 235B and VL; GLM 4.7 and 5.x; MiniMax M2 and M2.1; Kimi K2 Thinking and K3.
- Discovery leaves out models that Bedrock lists as Legacy, and Gemma 4 is on `bedrock-mantle` only. If Bedrock's listing agrees with the cards, the probe will find no Gemma or Ministral 3 model.
- [Client-side tool use](https://docs.aws.amazon.com/bedrock/latest/userguide/tool-use-client-side.html) says it works with Converse, that *most* models with tool use also take tools on `ConverseStream`, and names the exceptions (some Llama, Mistral Large, Pixtral and Palmyra models). None of the families above is named. That is not a statement that they work.
- The same page: a model without tool use refuses the request with `This model doesn't support tool use.`
- The `status` field of a tool result is [documented for Amazon Nova and Claude only](https://docs.aws.amazon.com/aws-sdk-php/v3/api/api-bedrock-runtime-2023-09-30.html), so the probe does not send it. A tool loop for these models cannot rely on it to report a failed tool.
- Nothing read says whether these models need their reasoning sent back with a tool result.

## Run it

From `src/api`, with your AWS credentials, after `npm ci`:

```bash
npm run probe:tools -- --dry-run   # lists the models, calls and cost; calls no model
npm run probe:tools                # the run
npm run probe:tools -- qwen        # only model IDs containing "qwen"
```

For each model and effort level it sends chat's `ConverseStream` request (same output limit, same effort setting, no system prompt) plus one made-up tool, `get_stock_count`. Nothing is executed.

1. A question that needs the tool. The model must ask for it with a valid input.
2. A made-up result (7391 units). The final answer must contain that number.
3. A question that does not need it (2 plus 3). The model must answer without the tool.

| Result | Meaning |
| --- | --- |
| pass | All three worked, at every level |
| partial | The round trip worked but something else did not (tool used when not needed, asked twice at once, reasoning refused on the way back), or only some levels worked |
| fail | No valid request, or the answer did not use the result. Step 3 is skipped |
| untested | Throttled, timed out or the service failed. Says nothing about tools: run that model again |

Each step is asked once, so one odd answer can fail a model. Rerun anything that is not a pass before deciding.

## Calls and cost

| | Calls | Model cost |
| --- | --- | --- |
| Catalog (11 model and effort pairs), expected | 33 | about USD 0.01 |
| Catalog, at most | 44 | about USD 0.12 |
| Each discovered model, expected and at most | 3 and 4 | under USD 0.01 and at most USD 0.04 |

With 30 discovered models that is 123 calls expected, 164 at most, and at most about USD 1.35. The real number is not known until the dry run. "Expected" assumes 400 input and 300 output tokens a call; "at most" assumes 1,500 input tokens and the full 4,096 output limit. Both are estimates from list prices, not measurements. Only throttled or failed requests are retried, once, by the SDK. These calls are outside the app's chat cap.

It runs with your permissions, not the chat function's, so it does not test the IAM policy.

## Results

Run on: _(date)_. Calls and cost printed: _(fill in)_.

Paste the table the script prints:

| Model | Result | Reason |
| --- | --- | --- |
| | | |

## Recommendation

Made before any run, so it is a rule to apply to the results, not a finding.

- **Give tools only to models marked pass.** Record it per catalog model in `config/models.json`, and have the server enforce it.
- **Give discovered models no tools.** The daily check only asks for a greeting, and a model that appears later has not been tested.
- **partial:** leave tools off, with one exception. If the only problem is that reasoning was refused on the way back, the loop can drop it, so tools can be on. A model that passes at some levels only stays off in the first version.

## What would change the #150 plan

| If the run shows | Change |
| --- | --- |
| The default (Nemotron 3 Super) does not pass | Tools are not available until the user picks another model, and the screen must say so. Its card does list tool calling on `bedrock-mantle`, but moving there means a second API, new permissions and new code: decide that separately |
| No model passes | Stop before building the Gateway or the tool loop |
| A model passes only with its reasoning kept | The loop must hold reasoning in memory for the length of one reply. Chat discards it today; it still must not be stored or logged |
| Models call the tool when not needed | Approval of every call (decision 4) matters more; keep tools off by default (decision 3) |

Two things to add to the plan whatever the result:

- **The cap (decision 4).** A reply with tool calls is at least two model calls. Five tool calls can be six, out of 100 a day.
- **Cost per chat.** Tool definitions and results are input tokens that the 32 KB limit on the browser's request does not cover. Tool results need their own size limit.
