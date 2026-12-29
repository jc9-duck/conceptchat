#!/usr/bin/env bash
# Live checks of saved conversations (#139): save, list, read, update and delete
# through the API, then forged and swapped tokens, then what IAM and KMS refuse,
# then that only a marker of the deleted conversation is left.
# Run by the repository owner, from a checkout whose infra/dev is initialized,
# with an AWS session. It never calls the model.
#
#   AWS_PROFILE=your-sso-profile bash tests/live/conversations-smoke.sh <api-url> <allowed-origin>
#
# It asks for your access token and ID token without echoing them (both are in
# the response of the browser's "token" request). Neither is printed, saved, or
# put on a command line. It creates one conversation of made-up text and removes it.
# A deleted conversation leaves a marker (its ID, no content), so each run adds one.
set -euo pipefail

[ "$#" -eq 2 ] || { echo "usage: $0 <api-url> <allowed-origin>" >&2; exit 2; }
api="${1%/}"
origin="$2"
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
export AWS_REGION="${AWS_REGION:-us-east-1}" AWS_PAGER=""
for tool in aws curl node tofu uuidgen; do
  command -v "$tool" >/dev/null || { echo "$tool is not installed" >&2; exit 2; }
done

out() { tofu -chdir=infra/dev output -raw "$1"; }
bucket="$(out conversations_bucket_name)"
table="$(out conversations_table_name)"
role="$(out conversations_role_arn)"
keys="$(tofu -chdir=infra/dev output -json conversation_key_arns |
  node -e 'console.log(Object.values(JSON.parse(require("fs").readFileSync(0))).join("\n"))')"
aws sts get-caller-identity >/dev/null || { echo "no working AWS session" >&2; exit 2; }

# -n takes the terminal out of line mode, where macOS stops at 1024 characters.
printf 'Access token (hidden): '
read -rs -n 8192 access || true
printf '\nID token (hidden): '
read -rs -n 8192 idtoken || true
printf '\n'
access="${access#Bearer }"
[ -n "$access" ] && [ -n "$idtoken" ] || { echo "both tokens are needed" >&2; exit 2; }

failures=0
pass() { echo "PASS $1"; }
fail() { echo "FAIL $1"; failures=$((failures + 1)); }

# call <method> <path> [json]; sets $status and $body. Headers come from standard
# input, so they are not in the process list.
call() {
  local method="$1" path="$2" reply
  local args=(-sS --max-time 30 -X "$method" -H "Origin: $origin" -H @- -w '\n%{http_code}')
  [ "$#" -lt 3 ] || args+=(-H 'Content-Type: application/json' --data "$3")
  reply="$(curl "${args[@]}" "$api$path" <<<"Authorization: Bearer $access
X-Id-Token: $idtoken")"
  status="${reply##*$'\n'}"
  body="${reply%$'\n'*}"
}

# check <name> <status> [javascript condition on the reply, "r"]
check() {
  if [ "$status" = "$2" ] && { [ "$#" -lt 3 ] ||
    printf '%s' "$body" | node -e 'const r = JSON.parse(require("fs").readFileSync(0)); process.exit(eval(process.argv[1]) ? 0 : 1)' "$3"; }; then
    pass "$1 ($status)"
  else
    fail "$1: status $status"
  fi
}

# denied <name> <command...>: passes only if AWS answers AccessDenied. Error
# text is not printed: it can hold your sub.
denied() {
  local name="$1" error
  shift
  if error="$("$@" 2>&1 >/dev/null)"; then
    fail "$name: it was ALLOWED"
  elif [[ "$error" == *AccessDenied* || "$error" == *"not authorized"* ]]; then
    pass "$name is refused"
  else
    fail "$name: failed, but not with AccessDenied"
  fi
}

call GET /me 2>/dev/null
sub="$(printf '%s' "$body" | node -e 'try { process.stdout.write(JSON.parse(require("fs").readFileSync(0)).sub ?? "") } catch {}')"
[ -n "$sub" ] || { echo "GET /me returned $status; is the access token fresh?" >&2; exit 1; }

id="$(uuidgen | tr 'A-F' 'a-f')"
other_id="$(uuidgen | tr 'A-F' 'a-f')"
object="users/$sub/$id.json"
item="{\"sub\":{\"S\":\"$sub\"},\"id\":{\"S\":\"$id\"}}"
created=false
trap '[ "$created" = false ] || { call DELETE "/conversations/$id"; echo "cleanup: delete returned $status"; }' EXIT

