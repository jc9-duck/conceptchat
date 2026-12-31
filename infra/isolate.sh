#!/bin/bash
# Run one install or build command without the deployer's AWS session (#177).
# Used by deploy.sh:
#
#   /bin/bash infra/isolate.sh <src/api|src/web> [NAME=value ...] <command> [argument ...]
#
# The command gets none of the caller's environment, only PATH, an empty HOME and
# TMPDIR, and the NAME=value pairs given here.
#
# On macOS it also runs in a sandbox that cannot read ~/.aws, ~/.ssh, ~/.config,
# the keychain or infra/, can write only that folder's node_modules, dist and
# tsconfig.tsbuildinfo,
# and cannot use the terminal or ask another program to act for it. It can
# still use the network and read other files.
#
# Elsewhere there is NO sandbox: the code can still read the AWS files on disk.
set -euo pipefail

die() {
  echo "isolate: $*" >&2
  exit 1
}

[ $# -ge 2 ] || die "usage: isolate.sh <folder> [NAME=value ...] <command> [argument ...]"
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
cd "$repo/$1"
folder="$repo/$1"
shift

# The sandbox matches real paths, so follow any links first.
real() {
  (cd "$1" 2>/dev/null && pwd -P) || printf '%s' "$1"
}
real_file() {
  if [ -n "$1" ]; then
    printf '%s/%s' "$(real "$(dirname "$1")")" "$(basename "$1")"
  else
    printf '/dev/null/unset'
  fi
}

tmp="$(real "$(mktemp -d)")"
trap 'rm -rf "$tmp"' EXIT

sandbox=()
if [ "$(uname)" = "Darwin" ]; then
  home="$(real "$HOME")"
  sandbox=(/usr/bin/sandbox-exec
    -D "AWS_DIR=$(real "$home/.aws")"
    -D "SSH_DIR=$(real "$home/.ssh")"
    -D "CONFIG_DIR=$(real "$home/.config")"
    -D "KEYCHAINS=$(real "$home/Library/Keychains")"
    -D "AWS_CONFIG=$(real_file "${AWS_CONFIG_FILE:-}")"
    -D "AWS_CREDENTIALS=$(real_file "${AWS_SHARED_CREDENTIALS_FILE:-}")"
    -D "INFRA=$repo/infra"
    -D "MODULES=$folder/node_modules"
    -D "DIST=$folder/dist"
    -D "BUILDINFO=$folder/tsconfig.tsbuildinfo"
    -D "TMP=$tmp"
    -f "$repo/infra/build-sandbox.sb")
else
  echo "isolate: WARNING: no sandbox on this system; this code can read the AWS files on disk." >&2
fi

node_bin="$(dirname "$(node -p process.execPath)")"

# No terminal: input is empty and output goes through a pipe, so the code cannot
# type into the shell that holds the session.
env -i PATH="$node_bin:/usr/bin:/bin:/usr/sbin:/sbin" HOME="$tmp" TMPDIR="$tmp" \
  ${sandbox[@]+"${sandbox[@]}"} /usr/bin/env "$@" </dev/null 2>&1 | cat
