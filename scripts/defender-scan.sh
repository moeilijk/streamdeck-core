#!/usr/bin/env bash
# Scan files with the Microsoft Defender engine and current definitions on
# Linux/WSL. Offline only: the engine runs under wine64 with the signature
# files Microsoft publishes for manual updates, so this covers signatures and
# local heuristics, not Defender's cloud/ML verdicts.
#
# Needs: wine64, x86_64-w64-mingw32-gcc, 7z, curl. No root, no Docker.
#
# Usage: scripts/defender-scan.sh [--update] [--verbose] <file>...
#   --update   accepted and ignored: every run downloads the definitions
# The scan fails when the download fails, or when engine or definitions are
# older than what Microsoft publishes on the defenderupdates page.
#   --verbose  print archive members and file-type identifications
# Cache: $DEFENDER_SCAN_DIR, default ~/.cache/defender-scan (about 220 MB).
# Exit: 0 clean, 10 threat found, 1 unreadable input, 2 missing tool or
#       download/build failure, 3 engine refused to boot.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC="$HERE/defender-scan/mpclient-win.c"
WORK="${DEFENDER_SCAN_DIR:-$HOME/.cache/defender-scan}"
ENGINE_URL="https://go.microsoft.com/fwlink/?LinkID=121721&arch=x64"
PAGE_URL="${DEFENDER_SCAN_PAGE_URL:-https://www.microsoft.com/en-us/wdsi/defenderupdates}"

WINE64="${WINE64:-}"
if [ -z "$WINE64" ]; then
  for c in wine64 /usr/lib/wine/wine64 /usr/lib/wine/wine; do
    if command -v "$c" >/dev/null 2>&1 || [ -x "$c" ]; then WINE64="$c"; break; fi
  done
fi

verbose=()
while [ $# -gt 0 ]; do
  case "$1" in
    --update) shift ;;
    --verbose|-v) verbose=(-v); shift ;;
    --) shift; break ;;
    -*) echo "unknown option: $1" >&2; exit 2 ;;
    *) break ;;
  esac
done
[ $# -ge 1 ] || { echo "usage: $0 [--update] [--verbose] <file>..." >&2; exit 2; }

[ -n "$WINE64" ] || { echo "missing tool: wine64 (apt install wine64)" >&2; exit 2; }
for t in x86_64-w64-mingw32-gcc 7z curl; do
  command -v "$t" >/dev/null 2>&1 || { echo "missing tool: $t" >&2; exit 2; }
done

files=()
for f in "$@"; do
  [ -r "$f" ] || { echo "cannot read: $f" >&2; exit 1; }
  files+=("$(readlink -f "$f")")
done

mkdir -p "$WORK/engine" "$WORK/quarantine"
cd "$WORK"

# 1. Engine and definitions. mpam-fe.exe is a self-extracting cabinet that 7z
#    reads directly; it contains mpengine.dll plus the base and delta .vdm files.
# Every run downloads them again: nothing is scanned on a cached set.
echo "defender-scan: downloading definitions" >&2
tmp=$(mktemp -d "$WORK/dl.XXXXXX")
if curl -fsSL -o "$tmp/mpam-fe.exe" "$ENGINE_URL" && 7z x -y -o"$tmp/engine" "$tmp/mpam-fe.exe" >/dev/null \
   && [ -f "$tmp/engine/mpengine.dll" ] && [ -f "$tmp/engine/mpavbase.vdm" ]; then
  rm -f "$tmp/engine/MpSigStub.exe"
  rm -rf engine && mv "$tmp/engine" engine && rm -rf "$tmp"
else
  rm -rf "$tmp"
  echo "defender-scan: download failed; nothing scanned" >&2
  exit 2
fi

# 2. Client, rebuilt when the source changes.
if [ ! -x mpclient-win.exe ] || [ "$SRC" -nt mpclient-win.exe ]; then
  x86_64-w64-mingw32-gcc -O1 -o mpclient-win.exe "$SRC" || exit 2
fi

# 3. Wine prefix, 64-bit only.
export WINEPREFIX="$WORK/prefix" WINEARCH=win64 WINEDEBUG=-all
if [ ! -d "$WINEPREFIX" ]; then
  "$WINE64" wineboot --init >/dev/null 2>&1 || true
fi

# 4. Report versions, then scan. Linux paths reach the client through Wine's Z: drive.
engine_ver=$( (7z l engine/mpengine.dll || true) | sed -n 's/^FileVersion: \([0-9.]*\)$/\1/p' | sed -n 1p)
sig_ver=$( (strings -el engine/mpavdlta.vdm || true) | grep -E '^1\.[0-9]{3}\.[0-9]+\.[0-9]+$' | head -1)
echo "defender-scan: engine ${engine_ver:-unknown}, definitions ${sig_ver:-unknown}, downloaded $(date -r engine/mpavdlta.vdm +%F)"

# Behind on the published engine or definitions, or unable to tell: fail.
page="$(curl -fsSL --retry 3 -m 60 -A 'Mozilla/5.0 Chrome/140.0' "$PAGE_URL")" || { echo "defender-scan: cannot read $PAGE_URL; nothing scanned" >&2; exit 2; }
newest_sig="$(sed -n 's/.*<li>Version: <span>\([0-9.]*\)<\/span>.*/\1/p' <<< "$page" | sed -n 1p)"
newest_engine="$(sed -n 's/.*<li>Engine Version: <span>\([0-9.]*\)<\/span>.*/\1/p' <<< "$page" | sed -n 1p)"
for pair in "definitions ${sig_ver:-none} ${newest_sig:-none}" "engine ${engine_ver:-none} ${newest_engine:-none}"; do
  read -r what have newest <<< "$pair"
  [ "$have" != none ] && [ "$newest" != none ] && [ "$(printf '%s\n%s\n' "$have" "$newest" | sort -V | sed -n 1p)" = "$newest" ] ||
    { echo "defender-scan: FAIL, $what $have is older than the published $newest; nothing scanned" >&2; exit 2; }
done

args=()
for f in "${files[@]}"; do args+=("Z:$f"); done
set +e
"$WINE64" ./mpclient-win.exe "${verbose[@]}" "${args[@]}"
rc=$?
set -e
exit $rc
