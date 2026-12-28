# Tools from MCP servers (#150): threat review and DeepWiki's terms

Recorded on 2026-12-28, before the first deployment. It reviews the [design](mcp-tools-design.md). **A coding agent did this review.** It is not an independent security review, and nothing was deployed or tested in an AWS account.

## Result

- **The Gateway (build step 1) can be deployed for the owner's test.** No app role may call it, no user data reaches it, and the owner's script sends fixed public questions.
- **Before users get tools (steps 3 to 6),** deal with findings 1 to 4.
- **Do not turn DeepWiki on for users** until the [terms question](#deepwikis-terms) is answered. This is a recommendation; the owner decides.

## Findings

These add to, or correct, the design's [threat table](mcp-tools-design.md#threats). The rest of that table holds as written, as a plan: its controls in the chat function and the screen are not built.

| # | Finding | What to do | When |
| --- | --- | --- | --- |
| 1 | **A link in the model's answer can carry the conversation out.** Text in a result tells the model to write a link with the user's words in its address. The call approval does not cover it. The app never loads images, but [follows web links](../src/web/src/components/Markdown.tsx), showing the address only on hover | In a reply that used a tool, show each link's full address, or do not make it clickable | Step 4 |
| 2 | **The documentation reader could fetch any page on its server's list,** which includes some GitHub and Read the Docs projects | Allow only `docs.aws.amazon.com` and `aws.amazon.com`. The pattern is in `config/tools.json`; the chat function must enforce it | Step 3 |
| 3 | **The Gateway offers every tool a server has.** Called directly, the two listed 8, of which 4 are allowed; one not allowed returned 991 KB. Only our code keeps to the list, and an account identity allowed `InvokeGateway` can call any of them | Enforce the list in the chat function. Consider giving each target a [fixed tool schema](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/gateway-target-MCPservers.html) so the Gateway itself offers only these; not tried, and not known to work without authorization | Step 3 |
| 4 | **Hidden or right-to-left characters in arguments** can make the approval screen show something other than what is sent | Show such characters escaped, or refuse the call | Steps 3 and 4 |
| 5 | The signed state is only as good as what it covers | Sign one unambiguous encoding and compare in constant time. A user can restart the count of 5 by sending a new message; the chat cap still bounds it | Step 3 |
| 6 | A server decides how much it sends | Stop reading at the size limit before parsing. The owner's script stops at 1 MB; chat's limit is 64 KB | Step 3 |
| 7 | DeepWiki may use what is asked to train models ([below](#deepwikis-terms)) | If it is ever turned on, the notice must say so, not only that its own retention rules apply | Step 4 |
| 8 | A direct call to the Gateway does not pass the chat cap | Accepted: it needs an IAM permission in the owner's account, and costs USD 0.005 per 1,000 calls | |

In the owner's script (built): it signs requests only for a Gateway address, follows no redirect, and strips control characters from server text before printing it.

## DeepWiki's terms

**No document read names DeepWiki or its MCP server.** Its [documentation page](https://docs.devin.ai/work-with-devin/deepwiki-mcp) calls it free, remote and needing no authentication, and links no terms. It is run by Cognition, whose general documents are the closest there is. Whether they cover anonymous DeepWiki calls is **inferred, not stated**. `deepwiki.com` answered HTTP 429, so terms that may be linked there were **not read**.

Read on 2026-12-28: the [Platform Terms of Service](https://cognition.com/terms-of-service) (updated 2026-11-16), [Acceptable Use Policy](https://cognition.com/legal/acceptable-use-policy) (2026-06-30) and [Privacy Policy](https://cognition.com/privacy-policy) (2026-10-26).

| Topic | What they say | For OpenChat |
| --- | --- | --- |
| Who may use it | Access is for "your internal business purposes only"; you may not "make the Services or Documentation available to anyone other than Authorized Users" (ToS 2.1, 2.3) | **The main problem.** Passing DeepWiki to OpenChat's users could break this |
| Reselling and competing | No reselling any portion, and no use "to compete with us or build a competitive product" (AUP) | OpenChat sells nothing and is not meant to compete |
| Training | "Cognition may use Customer Data for model training purposes"; only paid tiers may opt out (ToS 3.3.1) | Assume questions and answers can be kept and used |
| Retention | As long as needed for the service, legal duties or interests; no period (Privacy Policy) | Nothing to promise a user |
| Output | Assigned to the user (ToS 3.1), provided as is, with no promise of accuracy (ToS 8) | Fine for showing it as DeepWiki's |
| Accounts | Agreement is "by accessing the Services", yet the ToS also says access needs registration | Conflicts with anonymous use of the MCP server |
| Age | 13 (ToS) and 18 (Privacy Policy) | Confirm both demo users are 18 or over |
| Limits and ending | No rate limit stated; access can be suspended without notice | A failed call is shown as failed |

**Recommendation:** ask Cognition whether another app may call the public DeepWiki MCP server for its own users, and what it keeps. Until there is a written yes, keep DeepWiki to the owner's testing. To leave it out entirely, remove its entry from `config/tools.json` and apply.
