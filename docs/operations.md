# Operations and teardown

For the person who owns the AWS account. Coding agents do not run any of this ([AGENTS.md](../AGENTS.md)). Setup and each feature's settings are in the [OpenTofu runbook](../infra/README.md); this page covers running, stopping and removing a deployment.

**Not rehearsed.** No full [clean-environment rehearsal](#clean-environment-rehearsal) has been run, so [#40](https://github.com/jc9-duck/conceptchat/issues/40) stays open on that point. The commands were checked against the code, and the AWS behaviour against AWS's documentation.

## What has been tried

From this repository's records on 2027-01-01. "Not tried" means treat the steps as unproven and read each result before going on.

| Procedure | Tried? |
| --- | --- |
| [Updating a deployment](#deployment) with `deploy.sh` | Yes, routinely ([records](../infra/README.md)) |
| First deploy into an empty account | Once, on 2027-01-01, needing extra runs. The [fixes](https://github.com/jc9-duck/conceptchat/issues/312) have not been tried on an empty account |
| [Account move](account-move.md) | Only its first deploy (the row above) |
| [Restoring state](#state-access) | Not tried |
| [Replacing secrets and signing keys](#rotating-secrets) | Not tried |
| [Disabling and restoring a KMS key](#kms-keys) | Not tried |
| [Revoking a user](#revoking-a-user) | Not tried |
| [Containment](#1-contain) and undoing it | Not tried |
| [Teardown](#teardown) | Not tried |

## Deploy pipeline

If you set up the [deploy pipeline](../infra/pipeline/README.md), its guide covers [stopping it and revoking its roles](../infra/pipeline/README.md#stop-or-remove). Turn it off before an incident deploy by hand or a teardown.

## Before any command

From the repository root, on an up-to-date `main`:

```bash
git switch main && git pull --ff-only
export AWS_PROFILE=your-sso-profile
aws sso login
export AWS_REGION=us-east-1   # your aws_region, if you changed it
if [ -f ~/.config/openchat/google-env.sh ]; then source ~/.config/openchat/google-env.sh; fi
tofu -chdir=infra/dev init -backend-config=../backend.hcl
```

A new checkout first needs the [ignored files](../infra/README.md#using-a-new-checkout) and your `terraform.tfvars`. Do not paste command output into issues, PRs or chat: it can hold addresses, user IDs and your account ID.

## Deployment

- **First time:** [Deploy your own copy](../infra/README.md#deploy-your-own-copy).
- **To a new account in your organization:** [account move](account-move.md).
- **Every time after:** `bash infra/deploy.sh`. [What it checks](../infra/README.md#deploy-or-update); read the plan before typing `yes`.
- **Answer no** if the plan destroys or replaces the user pool, app client, REST APIs, CloudFront distribution, KMS keys, conversations bucket or a table.
- **Roll back:** revert on `main` through a pull request, then deploy. This rolls back code, not data.

## State access

The state holds the Google client secret, the allowed addresses and the signing keys. So do saved plan files.

- **Who can read it:** anyone your account's IAM permissions allow to read the state bucket. The bucket is private, encrypted and versioned ([design](../infra/README.md#state-design)); no policy of its own narrows access further, and reads are not logged.
- **Check your access:** `tofu -chdir=infra/dev state list`.
- **Stale lock, or damaged state:** [Recovery](../infra/README.md#recovery). To put an earlier version back without writing secrets to disk, list the versions and copy one over the current object. Versioning keeps the one you replace. Do this only while no deploy is running.

  ```bash
  bucket="$(sed -n 's/^bucket *= *"\(.*\)"/\1/p' infra/backend.hcl)"
  aws s3api list-object-versions --bucket "$bucket" --prefix dev/terraform.tfstate \
    --query 'Versions[?Key==`dev/terraform.tfstate`].{id:VersionId,modified:LastModified,latest:IsLatest}' --output table
  aws s3api copy-object --bucket "$bucket" --key dev/terraform.tfstate \
    --copy-source "$bucket/dev/terraform.tfstate?versionId=VERSION_ID"
  tofu -chdir=infra/dev plan   # read it: an older state can be missing newer resources
  ```

## Rotating secrets

| What | How |
| --- | --- |
| Google client secret, Apple key | [Rotation and incidents](../infra/README.md#rotation-and-incidents) |
| Memory signing key | Replace it, as below. Every saved memory and project then shows as not verified, to be deleted and added again; custom instructions too, to be checked and saved again |
| Tool approval signing key | Replace it, as below. Only approvals still waiting are lost |
| Refresh tokens | [Revoke the user](#revoking-a-user) |
| Per-user KMS keys | [Next section](#kms-keys) |

To replace a signing key without publishing the site (use `tools_signing_key` for the tools key):

```bash
(cd src/api && npm ci && npm run build)
(cd src/web && npm ci && npm run build)   # the plan stops without it; nothing is published
tofu -chdir=infra/dev plan -replace='random_password.memory_signing_key[0]' \
  -exclude=aws_s3_object.assets -exclude=aws_s3_object.pages -out=rotate.tfplan
tofu -chdir=infra/dev apply rotate.tfplan   # only after reading the plan
rm infra/dev/rotate.tfplan
```

## KMS keys

One key per user slot, named `alias/openchat-dev-<slot>` (`user-1` and `user-2` by default, plus one for each [invited user](../infra/README.md#invite-a-user-so-they-can-save-at-once-234)). A key you brought yourself is managed in its own account.

**Rotation** is automatic and yearly (`enable_key_rotation`). Saved data needs no change: KMS keeps the old key material and uses it to decrypt. Rotation does not re-encrypt anything, so it does not help after data has been read. The key policy does not allow on-demand rotation. There is no supported way to move a user's saved data to a new key.

**Disabling** stops that user's saved conversations, memories, projects and custom instructions from being read or saved. Deleting them still works. Nothing is lost, and enabling restores access.

```bash
key="$(aws kms describe-key --key-id alias/openchat-dev-user-1 --query KeyMetadata.KeyId --output text)"
aws kms disable-key --key-id "$key"
aws kms enable-key --key-id "$key"    # to restore
aws kms describe-key --key-id "$key" --query KeyMetadata.KeyState --output text
```

**The next apply is expected to enable a disabled key again**, because the configuration does not say it is disabled. While it must stay off, read every plan and answer no to one that enables it. This has not been tried.

**Deleting a key makes its data unreadable for good**, and `prevent_destroy` stops OpenTofu doing it by accident. Disable instead unless you are removing everything. To remove one user's key only, it must first leave the state; that has not been tried ([notes](automatic-user-setup-design.md)).

## Revoking a user

Do the steps in this order.

1. **Stop spending, at once:** [remove their budget](../infra/README.md#spending-budgets-228).

   ```bash
   (cd src/api && npm ci)
   table="$(tofu -chdir=infra/dev output -raw tester_budget_table_name)"
   (cd src/api && npm run budget -- "$table" list)
   (cd src/api && npm run budget -- "$table" remove <sub>)
   ```

   This stops model calls and searches only. They can still sign in, save and read.

2. **Stop access.** Find their username, then disable them and end their sessions.

   ```bash
   pool="$(tofu -chdir=infra/dev output -raw cognito_user_pool_id)"
   aws cognito-idp list-users --user-pool-id "$pool" \
     --query 'Users[].{username:Username,email:Attributes[?Name==`email`].Value|[0],sub:Attributes[?Name==`sub`].Value|[0]}' --output table
   aws cognito-idp admin-disable-user --user-pool-id "$pool" --username '<username>'
   aws cognito-idp admin-user-global-sign-out --user-pool-id "$pool" --username '<username>'
   ```

3. **Stop a new account:** take their address out of `allowed_sign_in_emails` and deploy ([Removing access](../infra/README.md#removing-access)).

4. **If they could save and you distrust them:** in `conversation_users`, leave their slot but remove its `sub` (`"user-2" = {}`), and if it is in `invited_users` set that address to `null` (or they are let back in by tag), and deploy. Their key can then be used by nobody, including sessions already open. Their data stays.

**What lags.** Tokens already issued keep working at the API for up to 15 minutes. AWS credentials they obtained directly with their ID token ([ADR 0001](adr/0001-zero-data-retention.md)) last up to an hour; they reach only their own data, and step 4 cuts off the key.

Disable rather than delete: a deleted user who signs in again gets a new `sub`, and so a new budget.

**To restore them:** `aws cognito-idp admin-enable-user --user-pool-id "$pool" --username '<username>'`, give a budget again with `npm run budget -- "$table" set <sub> <USD>` (run in `src/api`), and put back their address and `sub` if you removed them, then deploy.

## Incidents

### 1. Contain

Pick the smallest that stops the harm. The first three need no deploy, and **the next apply undoes the first two**.

| To stop | Do |
| --- | --- |
| Chats | `aws lambda put-function-concurrency --function-name openchat-dev-api-chat --reserved-concurrent-executions 0` |
| Saving and reading through the app | The same, for `openchat-dev-api-conversations` |
| One person | [Revoking a user](#revoking-a-user) |
| All model calls, including the daily check | `chat_enabled = false` in `terraform.tfvars`, then deploy. Also stop running the [probes](../config/README.md#probe) |
| Web search or tools | `web_search_enabled = false` or `tools_enabled = false`, then deploy |
| All sign-ins | [Suspected leak](../infra/README.md#rotation-and-incidents). This edits committed code, so `deploy.sh` needs it merged first |
| The API routes | [Throttle limits to 0](../infra/README.md#security-and-reliability-decisions). Also a code edit |

To undo the first two, if you are not deploying (with `chat_reserved_concurrency` set, deploy instead, which puts your number back):

```bash
aws lambda delete-function-concurrency --function-name openchat-dev-api-chat
aws lambda delete-function-concurrency --function-name openchat-dev-api-conversations
```

A leaked AWS session or key is the most serious case: it can change everything above. End the session or disable the key in IAM or IAM Identity Center first, following [AWS's guidance](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_access-keys_compromised.html), then check CloudTrail.

### 2. Look

| Source | Holds | Kept |
| --- | --- | --- |
| `/aws/apigateway/openchat-dev-web` and `-local` | Request time, route, status. No addresses or users | 14 days |
| `/aws/lambda/openchat-dev-api-*`, `/aws/lambda/openchat-dev-pre-sign-up`, `/aws/lambda/openchat-dev-pre-token`, `/aws/lambda/openchat-dev-model-check` | Fixed codes. No content | 14 days |
| CloudTrail event history | Management changes, and KMS key use | 90 days |
| [`npm run usage`](../infra/README.md#usage-records-254) | Who used which model, when, and the estimated cost | 90 days per reply |

```bash
aws logs tail /aws/lambda/openchat-dev-api-chat --since 24h
aws cloudtrail lookup-events --lookup-attributes AttributeKey=EventSource,AttributeValue=kms.amazonaws.com --max-results 50
```

There are no CloudFront access logs or S3 data events, so reading a stored object leaves only the KMS record. Alarms notify nobody until you [subscribe](../infra/README.md#alarms-and-notification).

### 3. Recover and report

Rotate what may have been read (state or function settings: Google secret and both signing keys), deploy from a clean `main`, and check that `tofu plan` shows no changes. Undo the containment. Report a vulnerability privately ([SECURITY.md](../SECURITY.md)), and record what happened without personal or account details.

## Cost drivers

Figures, assumptions and caps are in the [cost inventory](cost.md). They are estimates, not measurements.

| Driver | Kind | What limits it |
| --- | --- | --- |
| KMS keys, one per user slot | **Fixed**, each month from creation, used or not; more after the first two rotations | Number of slots, capped by `max_user_keys`. Not billed while pending deletion |
| Bedrock tokens | Usage, and the largest variable cost ([worst month](cost.md#worst-month-at-the-cap)) | Chat caps, per-account budgets, the model price limit |
| Daily model check | Usage, **even with no users** | Once a day; `chat_enabled = false` stops it |
| Web search | Usage beyond the free allowance | Search caps |
| AgentCore Gateway (tools or search on) | Usage, per tool list and call | Off by default; chat caps |
| KMS requests, Lambda, API Gateway, DynamoDB, S3, logs | Usage | Throttles and size limits |
| Route 53 hosted zone (custom domain only) | Fixed; the zone is created outside this project's OpenTofu | Free inside the CloudFront plan if [attached](../infra/README.md#cover-the-hosted-zone-with-the-plan-310) |
| WAF web ACL | Free inside the CloudFront plan, **billed if the plan is lost** | [Recovery](../infra/README.md#if-the-subscription-fails) |

Turning chat off does not stop the KMS key charge. An AWS budget only warns; it stops nothing.

## Clean-environment rehearsal

**Not run.** This is the script for it. It proves that someone can build, run and remove a copy using only the repository.

Use a new account (or one that has never held this project), a fresh clone, and made-up test content. The CloudFront address (`use_custom_domain = false`) avoids a hosted zone charge. The two KMS keys are billed until teardown schedules their deletion, and model calls are billed.

1. Follow [Deploy your own copy](../infra/README.md#deploy-your-own-copy) from the first step. Count the `deploy.sh` runs it takes, and check that `tofu -chdir=infra/dev plan` then shows no changes.
2. Sign in as two users and [map both to keys](../infra/README.md#map-the-users-to-keys). Save a conversation with each, and check neither sees the other's.
3. [State](#state-access): list the versions. Restore the previous one, then plan.
4. [Replace a signing key](#rotating-secrets) and check what shows as not verified.
5. [Disable a key](#kms-keys), check that saving fails and deleting works, then enable it. While it is disabled, also run a plan, to see whether it would enable it.
6. [Revoke the second user](#revoking-a-user), check what they can still do and for how long, then restore them.
7. [Contain](#1-contain) chats, check they are refused, and undo it.
8. [Tear down](#teardown), then run the checks after it. Look at the bill a few days later.

Record the date, version, Region, and pass or fail for each step here, with fixes made to these pages. No account IDs, addresses, user IDs or profile names.

## Teardown

**This permanently deletes all conversations, memories, usage records and users. It has not been tried.** The steps are in [Remove everything](../infra/README.md#remove-everything). Keep this order, because it is what protects the state:

1. Decide. There is no backup. Users can first [export](../src/web/README.md#export) their saved conversations to a file, which nothing imports.
2. Note the key IDs, somewhere private: `tofu -chdir=infra/dev output conversation_key_arns`.
3. Destroy the `dev` root, and check `tofu -chdir=infra/dev state list` prints nothing.
4. Only then move the bootstrap state to a local file, check it, and remove the state bucket.

If a destroy fails partway, keep the state bucket, fix the cause and run it again. Without state, what is left must be found and removed by hand.

**KMS deletion window.** Destroying schedules each key for deletion after 30 days, AWS's longest wait. Until then it cannot encrypt or decrypt, and is not billed. To keep one:

```bash
aws kms cancel-key-deletion --key-id <key id>
aws kms enable-key --key-id <key id>   # cancelling leaves it disabled
```

A cancelled key is billed again and is no longer in OpenTofu. It brings no data back: the objects and entries were deleted by the earlier steps. After the window, nothing can recover the key.

**Check afterwards:**

```bash
aws kms describe-key --key-id <key id> --query 'KeyMetadata.[KeyState,DeletionDate]'   # PendingDeletion
aws wafv2 list-web-acls --scope CLOUDFRONT --region us-east-1 --query 'WebACLs[].Name'   # no openchat-dev-site
```

Then check the Billing console over the following days. Remove [what OpenTofu did not create](../infra/README.md#remove-everything), the [tag test](../infra/tag-test/README.md) if you ever applied it, and your local `terraform.tfvars`, `backend.hcl` and state files.
