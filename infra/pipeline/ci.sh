#!/usr/bin/env bash
# #4: the deploy workflow's two AWS jobs. The repository is public, and so are
# its logs: everything that OpenTofu, the AWS CLI and deploy.sh print goes to a
# file, which is copied to the private state bucket. The log gets fixed
# messages, step names, and plan-check.mjs's list of resource addresses.
#
#   bash infra/pipeline/ci.sh plan|apply
#
# Environment: AWS_ROLE_ARN, TF_STATE_BUCKET, AWS_REGION, and for apply
# BUNDLE_SHA256 and CHECK_MODELS. Plan expects the build job's files in
# $RUNNER_TEMP/build.
set -euo pipefail
umask 077

die() {
  echo "pipeline: $*" >&2
  exit 1
}

phase="${1:-}"
[ "$phase" = plan ] || [ "$phase" = apply ] || die "usage: ci.sh plan|apply"
[ "${GITHUB_ACTIONS:-}" = "true" ] || die "this runs only in GitHub Actions"
[ -n "${AWS_ROLE_ARN:-}" ] && [ -n "${TF_STATE_BUCKET:-}" ] && [ -n "${AWS_REGION:-}" ] ||
  die "not configured: the environment needs the AWS_ROLE_ARN and TF_STATE_BUCKET secrets, and the repository the AWS_REGION variable"
[ -n "${ACTIONS_ID_TOKEN_REQUEST_URL:-}" ] || die "the job has no id-token permission"
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

work="$(mktemp -d "$RUNNER_TEMP/deploy.XXXXXX")"
log="$work/$phase.log"
: >"$log"
run="s3://$TF_STATE_BUCKET/deploy-runs/$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"

# An older run, approved late or run again, must not put old code back.
[ "$(git ls-remote origin refs/heads/main | cut -f1)" = "$GITHUB_SHA" ] ||
  die "main has moved on since this run started; use the newest run"

# --- Credentials, for this process only ---------------------------------------

export AWS_DEFAULT_REGION="$AWS_REGION" AWS_STS_REGIONAL_ENDPOINTS=regional
curl -fsS -H "Authorization: bearer $ACTIONS_ID_TOKEN_REQUEST_TOKEN" \
  "$ACTIONS_ID_TOKEN_REQUEST_URL&audience=sts.amazonaws.com" 2>>"$log" |
  node -e 'process.stdout.write(JSON.parse(require("node:fs").readFileSync(0, "utf8")).value)' \
    >"$work/token" || die "GitHub gave no identity token"
creds="$(aws sts assume-role-with-web-identity --role-arn "$AWS_ROLE_ARN" \
  --role-session-name "deploy-$phase-$GITHUB_RUN_ID" --duration-seconds 3600 \
  --web-identity-token "file://$work/token" \
  --query 'Credentials.[AccessKeyId,SecretAccessKey,SessionToken]' --output text 2>>"$log")" ||
  die "AWS refused the role. Check the role's trust conditions against this environment and branch (infra/pipeline/README.md)"
rm -f "$work/token"
read -r AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN <<<"$creds"
for value in "$AWS_ACCESS_KEY_ID" "$AWS_SECRET_ACCESS_KEY" "$AWS_SESSION_TOKEN"; do
  echo "::add-mask::$value"
done
export AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN
unset creds ACTIONS_ID_TOKEN_REQUEST_TOKEN ACTIONS_ID_TOKEN_REQUEST_URL AWS_ROLE_ARN

# Runs a command with its output in the private log.
quiet() {
  "$@" >>"$log" 2>&1
}

finish() {
  local code=$?
  if [ "$code" != 0 ]; then
    # Step names are fixed strings in deploy.sh; the rest of the log is not.
    echo "pipeline: failed. Last step: $(grep '^== ' "$log" | tail -1 || true)" >&2
  fi
  if aws s3 cp --only-show-errors "$log" "$run/$phase.log" >/dev/null 2>&1; then
    echo "Full log: deploy-runs/$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT/$phase.log in the state bucket."
  fi
  rm -rf "$work" infra/dev/deploy.tfplan infra/dev/terraform.tfvars config/tools.local.json
  exit "$code"
}
trap finish EXIT

