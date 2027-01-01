#!/usr/bin/env bash
# #234: run the session tag test against the throwaway resources of
# infra/tag-test. Run by the repository owner, after applying that root, with an
# AWS session:
#
#   AWS_PROFILE=your-sso-profile bash infra/tag-test/run.sh
#
# It creates three made-up users in the test pool, signs them in, and tries the
# three roles, the key and the bucket. No token or password is printed or saved.
# Exit code 0 means every check passed. See README.md.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../.."
export AWS_PAGER=""
for tool in aws node openssl tofu; do
  command -v "$tool" >/dev/null || { echo "$tool is not installed" >&2; exit 2; }
done

outputs="$(tofu -chdir=infra/tag-test output -json)"
# out <name> or out roles.<name>
out() {
  printf '%s' "$outputs" | node -e '
    const all = JSON.parse(require("fs").readFileSync(0, "utf8")).test?.value
    const value = process.argv[1].split(".").reduce((v, k) => v?.[k], all)
    if (!value) process.exit(1)
    process.stdout.write(value)
  ' "$1" || { echo "no output $1: apply infra/tag-test first" >&2; exit 2; }
}
AWS_REGION="$(out region)"
export AWS_REGION
claim_form="$(out claim_form)"
pool="$(out pool_id)"
client="$(out client_id)"
bucket="$(out bucket)"
key="$(out key_arn)"
session_role="$(out roles.session)"
listed_role="$(out roles.listed)"
plain_role="$(out roles.no-tagsession)"
aws sts get-caller-identity >/dev/null || { echo "no working AWS session" >&2; exit 2; }

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# Account IDs are removed, so that output can be shared.
redact() { sed -E 's/[0-9]{12}/<account>/g' "$work/err" | grep . | head -3; }

# Retries for up to a minute: new roles and key policies take a moment to apply.
# Standard output goes to $work/out.
eventually() {
  local attempt
  for attempt in 1 2 3 4 5 6 7 8 9 10 11 12; do
    if "$@" >"$work/out" 2>"$work/err"; then return 0; fi
    [ "$attempt" = 12 ] || sleep 5
  done
  return 1
}

# The answers. A failed check marks its question NO.
q_sts=YES q_kms=YES q_s3=YES failures=0
pass() { echo "PASS $1"; }
fail() {
  echo "FAIL $1"
  failures=$((failures + 1))
  case "$2" in
    sts) q_sts=NO ;;
    kms) q_kms=NO ;;
    s3) q_s3=NO ;;
  esac
}

# allowed <question> <name> <command...>
allowed() {
  local question="$1" name="$2"
  shift 2
  if eventually "$@"; then
    pass "$name"
  else
    fail "$name: refused or failed" "$question"
    redact
  fi
}

# denied <question> <name> <command...>: passes only on AccessDenied.
denied() {
  local question="$1" name="$2"
  shift 2
  if "$@" >/dev/null 2>"$work/err"; then
    fail "$name: it was ALLOWED" "$question"
  elif grep -q AccessDenied "$work/err"; then
    pass "$name is refused"
  else
    fail "$name: failed, but not with AccessDenied" "$question"
    redact
  fi
}

# ---------------------------------------------------------------------------
# Users and tokens. Passwords are new on every run and never written down.
# ---------------------------------------------------------------------------

# AWS CLI 2.37 on macOS cannot read file:///dev/stdin ("Invalid JSON received"),
# so input goes through a file in $work, which only its owner can open, and is
# removed after each call.
# from_file <option> <command...>: standard input becomes "<option> file://..."
from_file() {
  local option="$1" file status=0
  shift
  file="$(mktemp "$work/in.XXXXXX")"
  cat >"$file"
  "$@" "$option" "file://$file" || status=$?
  rm -f "$file"
  return "$status"
}

