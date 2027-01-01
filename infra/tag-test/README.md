# Session tag test (#234)

**Status: run on 2027-01-01 with the string claim form, and every check passed** ([record](https://github.com/jc9-duck/conceptchat/issues/234)); then removed. That run used a temporary wrapper, because AWS CLI 2.37 on macOS cannot read `file:///dev/stdin`. `run.sh` now passes that input through a private temporary file; the changed script has not been run. It answers two questions before any of [option D](../../docs/automatic-user-setup-design.md#recommended-option-d) is built:

1. Does AWS STS accept a session tag claim that a pre-token-generation trigger adds to a Cognito ID token?
2. Does that tag reach a KMS key policy check, on a direct call and on the KMS calls S3 makes for the caller?

It is temporary. It has its own user pool, key, bucket and roles, and its own state. It does not read or change anything of `infra/dev`, so it cannot affect sign-in, chat or saved data. `deploy.sh` never touches it, and it exists only if you apply it.

## What it creates, and the cost

16 resources, all named or tagged as `openchat-tagtest` / `Purpose = tag-test`:

| Resource | Purpose |
| --- | --- |
| Cognito user pool and app client | No domain, no Google, no self sign-up. Three made-up users |
| Lambda function, its role and log group | The pre-token trigger. It may only write its logs |
| IAM OIDC provider and three roles | What the test tokens ask STS for |
| **KMS key** | Its policy allows only sessions tagged `openchat_slot = slot-a` |
| S3 bucket | Holds one line of made-up text |

**Cost.** The KMS key is [USD 1 a month](https://aws.amazon.com/kms/pricing/), billed by the hour. Removed the same day, it is a few cents. It cannot be deleted at once: `tofu destroy` schedules deletion after **7 days**, during which it cannot be used and is not billed. The rest is used a few times and is expected to round to nothing.

## Run it

From the repository root of a checkout that has this directory. Needs OpenTofu, the AWS CLI, Node.js, `openssl`, and your administrator session. The second line is only needed by the real app, and does no harm here.

```bash
export AWS_PROFILE=your-sso-profile
if [ -f ~/.config/openchat/google-env.sh ]; then source ~/.config/openchat/google-env.sh; fi
aws sso login
tofu -chdir=infra/tag-test init -backend-config="path=$HOME/openchat-tagtest.tfstate"
tofu -chdir=infra/tag-test apply
```

**Read the plan before typing `yes`.** It must say **16 to add, 0 to change, 0 to destroy**, and every name must be a test one. Anything else: answer no. Add `-var aws_region=...` to every `tofu` command here if the app is not in `us-east-1`.

If the apply stops because the key policy names a role that AWS does not know yet, run the apply again. Then:

```bash
bash infra/tag-test/run.sh
```

It takes a minute or two.

## What a pass looks like

Every line starts with `PASS`, and it ends:

```text
STS accepts the session tag from a Cognito ID token (string form): YES
The tag reaches the key policy on a direct KMS call:             YES
The tag reaches the key policy when S3 calls KMS:                YES
All checks passed. Now remove the test: see infra/tag-test/README.md.
```

A pass means that a session with the right tag could use the key, and that the same token setup with a wrong tag or none could not, although all three had the same S3 permissions.

## What a fail looks like

A `FAIL` line, up to three lines of the AWS error with account IDs removed, and exit code 1.

| What you see | What it means |
| --- | --- |
| `the claim in A's token is 'none'` | Cognito or the trigger did not add the claim. Nothing else was tested. The function's log group shows whether it failed |
| `STS refused a session on the test role`, or `STS accepts ...: NO` | STS rejected the tagged token, or ignored the tag. Try the nested form below |
| STS `YES`, direct KMS `NO` | The tag is on the session but the key policy did not match it |
| Direct KMS `YES`, S3 `NO` | The tag is lost when S3 calls KMS. Option D does not work for saved conversations as designed |
| `it was ALLOWED` | A wrong or missing tag was let in. Stop and do not build on this |

A new role or policy can take longer than the script's one-minute retry. Run the script once more before believing a refusal of A.

**Try the nested form** if the first answer is not three times `YES`. It changes only the test pool's trigger setting:

```bash
tofu -chdir=infra/tag-test apply -var claim_form=nested   # 0 to add, 1 to change, 0 to destroy
bash infra/tag-test/run.sh
```

When reporting on #234, paste the `PASS`/`FAIL` lines and the three answers. Do not paste the plan: it holds account IDs.

## Remove it

Do this the same day, whatever the result. It works from any checkout that has this directory, because the state is in your home directory.

```bash
export AWS_PROFILE=your-sso-profile
aws sso login
tofu -chdir=infra/tag-test init -backend-config="path=$HOME/openchat-tagtest.tfstate"   # needed in a new checkout
key="$(tofu -chdir=infra/tag-test output -json test | node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(0)).key_arn)')"
tofu -chdir=infra/tag-test destroy   # 16 to destroy, nothing else
tofu -chdir=infra/tag-test state list   # prints nothing
aws kms describe-key --region us-east-1 --key-id "$key" --query KeyMetadata.KeyState   # "PendingDeletion"
rm -f "$HOME"/openchat-tagtest.tfstate*
```

The users, their tokens and the test object go with the pool and bucket. If you added `-var claim_form=nested`, destroy works without it.

**If the state file is lost,** delete by hand what the table above lists: names start with `openchat-tagtest`, the key's description is `OpenChat tag test - delete after use` (schedule its deletion), and the OIDC provider is the one with the test pool's ID. Check the ID before deleting a provider or pool: the real ones are named `openchat-dev`.

**Once #234 has its answer,** delete this directory, its row in [infra/README.md](../README.md) and in [docs/cost.md](../../docs/cost.md), and record the result in the design note.

## Limits of the test

- The test users are Cognito users with a password, not Google users. The claim is added by the same trigger, but sign-in and refresh through the managed login page are not exercised.
- It does not try a bucket policy that tests the tag, or the encryption context the app sends on its own KMS calls.
- It does not try the trigger failing or timing out on the live pool.
- The IAM policies have not been checked with IAM Access Analyzer.

## Security notes

The trust policies name only the test pool's provider and client, so a real user's token is refused. The test roles reach only the test key and bucket, and the live roles do not trust the test pool. Creating a user in the pool or signing one in takes AWS credentials for your account. Passwords are random on each run, and no password or token is printed or saved. Nothing here logs a token.
