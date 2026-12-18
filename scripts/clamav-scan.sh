#!/usr/bin/env bash
# Scan files with ClamAV and current definitions. The scanner of a package
# for Linux, where Microsoft Defender has no part.
#
# clamscan and freshclam come from the PATH. Without them, on Debian and
# Ubuntu, the packages are downloaded and unpacked into the cache. No root.
#
# Usage: scripts/clamav-scan.sh [--update] <file>...
#   --update   download the latest definitions first (otherwise the cached
#              set is used; the cache is refreshed automatically after 24h)
# Cache: $CLAMAV_SCAN_DIR, default ~/.cache/clamav-scan (about 120 MB).
# Exit: 0 clean, 10 threat found, 1 unreadable input, 2 missing tool or
#       download failure, 3 the engine does not find the EICAR test file.
set -euo pipefail

WORK="${CLAMAV_SCAN_DIR:-$HOME/.cache/clamav-scan}"
MAX_AGE_HOURS="${CLAMAV_SCAN_MAX_AGE_HOURS:-24}"
DEBS=(clamav clamav-freshclam libclamav12 libmspack0t64)

update=0
while [ $# -gt 0 ]; do
  case "$1" in
    --update) update=1; shift ;;
    -*) echo "unknown option: $1" >&2; exit 1 ;;
    *) break ;;
  esac
done
[ $# -gt 0 ] || { echo "usage: clamav-scan.sh [--update] <file>..." >&2; exit 1; }
for f in "$@"; do
  [ -r "$f" ] || { echo "clamav-scan: cannot read $f" >&2; exit 1; }
done

mkdir -p "$WORK/db"
if ! command -v clamscan >/dev/null 2>&1 || ! command -v freshclam >/dev/null 2>&1; then
  if [ ! -x "$WORK/root/usr/bin/clamscan" ]; then
    command -v apt-get >/dev/null 2>&1 && command -v dpkg >/dev/null 2>&1 || {
      echo "clamav-scan: clamscan and freshclam are not installed (package clamav)" >&2; exit 2; }
    echo "clamav-scan: unpacking ClamAV into $WORK/root"
    mkdir -p "$WORK/debs" "$WORK/root"
    (cd "$WORK/debs" && apt-get download "${DEBS[@]}" >/dev/null) || {
      echo "clamav-scan: could not download the ClamAV packages" >&2; exit 2; }
    for deb in "$WORK"/debs/*.deb; do dpkg -x "$deb" "$WORK/root"; done
  fi
  export PATH="$WORK/root/usr/bin:$PATH"
  export LD_LIBRARY_PATH="$WORK/root/usr/lib/x86_64-linux-gnu${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
  export CVD_CERTS_DIR="${CVD_CERTS_DIR:-$WORK/root/etc/clamav/certs}"
fi

# Definitions, in a directory of our own: no daemon, no /var/lib/clamav.
stamp="$WORK/db/.updated"
if [ $update = 1 ] || [ ! -f "$stamp" ] || [ -n "$(find "$stamp" -mmin +$((MAX_AGE_HOURS * 60)) 2>/dev/null)" ]; then
  printf 'DatabaseMirror database.clamav.net\nDatabaseDirectory %s\n' "$WORK/db" > "$WORK/freshclam.conf"
  if ! freshclam --config-file="$WORK/freshclam.conf" --user="$(id -un)" >"$WORK/freshclam.log" 2>&1; then
    tail -5 "$WORK/freshclam.log" >&2
    echo "clamav-scan: could not update the definitions" >&2
    exit 2
  fi
  touch "$stamp"
fi

version=$(clamscan --database="$WORK/db" --version)
echo "clamav-scan: engine ${version}"

# An engine that does not find the test file says nothing with "clean".
eicar="$WORK/eicar.com"
printf 'X5O!P%%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*' > "$eicar"
if clamscan --database="$WORK/db" --no-summary "$eicar" >/dev/null 2>&1; then
  rm -f "$eicar"
  echo "clamav-scan: the engine does not find the EICAR test file" >&2
  exit 3
fi
rm -f "$eicar"

rc=0
clamscan --database="$WORK/db" --no-summary "$@" || rc=$?
case $rc in
  0) echo "clamav-scan: clean"; exit 0 ;;
  1) echo "clamav-scan: THREAT FOUND"; exit 10 ;;
  *) echo "clamav-scan: clamscan failed (exit $rc)" >&2; exit 2 ;;
esac
