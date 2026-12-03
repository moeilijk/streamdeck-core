#!/usr/bin/env bash
# Runs the integration tests against DeckBridge and the product's mock sensor
# source.
# Usage: scripts/run-integration-tests.sh [--keep-alive]
#
# Steps:
#   1. Start what the product needs before the emulator
#   2. Deploy the plugin to DeckBridge and restart DeckBridge
#   3. Wait for what the product needs after the emulator
#   4. Run tests/integration/test-*.js
#   5. Tear down unless --keep-alive is passed
#
# The product supplies, in scripts/product.sh (all optional):
#   product_tests_setup
#       runs first, for environment the emulator must start with
#   product_tests_before_deploy <repository root>
#       builds and starts a mock sensor source that runs next to the emulator
#   product_tests_after_deploy <repository root>
#       waits for a mock sensor source the plugin starts itself
#   product_tests_cleanup
#       stops what product_tests_before_deploy started
#   PRODUCT_TESTS_PROCESSES
#       array with executables scripts/stop-deckbridge.sh must stop as well
#   PRODUCT_INTEGRATION_TESTS
#       array with the product's own test files; they run after
#       test-global-settings-complete.js
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$SCRIPT_DIR/.."
# The files shared with the other plugins come from the module streamdeck-core.
bash "$SCRIPT_DIR/core-assets.sh"

# The emulator is shared with other projects: this run restarts it and needs
# it until the last test, so it holds the lock for all of that.
source "$SCRIPT_DIR/deckbridge-lock.sh"
deckbridge_lock exclusive
source "$SCRIPT_DIR/product.env"
source "$SCRIPT_DIR/product.sh"
KEEP_ALIVE=false

for arg in "$@"; do
  [[ "$arg" == "--keep-alive" ]] && KEEP_ALIVE=true
done

if declare -F product_tests_setup >/dev/null; then
  product_tests_setup
fi

# ── cleanup on exit ────────────────────────────────────────────────────────────
cleanup() {
  echo ""
  echo "── cleanup ──"
  if declare -F product_tests_cleanup >/dev/null; then
    product_tests_cleanup
  fi
  if [[ "$KEEP_ALIVE" == "false" ]]; then
    # Stops the daemon with the processes of every plugin it loaded, not only
    # ours: a helper of another plugin left running keeps its port and breaks
    # that plugin's next run.
    if bash "$SCRIPT_DIR/stop-deckbridge.sh" ${PRODUCT_TESTS_PROCESSES[@]+"${PRODUCT_TESTS_PROCESSES[@]}"}; then
      echo "DeckBridge stopped"
    else
      echo "WARNING: DeckBridge cleanup left something running (see above)"
    fi
  else
    echo "DeckBridge kept alive (--keep-alive)"
  fi
}
trap cleanup EXIT

# ── 1. Before the emulator ─────────────────────────────────────────────────────
if declare -F product_tests_before_deploy >/dev/null; then
  product_tests_before_deploy "$ROOT"
fi

# ── 2. Deploy + start DeckBridge ──────────────────────────────────────────────
echo "── DeckBridge deploy ──"
bash "$SCRIPT_DIR/deploy-deckbridge.sh"
echo "DeckBridge deploy: OK"

# ── 3. After the emulator ──────────────────────────────────────────────────────
if declare -F product_tests_after_deploy >/dev/null; then
  product_tests_after_deploy "$ROOT"
fi

# ── 4. Run tests ───────────────────────────────────────────────────────────────
echo ""
echo "── integration tests ──"
cd "$ROOT"

# Without node_modules in the repo, 'ws' comes from the DeckBridge checkout.
export NODE_PATH="${NODE_PATH:-$HOME/projects/GitHub/DeckBridge/node_modules}"

OVERALL_EXIT=0

for TEST_FILE in \
  tests/integration/test-global-thresholds.js \
  tests/integration/test-per-tile-thresholds.js \
  tests/integration/test-composite-thresholds.js \
  tests/integration/test-derived-thresholds.js \
  tests/integration/test-composite-global-suppress.js \
  tests/integration/test-settings-tile.js \
  tests/integration/test-favorites.js \
  tests/integration/test-global-settings-complete.js \
  ${PRODUCT_INTEGRATION_TESTS[@]+"${PRODUCT_INTEGRATION_TESTS[@]}"} \
  tests/integration/test-reading-options.js \
  tests/integration/test-clock.js \
  tests/integration/test-source-gone.js; do
  echo ""
  echo "── $TEST_FILE ──"
  # "|| FILE_EXIT=$?" keeps set -e from aborting the run at the first failing
  # suite, so the suites after it still run and get reported.
  FILE_EXIT=0
  node "$TEST_FILE" || FILE_EXIT=$?
  if [[ $FILE_EXIT -ne 0 ]]; then
    OVERALL_EXIT=$FILE_EXIT
    echo "FAILED: $TEST_FILE (exit $FILE_EXIT)"
  fi
done

echo ""
if [[ $OVERALL_EXIT -eq 0 ]]; then
  echo "ALL TESTS PASSED"
else
  echo "SOME TESTS FAILED"
fi

exit $OVERALL_EXIT
