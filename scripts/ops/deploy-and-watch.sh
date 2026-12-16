#!/usr/bin/env bash
# T-501 — deploy-and-watch: dispatch + watch the prod deploy as ONE
# non-interactive command (.claude/rules/signal-ownership.md R7: "a deploy or
# a proof read with a window ... [is] executed by a command that does not
# wait for the session to be idle"). RCA: docs/reviews/rca-2026-09-07-missed-live-defects.md
# — the 20:30/21:00 session crons only fire when the session is IDLE, so a
# busy session pushed the 2026-09-07 prod deploy 90 minutes past its window
# (fired 22:29 instead of 20:30/21:00). This script removes that dependency:
# it is started with the harness's run-in-background (never a session-idle
# cron alone) so dispatch + watch always happen inside the 21:00-23:30 IST
# window regardless of what else the session is doing.
#
# Usage:
#   scripts/ops/deploy-and-watch.sh <date> <sha> --final-review <release row>@<sha12> [--rollback-to <prev-sha>]
#   (OD-200: --final-review is the pointer the release review (REL) prints; it is checked here BEFORE the dispatch so a typo
#   never reaches the runner. A rollback to an ancestor is dispatched by hand, see the printed rollback commands.)
#
#   <date>  the release branch date suffix: release/prod-<date>
#   <sha>   the exact commit the release branch HEAD must equal (refused
#           otherwise — never deploys a branch that moved since the brief)
#
# Behavior:
#   1. Refuses when origin/release/prod-<date>'s HEAD sha != <sha>.
#   2. Dispatches: gh workflow run deploy-linux.yml --ref release/prod-<date> -f slot=prod -f ref=<sha>
#   3. Watches: gh run watch <id> --exit-status
#   4. On completion (success or fail): greps the run log for the proof
#      lines (probe port / release_scraper_cycle_locks / Deploying /
#      rollback / migrat) and prints them.
#   5. Writes the run id to a state file (scripts/ops/state/last-deploy-run.json)
#      so a later step (or a human) can find it without re-listing runs.
#   6. On a FAILED run: exits non-zero and prints the rollback command,
#      using <prev-sha> if given via --rollback-to, else the sha production
#      served before the dispatch (/api/version); never a prod-* tag.
#
# Testing: scripts/tests/deploy-and-watch.test.sh runs this script with a
# fake `gh` shim on PATH and asserts the refuse/dispatch/watch/state/rollback
# contract above — no real GitHub Actions run.
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
STATE_DIR="${DEPLOY_WATCH_STATE_DIR:-$SCRIPT_DIR/state}"
STATE_FILE="$STATE_DIR/last-deploy-run.json"
WORKFLOW="deploy-linux.yml"

die() { echo "ERROR: $1" >&2; exit "${2:-1}"; }

DATE="${1:-}"
SHA="${2:-}"
ROLLBACK_TO=""
FINAL_REVIEW=""
shift 2 2>/dev/null || true
while [ $# -gt 0 ]; do
  case "$1" in
    --rollback-to) [ $# -ge 2 ] || die "--rollback-to needs a value" 2; ROLLBACK_TO="$2"; shift 2 ;;
    --final-review) [ $# -ge 2 ] || die "--final-review needs a value" 2; FINAL_REVIEW="$2"; shift 2 ;;
    *) die "unknown argument: $1" 2 ;;
  esac
done

[ -n "$DATE" ] || die "usage: deploy-and-watch.sh <date> <sha> --final-review <release row>@<sha12> [--rollback-to <prev-sha>]" 2
[ -n "$SHA" ] || die "usage: deploy-and-watch.sh <date> <sha> --final-review <release row>@<sha12> [--rollback-to <prev-sha>]" 2

REF="release/prod-$DATE"

echo "==> checking origin/$REF sha == $SHA"
git -C "$REPO_ROOT" fetch origin "$REF" >/dev/null 2>&1 || die "fetch of origin/$REF failed" 1
ACTUAL_SHA="$(git -C "$REPO_ROOT" rev-parse --short "origin/$REF" 2>/dev/null)" \
  || die "origin/$REF does not exist" 1