printf 'bucket = "%s"\nregion = "%s"\n' "$TF_STATE_BUCKET" "$AWS_REGION" >infra/backend.hcl
export TF_IN_AUTOMATION=1
# The roles may change only roles that have this boundary (infra/pipeline).
export TF_VAR_role_boundary_name=conceptchat-pipeline-boundary

# Lists the plan's changes; stops the run if the pipeline may not apply it.
review() {
  local code=0
  tofu -chdir=infra/dev show -json deploy.tfplan 2>>"$log" |
    node infra/pipeline/plan-check.mjs >"$work/summary.md" 2>>"$log" || code=$?
  { [ "$code" = 0 ] || [ "$code" = 3 ]; } || die "could not read the plan, so nothing was applied"
  {
    printf '### Deploy %s: commit %s\n\n' "$phase" "${GITHUB_SHA:0:7}"
    cat "$work/summary.md"
  } | tee -a "$GITHUB_STEP_SUMMARY"
  [ "$code" = 0 ] || die "blocked. Run bash infra/deploy.sh yourself and read its plan"
}

# --- Plan -----------------------------------------------------------------

if [ "$phase" = plan ]; then
  # Only the two build folders, and only ordinary files, are taken from the job
  # that ran third-party code.
  build="$RUNNER_TEMP/build"
  [ -d "$build/api" ] && [ -d "$build/web" ] || die "the build job's files are missing"
  [ -z "$(find "$build" ! -type f ! -type d)" ] || die "the build holds something that is not a file"
  rm -rf src/api/dist src/web/dist
  cp -R "$build/api" src/api/dist
  cp -R "$build/web" src/web/dist

  quiet aws s3 cp --only-show-errors "s3://$TF_STATE_BUCKET/deploy-config/terraform.tfvars" infra/dev/terraform.tfvars ||
    die "deploy-config/terraform.tfvars is not in the state bucket (infra/pipeline/README.md)"
  # Your own MCP servers, if you have any.
  quiet aws s3 cp --only-show-errors "s3://$TF_STATE_BUCKET/deploy-config/tools.local.json" config/tools.local.json || true

  quiet bash infra/deploy.sh --ci-plan || die "the plan did not finish"
  review

  if ! grep -q 'resource change(s)' "$work/summary.md"; then
    echo "changes=false" >>"$GITHUB_OUTPUT"
    exit 0
  fi
  quiet tar -czf "$work/bundle.tgz" infra/dev/deploy.tfplan infra/dev/.terraform/*.zip src/api/dist src/web/dist ||
    die "could not pack the plan"
  quiet aws s3 cp --only-show-errors "$work/bundle.tgz" "s3://$TF_STATE_BUCKET/deploy-runs/$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT/bundle.tgz" ||
    die "could not hand the plan to the apply job"
  sha="$(sha256sum "$work/bundle.tgz" | cut -d' ' -f1)"
  {
    echo "changes=true"
    echo "sha256=$sha"
    echo "bundle=$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT/bundle.tgz"
  } >>"$GITHUB_OUTPUT"
  printf '\nSaved plan: sha256 `%s`. The apply job applies exactly this.\n' "$sha" >>"$GITHUB_STEP_SUMMARY"
  exit 0
fi

# --- Apply ------------------------------------------------------------------

[ -n "${BUNDLE:-}" ] && [ -n "${BUNDLE_SHA256:-}" ] || die "the plan job handed nothing over"
quiet aws s3 cp --only-show-errors "s3://$TF_STATE_BUCKET/deploy-runs/$BUNDLE" "$work/bundle.tgz" ||
  die "the saved plan is gone; run the whole workflow again"
[ "$(sha256sum "$work/bundle.tgz" | cut -d' ' -f1)" = "$BUNDLE_SHA256" ] ||
  die "the saved plan is not the one that was approved"
rm -rf src/api/dist src/web/dist
quiet tar -xzf "$work/bundle.tgz" || die "could not unpack the plan"

quiet tofu -chdir=infra/dev init -input=false -backend-config=../backend.hcl || die "init failed"
review

args=(--ci-apply)
[ "${CHECK_MODELS:-}" != "true" ] || args+=(--check-models)
quiet bash infra/deploy.sh "${args[@]}" || die "the deploy did not finish"
echo "Deployed commit ${GITHUB_SHA:0:7}. The site and API checks passed."
