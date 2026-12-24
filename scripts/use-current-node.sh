# Sourced by the test entry points: puts the newest Node LTS on PATH for this
# run, installing it with nvm when it is missing. The nvm default stays as it
# is. Not able to get it is a failure.
use_current_node() {
  local lts
  lts="$(curl -fsSL --retry 3 -m 30 "${NODE_INDEX_URL:-https://nodejs.org/dist/index.json}" |
    python3 -c 'import json,sys; print(next(x["version"] for x in json.load(sys.stdin) if x["lts"]))')" ||
    { echo "use-current-node: FAIL, cannot read the newest Node LTS" >&2; return 1; }
  if [ "$(node -v 2>/dev/null)" != "$lts" ]; then
    local nvm_sh="${NVM_DIR:-$HOME/.nvm}/nvm.sh"
    [ -s "$nvm_sh" ] || { echo "use-current-node: FAIL, Node is not $lts and there is no nvm to install it" >&2; return 1; }
    # nvm.sh is not written for set -eu.
    local opts="$-"; set +eu
    . "$nvm_sh" --no-use
    nvm install "$lts" >&2
    case "$opts" in *e*) set -e ;; esac
    case "$opts" in *u*) set -u ;; esac
    PATH="${NVM_DIR:-$HOME/.nvm}/versions/node/$lts/bin:$PATH"; export PATH
  fi
  hash -r
  [ "$(node -v 2>/dev/null)" = "$lts" ] || { echo "use-current-node: FAIL, Node $lts is not available" >&2; return 1; }
}
use_current_node