# sign_in <user>: prints "<id token> <refresh token>".
sign_in() {
  local password
  password="Aa1!$(openssl rand -hex 24)"
  if ! aws cognito-idp admin-get-user --user-pool-id "$pool" --username "$1" >/dev/null 2>&1; then
    aws cognito-idp admin-create-user --user-pool-id "$pool" --username "$1" \
      --message-action SUPPRESS >/dev/null
  fi
  printf '{"UserPoolId":"%s","Username":"%s","Password":"%s","Permanent":true}' "$pool" "$1" "$password" |
    from_file --cli-input-json aws cognito-idp admin-set-user-password
  printf '{"UserPoolId":"%s","ClientId":"%s","AuthFlow":"ADMIN_USER_PASSWORD_AUTH","AuthParameters":{"USERNAME":"%s","PASSWORD":"%s"}}' \
    "$pool" "$client" "$1" "$password" |
    from_file --cli-input-json aws cognito-idp admin-initiate-auth \
      --query 'AuthenticationResult.[IdToken,RefreshToken]' --output text
}

# refresh <refresh token>: prints a new ID token.
refresh() {
  printf '{"UserPoolId":"%s","ClientId":"%s","AuthFlow":"REFRESH_TOKEN_AUTH","AuthParameters":{"REFRESH_TOKEN":"%s"}}' \
    "$pool" "$client" "$1" |
    from_file --cli-input-json aws cognito-idp admin-initiate-auth \
      --query 'AuthenticationResult.IdToken' --output text
}

# tag_in <id token>: the tag claim in the token, as "<form>=<slot>", or "none".
tag_in() {
  printf '%s' "$1" | node -e '
    const token = require("fs").readFileSync(0, "utf8").trim()
    const claims = JSON.parse(Buffer.from(token.split(".")[1], "base64url"))
    const tags = "https://aws.amazon.com/tags"
    const one = claims[`${tags}/principal_tags/openchat_slot`]
    const nested = claims[tags]?.principal_tags?.openchat_slot
    console.log(one ? `string=${one}` : nested ? `nested=${[].concat(nested).join()}` : "none")
  '
}

# assume <role> <id token>: prints "<key id> <secret> <session token>".
assume() {
  printf '%s' "$2" | from_file --web-identity-token aws sts assume-role-with-web-identity \
    --role-arn "$1" --role-session-name openchat-tagtest --duration-seconds 900 \
    --query 'Credentials.[AccessKeyId,SecretAccessKey,SessionToken]' --output text
}

# as <credentials> <command...>: run with that session and nothing else.
as() {
  local credentials="$1"
  shift
  (
    read -r id secret token <<<"$credentials"
    unset AWS_PROFILE
    export AWS_ACCESS_KEY_ID="$id" AWS_SECRET_ACCESS_KEY="$secret" AWS_SESSION_TOKEN="$token"
    "$@"
  )
}

echo "Claim form: $claim_form"
echo "-- the token"
read -r token_a refresh_a <<<"$(sign_in tagtest-a)"
read -r token_b _ <<<"$(sign_in tagtest-b)"
read -r token_c _ <<<"$(sign_in tagtest-c)"
[ -n "${token_a:-}" ] && [ -n "${token_b:-}" ] && [ -n "${token_c:-}" ] ||
  { echo "a test user could not sign in" >&2; exit 2; }

found="$(tag_in "$token_a")"
if [ "$found" = "$claim_form=slot-a" ] && [ "$(tag_in "$token_b")" = "$claim_form=slot-b" ] &&
  [ "$(tag_in "$token_c")" = none ]; then
  pass "Cognito put the claim in the ID token (A slot-a, B slot-b, C none)"
else
  echo "FAIL the claim in A's token is '$found': Cognito or the trigger did not add it as asked."
  echo "Nothing about STS or KMS was tested. See infra/tag-test/README.md."
  exit 1
fi

