#!/usr/bin/env bash
# Test for the currency gate of scripts/defender-vm.sh: nothing is measured on
# a guest that is behind on Windows build, Defender platform, engine or
# definitions. Needs no VM and no network: the guest and the two Microsoft
# pages are faked.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
eval "$(sed '/^case "\${1:-}" in/,$d' "$HERE/defender-vm.sh" | sed 's/^set -euo pipefail$//')"
export DEFENDER_VM_PAGES_DIR="$work"
cat > "$work/def.html" <<'HTML'
<li>Version: <span>1.467.152.0</span></li>
<li>Engine Version: <span>1.1.26110.10</span></li>
<li>Platform Version: <span>4.18.26110.10</span></li>
HTML
cat > "$work/rel.html" <<'HTML'
<h2 id="windows-11-current-versions-by-servicing-option">x</h2>
<td nowrap="">26300.10253</td>
<td nowrap="">28000.3784</td>
HTML
GUEST=""
vm_ps() { echo "$GUEST"; }
wait_defender_ready() { return 0; }
signature_version() { awk '{print $5}' <<< "$GUEST"; }
update_definitions() { echo "signatures $(signature_version)"; }
sleep() { :; }
fail() { echo "test-defender-vm-current: $*" >&2; exit 1; }
good="guest 26300.10253 4.18.26110.10 1.1.26110.10 1.467.152.0"

GUEST="$good"; require_current 2>/dev/null || fail "a current guest was rejected"
ensure_definitions "" 5 2>/dev/null || fail "ensure_definitions rejected a current guest"
for GUEST in \
  "guest 26300.9457 4.18.26110.10 1.1.26110.10 1.467.152.0" \
  "guest 26300.10253 4.18.26080.4 1.1.26110.10 1.467.152.0" \
  "guest 26300.10253 4.18.26110.10 1.1.26100.1 1.467.152.0" \
  "guest 26300.10253 4.18.26110.10 1.1.26110.10 1.459.536.0" \
  ""; do
  ! require_current 2>/dev/null || fail "accepted: '$GUEST'"
  ! ensure_definitions "" 1 2>/dev/null || fail "ensure_definitions accepted: '$GUEST'"
done
GUEST="$good"; : > "$work/def.html"
! require_current 2>/dev/null || fail "accepted while the published versions were unreadable"
echo "test-defender-vm-current: ok"
