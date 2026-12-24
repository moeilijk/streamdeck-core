#!/usr/bin/env bash
# Fails when the tools the tests run on are behind: Go against the newest Go
# release, Node against the newest LTS, DeckBridge against origin/main. Unable to tell is a failure too.
#
# Usage: scripts/require-current-tools.sh [deckbridge-dir]
# Env: GO_VERSION_URL, NODE_INDEX_URL (for the test).
set -euo pipefail
fail() { echo "require-current-tools: FAIL, $*" >&2; exit 1; }
deckbridge_dir="${1:-$HOME/projects/GitHub/DeckBridge}"

newest="$(curl -fsSL --retry 3 -m 30 "${GO_VERSION_URL:-https://go.dev/VERSION?m=text}" | sed -n 1p)" || fail "cannot read the newest Go version"
case "$newest" in go[0-9]*) ;; *) fail "cannot read the newest Go version" ;; esac
have="$(go env GOVERSION)"
[ "$(printf '%s\n%s\n' "$have" "$newest" | sort -V | sed -n 1p)" = "$newest" ] || fail "$have is older than $newest"

lts="$(curl -fsSL --retry 3 -m 30 "${NODE_INDEX_URL:-https://nodejs.org/dist/index.json}" |
  python3 -c 'import json,sys; print(next(x["version"] for x in json.load(sys.stdin) if x["lts"]))')" || fail "cannot read the newest Node LTS"
[ "$(node -v)" = "$lts" ] || fail "node $(node -v) is not the newest LTS $lts"

git -C "$deckbridge_dir" fetch -q origin || fail "cannot fetch DeckBridge"
git -C "$deckbridge_dir" merge-base --is-ancestor origin/main HEAD || fail "DeckBridge is behind origin/main"
echo "require-current-tools: $have (newest $newest), Node $lts, DeckBridge has origin/main"