asked='{"role":"user","parts":[{"type":"text","text":"Smoke test, made-up text."}]}'
answered='{"role":"assistant","parts":[{"type":"text","text":"One."}],"reply":{"status":"complete","model":"qwen.qwen3-next-80b-a3b","usage":{"inputTokens":1,"outputTokens":1}}}'
first="[$asked,$answered]"
second="[$asked,$answered,{\"role\":\"user\",\"parts\":[{\"type\":\"text\",\"text\":\"Two.\"}]}]"

created=true
call PUT "/conversations/$id" "{\"version\":0,\"messages\":$first}"
check "save" 200 'r.version === 1 && r.state === "saved"'
[ "$status" = 200 ] || exit 1
call GET /conversations
check "list shows it" 200 "r.conversations.some((c) => c.id === '$id' && c.title !== null)"
call GET "/conversations/$id"
check "read" 200 'r.messages.length === 2 && r.messages[1].parts[0].text === "One." && r.messages[1].reply.status === "complete"'
call PUT "/conversations/$id" "{\"version\":1,\"messages\":$second}"
check "update" 200 'r.version === 2'
call PUT "/conversations/$id" "{\"version\":1,\"messages\":$first}"
check "stale update" 409 'r.code === "version_conflict"'
call PUT "/conversations/$other_id" "{\"version\":1,\"messages\":$first}"
check "update of a missing conversation" 404
call PUT "/conversations/$id" "{\"version\":2,\"sub\":\"x\",\"messages\":$first}"
check "a user in the request" 400

echo "-- forged and swapped tokens"
# forge <edited|unsigned|bad-signature>: a changed copy of the token on standard
# input. "edited" and "unsigned" claim to be another user.
forge() {
  node -e '
    const mode = process.argv[1]
    const [head, body, signature] = require("fs").readFileSync(0, "utf8").trim().split(".")
    const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url")
    const claims = JSON.parse(Buffer.from(body, "base64url"))
    const other = enc({ ...claims, sub: "00000000-0000-0000-0000-000000000000" })
    const flipped = (signature[0] === "A" ? "B" : "A") + signature.slice(1)
    process.stdout.write(
      mode === "edited" ? `${head}.${other}.${signature}`
      : mode === "unsigned" ? `${enc({ alg: "none", typ: "JWT" })}.${other}.`
      : `${head}.${body}.${flipped}`)
  ' "$1"
}

# attack <name> <access token> <ID token> [method] [json]: passes only on 401.
# The two locals replace the real tokens for this one call.
attack() {
  local name="$1" method="${4:-GET}" access="$2" idtoken="$3"
  if [ "$#" -lt 5 ]; then
    call "$method" "/conversations/$id"
  else
    call "$method" "/conversations/$id" "$5"
  fi
  check "$name" 401
}

edited_access="$(printf '%s' "$access" | forge edited)"
unsigned_access="$(printf '%s' "$access" | forge unsigned)"
badsig_access="$(printf '%s' "$access" | forge bad-signature)"
edited_id="$(printf '%s' "$idtoken" | forge edited)"
unsigned_id="$(printf '%s' "$idtoken" | forge unsigned)"
badsig_id="$(printf '%s' "$idtoken" | forge bad-signature)"

attack "no tokens" "" ""
attack "access token only" "$access" ""
attack "ID token only" "" "$idtoken"
attack "access token edited to another user" "$edited_access" "$idtoken"
attack "unsigned access token for another user" "$unsigned_access" "$idtoken"
attack "access token with a bad signature" "$badsig_access" "$idtoken"
attack "ID token edited to another user" "$access" "$edited_id"
attack "unsigned ID token for another user" "$access" "$unsigned_id"
# These two name the right user, so only AWS STS can refuse them.
attack "ID token with a bad signature" "$access" "$badsig_id"
attack "access token sent as the ID token" "$access" "$access"
attack "tokens swapped" "$idtoken" "$access"
attack "delete with a forged ID token" "$access" "$badsig_id" DELETE
attack "save with a forged ID token" "$access" "$badsig_id" PUT "{\"version\":2,\"messages\":$first}"
call GET "/conversations/$id"
check "the conversation is unchanged" 200 'r.version === 2 && r.messages.length === 3'

# sts_refuses <name> <token>: the same forgeries sent straight to AWS.
sts_refuses() {
  local error
  if error="$(aws sts assume-role-with-web-identity --role-arn "$role" \
    --role-session-name openchat-smoke --web-identity-token file:///dev/stdin \
    --query AssumedRoleUser.Arn --output text <<<"$2" 2>&1 >/dev/null)"; then
    fail "$1: it was ALLOWED"
  elif [[ "$error" == *InvalidIdentityToken* ]]; then
    pass "$1 is refused by AWS"
  else
    fail "$1: failed, but not as an invalid token"
  fi
}
sts_refuses "an ID token edited to another user" "$edited_id"
sts_refuses "an unsigned ID token" "$unsigned_id"
sts_refuses "an ID token with a bad signature" "$badsig_id"
sts_refuses "an access token" "$access"
unset edited_access unsigned_access badsig_access edited_id unsigned_id badsig_id

