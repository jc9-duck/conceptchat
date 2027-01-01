# Which models can use tools (#150, decision 5)

**Status: the owner ran the probe on 2026-12-28.** Since 2027-01-01 the daily check offers 6 models; Bedrock marks the other 10 of these 16 Legacy. Ten of 16 models could be given tools, including the default. This is a record from before chat had tools; [they have since been added](mcp-tools-design.md), and the daily check now tests each model itself. This page records [the results](#results), what AWS's docs said beforehand, and how to run the probe again.

## What AWS's docs say (read 2026-12-28)

**No model card read says whether a model supports tool use through `ConverseStream`**, the call chat makes. Each card lists client-side tool calling for the `bedrock-mantle` endpoint only. Its `bedrock-runtime` feature table has no tool calling row, as supported or as not supported.

| Model or family | Card read | Converse, response streaming | Tool use through `ConverseStream` | Card's lifecycle |
| --- | --- | --- | --- | --- |
| Nemotron 3 Super 120B (preferred) | [card](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-nvidia-nemotron-super-3-120b.html) | Yes | Not stated | Active |
| gpt-oss-120b | [card](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-openai-gpt-oss-120b.html) | Yes | Not stated | Active |
| gpt-oss-20b | [card](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-openai-gpt-oss-20b.html) | Yes | Not stated | Active |
| Qwen3 Next 80B A3B | [card](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-qwen-qwen3-next-80b-a3b.html) | Yes | Not stated | Active |
| Nemotron, discovered | [Nano 3 30B](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-nvidia-nemotron-nano-3-30b.html) | Yes | Not stated | Active |
| Qwen3, discovered | [32B](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-qwen-qwen3-32b.html), [Coder Next](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-qwen-qwen3-coder-next.html) | Yes | Not stated | Active |
| MiniMax | [M2.5](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-minimax-minimax-m2-5.html) | Yes | Not stated | Active |
| DeepSeek | [V3.2](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-deepseek-deepseek-v3-2.html) | Yes | Not stated | V3.1 is Legacy; V3.2 not checked |
| Gemma 3 | [12B IT](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-google-gemma-3-12b-it.html) | Yes | Not stated | Legacy (4B, 12B, 27B) |
| Ministral 3 | [8B](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-mistral-ai-ministral-3-8b.html) | Yes | Not stated | Legacy (3B, 8B, 14B) |
| GLM | [4.7 Flash](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-zai-glm-4-7-flash.html) | Yes | Not stated | 4.7 Flash is Legacy |
| Kimi | [K2.5](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-moonshot-ai-kimi-k2-5.html) | Yes | Not stated | Legacy |

- Not read: the cards for Qwen3 Coder 30B, Coder 480B, 235B and VL; GLM 4.7 and 5.x; MiniMax M2 and M2.1; Kimi K2 Thinking and K3.
- Discovery leaves out models that Bedrock lists as Legacy, and Gemma 4 is on `bedrock-mantle` only. The cards suggested that no Gemma 3 or Ministral 3 model would be found, but the run tested all six, and GLM 4.7 Flash. Why the cards' lifecycle column and discovery differ was not checked.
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
| The four models first listed here (11 model and effort pairs), expected | 33 | about USD 0.01 |
| The same four, at most | 44 | about USD 0.12 |
| Each discovered model, expected and at most | 3 and 4 | under USD 0.01 and at most USD 0.12 |

With 30 discovered models that is 123 calls expected, 164 at most, and at most about USD 3.75 (every model priced at the [limit](../config/README.md#the-price-limit)). The real number is not known until the dry run. "Expected" assumes 400 input and 300 output tokens a call; "at most" assumes 1,500 input tokens and the full 4,096 output limit. Both are estimates from list prices, not measurements. Only throttled or failed requests are retried, once, by the SDK. These calls are outside the app's chat cap.

It runs with your permissions, not the chat function's, so it does not test the IAM policy.

## Results

The owner's run of 2026-12-28: 16 models, 71 calls, about USD 0.0034 in model charges. The rows below are the owner's summary of the script's output, not the script's own table, and this page's author did not run the probe.

| Model | Result | Reason | Tools |
| --- | --- | --- | --- |
| `nvidia.nemotron-nano-12b-v2` | pass | | On |
| `qwen.qwen3-next-80b-a3b` | pass | | On |
| `qwen.qwen3-32b-v1:0` | pass | | On |
| `mistral.ministral-3-3b-instruct` | pass | | On |
| `mistral.ministral-3-8b-instruct` | pass | | On |
| `mistral.ministral-3-14b-instruct` | pass | | On |
| `openai.gpt-oss-20b-1:0` | pass | | On |
| `openai.gpt-oss-120b-1:0` | pass | | On |
| `zai.glm-4.7-flash` | pass | | On |
| `nvidia.nemotron-super-3-120b` (default) | partial | At High only: refused its own reasoning sent back with the tool result, and worked without it | On, reasoning dropped |
| `nvidia.nemotron-nano-3-30b` | partial | At None: did not answer the question that needs no tool | Off |
| `nvidia.nemotron-nano-9b-v2` | partial | Wrote a tool call as text when none was needed | Off |
| `google.gemma-3-4b-it` | fail | Answered without asking for the tool | Off |
| `google.gemma-3-12b-it` | fail | Answered without asking for the tool | Off |
| `google.gemma-3-27b-it` | fail | Answered without asking for the tool | Off |
| `qwen.qwen3-coder-30b-a3b-v1:0` | fail | The tool input was not a JSON object | Off |

Each step was asked once, so one odd answer can put a model in the wrong row. The probe sent reasoning back where a model returned it. It did not try the others without it, which is what chat will do.

## What the results decide

- **Tools are on for the nine passes and for Nemotron 3 Super**, whose reasoning is dropped when the result goes back.
- **The default model can use tools**, so no one has to change model to try them.
- **The table above is a record, not configuration.** No list of models is written into the app. The daily model check [tests tool use itself](mcp-tools-design.md#which-models-get-tools) when a model first appears, saves the answer, and chat enforces it, so its answers can differ from this run.

The earlier suggestion to give discovered models no tools is dropped: since #171 every model is discovered.
