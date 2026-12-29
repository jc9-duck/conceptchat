# Cost inventory

What OpenChat is expected to be charged for. **In the owner's deployment, the OpenTofu state bucket, static frontend, Cognito sign-in, the base API, chat (F-29, F-30), saved conversations (#139), the model check, the tools Gateway (#150), and memory (#165) have been applied.** No costs have been measured per service: every figure here is an expectation. It lists cost drivers from the approved plan; check the linked AWS pricing pages for current rates and free-tier terms. Update it in the same PR as any change that adds a cost driver.

## Inventory

| Item | Charged for | Fixed or usage | Planned control |
| --- | --- | --- | --- |
| [KMS customer-managed keys](https://aws.amazon.com/kms/pricing/) | Each key per month (USD 1 as of December 2026; first and second rotations each add USD 1) | **Fixed** | Two keys, one per user (#139). Keys scheduled for deletion are not charged |
| [KMS requests](https://aws.amazon.com/kms/pricing/) | Encrypt, decrypt, and data-key API calls | Usage | Two users; [memory](#saved-conversations-139) adds one request for each memory in each chat |
| [Bedrock tokens](https://aws.amazon.com/bedrock/pricing/) | Input and output tokens, by model | Usage | On-demand only, only models the [check offers](../config/README.md#which-models-are-offered), bounded context and output length, [a cap on chats](#chat-f-29-f-30) |
| [CloudFront](https://aws.amazon.com/cloudfront/pricing/) | Free flat-rate plan: no monthly charge and no overage charges | **Fixed** (USD 0) | 1 million requests and 100 GB a month; cache hashed static assets, compression |
| CloudFront Functions | Included in the Free plan | Usage (covered) | Two small functions |
| [Cognito user pool](https://aws.amazon.com/cognito/pricing/) | Monthly active users (Essentials plan) | Usage | Two users, far inside the free tier; no SMS, email, or Plus features |
| [Lambda](https://aws.amazon.com/lambda/pricing/) | Requests and duration. The pre-sign-up function, five API functions (health, identity, model list, chat, conversations), and the [model check](#model-check-154-162) | Usage | arm64; 128 to 512 MB; 5 to 900 second timeouts; no provisioned concurrency |
| [API Gateway REST](https://aws.amazon.com/api-gateway/pricing/) (F-16) | Requests and data transfer out. No free tier after an account's first 12 months | Usage | Stage throttling; no cache cluster |
| [CloudWatch alarms](https://aws.amazon.com/cloudwatch/pricing/) (F-16) | Alarm metrics beyond 10 | Covered by the free allowance | Ten standard alarm metrics, the whole free allowance; no detailed API metrics |
| [SNS](https://aws.amazon.com/sns/pricing/) (F-16) | Requests and email deliveries | Usage | Alarm email only |
| [S3](https://aws.amazon.com/s3/pricing/) | Storage and requests (site assets, saved conversations, OpenTofu state) | Usage | No lifecycle rules: deleting a conversation removes its versions; old state versions are kept |
| [DynamoDB on-demand](https://aws.amazon.com/dynamodb/pricing/) | Read and write requests, storage | Usage | On-demand capacity, no provisioned throughput. Today: the chat count, the model check's result, saved-conversation entries, a marker of about 100 bytes for each deleted one (kept), and memories |
| [CloudWatch Logs](https://aws.amazon.com/cloudwatch/pricing/) | Log ingestion and retention | Usage | Explicit retention period on every log group; no prompt or completion logging |
| [Route 53](https://aws.amazon.com/route53/pricing/) | DNS queries. Alias queries to CloudFront are not charged. A hosted zone has its own monthly charge. Custom domain only | Usage | Reuse your existing zone; alias records; or [use the CloudFront address](../infra/README.md#choose-your-address) and no Route 53 |
| [AWS WAF](https://aws.amazon.com/waf/pricing/) | One web ACL and one rate-based rule | Covered by the CloudFront Free plan | Billed separately if the plan is not in place (see below) |
| [AgentCore Gateway](https://aws.amazon.com/bedrock/agentcore/pricing/) (#150) | Tool lists and calls, USD 0.005 per 1,000. No hourly or monthly charge | Usage | Off by default (`tools_enabled`); no semantic search, stored credential, or log delivery. Chat calls it only for approved calls, at most 5 in a reply |
| Any always-on resource (NAT gateway, EC2, containers, load balancer, provisioned concurrency) | Hourly, even when idle | **Fixed** | **Avoid.** Needs an explicit, reviewed decision |

## Sign-in (F-13, F-14)

Read from AWS pricing on 2026-12-22; check again before applying. The Essentials plan has an indefinite free tier of 10,000 monthly active users a month for direct and social sign-in, per account or organization. Google and Apple are social providers, so two users are expected to cost USD 0. The plan is needed for managed login and refresh token rotation. The `amazoncognito.com` prefix domain has no separate charge; there is no custom domain.

**Outside AWS:** Sign in with Apple is off and deferred, so it costs nothing today. Turning it on needs an [Apple Developer Program](https://developer.apple.com/programs/) membership, a fixed USD 99 a year (price varies by region), if the owner does not already have one. The Google OAuth client is not expected to cost anything.

**Allowlist (F-14).** The pre-sign-up function has no fixed charge. It runs once for each sign-up attempt, including each denied one, so anyone who reaches the login page can cause invocations and log lines; each is small and billed by use. Its log group keeps 14 days. The IAM role and policy have no charge. Nothing added is billed while idle.

**Browser sign-in (F-15)** adds no AWS resource and no new charge. It changes the code of an existing CloudFront Function, and token refreshes by two users do not add monthly active users.

## Base API (F-16, F-17)

Nothing added is billed while idle: two REST APIs, two functions, and log groups are billed only by use. There is no API cache, custom domain, WAF web ACL, or provisioned concurrency.

**Alarms.** CloudWatch's always-free allowance is [10 standard alarm metrics](https://aws.amazon.com/cloudwatch/pricing/) a month. The base API used 4; [chat](#chat-f-29-f-30) and [saved conversations](#saved-conversations-139) brought it to 10, leaving none. The owner found no existing alarms in 18 Regions; `me-south-1` timed out and was not checked.

**Abuse.** `/health` and the preflight requests need no sign-in. Throttling applies to each method separately. Besides `POST /chat`, which is far lower, each API has 19 methods, at 2 requests a second on the live API and 1 on the local one: about 57 a second in total. Traffic held at every limit for a month would be about 148 million requests, at about USD 3.50 per million (the first REST tier in `us-east-1`, from the pricing page on 2026-12-25) about **USD 520**, plus data transfer, Lambda, and log ingestion. This assumes every request is billed, so it is an upper estimate. Normal use by two people is a few cents at most. Throttling is not a spending cap.

## Chat (F-29, F-30)

Nothing added is billed while idle. New: one function, one on-demand DynamoDB table holding two counters, one log metric filter and its custom metric, and five more alarms (nine alarm metrics in all, inside the free 10). No KMS key, cache, or provisioned capacity.

**Model prices, for example** (`us-east-1`, Standard tier, USD per million tokens, read 2026-12-27). These four were the first models offered; the list is now [whatever passes the check](../config/README.md#which-models-are-offered), and the app reads each price from AWS's price list:

| Model | Input | Output | Largest chat the limits allow | 2,000 of them |
| --- | --- | --- | --- | --- |
| NVIDIA Nemotron 3 Super 120B (preferred) | 0.15 | 0.65 | USD 0.0081 | USD 16.20 |
| OpenAI gpt-oss-120b | 0.15 | 0.60 | USD 0.0079 | USD 15.80 |
| OpenAI gpt-oss-20b | 0.07 | 0.30 | USD 0.0041 | USD 8.20 |
| Qwen3 Next 80B A3B | 0.15 | 1.20 | **USD 0.0103** | **USD 20.60** |

Sources: [AWS's price list](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonBedrock/current/us-east-1/index.json) for the first three. It has no `bedrock-runtime` Standard row for Qwen3 Next, so that price is from the [pricing page](https://aws.amazon.com/bedrock/pricing/); the price list's row for the same model on the other endpoint says USD 0.14 input.

"Largest" is 32,000 input tokens (at least one byte per token for the 32 KB body limit) and 4,096 output tokens, with about USD 0.0006 of Lambda time for a 180-second run. A typical chat of 1,500 input and 1,500 output tokens (answer and reasoning at Medium, a guess) on the default model is about USD 0.0012. API Gateway and DynamoDB add a few millionths of a dollar each. Lambda and DynamoDB rates were not re-read for this estimate. Nothing has been measured.

**Effort** does not raise the largest case: reasoning is assumed to count as output and to stay inside the same output limit. It does make a typical chat cost more. Models with levels default to Medium (#158), and the limit was raised from 1,024 to 4,096 tokens so that reasoning leaves room for an answer; a long think can still use it all, and the chat then says so. AWS's pages do not confirm either assumption for these models.

**The cap.** 100 chats a day and 2,000 a month, for all users and both APIs together, counted in UTC. Stopped and failed chats count.

| Held at the cap | Model and function cost, at most about |
| --- | --- |
| One day | USD 1.06 |
| One month | **USD 21.20**, just over the USD 20 budget, which the whole account shares |

The cap counts chats, not money, so the figures above assume every chat uses a model at the [price limit](../config/README.md#which-models-are-offered) (USD 0.01 in model charges for the largest chat, about USD 0.0106 with function time).

**The worst case does not fit the budget.** It needs all 2,000 chats at the price limit with the largest input, a 4,096-token reply, and a 180-second run. A monthly cap of 1,800 would bring it under USD 20, and 1,500 (about USD 15.90) would leave room for the KMS keys and the rest of the account. 4,096 is also the most `chat_max_output_tokens` accepts. To change a limit, see the [runbook](../infra/README.md#chat-f-29-f-30).

**Without the cap**, the throttles alone would allow about 390,000 chats a month, roughly USD 4,000 if every one were the largest. Throttling is not a cap; the count is.

**What the cap does not cover:** API requests that never reach the model (see [Abuse](#base-api-f-16-f-17)), and any other use of Bedrock in the account. The `chat-volume` alarm fires at 30 chat requests in an hour. Running the [probe](../config/README.md#probe) is outside the cap: one or two small calls for each model and effort level, expected under USD 0.01 in all. The owner's [tool-use probe](tool-use-results.md#calls-and-cost) (#150) is outside it too: 3 calls for each model and effort level, a few cents at most expected. So is the [model check](#model-check-154-162).

## Model check (#154, #162)

Nothing added is billed while idle, but **the daily run is a steady usage cost**: it happens whether or not anyone chats. It adds one scheduled function, one on-demand DynamoDB table with one item, one schedule, a log group, and the `GET /models` route. No alarm, so the ten in use stay the free ten. Listing models and reading the public price list cost nothing.

Each run asks each [discovered model](../config/README.md#which-models-are-offered), at each effort level, for five words. The table assumes about 40 model and level pairs; the real number is not known until a run.

| | Per run | 31 daily runs |
| --- | --- | --- |
| Expected (100-token budget) | Under USD 0.01 | Under USD 0.30 |
| Worst: every model only reasons and each retry uses 4,096 tokens | About USD 0.30 | About **USD 9** |
| Function time, worst: 900 seconds at 256 MB | Under USD 0.01 | About USD 0.10 |

**Chat with tools (#150).** Every model call, including each continuation after an approval, counts against the cap, so a reply with one approved call uses 2 chats and one with five separate calls uses 6. The chat function is billed while it waits for a tool. A request can carry up to 24 KB of tool results on top of the conversation, so the largest reply step is about twice as large and the [worst month](#chat-f-29-f-30) goes from about USD 21 to **about USD 42** (the owner kept the caps). The signing key is a random value in the function's settings: no secret service, no charge.

**Tool tests (#150), only with `tools_enabled`.** Each model and level is tested once, with 3 calls, when it first passes; a failure is tested once more. The owner's probe of 16 models made 71 calls for about USD 0.0034. Worst case for 40 pairs, every call using its whole output: about USD 1.20, once. A new test version tests them all again.

A deploy adds a run only with `--check-models`, or when it creates the check. These are estimates from AWS's prices; nothing has been measured. The bounds are the price limit, the schedule (once a day), no rerun of a failed run, at most one retry of a request, `chat_max_output_tokens`, and the time limit of each call. The chat cap does not count these calls, so add them to the [capped figures](#chat-f-29-f-30). `chat_enabled = false` stops them.

**Models and the chat cap.** Every offered model is within the price limit, so the [capped figures](#chat-f-29-f-30) bound all of them.

[EventBridge Scheduler](https://aws.amazon.com/eventbridge/pricing/) includes 14 million invocations a month free (read 2026-12-28); this uses about 31. Lambda and DynamoDB use is a few requests a day. Each app load adds one `GET /models` request and one read, and each chat one more read.

## Saved conversations (#139)

**This adds the only fixed charge: two KMS keys**, USD 2 a month from the day they are created, about USD 4 after the first yearly rotation and USD 6 after the second ([KMS pricing](https://aws.amazon.com/kms/pricing/)). A user who brings a key from their own account pays for it there.

Everything else is billed by use: KMS requests (20,000 a month free), S3 storage and requests, on-demand DynamoDB, one function, its logs, and its routes. One new alarm makes ten alarm metrics, the whole free allowance.

**Versions.** Every save stores the conversation again and keeps the old one. With 100 conversations of 100 saves, averaging 128 KB, one user holds about 1.3 GB, about USD 0.03 a month at USD 0.023 per GB. At the hard limits (100 conversations, 200 saves, 384 KiB each) it is about 7.9 GB, about USD 0.18. Schema 2 (#59) adds about 27 KB to a 200-message conversation. Saved tool calls (#150, schema 3) add at most about 35 KB to a reply, inside the same 384 KiB limit, so the hard limits are unchanged. These are estimates; nothing has been measured. Deleting a conversation removes its versions. Object Lock has no charge.

The IAM roles, OIDC provider, and STS calls have no charge. There is no point-in-time recovery, S3 access logging, or CloudTrail data events.

**Memory (#165)** adds no resource and no fixed charge: items in the same table, the same function, and a signing key held in the state. It adds requests and model input:

- Each chat with memory reads the records once and makes one KMS request per memory, at most 20 by default. Loading the app or opening the panel does the same. At the 100-a-day chat limit that is about 2,000 KMS requests a day, about 60,000 a month against 20,000 free, or about USD 0.12 a month.
- A short note that the model cannot save memories is input on every message, with memory or without: about 60 tokens (an estimate) (#206).
- **The text is input to the model on every message.** At the defaults it is at most 10,000 characters, roughly 2,500 tokens (an estimate), on each request, including each continuation after a tool approval. `memory_max_count` and `memory_max_chars` set it. The model price limit (`maxModelUsdPerChat`) was not recalculated to include it.

## Budgets are not a spending cap

[AWS Budgets](https://docs.aws.amazon.com/cost-management/latest/userguide/budgets-managing-costs.html) alerts are informational. They **do not stop or cap spending**, and billing data lags actual usage. Limiting spend needs application limits, service quotas, and someone acting on the alert. The Free plan has no overage charges for what it covers; everything else in this inventory can still be billed by use. The owner monitors billing.

The account has one budget: USD 20 a month, alerting by email at 85% and 100% of actual and 100% of forecast spend, with no budget actions. It covers the whole account, not only OpenChat. On 2026-12-24 all three alerts were in `ALARM`; the cause has not been analyzed.

## Static frontend (F-12)

Each deployment [chooses its own address](../infra/README.md#choose-your-address). The configuration is in [`infra/dev`](../infra/README.md). The frontend was deployed on 2026-12-22 on pay-as-you-go CloudFront without WAF, and moved to the Free plan with WAF the same day. The subscription is `ACTIVE`.

### CloudFront pricing decision: Free flat-rate plan with WAF

On 2026-12-22 the owner chose the [CloudFront Free flat-rate plan](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/flat-rate-pricing-plan.html), with its included AWS WAF, replacing the earlier pay-as-you-go, no-WAF decision. The terms below were read from AWS documentation on that date; check them again before relying on them.

| | Free plan |
| --- | --- |
| Monthly price | USD 0 |
| Allowances | 1 million requests and 100 GB of data transfer a month |
| Overage | **No overage charges.** Allowances are not hard limits; sustained excess can slow delivery. Requests blocked by WAF do not count |
| WAF | Required, and covered: web ACL, rules, and request fees. At most 5 rules; no rule groups |
| Also included | DDoS protection, TLS certificate, CloudFront Functions, 5 GB of S3 Standard storage credits |
| Quota | 3 Free plans per AWS account |

The configuration uses one rate-based rule: an IP address is blocked while it exceeds 500 requests in 5 minutes.

**What the plan does not cover here.** The custom domain's hosted zone is not attached to the plan, so it keeps its own monthly charge. S3 use beyond the credits and any service outside the plan is billed normally. The ACM certificate has no charge.

**What the plan restricts.** Custom response headers policies and custom cache policies need a paid tier. The distribution therefore uses the managed `SecurityHeadersPolicy` and `CachingOptimized` policies, and a CloudFront Function sets the stricter security headers.

### Risk: a web ACL without a plan is billed

The web ACL must exist before the subscription. If the subscription fails or is cancelled and the web ACL stays, it is billed at [AWS WAF](https://aws.amazon.com/waf/pricing/) rates:

| Period | Fixed per month | Per million requests |
| --- | --- | --- |
| Through 2027-01-31 | USD 5 per web ACL plus USD 1 per rule or managed rule group | USD 0.60 |
| From 2027-02-01 | About USD 7.30 per protected distribution (USD 0.01 per hour), rules included | USD 0.60 |

Accounts on the AWS Free account plan, and accounts that already have 3 Free plans, cannot subscribe ([new accounts](../infra/README.md#new-aws-account)). This account's subscription succeeded on 2026-12-22. For a new account, check eligibility before applying, and follow the [recovery steps](../infra/README.md#if-the-subscription-fails) if the subscription fails. A budget alert gives notice but stops nothing.