echo "-- STS"
# C first, so that a later refusal from the same role is not just a new role.
allowed sts "a role without sts:TagSession still takes an untagged token (C)" assume "$plain_role" "$token_c"
denied sts "a role without sts:TagSession, given a tagged token (A)," assume "$plain_role" "$token_a"
allowed sts "the role that asks for slot-a takes A" assume "$listed_role" "$token_a"
denied sts "the role that asks for slot-a, given B (slot-b)," assume "$listed_role" "$token_b"
denied sts "the role that asks for slot-a, given C (no tag)," assume "$listed_role" "$token_c"

sessions=()
for token in "$token_a" "$token_b" "$token_c"; do
  if ! eventually assume "$session_role" "$token"; then
    echo "FAIL STS refused a session on the test role"
    redact
    echo "The key was not tested. STS accepts the tag: NO"
    exit 1
  fi
  sessions+=("$(cat "$work/out")")
done
a="${sessions[0]}" b="${sessions[1]}" c="${sessions[2]}"

echo "-- KMS, called directly"
allowed kms "A can encrypt" as "$a" aws kms encrypt --key-id "$key" --plaintext dGVzdA== \
  --query CiphertextBlob --output text
base64 -d <"$work/out" >"$work/ciphertext" 2>/dev/null || true
allowed kms "A can decrypt" as "$a" aws kms decrypt --key-id "$key" --ciphertext-blob "fileb://$work/ciphertext"
denied kms "encrypting as B (wrong tag)" as "$b" aws kms encrypt --key-id "$key" --plaintext dGVzdA==
denied kms "encrypting as C (no tag)" as "$c" aws kms encrypt --key-id "$key" --plaintext dGVzdA==
denied kms "decrypting A's text as B" as "$b" aws kms decrypt --key-id "$key" --ciphertext-blob "fileb://$work/ciphertext"
denied kms "decrypting A's text as C" as "$c" aws kms decrypt --key-id "$key" --ciphertext-blob "fileb://$work/ciphertext"

echo "-- KMS, called by S3 for the caller"
printf 'Made-up test text.\n' >"$work/body"
put() {
  as "$1" aws s3api put-object --bucket "$bucket" --key "$2" --body "$work/body" \
    --server-side-encryption aws:kms --ssekms-key-id "$key"
}
allowed s3 "A can write an object with the key" put "$a" a.txt
allowed s3 "A can read it back" as "$a" aws s3api get-object --bucket "$bucket" --key a.txt "$work/copy"
denied s3 "writing with the key as B" put "$b" b.txt
denied s3 "writing with the key as C" put "$c" c.txt
denied s3 "reading A's object as B" as "$b" aws s3api get-object --bucket "$bucket" --key a.txt "$work/copy"
denied s3 "reading A's object as C" as "$c" aws s3api get-object --bucket "$bucket" --key a.txt "$work/copy"

echo "-- after a token refresh"
token_again="$(refresh "$refresh_a")"
if [ "$(tag_in "$token_again")" = "$claim_form=slot-a" ]; then
  pass "the refreshed ID token still has the claim"
else
  fail "the refreshed ID token lost the claim" sts
fi
if eventually assume "$session_role" "$token_again"; then
  again="$(cat "$work/out")"
  allowed kms "a session from the refreshed token can use the key" as "$again" \
    aws kms encrypt --key-id "$key" --plaintext dGVzdA==
else
  fail "STS refused the refreshed token" sts
  redact
fi

# Without the tag, the key has nothing to check, so its answers mean nothing.
[ "$q_sts" = YES ] || q_kms="not known" q_s3="not known"
echo
echo "STS accepts the session tag from a Cognito ID token ($claim_form form): $q_sts"
echo "The tag reaches the key policy on a direct KMS call:             $q_kms"
echo "The tag reaches the key policy when S3 calls KMS:                $q_s3"
if [ "$failures" -gt 0 ]; then
  echo "$failures check(s) failed. A NO, or a failed check, is not proof by itself: see README.md." >&2
  exit 1
fi
echo "All checks passed. Now remove the test: see infra/tag-test/README.md."