echo "-- what your administrator login cannot do"
key="$(aws s3api head-object --bucket "$bucket" --key "$object" --query SSEKMSKeyId --output text)"
version="$(aws s3api head-object --bucket "$bucket" --key "$object" --query VersionId --output text)"
if grep -qxF "$key" <<<"$keys"; then pass "stored with a user key"; else fail "not stored with a user key"; fi
denied "reading the document" aws s3api get-object --bucket "$bucket" --key "$object" /dev/null
denied "overwriting it" aws s3api put-object --bucket "$bucket" --key "$object" --server-side-encryption aws:kms --ssekms-key-id "$key"
denied "deleting it" aws s3api delete-object --bucket "$bucket" --key "$object"
denied "deleting a version" aws s3api delete-object --bucket "$bucket" --key "$object" --version-id "$version" --bypass-governance-retention
denied "deleting the entry" aws dynamodb delete-item --table-name "$table" --key "$item"
denied "using the user's key" aws kms encrypt --key-id "$key" --plaintext dGVzdA== --encryption-context "app=openchat"

echo "-- what your own signed-in session cannot do"
# The token is read from standard input, so it is not in the process list.
read -r key_id secret token <<<"$(aws sts assume-role-with-web-identity --role-arn "$role" \
  --role-session-name openchat-smoke --web-identity-token file:///dev/stdin \
  --query 'Credentials.[AccessKeyId,SecretAccessKey,SessionToken]' --output text <<<"$idtoken")"
# Without this, the commands below would fall back to another credential.
[ -n "${token:-}" ] || { echo "FAIL your ID token could not unlock the role" >&2; exit 1; }
as_user() {
  (
    unset AWS_PROFILE
    AWS_ACCESS_KEY_ID="$key_id" AWS_SECRET_ACCESS_KEY="$secret" AWS_SESSION_TOKEN="$token" "$@"
  )
}
stranger="00000000-0000-0000-0000-000000000000"
if as_user aws kms encrypt --key-id "$key" --plaintext dGVzdA== >/dev/null 2>&1; then
  pass "your session can use your key"
else
  fail "your session cannot use your key"
fi
while read -r other; do
  [ "$other" = "$key" ] || denied "using another user's key" as_user aws kms encrypt --key-id "$other" --plaintext dGVzdA==
done <<<"$keys"
denied "listing another user's folder" as_user aws s3api list-object-versions --bucket "$bucket" --prefix "users/$stranger/"
denied "querying another user's entries" as_user aws dynamodb query --table-name "$table" \
  --key-condition-expression '#s = :s' --expression-attribute-names '{"#s":"sub"}' \
  --expression-attribute-values "{\":s\":{\"S\":\"$stranger\"}}"
unset key_id secret token

echo "-- delete"
call DELETE "/conversations/$id"
check "delete" 200
call GET "/conversations/$id"
check "read after delete" 404
left="$(aws s3api list-object-versions --bucket "$bucket" --prefix "users/$sub/$id" --output json |
  node -e 'const r = JSON.parse(require("fs").readFileSync(0).toString() || "{}"); console.log((r.Versions?.length ?? 0) + (r.DeleteMarkers?.length ?? 0))')"
if [ "$left" = 0 ]; then pass "no object version or delete marker is left"; else fail "$left versions are left"; fi
entry="$(aws dynamodb get-item --table-name "$table" --key "$item" --consistent-read --output json)"
if printf '%s' "$entry" | node -e '
  const i = JSON.parse(require("fs").readFileSync(0).toString() || "{}").Item ?? {}
  const only = ["createdAt", "id", "state", "sub", "updatedAt", "version"].join()
  process.exit(i.state?.S === "deleted" && Object.keys(i).sort().join() === only ? 0 : 1)'
then pass "only the marker is left"; else fail "the entry is not a bare marker"; fi
call PUT "/conversations/$id" "{\"version\":0,\"messages\":$first}"
check "a first save of a deleted conversation" 404 'r.code === "not_found"'
[ "$failures" -gt 0 ] || created=false

[ "$failures" -eq 0 ] || { echo "$failures check(s) failed" >&2; exit 1; }
echo "All checks passed."
