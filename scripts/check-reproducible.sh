#!/usr/bin/env bash
# Reproducibility check for the release binaries (lhm-streamdeck #121,
# hwinfo-streamdeck #126).
#
# Clones HEAD into two different directories, adds a commit that does not
# touch any Go input to one of them, builds the binaries in both with the
# Makefile's build flags, and fails when the bytes differ. That covers both
# things a release relies on: the binaries do not depend on the build path,
# and not on the commit they are built from.
#
# The flags come from the Makefile and never from the environment, so a stray
# variable cannot change them unnoticed. To measure what other flags do, give
# them on the make command line, where they are visible and reach this script
# through MAKEFLAGS: make reproducible GOBUILDFLAGS=
#
# The product supplies, in scripts/product.sh:
#   product_build_windows <out dir> [go build flags...]
#       builds the plugin and the bridge executable for Windows, from the
#       root of a checkout
#   product_build_reproducible_extra <out dir> [go build flags...]  (optional)
#       builds the other binaries of a release that must be reproducible
#   PRODUCT_REPRODUCIBLE_EXTRA                                      (optional)
#       array with the names of those binaries in <out dir>
set -euo pipefail
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/product.env"
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/product.sh"

root_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
flags="$(make -s -C "$root_dir" --eval='print-flags: ; @echo $(GOBUILDFLAGS)' print-flags)"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

mkdir -p "$work/one" "$work/two/nested/deeper"
git clone -q "$root_dir" "$work/one/src"
git clone -q "$root_dir" "$work/two/nested/deeper/src"

# Every build starts with the newest tag of streamdeck-core, these two as
# well. They are clones of the commit: a local checkout plays no part.
(cd "$work/one/src" && env -u CORE_DIR bash scripts/core-assets.sh)
(cd "$work/two/nested/deeper/src" && env -u CORE_DIR bash scripts/core-assets.sh)

# A commit that leaves every Go input alone must not change the binaries.
(
  cd "$work/two/nested/deeper/src"
  echo "reproducibility check" > .reproducible-check
  git add .reproducible-check
  git -c user.name=check -c user.email=check@localhost commit -q -m "unrelated commit"
)

build() {
  local src="$1" out="$2"
  (
    cd "$src"
    # shellcheck disable=SC2086
    product_build_windows "$out" $flags
    if declare -F product_build_reproducible_extra >/dev/null; then
      # shellcheck disable=SC2086
      product_build_reproducible_extra "$out" $flags
    fi
  )
}

echo "build flags: ${flags:-<none>}"
build "$work/one/src" "$work/one"
build "$work/two/nested/deeper/src" "$work/two"

status=0
for bin in "$PRODUCT_BIN.exe" "$PRODUCT_BIN-bridge.exe" ${PRODUCT_REPRODUCIBLE_EXTRA[@]+"${PRODUCT_REPRODUCIBLE_EXTRA[@]}"}; do
  one="$(sha256sum "$work/one/$bin" | cut -d' ' -f1)"
  two="$(sha256sum "$work/two/$bin" | cut -d' ' -f1)"
  if [[ "$one" == "$two" ]]; then
    echo "$bin: identical ($one)"
  else
    echo "$bin: DIFFERENT" >&2
    echo "  $one" >&2
    echo "  $two" >&2
    status=1
  fi
done
exit $status
