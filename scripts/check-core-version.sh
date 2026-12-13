#!/usr/bin/env bash
# A plugin builds with the newest tag of streamdeck-core, or it does not pass.
#
# The plugins share this module so that they run the same core. Each names
# the version in its own go.mod, and nothing compared that with the newest
# tag: one plugin stayed on an older core for days while its checks were
# green. This check is that comparison. verify-settings-pi.sh runs it, so it
# is part of make verify and of the CI of every plugin, and
# release-binaries.sh runs it with --release.
#
# Usage: scripts/check-core-version.sh [--release] [--dir <plugin root>]
#                                      [--tags-from <file>]
#
#   go.mod names the newest tag                      passes
#   go.mod names an older tag                        fails
#   go.mod names a commit (pseudo-version)           fails
#   go.mod replaces the module by a local checkout   passes: this is how a
#       core change is validated before it is tagged. With --release it
#       fails: a release is built with a tagged core.
#
# The tags come from the repository itself, not from the module proxy, which
# can be behind. When they cannot be read the check fails: an unknown newest
# tag is not a pass. --tags-from reads them from a file, one per line, for
# the test of this script.
set -euo pipefail

module="github.com/moeilijk/streamdeck-core"
remote="https://github.com/moeilijk/streamdeck-core"
release=0
dir=""
tags_file=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --release) release=1; shift ;;
    --dir) dir="$2"; shift 2 ;;
    --tags-from) tags_file="$2"; shift 2 ;;
    *) echo "usage: scripts/check-core-version.sh [--release] [--dir <plugin root>] [--tags-from <file>]" >&2; exit 2 ;;
  esac
done
[[ -n "$dir" ]] || dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$dir"
fail() { echo "check-core-version: $*" >&2; exit 1; }
[[ -f go.mod ]] || fail "no go.mod in $dir"

# "<required version>|<replacement path or empty>|<replacement version or empty>"
state="$(go mod edit -json | python3 -c '
import json, sys
module = sys.argv[1]
mod = json.load(sys.stdin)
required = next((r["Version"] for r in mod.get("Require") or [] if r["Path"] == module), "")
path = version = ""
for r in mod.get("Replace") or []:
    if r["Old"]["Path"] == module:
        path, version = r["New"]["Path"], r["New"].get("Version", "")
print("|".join((required, path, version)))
' "$module")"
IFS='|' read -r required replace_path replace_version <<< "$state"
[[ -n "$required" ]] || fail "go.mod does not require $module"

if [[ -n "$replace_path" ]]; then
  if [[ -n "$replace_version" ]]; then
    fail "go.mod replaces $module by $replace_path $replace_version: build with the module itself"
  fi
  if [[ "$release" == "1" ]]; then
    fail "go.mod replaces $module by the local checkout $replace_path: a release is built with a tagged core"
  fi
  echo "check-core-version: local checkout $replace_path (replace in go.mod), not compared with the tags"
  exit 0
fi

if [[ -n "$tags_file" ]]; then
  tags="$(cat "$tags_file")"
else
  tags="$(git ls-remote --tags --refs "$remote" 2>/dev/null | sed 's#.*refs/tags/##')" ||
    fail "cannot read the tags of $remote"
fi
newest="$(printf '%s\n' "$tags" | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | sort -V | tail -n 1 || true)"
[[ -n "$newest" ]] || fail "cannot read the tags of $remote"

if [[ "$required" != "$newest" ]]; then
  echo "check-core-version: go.mod builds with $module $required, the newest tag is $newest" >&2
  echo "  go get $module@$newest && go mod tidy" >&2
  exit 1
fi
echo "check-core-version: $module $required is the newest tag"
