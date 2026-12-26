#!/usr/bin/env bash
# Asks, from the VPS's own root crontab every 10 minutes, whether staging should
# deploy main now, and dispatches deploy-linux.yml if it should (D163, rule
# .claude/rules/staging-deploy-cadence.md).
#
# The answer comes from scripts/deploy/staging-due.mjs: main quiet for 20
# minutes, no release proof running or held, no live data run, no deploy queued
# or running, box not loaded. The timer is the box's crontab because GitHub's
# `schedule` trigger was measured never to fire on this repo (see the header of
# .github/workflows/deploy-linux.yml). It never waits for the dispatched run.
#
# Runs as root on the VPS via cron. Requires `gh` (authenticated) and `node`.
#
# Usage:
#   staging-window-deploy.sh            # decide, and dispatch if due
#   staging-window-deploy.sh --dry-run  # print the exact gh command, exit 0

set -euo pipefail

# Cron runs with a minimal PATH and none of the notifier variables (same as scraper-wake.sh).
PATH="${PATH:-/usr/bin:/bin}:/usr/local/bin:/usr/local/sbin:/snap/bin"
export PATH

LOG_FILE="${STAGING_WINDOW_LOG:-/var/log/ipodhan-staging-window.log}"
REPO="${STAGING_WINDOW_REPO:-abhayla/IPODhan}"
GH_BIN="${GH_BIN:-gh}"
DUE_SCRIPT="${STAGING_DUE_SCRIPT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/deploy/staging-due.mjs}"

DRY_RUN=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    *)
      echo "FATAL: unknown argument '$arg' (only --dry-run is accepted)" >&2
      exit 2
      ;;
  esac
done

GH_CMD=("$GH_BIN" workflow run deploy-linux.yml --repo "$REPO" --ref main -f slot=staging -f mode=window)

if [ "$DRY_RUN" -eq 1 ]; then
  printf '%s\n' "${GH_CMD[*]}"
  exit 0
fi

log() {
  local stamp
  stamp="$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
  echo "[$stamp] $1" >> "$LOG_FILE"
}

notify_failure() {
  local reason="$1"
  if [ -z "${NOTIFIER_KEY:-}" ]; then
    local env_file="${NOTIFIER_ENV:-/root/notifier/.env}"
    [ -f "$env_file" ] || env_file="${DEPLOY_GLOBAL_ENV:-/root/Abhay/GLOBAL.env}"
    if [ -f "$env_file" ]; then
      set +u
      set -a
      # shellcheck disable=SC1090
      . "$env_file" || log "WARNING: could not read $env_file"
      set +a
      set -u
    fi
    NOTIFIER_KEY="${NOTIFIER_KEY_IPODHAN:-}"
  fi
  NOTIFIER_URL="${NOTIFIER_URL:-http://127.0.0.1:3300}"
  if [ -z "${NOTIFIER_KEY:-}" ]; then
    log "WARNING: NOTIFIER_URL/NOTIFIER_KEY not set - cannot page the owner about a failed window dispatch (see runner .env setup in GLOBAL.md section 2)."
    return 0
  fi
  local body
  body="$(node -e '
    const [reason] = process.argv.slice(1);
    process.stdout.write(JSON.stringify(`staging-window-deploy.sh failed to dispatch deploy-linux.yml: ${reason}`));
  ' "$reason" 2>/dev/null || printf '"%s"' "staging-window-deploy.sh dispatch failed")"
  local response
  response="$(curl -sS -o /dev/null -w '%{http_code}' \
    -X POST "${NOTIFIER_URL%/}/notify" \
    -H 'Content-Type: application/json' \
    -H "X-Api-Key: ${NOTIFIER_KEY}" \
    --max-time 5 \
    -d "{\"project\":\"ipodhan\",\"severity\":\"P2\",\"title\":\"staging window dispatch failed\",\"body\":${body},\"type\":\"deploy\",\"dedupeKey\":\"staging-window-deploy-failed-$(date -u '+%Y-%m-%dT%H')\"}" 2>/dev/null || echo "curl-failed")"
  log "Notifier /notify HTTP status: $response"
}

# Exit 0 with a "DUE:" line = due, exit 1 with a "NOT DUE:" line = not due. Anything else, including a
# silent or crashed check, could not decide: held, and the owner is told once an hour.
due_rc=0
due_out="$(node "$DUE_SCRIPT" 2>&1)" || due_rc=$?
log "${due_out:-no output from the due check}"
if [ "$due_rc" -eq 1 ] && grep -q '^NOT DUE:' <<<"$due_out"; then
  exit 0
elif [ "$due_rc" -ne 0 ] || ! grep -q '^DUE:' <<<"$due_out"; then
  notify_failure "the staging due check could not decide (exit $due_rc) - see $LOG_FILE"
  [ "$due_rc" -gt 1 ] || due_rc=2
  exit "$due_rc"
fi

log "dispatching: ${GH_CMD[*]}"
if "${GH_CMD[@]}" >>"$LOG_FILE" 2>&1; then
  log "dispatch OK (exit 0)"
  exit 0
else
  rc=$?
  log "dispatch FAILED (exit $rc)"
  notify_failure "gh workflow run exited $rc - see $LOG_FILE"
  exit "$rc"
fi
