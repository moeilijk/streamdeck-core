#!/usr/bin/env bash
# A release is built with the tag of streamdeck-core that core-assets.sh
# fetches. release-binaries.sh stops when the module is a local checkout:
# with CORE_DIR set, or with a replace in go.mod, and when go.mod is not
# committed. Tried on a copy of go.mod.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
module="github.com/moeilijk/streamdeck-core"
work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT
fail() { echo "test-release-core: $*" >&2; exit 1; }

# A checkout to point at: this one when the module is replaced already, the
# module cache otherwise.
checkout="$(GOWORK=off go list -m -f '{{if .Replace}}{{.Replace.Dir}}{{else}}{{.Dir}}{{end}}' "$module")"
[[ -d "$checkout" ]] || fail "no directory of $module to point at"
version="$(GOWORK=off go mod edit -json | python3 -c '
import json, sys
print(next(r["Version"] for r in json.load(sys.stdin)["Require"] if r["Path"] == sys.argv[1]))' "$module")"

copy() {
  rm -rf "$work/p"; mkdir -p "$work/p"
  cp -r go.mod go.sum scripts "$work/p/"
  (cd "$work/p" && GOWORK=off go mod edit -dropreplace "$module" &&
    git init -q && git add go.mod go.sum &&
    git -c user.name=test -c user.email=test@localhost commit -q -m "go.mod")
}
run() {
  set +e
  (cd "$work/p" && env -u CORE_DIR "$@" bash scripts/release-binaries.sh windows) > "$work/out" 2>&1
  status=$?
  set -e
}

copy
run CORE_DIR="$checkout"
[[ "$status" == 1 ]] && grep -q 'local checkout' "$work/out" ||
  fail "a release with CORE_DIR set was not stopped (status $status): $(cat "$work/out")"

copy
(cd "$work/p" && GOWORK=off go mod edit -replace "$module=$checkout")
run
[[ "$status" == 1 ]] && grep -q 'local checkout' "$work/out" ||
  fail "a release with a replace in go.mod was not stopped (status $status): $(cat "$work/out")"

# What core-assets.sh fetched is committed before the release is built: the
# release is rebuilt from its tag, with the go.mod of that tag.
copy
echo "// fetched" >> "$work/p/go.mod"
run
[[ "$status" == 1 ]] && grep -q 'not committed' "$work/out" ||
  fail "a release with a go.mod that is not committed was not stopped (status $status): $(cat "$work/out")"

# On the tag itself, committed, it is neither of these that stops the release.
copy
run
grep -q 'local checkout\|not committed' "$work/out" &&
  fail "a release on $module $version was stopped: $(cat "$work/out")"

echo "test-release-core: ok"
