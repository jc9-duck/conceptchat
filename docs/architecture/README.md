# ConceptChat architecture diagram

[`implemented.drawio`](implemented.drawio) is the source and [`implemented.svg`](implemented.svg) the export. It shows what the code and OpenTofu on `main` create, checked against `9be6588` (2027-01-01). What is deployed and tested is in the [README](../../README.md#current-status).

**The diagram is public on every copy's site.** The signed-out main page shows this SVG (#289), so put no account IDs, addresses, profile names, or other deployment values in it.

The F-60 target diagram (the plan as of 2026-12-22) was removed in #201: most of it is built, some of it differently. Git history keeps it.

![As-built architecture diagram. The text version follows.](implemented.svg)

## Text version

1. **Browser.** A React single-page app. It gets no AWS credentials and has no direct access to data, keys or models. It loads the signed-in user's profile picture straight from Google (`lh3.googleusercontent.com`).
2. **Static site.** CloudFront with a WAF rate limit serves a private S3 bucket. A custom domain adds ACM and Route 53.
3. **Sign-in.** Cognito managed login with Google, using PKCE. A pre-sign-up Lambda admits only listed emails, at most 10. While someone is invited and not yet pinned, a pre-token Lambda adds their key slot to their ID token (#234). Apple is defined but off.
4. **API.** Two API Gateway REST APIs (live and local development) with a Cognito authorizer. Lambdas: health, identity, model list, chat, conversations.
5. **Chat.** The chat function takes the most the request could cost from the user's budget in DynamoDB (#228; the model list function reads it to show what is left), counts the chat there, records its usage without content there (#254, unless the deployer sets `strict`), reads the model check's result, and streams the reply from Amazon Bedrock. It also asks a model for the title of a newly saved chat, taken from the budget and counted like any chat (#56).
6. **A user's own data.** Saved chats (DynamoDB entries and versioned, locked S3 objects), memories, custom instructions and projects (DynamoDB) are encrypted with that user's KMS key. A role reaches them only when unlocked through STS with the user's ID token. The conversations function reads and writes with it, including titles, renames and the archive mark; search and export are done in the browser from what it returns; the chat function takes a session that can only query and decrypt, to read memories, custom instructions and projects. Its own code sets that limit ([ADR 0001](../adr/0001-zero-data-retention.md)).
7. **Tools.** Only with `tools_enabled` or `web_search_enabled`: after the user approves a call, the chat function calls an AgentCore Gateway, which calls one of two things outside this account: the AWS Knowledge MCP server (a target for each server, with tools on) or the AWS Web Search tool (the `web-search` connector target, with search on; AWS owns it, and the Gateway's role may only invoke it). The chat function counts each search in DynamoDB before sending it. An approved search query leaves here, outside Zero Data Retention. A message that names a blocked site is refused before the model is called. To check that, and before the results are used, the chat function sends the host names in the message and in the results to Cloudflare's filtering DNS and the registered domains to their registries over RDAP, both outside AWS ([the check](../web-search-design.md#the-check-of-the-sites-245)).
8. **Model check.** EventBridge Scheduler runs a Lambda once a day. It reads Bedrock's model list and AWS's public price list, tests each model on Bedrock, and stores the result in DynamoDB.
9. **Operations.** CloudWatch logs (14 days, no chat content) and alarms to SNS. The owner deploys by hand with `infra/deploy.sh`, which runs the dependency installs and builds without the AWS session (#177; sandboxed on macOS only) and publishes a notice to the same topic when a deploy completes (#269); OpenTofu state is in a private S3 bucket. GitHub Actions checks pull requests. An [optional pipeline](../../infra/pipeline/README.md) (#4), off until set up, deploys code, web files and routes with a narrow role and approval before each apply; keys, data and sign-in stay manual.

## Editing and exporting

1. Open the `.drawio` source in the draw.io desktop application and edit it there. Keep status labels and legends as text; do not rely on color alone.
2. Keep the AWS icons embedded in the `.drawio` source. Do not replace them with AWS/CDN URLs, and do not commit the downloaded AWS icon package or a standalone icon collection. Store embedded SVGs as `data:image/svg+xml,<percent-encoded SVG>` data URIs. A form such as `data:image/svg+xml%3Bbase64%2C...` is not a valid data URL (the metadata/payload separator comma must be literal), so it renders broken icons in draw.io and browsers; see issue #85.
3. Export the edited source over the matching SVG, in the light theme:

   ```bash
   /Applications/draw.io.app/Contents/MacOS/draw.io --export --format svg --theme light \
     --output docs/architecture/implemented.svg docs/architecture/implemented.drawio
   ```

4. Review the exported SVG and a temporary PNG or other rendered preview for clipped text, overlapping nodes, missing icons, and misleading arrows. Keep temporary exports out of the repository. Confirm every AWS icon renders; an icon that appears only as a placeholder in draw.io or a browser preview is a broken embed, not a valid diagram.
5. Re-export from the committed source and confirm there is no unexpected diff. Source and SVG must change together; do not hand-edit the SVG. Confirm no `%3Bbase64` icon URI remains in either file.

When the architecture changes, update both files, the text version above, the README's image description, and the main page's image description (`MainPage.tsx`) in the same PR. Change the commit and date in the diagram's subtitle and at the top of this page: use the `main` commit you checked against.

## AWS icon terms and attribution

The diagram uses the **AWS Architecture Icons, release 07312026**, obtained from the official [AWS Architecture Icons page](https://aws.amazon.com/architecture/icons/). The page and terms were reviewed on **2026-12-22**.

The AWS page states that customers and partners may use the toolkits and assets to create architecture diagrams and to include icons in materials such as whitepapers, presentations, data sheets, and posters. The icons remain Amazon Web Services property and are subject to AWS copyright, trademark, and site terms. They are used here only to identify AWS services; their use does not imply AWS endorsement of ConceptChat.

Required attribution is included in the diagram footer and repeated here:

> AWS Architecture Icons © Amazon Web Services, Inc. or its affiliates. Used to identify AWS services; not an endorsement.

The AWS icons are third-party assets and are **not** covered by this repository's MIT license. Only the icons used in the diagram are embedded in the `.drawio` source as data URIs. The raw downloadable AWS icon package and temporary exports are not committed.