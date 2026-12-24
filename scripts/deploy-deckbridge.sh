#!/usr/bin/env bash
# Deploys the plugin to DeckBridge (the Linux test harness) and restarts the
# daemon.
# Usage: scripts/deploy-deckbridge.sh
#
# The product supplies, in scripts/product.sh:
#   product_harness_build <plugin dir>
#       builds what the emulator runs into the plugin directory, from the
#       repository root: the Linux plugin binary named $PRODUCT_BIN and
#       whatever it starts as its sensor source
#   PRODUCT_HARNESS_PROCESSES                                       (optional)
#       array with executables scripts/stop-deckbridge.sh must stop as well
#   product_harness_after_stop <plugin dir>                         (optional)
#       runs once the old daemon is gone and before the new one starts, for a
#       sensor source next to the emulator or a check that its port is free
set -euo pipefail

root_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# The files shared with the other plugins come from the module streamdeck-core.
bash "$root_dir/scripts/core-assets.sh"
# No test runs on an outdated Go, Node or DeckBridge.
source "$root_dir/scripts/use-current-node.sh"
bash "$root_dir/scripts/require-current-tools.sh"

# The emulator is shared with other projects: wait for a run that is using it.
source "$root_dir/scripts/deckbridge-lock.sh"
deckbridge_lock exclusive
source "$root_dir/scripts/product.env"
source "$root_dir/scripts/product.sh"
plugin_src="$root_dir/$PRODUCT_ID.sdPlugin"
plugin_dst="$HOME/.config/DeckBridge/plugins/$PRODUCT_ID.sdPlugin"
deckbridge_dir="$HOME/projects/GitHub/DeckBridge"
log_file="/tmp/deckbridge.log"

# ── build ──────────────────────────────────────────────────────────────────
echo "build: $plugin_src/$PRODUCT_BIN (linux)"
(
  cd "$root_dir"
  product_harness_build "$plugin_src"
)

# ── stop existing DeckBridge daemon ────────────────────────────────────────
echo "stop: DeckBridge and everything it started"
# stop-deckbridge.sh finds the processes through /proc (working directory and
# executable, not command lines) and also stops the helpers of the other
# plugins DeckBridge loads. It fails when a process or the daemon port
# survives, so a stale daemon can never keep serving old code.
bash "$root_dir/scripts/stop-deckbridge.sh" ${PRODUCT_HARNESS_PROCESSES[@]+"${PRODUCT_HARNESS_PROCESSES[@]}"}

if declare -F product_harness_after_stop >/dev/null; then
  product_harness_after_stop "$plugin_src"
fi

# ── deploy plugin files ────────────────────────────────────────────────────
echo "copy: $plugin_src -> $plugin_dst"
mkdir -p "$plugin_dst"
rsync -a --delete "$plugin_src/" "$plugin_dst/"

# Inject CodePathLinux into the deployed manifest so DeckBridge runs the
# Linux plugin binary. Skip when plugin_dst is a symlink pointing back at the
# source (development layout), to avoid corrupting the committed manifest.json.
plugin_src_real=$(realpath "$plugin_src")
plugin_dst_real=$(realpath "$plugin_dst" 2>/dev/null || echo "")
if [[ "$plugin_src_real" == "$plugin_dst_real" ]]; then
  echo "note: plugin_dst is symlinked to source — skipping CodePathLinux injection"
else
  python3 - "$plugin_dst/manifest.json" "$PRODUCT_BIN" <<'PYEOF'
import json, sys
path, binary = sys.argv[1], sys.argv[2]
with open(path) as f:
    m = json.load(f)
m['CodePathLinux'] = binary
with open(path, 'w') as f:
    json.dump(m, f, indent=2)
PYEOF
fi

# ── start DeckBridge daemon ─────────────────────────────────────────────────
echo "start: DeckBridge"
cd "$deckbridge_dir"
node dist/index.js >"$log_file" 2>&1 8>&- &
daemon_pid=$!

# wait for dashboard URL to appear in log (max 15s)
echo "waiting for dashboard..."
for i in $(seq 1 30); do
  if grep -q "Dashboard:" "$log_file" 2>/dev/null; then
    break
  fi
  sleep 0.5
done

dashboard_url=$(grep "Dashboard:" "$log_file" 2>/dev/null | tail -1 | sed 's/.*Dashboard: //')
if [[ -z "$dashboard_url" ]]; then
  echo "DeckBridge started (PID $daemon_pid) but dashboard URL not found yet."
  echo "Check: $log_file"
else
  echo ""
  echo "DeckBridge PID: $daemon_pid"
  echo "Dashboard:      $dashboard_url"
  echo "Log:            $log_file"
fi

# ── dials for the live dial e2e suites ──────────────────────────────────────
# `make verify` runs dial suites against the dial that is on the emulated
# Stream Deck +. Put the two dials they need in place when they are missing.
# Under the XL profile the emulated Stream Deck + has no encoders and a dial
# cannot be placed.
if [[ "${DECKBRIDGE_DEVICE_PROFILE:-}" == "streamdeck-xl" ]]; then
  echo "dials: skipped, the streamdeck-xl profile has no encoders"
elif [[ -n "$dashboard_url" ]]; then
  # Without node_modules in the repo, 'ws' comes from the DeckBridge checkout.
  NODE_PATH="${NODE_PATH:-$deckbridge_dir/node_modules}" node "$root_dir/scripts/ensure-deckbridge-dials.js" || echo "warn: dials for the live dial e2e suites are not in place"
fi
