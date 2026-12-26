#!/usr/bin/env bash
# The manual staging-deploy button (rule .claude/rules/staging-deploy-cadence.md).
# Run from a laptop/dev machine with `gh` authenticated against this repo.
#
# Staging deploys itself after 20 quiet minutes
# (scripts/ops/staging-window-deploy.sh); this button deploys now. It has no
# daily cap (D163). It refuses while a release proof holds staging (an open
# issue labelled staging-hold) unless --override is given. Every dispatch is
# recorded with its reason in a per-day file (IST day).
#
# Usage:
#   deploy-staging-now.sh --reason "<text>" [--override] [--dry-run]
#
# --reason "<text>"  required; recorded with the dispatch.
# --override         deploy although staging is held (recorded as an override).
# --dry-run          print the gh command that WOULD be dispatched; does not
#                     dispatch and records nothing.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/ist-day.sh
source "$SCRIPT_DIR/lib/ist-day.sh"

REPO="${STAGING_NOW_REPO:-abhayla/IPODhan}"
GH_BIN="${GH_BIN:-gh}"
STATE_DIR="${STAGING_NOW_STATE_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/scripts/ops/state}"
REASON=""
OVERRIDE=0
DRY_RUN=0

while [ $# -gt 0 ]; do
  case "$1" in
    --reason)
      REASON="${2:-}"
      shift 2
      ;;
    --reason=*)
      REASON="${1#--reason=}"
      shift
      ;;
    --override)
      OVERRIDE=1
      shift
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    *)
      echo "FATAL: unknown argument '$1'" >&2
      exit 2
      ;;
  esac
done

if [ -z "$REASON" ]; then
  echo "FATAL: --reason \"<text>\" is required - every dispatch is recorded with a reason." >&2
  exit 1
fi

GH_CMD=("$GH_BIN" workflow run deploy-linux.yml --repo "$REPO" --ref main -f slot=staging -f mode=manual)

if [ "$DRY_RUN" -eq 1 ]; then
  printf '%s\n' "${GH_CMD[*]}"
  exit 0
fi

HOLD_RC=0
HOLD_OUT="$(STAGING_WINDOW_REPO="$REPO" GH_BIN="$GH_BIN" node "$SCRIPT_DIR/../deploy/staging-due.mjs" --hold-only 2>&1)" || HOLD_RC=$?
if [ "$HOLD_RC" -ne 0 ] && [ "$OVERRIDE" -ne 1 ]; then
  echo "REFUSED: ${HOLD_OUT}" >&2
  echo "Pass --override to dispatch anyway (this is recorded as an override)." >&2
  exit 1
fi

mkdir -p "$STATE_DIR"
# #1064: keyed on the IST calendar day, not the UTC one - a UTC day changed
# at 05:30 IST instead of midnight IST (this PR's own sweep
# grep missed this quoted `date -u` form). STAGING_NOW_NOW (epoch seconds)
# lets a test inject the clock instead of reading the real one.
TODAY="$(ist_day_from_epoch "${STAGING_NOW_NOW:-$(date +%s)}")"
STATE_FILE="$STATE_DIR/staging-now-$TODAY.json"

# Minimal JSON array of {ts, reason, override} objects, read/written with
# node so this script has no jq dependency. Corrupt/missing state reads as
# empty rather than failing the button.
read_dispatches() {
  node -e '
    const fs = require("fs");
    const [file] = process.argv.slice(1);
    let out = "[]";
    try {
      const raw = fs.readFileSync(file, "utf8");
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) { out = JSON.stringify(arr); }
    } catch {}
    console.log(out);
  ' "$STATE_FILE"
}

EXISTING_JSON="$(read_dispatches)"
TS="$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
UPDATED_JSON="$(node -e '
  const [existing, ts, reason, override] = process.argv.slice(1);
  const arr = JSON.parse(existing);
  arr.push({ ts, reason, override: override === "1" });
  console.log(JSON.stringify(arr, null, 2));
' "$EXISTING_JSON" "$TS" "$REASON" "$OVERRIDE")"
printf '%s\n' "$UPDATED_JSON" > "$STATE_FILE"

if [ "$HOLD_RC" -ne 0 ]; then
  echo "OVERRIDE: dispatching although: ${HOLD_OUT}"
fi

echo "Dispatching: ${GH_CMD[*]}"
"${GH_CMD[@]}"

echo "Most recent deploy-linux.yml run:"
"$GH_BIN" run list --repo "$REPO" --workflow deploy-linux.yml --limit 1
