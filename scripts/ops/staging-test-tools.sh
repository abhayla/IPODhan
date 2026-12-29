#!/usr/bin/env bash
# Skip or fail one job once, TEST SITE only (row E-full-day-test-tools, requirements 1.7, 1.14 and 1.15).
# Run by the manual workflow staging-test-fault.yml.
#
#   staging-test-tools.sh fault skip|fail <job> the NEXT scheduled run of that job is skipped, or fails; once
#   staging-test-tools.sh fault clear           remove any request not yet used
#   staging-test-tools.sh hold "<who, why>"     a release holds the test site: faults are removed and refused
#   staging-test-tools.sh lift                  remove the hold
#   staging-test-tools.sh status
#
# There is no slot argument: every write goes to the test site. ROOT is the deploy root (a test overrides it).
set -euo pipefail

ROOT="${ROOT:-/var/www/ipodhan}"
HOLD_FILE="$ROOT/shared/staging-hold"
FAULT_DIR="$ROOT/shared/test-faults/staging"
JOBS="data live closed opening price"
FAULT_HOURS=26

refuse() { echo "REFUSED: $1" >&2; exit 1; }

refuse_if_held() {
  [ ! -f "$HOLD_FILE" ] || refuse "a release holds the test site: $(head -n1 "$HOLD_FILE")"
}

check_job() {
  case " $JOBS " in *" $1 "*) : ;; *) refuse "unknown job '$1' (one of: $JOBS)" ;; esac
}

status() {
  if [ -f "$HOLD_FILE" ]; then echo "HOLD: $(head -n1 "$HOLD_FILE")"; else echo "HOLD: none"; fi
  local f found=0
  for f in "$FAULT_DIR"/*; do
    [ -f "$f" ] || continue
    found=1
    echo "FAULT: $(basename "$f") $(head -n1 "$f")"
  done
  [ "$found" = 1 ] || echo "FAULT: none waiting"
}

fault() {
  case "${1:-}" in
    clear) rm -rf "$FAULT_DIR"; echo "all waiting requests removed" ;;
    skip|fail)
      check_job "${2:-}"
      refuse_if_held
      mkdir -p "$FAULT_DIR"
      printf '%s %s\n' "$1" "$(( $(date -u '+%s') + FAULT_HOURS * 3600 ))" > "$FAULT_DIR/.$2.new"
      mv "$FAULT_DIR/.$2.new" "$FAULT_DIR/$2"
      echo "planted: the next scheduled '$2' run on the test site will $1 (once; unused after $FAULT_HOURS h it expires)"
      ;;
    *) refuse "usage: fault skip|fail <job> | fault clear" ;;
  esac
}

case "${1:-}" in
  hold)
    [ -n "${2:-}" ] || refuse "say who holds the test site and why"
    mkdir -p "$ROOT/shared"
    printf '%s (set %s)\n' "$2" "$(TZ=Asia/Kolkata date '+%d %b %Y %H:%M IST')" > "$HOLD_FILE"
    rm -rf "$FAULT_DIR"
    status
    ;;
  lift) rm -f "$HOLD_FILE"; status ;;
  fault) fault "${2:-}" "${3:-}" ;;
  status) status ;;
  *) refuse "usage: fault skip|fail <job> | fault clear | hold <why> | lift | status" ;;
esac
