#!/usr/bin/env bash
# Test for scripts/require-current-tools.sh, with a local origin and no network.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
g() { git -c user.name=t -c user.email=t@t -C "$@"; }
git init -q -b main "$work/origin"; g "$work/origin" commit -q --allow-empty -m one
git clone -q "$work/origin" "$work/db"
go env GOVERSION > "$work/go"
printf '[{"version":"%s","lts":"x"}]' "$(node -v)" > "$work/node"
run() { NODE_INDEX_URL="file://$work/node" GO_VERSION_URL="file://$work/go" bash "$HERE/require-current-tools.sh" "$work/db" >/dev/null 2>&1; }
fail() { echo "test-require-current-tools: $*" >&2; exit 1; }
run || fail "current tools were rejected"
printf '[{"version":"v999.0.0","lts":"x"}]' > "$work/node"; ! run || fail "an old Node was accepted"
printf '[{"version":"%s","lts":"x"}]' "$(node -v)" > "$work/node"
echo go999.0 > "$work/go"; ! run || fail "an old Go was accepted"
go env GOVERSION > "$work/go"
g "$work/origin" commit -q --allow-empty -m two; ! run || fail "a DeckBridge behind origin was accepted"
: > "$work/go"; ! run || fail "accepted without a newest Go version"
echo "test-require-current-tools: ok"
