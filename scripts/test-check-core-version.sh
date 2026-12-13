#!/usr/bin/env bash
# Test for scripts/check-core-version.sh: a plugin passes only on the newest
# tag of streamdeck-core, or on a local checkout outside a release.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
fail() { echo "test-check-core-version: $*" >&2; exit 1; }

printf 'v0.4.2\nv0.5.0\nv0.5.1\nv0.10.0\nwip-backup\nv0.9.0\n' > "$work/tags"

# plugin <name> <require version> [<replace line>]
plugin() {
  mkdir -p "$work/$1"
  {
    echo "module example.com/$1"
    echo
    echo "go 1.26.0"
    echo
    echo "require github.com/moeilijk/streamdeck-core $2"
    [[ -z "${3:-}" ]] || { echo; echo "$3"; }
  } > "$work/$1/go.mod"
}
run() {
  local name="$1"; shift
  set +e
  bash "$HERE/check-core-version.sh" --dir "$work/$name" --tags-from "$work/tags" "$@" > "$work/$name.out" 2>&1
  status=$?
  set -e
}

# The newest tag is the highest version, not the last line and not a name
# that is no version.
plugin newest v0.10.0; run newest
[ "$status" = 0 ] || fail "a plugin on the newest tag did not pass: $(cat "$work/newest.out")"

# The case this check exists for: main of a plugin on v0.4.2 while the core
# was on v0.5.1.
plugin older v0.4.2; run older
[ "$status" = 1 ] || fail "a plugin on an older tag passed (status $status)"
grep -q 'v0.4.2' "$work/older.out" && grep -q 'v0.10.0' "$work/older.out" ||
  fail "the message does not name both versions: $(cat "$work/older.out")"

plugin previous v0.9.0; run previous
[ "$status" = 1 ] || fail "a plugin one tag behind passed (status $status)"

plugin commit v0.10.1-0.20261208131707-2657e23aaaaa; run commit
[ "$status" = 1 ] || fail "a plugin on a commit instead of a tag passed (status $status)"

# A core change is validated before it is tagged, with a replace.
plugin local v0.4.2 'replace github.com/moeilijk/streamdeck-core => ../streamdeck-core'; run local
[ "$status" = 0 ] || fail "a plugin on a local checkout did not pass: $(cat "$work/local.out")"
grep -q 'local checkout' "$work/local.out" || fail "the local checkout was not reported"

run local --release
[ "$status" = 1 ] || fail "a release with a local checkout passed (status $status)"

plugin fork v0.10.0 'replace github.com/moeilijk/streamdeck-core => example.com/fork v0.10.0'; run fork
[ "$status" = 1 ] || fail "a plugin that replaces the module by another module passed (status $status)"

run newest --release
[ "$status" = 0 ] || fail "a release on the newest tag did not pass: $(cat "$work/newest.out")"
run older --release
[ "$status" = 1 ] || fail "a release on an older tag passed (status $status)"

# No tags to compare with is not a pass.
: > "$work/tags"
run newest
[ "$status" = 1 ] || fail "the check passed without any tag to compare with (status $status)"

echo "test-check-core-version: ok"
