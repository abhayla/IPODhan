#!/usr/bin/env bash
# Skip or fail one job once, or replay one saved exchange answer to it, TEST SITE only (rows E-full-day-test-tools
# and E-replay-exchange-answers).
# Run by the manual workflow staging-test-fault.yml.
#
#   staging-test-tools.sh fault skip|fail <job> the NEXT scheduled run of that job is skipped, or fails; once
#   staging-test-tools.sh fault clear           remove any request not yet used
#   staging-test-tools.sh replay <case> <ipo-slug>   the next live-figures run reads the case's answer; once
#   staging-test-tools.sh restore               put the replayed IPO's saved rows back now
#   staging-test-tools.sh hold "<who, why>"     a release holds the test site: faults are removed and refused
#   staging-test-tools.sh lift                  remove the hold
#   staging-test-tools.sh status
#
# There is no slot argument: every write goes to the test site. ROOT is the deploy root (a test overrides it).
set -euo pipefail

ROOT="${ROOT:-/var/www/ipodhan}"
HOLD_FILE="$ROOT/shared/staging-hold"
FAULT_DIR="$ROOT/shared/test-faults/staging"
SAVED="$ROOT/shared/test-faults/replay-saved.json"
RESULT="$ROOT/shared/test-faults/replay-result"
SERVED="$ROOT/current-staging"
ROW_TOOL="${ROW_TOOL:-$(cd "$(dirname "$0")" && pwd)/replay-row.mjs}"
JOBS="data live closed opening price listing"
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
    case "$f" in *.replay.json) continue ;; esac
    echo "FAULT: $(basename "$f") $(head -n1 "$f")"
  done
  [ "$found" = 1 ] || echo "FAULT: none waiting"
  if [ -f "$SAVED" ]; then echo "REPLAY: a replayed row is not put back yet"; fi
  if [ -f "$RESULT" ]; then echo "LAST REPLAY:"; tail -n 20 "$RESULT"; fi
}

row_tool() {
  PG_FROM="$SERVED/scraper/package.json" ROOT_DIR="$SERVED" node "$ROW_TOOL" "$@"
}

replay() {
  # The live-figures job only: it never creates an IPO, so the exchange name in a replayed note cannot become one.
  local name="${1:-}" slug="${2:-}" job=live until plan f
  refuse_if_held
  [[ "$name" =~ ^[a-z0-9-]+$ ]] || refuse "bad case name"
  [[ "$slug" =~ ^[a-z0-9-]+$ ]] || refuse "bad IPO slug"
  [ -f "$SERVED/scripts/ops/job-replay-exchange.mjs" ] || refuse "the release on the test site has no replay support yet"
  [ ! -f "$SAVED" ] || refuse "an earlier replay is not put back yet (action=restore)"
  for f in "$FAULT_DIR"/*.replay.json; do
    [ ! -f "$f" ] || refuse "a replay is already waiting (action=clear removes it)"
  done
  until="$(( $(date -u '+%s') + FAULT_HOURS * 3600 ))"
  plan="$(REPLAY_UNTIL="$until" row_tool plan "$name" "$slug")" || exit 1
  mkdir -p "$FAULT_DIR"
  rm -f "$RESULT"
  printf '%s\n' "$plan" > "$FAULT_DIR/$job.replay.json"
  printf 'replay %s\n' "$until" > "$FAULT_DIR/.$job.new"
  mv "$FAULT_DIR/.$job.new" "$FAULT_DIR/$job"
  echo "planted: the next scheduled '$job' run on the test site reads case '$name' for $slug (once; unused after $FAULT_HOURS h it expires)"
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
    # The release must not start on a replayed row.
    [ ! -f "$SAVED" ] || row_tool restore "$SAVED"
    status
    ;;
  lift) rm -f "$HOLD_FILE"; status ;;
  fault) fault "${2:-}" "${3:-}" ;;
  replay) replay "${2:-}" "${3:-}" ;;
  restore) row_tool restore "$SAVED" ;;
  status) status ;;
  *) refuse "usage: fault skip|fail <job> | fault clear | replay <case> <ipo-slug> | restore | hold <why> | lift | status" ;;
esac
