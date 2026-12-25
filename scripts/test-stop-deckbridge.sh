#!/usr/bin/env bash
# stop-deckbridge.sh has to recognise the DeckBridge daemon under every Node:
# Node 26 names the process "node-MainThread" instead of "node", and the daemon
# was left running (25 Dec 2026). A stand-in daemon in a directory of its own
# is stopped; the real emulator is out of reach.
set -euo pipefail
dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$dir/use-current-node.sh"
tmp="$(mktemp -d)"
pid=""
trap '[ -z "$pid" ] || kill -9 "$pid" 2>/dev/null || true; rm -rf "$tmp"' EXIT
mkdir -p "$tmp/deckbridge/dist" "$tmp/plugins"
echo 'require("net").createServer().listen(34999,"127.0.0.1")' > "$tmp/deckbridge/dist/index.js"
cd "$tmp/deckbridge"
node dist/index.js &
pid=$!
cd "$tmp"
for _ in $(seq 1 40); do ss -ltn | grep -q ':34999 ' && break; sleep 0.25; done
echo "stand-in daemon: comm=$(cat /proc/$pid/comm) node=$(node --version)"
DECKBRIDGE_DIR="$tmp/deckbridge" DECKBRIDGE_PLUGINS_DIR="$tmp/plugins" DECKBRIDGE_PORT=34999 bash "$dir/stop-deckbridge.sh" \
  || { echo "FAIL: stop-deckbridge.sh did not stop the daemon" >&2; exit 1; }
! ss -ltn | grep -q ':34999 ' || { echo "FAIL: the daemon still holds its port" >&2; exit 1; }
echo "ok: stop-deckbridge.sh stops the daemon"
