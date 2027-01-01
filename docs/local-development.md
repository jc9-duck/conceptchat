# Local development

How to run ConceptChat's code on your own machine, what needs a deployed backend, and what to do when something fails.

## What runs where

There is no local backend. `npm run dev` serves the web app from your machine; sign-in, chat and saved data come from Cognito and an API [deployed in your AWS account](../infra/README.md#deploy-your-own-copy).

| You want to | You need |
| --- | --- |
| Change code, run tests, lint and build | The tools below. No accounts |
| See the main page | The same |
| Sign in on `localhost` | A deployed copy with sign-in, and an approved Google account |
| Chat, save, use memory or projects on `localhost` | The same, plus the local API's address |

## Prerequisites

| Tool | Version | For |
| --- | --- | --- |
| Git and Bash | | Everything |
| Node.js with npm | 22 LTS, 22.13 or later, below 23 | Web app, API functions, tests under `tests/infra` |
| OpenTofu | 1.10 or later, below 2.0 | Only the infrastructure checks |

Deploying needs [more](../infra/README.md#prerequisites). If you use a Node version manager, `src/web/.nvmrc` and `src/api/.nvmrc` select major version 22.

**Checked on** 2026-12-31, on macOS, from a fresh clone, with no AWS credentials or settings in the shell: Node.js 22.22.1, npm 11.17.0, OpenTofu 1.13.13. Linux and Windows were not tried here; the pull request checks run on Linux.

## Run and test

Each block starts at the repository root.

**Web app:**

```bash
cd src/web
npm ci
npm run lint
npm run typecheck
npm test
npm run build
npm run dev
```

Open <http://localhost:5173/>. With no settings, you get the main page with "Sign-in isn't set up for this copy of ConceptChat." That is the expected result. Stop the server with Ctrl+C.

`npm run preview` serves the output of `npm run build` at the same address, so stop one server before starting the other. [More on the web app](../src/web/README.md).

**API functions:**

```bash
cd src/api
npm ci
npm run lint
npm run typecheck
npm test
npm run build
```

`npm run build` writes the functions to `dist/`. Nothing serves them locally; the tests call the code with fake AWS clients. [More on the API](../src/api/README.md).

**Repository and infrastructure checks:**

```bash
bash .github/scripts/repository-checks.sh
node --test tests/infra/version.test.mjs
node --test tests/infra/isolate.test.mjs
node --test tests/infra/pre-sign-up.test.mjs
tofu fmt -check -recursive infra
tofu -chdir=infra/bootstrap init -backend=false
tofu -chdir=infra/bootstrap validate
tofu -chdir=infra/dev init -backend=false
tofu -chdir=infra/dev validate
```

`init -backend=false` downloads providers and does not contact AWS. One of the isolation tests runs only on macOS.

**Optional, uses the network but not AWS**, from `src/api` after `npm ci`:

- `npm run domains:check` checks three test host names with Cloudflare and domain registries, as web search does.
- `npm run tools:add -- <id> <https address>` lists an MCP server's tools and writes nothing ([your own servers](../config/README.md#your-own-servers)).

## Settings

Only the web app reads settings, from the ignored file `src/web/.env.local`. `infra/deploy.sh` does not read it (#38): it passes the deployed values itself. All are public values, built into the page, but they identify your account, so do not commit them. Never put a secret in a `VITE_` variable.

| Variable | Needed for | OpenTofu output |
| --- | --- | --- |
| `VITE_COGNITO_LOGIN_URL` | Sign-in | `cognito_hosted_ui_url` |
| `VITE_COGNITO_CLIENT_ID` | Sign-in | `cognito_app_client_id` |
| `VITE_COGNITO_ISSUER` | Sign-in | `cognito_issuer_url` |
| `VITE_API_URL` | Chat and everything behind it | `api_local_url` (not `api_url`, which is for the live site) |

The URLs must start with `https://`. The three `VITE_COGNITO_` values are needed together.

To fill the file from your deployment, use the commands in [Test sign-in locally](../infra/README.md#test-sign-in-locally) and add the API line:

```bash
echo "VITE_API_URL=$(tofu -chdir=infra/dev output -raw api_local_url)" >> src/web/.env.local
```

**Not run:** these commands read your deployment's state, which needs AWS sign-in.

Deployment settings (`TF_VAR_*` and `terraform.tfvars`) are a separate thing: see [Local values](../infra/README.md#local-values).

## Accounts and services for a working sign-in and chat

**Not run:** none of this setup was tried while writing this guide. It is needed once, to deploy.

| Service | What you set up | Where |
| --- | --- | --- |
| AWS account | Paid account plan, command-line sign-in, a budget | [New AWS account](../infra/README.md#new-aws-account) |
| Google | Consent screen and a web OAuth client | [Prerequisites outside AWS](../infra/README.md#prerequisites-outside-aws) |
| Apple | Nothing by default: it is off. To turn it on, a paid Developer Program membership, an App ID, a Services ID and a key | [Same section](../infra/README.md#prerequisites-outside-aws) |
| Cognito | `enable_cognito`, a login prefix, the allowed addresses. OpenTofu creates the rest, including the `localhost` callback | [Local values](../infra/README.md#local-values), [callback URLs](../infra/README.md#callback-and-sign-out-urls) |
| Bedrock | Invocation logging off. Some models need a license, Marketplace agreement or use-case form | [Before the first apply](../infra/README.md#before-the-first-apply), [model access](https://docs.aws.amazon.com/bedrock/latest/userguide/model-access.html) |

Then [test on `localhost`](../infra/README.md#test-locally) (not run here). Chat from `localhost` is real: it calls models in your account, is billed, and counts toward the chat cap and your spending budget.

## Troubleshooting

### Install and start

These were reproduced on macOS.

| What you see | Cause and fix |
| --- | --- |
| `vite: command not found` | Dependencies are not installed. Run `npm ci` in that folder |
| `npm warn EBADENGINE` | Wrong Node.js version. Switch to 22 |
| `Port 5173 is already in use` | Another program has the port. Stop it. The port is fixed because the local API and the sign-out address name it |
| `Found another Vite dev process` (or `preview process`) | A server for this project is already running. Stop it; the message gives its process ID |
| `http://127.0.0.1:5173` does not connect | Use `http://localhost:5173` |
| `npm warn allow-scripts` during `npm ci` | A warning from newer npm. The tests and build passed with it |
| `npm run build` warns that chunks are larger than 500 kB | A warning. The build succeeded |

### Sign-in and chat

These come from the code and the runbook. They were **not reproduced** against a deployment, except the first two, which show in the local page.

| What you see | Cause and fix |
| --- | --- |
| "Sign-in isn't set up for this copy of ConceptChat." | One of the three `VITE_COGNITO_` values is missing or does not start with `https://`. Check `src/web/.env.local` and restart the server |
| The sign-in button shows, but the settings are placeholders | `.env.local` is still a copy of `.env.example`. Placeholder values count as set. Put in your own |
| "This account isn't allowed to use ConceptChat." | The address is not in `allowed_sign_in_emails` ([allowlist](../infra/README.md#sign-up-allowlist-f-14)) |
| Sending a message says chat isn't set up | `VITE_API_URL` is missing |
| The API access check fails | Check that `VITE_API_URL` is `api_local_url`. The live API refuses requests from `localhost` |
| No model to pick | [If no model is offered](../infra/README.md#if-no-model-is-offered) |
| `Development build` instead of a version number | Expected. Only `infra/deploy.sh` [sets the version](../infra/README.md#deployed-version-151) |

For a deployed copy, see the [operations guide](operations.md).