# Compare on the shorter of the two lengths so a full sha vs short sha both work.
CMPLEN=${#SHA}
if [ "${#ACTUAL_SHA}" -lt "$CMPLEN" ]; then CMPLEN=${#ACTUAL_SHA}; fi
if [ "${ACTUAL_SHA:0:$CMPLEN}" != "${SHA:0:$CMPLEN}" ]; then
  die "release branch origin/$REF is at $ACTUAL_SHA, requested sha was $SHA — refusing (a stale brief or a moved branch)" 3
fi
echo "==> sha match: origin/$REF == $SHA"

# OD-200: a forward release names the release review (REL) record for THIS sha. The gate compares against the FULL sha;
# state forward and waiver length 0 (the ROLLBACK outage path is for a hand-dispatched rollback, never from here).
FULL_SHA="$(git -C "$REPO_ROOT" rev-parse "origin/$REF^{commit}" 2>/dev/null)" || die "cannot resolve origin/$REF to a commit" 1
node "$REPO_ROOT/scripts/deploy/final-review-gate.mjs" "$FINAL_REVIEW" "$FULL_SHA" forward 0 \
  || die "refusing to dispatch: pass --final-review <release row>@${FULL_SHA:0:12} (printed by the release review, REL)" 2

# B24c: the default rollback target is the sha production serves BEFORE this deploy (read now, while it is readable),
# never the newest prod-* tag (the tags stop at prod-2026-09-07 and a rollback to it would go back three months).
# DEPLOY_WATCH_VERSION_URL exists for the self-test only (this runs on the operator's machine, not the runner).
PRE_SERVED="$(curl -fsS --max-time 10 -H 'Cache-Control: no-cache' "${DEPLOY_WATCH_VERSION_URL:-https://ipodhan.com/api/version}" 2>/dev/null \
  | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{try{const j=JSON.parse(d);console.log(String((j.data&&j.data.sha)||j.sha||""))}catch{console.log("")}})' 2>/dev/null || true)"
[[ "$PRE_SERVED" =~ ^[0-9a-f]{7,40}$ ]] || PRE_SERVED=""
echo "==> production serves ${PRE_SERVED:-<unreadable>} before this deploy (default rollback target)"

DISPATCH_TS="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
echo "==> dispatching: gh workflow run $WORKFLOW --ref $REF -f slot=prod -f ref=$SHA -f final_review=$FINAL_REVIEW"
gh workflow run "$WORKFLOW" --ref "$REF" -f slot=prod -f ref="$SHA" -f final_review="$FINAL_REVIEW" \
  || die "gh workflow run failed to dispatch" 1

# Round 2: --workflow deploy-linux.yml also fires on its own for staging (a
# 15-minute scheduled poll since slice s17; every push to main before that),
# so an unscoped --limit 1 can pick up a staging run that lands in the same
# seconds as this prod dispatch. Scope to this exact ref + a
# workflow_dispatch event, and require createdAt >= the dispatch timestamp
# recorded just above, so a race never watches the wrong run.
echo "==> resolving run id (scoped to ref=$REF, event=workflow_dispatch, createdAt >= $DISPATCH_TS)"
RUN_ID=""
for _ in 1 2 3 4 5 6 7 8 9 10; do
  RUN_ID="$(gh run list --workflow "$WORKFLOW" --branch "$REF" --event workflow_dispatch \
    --json databaseId,createdAt,headBranch \
    --jq "[.[] | select(.createdAt >= \"$DISPATCH_TS\")][0].databaseId" 2>/dev/null)"
  [ -n "$RUN_ID" ] && [ "$RUN_ID" != "null" ] && break
  sleep 3
done
[ -n "$RUN_ID" ] && [ "$RUN_ID" != "null" ] || die "could not resolve a run id for $WORKFLOW on $REF after dispatch" 1
echo "==> run id: $RUN_ID"

mkdir -p "$STATE_DIR" || die "cannot create state dir $STATE_DIR" 1
printf '{"runId":"%s","ref":"%s","sha":"%s","workflow":"%s","dispatchedAt":"%s"}\n' \
  "$RUN_ID" "$REF" "$SHA" "$WORKFLOW" "$DISPATCH_TS" > "$STATE_FILE" \
  || die "cannot write state file $STATE_FILE" 1
echo "==> wrote state file: $STATE_FILE"

echo "==> watching: gh run watch $RUN_ID --exit-status"
WATCH_RC=0
gh run watch "$RUN_ID" --exit-status || WATCH_RC=$?

echo "==> proof lines (grep of the run log):"
gh run view "$RUN_ID" --log 2>/dev/null | grep -E "probe port|release_scraper_cycle_locks|Deploying|rollback|migrat" || true

if [ "$WATCH_RC" -ne 0 ]; then
  ROLLBACK_SHA="${ROLLBACK_TO:-$PRE_SERVED}"
  echo "==> DEPLOY FAILED (run $RUN_ID, exit $WATCH_RC)" >&2
  if [ -n "$ROLLBACK_SHA" ]; then
    echo "==> rollback command: gh workflow run $WORKFLOW --ref $REF -f slot=prod -f ref=$ROLLBACK_SHA" >&2
    RB12="$(git -C "$REPO_ROOT" rev-parse "${ROLLBACK_SHA}^{commit}" 2>/dev/null | cut -c1-12)"
    echo "==> if production's /api/version is unreadable (outage), add: -f final_review=ROLLBACK@${RB12:-<12 hex of $ROLLBACK_SHA>} -f preflight_waiver=\"<tracker row id>@${RB12:-<12 hex>}: <written reason, 20+ chars>\"" >&2
    echo "==> a rollback to a commit that is not an ancestor of the served sha needs that release's own -f final_review=<row>@<sha12> (docs/ops/prod-ops-recipes.md)" >&2
  else
    echo "==> rollback command: gh workflow run $WORKFLOW --ref $REF -f slot=prod -f ref=<previous served sha>  (production's /api/version was unreadable before the deploy; pass --rollback-to)" >&2
  fi
  exit "$WATCH_RC"
fi

echo "==> DEPLOY SUCCEEDED (run $RUN_ID)"
exit 0
