#!/usr/bin/env bash
# Test for the update reboot of scripts/defender-vm.sh: the next update round
# may only start after Windows has really booted again, also when the old boot
# keeps answering ssh for a long time while it applies updates. Needs no VM:
# the guest is faked.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
eval "$(sed '/^case "\${1:-}" in/,$d' "$HERE/defender-vm.sh" | sed 's/^set -euo pipefail$//')"
ASSETS="$work"
fail() { echo "test-defender-vm-reboot: $*" >&2; exit 1; }
# The guest lives in files, because vm_ps runs in subshells: "polls" is how
# many more calls the old boot answers after Restart-Computer.
echo 1 > "$work/boot"; : > "$work/polls"; : > "$work/rounds"
tick() {
  local left; left=$(cat "$work/polls")
  [ -n "$left" ] || return 0
  if [ "$left" -gt 0 ]; then echo $((left - 1)) > "$work/polls"; return 0; fi
  echo $(( $(cat "$work/boot") + 1 )) > "$work/boot"; : > "$work/polls"; rm -f "$work/mark"
}
vm_ps() {
  tick
  case "$1" in
    *CreateSubKey*) : > "$work/mark"; echo marked ;;
    *Test-Path*defender-vm-boot*) if [ -e "$work/mark" ]; then echo old-boot; else echo new-boot; fi ;;
    *Restart-Computer*) echo 6 > "$work/polls" ;;
    *Start-ScheduledTask*)
      [ -z "$(cat "$work/polls")" ] || fail "update round started while the guest was still rebooting"
      cat "$work/boot" >> "$work/rounds" ;;
    *-Tail\ 1*) if [ "$(wc -l < "$work/rounds")" -ge 2 ]; then echo "done 0 0 False"; else echo "done 5 5 True"; fi ;;
    *Write-Output\ ready*) echo ready ;;
  esac
}
vm_put() { :; }
vm_running() { return 0; }
os_build() { echo 26300.1; }
sleep() { :; }
install_windows_updates 3 2>/dev/null || fail "update rounds did not complete"
[ "$(tr '\n' ' ' < "$work/rounds")" = "1 2 " ] || fail "rounds ran on boots: $(tr '\n' ' ' < "$work/rounds")"
echo "test-defender-vm-reboot: ok"
