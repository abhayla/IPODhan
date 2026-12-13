#!/usr/bin/env bash
# T-242 M3 — self-test for scripts/assert-env-keys.sh. Run from anywhere:
#   bash scripts/tests/assert-env-keys.test.sh
# Exits 0 only if every case behaved as expected; prints a PASS/FAIL line
# per case either way so a CI log shows exactly what ran.

set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ASSERT_SCRIPT="$SCRIPT_DIR/../assert-env-keys.sh"
FIXTURES="$SCRIPT_DIR/fixtures/env-assert"
# Real feature-flags.ts (not a fixture copy) so these tests prove the actual
# LIVE-GATE / PROD-REQUIRED-TRUE markers in the shipped SSOT, not a stand-in.
REAL_SCRAPER_SRC="$SCRIPT_DIR/../../scraper/src"

FAILED=0

run_case() {
  local name="$1" expect_exit="$2"
  shift 2
  local actual_exit=0
  bash "$ASSERT_SCRIPT" "$@" >/tmp/assert-env-keys.$$.out 2>&1 || actual_exit=$?

  if [ "$actual_exit" -eq "$expect_exit" ]; then
    echo "PASS: $name (exit $actual_exit, expected $expect_exit)"
  else
    echo "FAIL: $name (exit $actual_exit, expected $expect_exit)"
    sed 's/^/    /' /tmp/assert-env-keys.$$.out
    FAILED=1
  fi
  rm -f /tmp/assert-env-keys.$$.out
}

# Like run_case, but ALSO asserts the output contains a specific substring
# (T-287 P3-1) -- a bare exit-code check would still pass if the FATAL
# message text itself were gutted/removed while the exit(1) stayed intact.
run_case_grep() {
  local name="$1" expect_exit="$2" expect_grep="$3"
  shift 3
  local actual_exit=0
  bash "$ASSERT_SCRIPT" "$@" >/tmp/assert-env-keys-grep.$$.out 2>&1 || actual_exit=$?

  local exit_ok=0 grep_ok=0
  [ "$actual_exit" -eq "$expect_exit" ] && exit_ok=1
  grep -q -- "$expect_grep" /tmp/assert-env-keys-grep.$$.out && grep_ok=1

  if [ "$exit_ok" -eq 1 ] && [ "$grep_ok" -eq 1 ]; then
    echo "PASS: $name (exit $actual_exit, message contains '$expect_grep')"
  else
    echo "FAIL: $name (exit $actual_exit expected $expect_exit; message contains '$expect_grep'? $grep_ok)"
    sed 's/^/    /' /tmp/assert-env-keys-grep.$$.out
    FAILED=1
  fi
  rm -f /tmp/assert-env-keys-grep.$$.out
}

run_case "good web + scraper env -> pass" 0 \
  "$FIXTURES/web.env.local.good" "$FIXTURES/scraper.env.good"

run_case "missing key -> fail" 1 \
  "$FIXTURES/web.env.local.missing-key" "$FIXTURES/scraper.env.good"

run_case "blank value -> fail (T-230 lesson)" 1 \
  "$FIXTURES/web.env.local.blank-value" "$FIXTURES/scraper.env.good"

run_case "DATABASE_HOST present -> fail (T-241 H5)" 1 \
  "$FIXTURES/web.env.local.database-host-present" "$FIXTURES/scraper.env.good"

run_case "missing env file -> fail" 1 \
  "$FIXTURES/does-not-exist.env" "$FIXTURES/scraper.env.good"

# --- 2026-12-13: production went live without ADMIN_PANEL_ENABLED and the scraper's status update
# and page refresh calls answered 401. The deploy must refuse instead. ---
run_case_grep "web.env.local without ADMIN_PANEL_ENABLED -> fail naming it" 1 \
  "ADMIN_PANEL_ENABLED is '<missing or blank>'" \
  "$FIXTURES/web.env.local.admin-panel-missing" "$FIXTURES/scraper.env.good"

run_case_grep "web.env.local with ADMIN_PANEL_ENABLED=false -> fail naming it" 1 \
  "ADMIN_PANEL_ENABLED is 'false'" \
  "$FIXTURES/web.env.local.admin-panel-off" "$FIXTURES/scraper.env.good"

run_case_grep "web.env.local with ADMIN_PANEL_ENABLED=TRUE -> fail (the app wants exactly true)" 1 \
  "ADMIN_PANEL_ENABLED is 'TRUE'" \
  "$FIXTURES/web.env.local.admin-panel-upper" "$FIXTURES/scraper.env.good"

run_case_grep "web.env.local with ADMIN_PANEL_ENABLED=true and a CRLF line end -> fail" 1 \
  "ADMIN_PANEL_ENABLED is 'true" \
  "$FIXTURES/web.env.local.admin-panel-crlf" "$FIXTURES/scraper.env.good"

run_case "web.env.local with ADMIN_PANEL_ENABLED=\"true\" quoted -> pass" 0 \
  "$FIXTURES/web.env.local.admin-panel-quoted" "$FIXTURES/scraper.env.good"

# --- T-327 P2-7: TZ is now a required key on both env files (belt-and-braces
# alongside `TZ=UTC pm2 start` in deploy-linux.sh) -- a deploy MUST fail
# loudly if either hand-provisioned env file drops it. ---
run_case "web.env.local missing TZ -> fail (T-327 P2-7)" 1 \
  "$FIXTURES/web.env.local.missing-tz" "$FIXTURES/scraper.env.good"

run_case "scraper.env missing TZ -> fail (T-327 P2-7)" 1 \
  "$FIXTURES/web.env.local.good" "$FIXTURES/scraper.env.missing-tz"

# --- T-251 (F9): revert-proof for the flag-regression ratchet. If someone
# removes ENABLE_BSE_API (or any of the other 3 flags) from a fixture -- or
# for real, from a slot's shared/env/*/scraper.env -- the assert MUST fail
# loudly rather than silently deploying with the flag defaulted OFF.
run_case "scraper.env missing ENABLE_BSE_API -> fail (T-251, F9 revert-proof)" 1 \
  "$FIXTURES/web.env.local.good" "$FIXTURES/scraper.env.missing-f9-flag"

# --- T-340: ADMIN_API_TOKEN is what the post-scrape steps need. A missing (or
# blank) token used to produce a SILENT per-step skip inside triggerStatusUpdate
# -- the cycle exited 0 with stale statuses and nothing alerted. The scraper now
# refuses to START without it (scraper/src/index.ts assertRequiredEnvForCycle,
# covered by scraper/tests/unit/index-env-assert.test.ts); this pair is the
# deploy-time half, so a box is never provisioned without the key in the first
# place. run_case_grep, not run_case: a bare exit-1 would still pass if the
# message stopped naming the key, and "which key" is the whole point.
run_case_grep "scraper.env missing ADMIN_API_TOKEN -> fail naming the key (T-340)" 1 "ADMIN_API_TOKEN"   "$FIXTURES/web.env.local.good" "$FIXTURES/scraper.env.missing-admin-token"

run_case_grep "scraper.env blank ADMIN_API_TOKEN -> fail naming the key (T-340 + T-230)" 1 "ADMIN_API_TOKEN"   "$FIXTURES/web.env.local.good" "$FIXTURES/scraper.env.blank-admin-token"

# --- T-243: slot DSN assert (staging must never target the production db) ---
run_case "slot staging + staging DSN -> pass" 0 \
  "$FIXTURES/slot/staging/web.env.local" "$FIXTURES/slot/staging/scraper.env"

run_case "slot staging pointed at PROD db ipodhan -> fail (T-243)" 1 \
  "$FIXTURES/slot/staging/web.env.local.points-at-prod" "$FIXTURES/slot/staging/scraper.env"

# T-287 P3-1: mutation-proof for the SECONDARY branch of assert_slot_dsn
# (assert-env-keys.sh:155-158) — a fixture where DSN_ASSERT_DB=ipodhan
# matches the actual DATABASE_URL database exactly, so the PRIMARY
# "db != want" check (line 151-154) never fires; only the secondary
# "slot != prod && db == ipodhan" branch can catch this. Before this case
# existed, commenting out lines 155-158 left the whole suite green.
run_case_grep "slot staging DECLARES (and matches) PROD db ipodhan -> fail (T-287, secondary branch)" 1 \
  "targets the PRODUCTION database" \
  "$FIXTURES/slot/staging/web.env.local.declares-prod-db-on-staging" "$FIXTURES/slot/staging/scraper.env"

# #369: mutation-sweep survivor. The existing "points-at-prod" fixture above
# trips BOTH the primary "db != want" check AND the secondary "slot != prod
# && db == ipodhan" check on the same input (DATABASE_URL's db is literally
# "ipodhan"), so neutralising the PRIMARY check alone still leaves this
# suite green via the secondary branch — the primary guard has no test of
# its own (T-285 P3-1 class). This fixture targets a non-prod, non-"ipodhan"
# database name ("some_other_nonprod_db") that still mismatches
# DSN_ASSERT_DB=ipodhan_staging, so ONLY the primary "db != want" branch can
# catch it; the secondary branch's "db == ipodhan" test is false here.
run_case_grep "slot staging DSN mismatches a non-prod db (primary-only branch, #369)" 1 \
  "declares DSN_ASSERT_DB=ipodhan_staging but DATABASE_URL targets database 'some_other_nonprod_db'" \
  "$FIXTURES/slot/staging/web.env.local.points-at-wrong-nonprod-db" "$FIXTURES/slot/staging/scraper.env"

run_case "slot prod + prod DSN -> pass" 0 \
  "$FIXTURES/slot/prod/web.env.local" "$FIXTURES/slot/prod/scraper.env"

run_case "no DSN_ASSERT_DB -> assert is advisory, still passes" 0 \
  "$FIXTURES/web.env.local.good" "$FIXTURES/scraper.env.good"

# --- T-264 F2 / T-268: slot Redis-db assert (staging must never share prod's
# Redis db0 — the exact accident that let a staging page view overwrite the
# key prod served) ---
run_case "slot staging Redis db1 -> pass" 0 \
  "$FIXTURES/slot/staging/web.env.local" "$FIXTURES/slot/staging/scraper.env"

run_case "slot staging pointed at Redis db0 -> fail (T-264 F2)" 1 \
  "$FIXTURES/slot/staging/web.env.local.points-at-prod-redis" "$FIXTURES/slot/staging/scraper.env"

# T-287 P3-1: mutation-proof for the SECONDARY branch of assert_slot_redis_db
# (assert-env-keys.sh:205-208) — DSN_ASSERT_REDIS_DB=0 matches the actual
# resolved Redis db exactly, so the PRIMARY "effective != want" check
# (line 201-204) never fires; only the secondary "slot != prod && effective
# == 0" branch catches this. Before this case existed, commenting out lines
# 205-208 left the whole suite green.
run_case_grep "slot staging DECLARES (and matches) Redis db0 -> fail (T-287, secondary branch)" 1 \
  "the PRODUCTION cache db" \
  "$FIXTURES/slot/staging/web.env.local.declares-prod-redis-on-staging" "$FIXTURES/slot/staging/scraper.env"

# Round 2 (#1137): the effective Redis db follows ioredis -- the URL's /N wins,
# REDIS_DB only fills in when the URL has no db. The guard used to let REDIS_DB
# win, so a staging file with URL /0 + REDIS_DB=1 read as db 1 and passed while
# the app wrote prod's db 0.
run_case_grep "slot staging URL /0 + REDIS_DB=1 declaring 1 -> fail (URL wins, app writes db 0)" 1 \
  "resolves to Redis db '0'" \
  "$FIXTURES/slot/staging/web.env.local.url-db0-env-db1-declares-1" "$FIXTURES/slot/staging/scraper.env"

run_case_grep "slot staging URL /0 + REDIS_DB=1 declaring 0 -> fail (staging on prod's db)" 1 \
  "the PRODUCTION cache db" \
  "$FIXTURES/slot/staging/web.env.local.url-db0-env-db1-declares-0" "$FIXTURES/slot/staging/scraper.env"

run_case "slot staging URL /1 + REDIS_DB=0 declaring 1 -> pass (URL wins, db 1)" 0 \
  "$FIXTURES/slot/staging/web.env.local.url-db1-env-db0-declares-1" "$FIXTURES/slot/staging/scraper.env"

run_case "slot staging URL without db + REDIS_DB=1 declaring 1 -> pass (REDIS_DB fills in)" 0 \
  "$FIXTURES/slot/staging/web.env.local.url-nodb-env-db1-declares-1" "$FIXTURES/slot/staging/scraper.env"

run_case "slot prod + Redis db0 -> pass" 0 \
  "$FIXTURES/slot/prod/web.env.local" "$FIXTURES/slot/prod/scraper.env"

run_case "no DSN_ASSERT_REDIS_DB -> assert is advisory, still passes" 0 \
  "$FIXTURES/web.env.local.good" "$FIXTURES/scraper.env.good"

run_case "wrong arg count -> usage error" 2 \
  "$FIXTURES/web.env.local.good"

# --- T-306 (T-297 D9 liveness class, issue #213): flag-liveness REPORT ---
# Fixture src tree: ENABLE_BSE_API has a real consumer outside scheduler/ +
# feature-flags.ts (index.ts); ENABLE_PRIMARY_SOURCE_DISCOVERY is mentioned
# ONLY inside scheduler/ (the retired SchedulerService path) -- the exact
# shape of the real #213 regression.
run_case "flag-liveness report is advisory-if-omitted (2-arg call unaffected)" 0 \
  "$FIXTURES/web.env.local.good" "$FIXTURES/scraper.env.good"

run_case "flag-liveness report never fails the deploy, even with dead flags present" 0 \
  "$FIXTURES/web.env.local.good" "$FIXTURES/scraper.env.good" "$FIXTURES/scraper-src-fake"

run_case_grep "flag-liveness report catches a scheduler/-only flag (the real #213 shape)" 0 \
  "ENABLE_PRIMARY_SOURCE_DISCOVERY" \
  "$FIXTURES/web.env.local.good" "$FIXTURES/scraper.env.good" "$FIXTURES/scraper-src-fake"

# Mutation-proof: a flag WITH a real consumer outside scheduler/ must NOT be
# reported. Grep the actual stdout+stderr for a false positive on ENABLE_BSE_API.
actual_bse_hit=0
bash "$ASSERT_SCRIPT" "$FIXTURES/web.env.local.good" "$FIXTURES/scraper.env.good" "$FIXTURES/scraper-src-fake" 2>&1 \
  | grep -q '\- ENABLE_BSE_API$' && actual_bse_hit=1
if [ "$actual_bse_hit" -eq 0 ]; then
  echo "PASS: flag-liveness report does NOT flag ENABLE_BSE_API (has a real consumer in the fixture)"
else
  echo "FAIL: flag-liveness report false-positived on ENABLE_BSE_API (has a real consumer in the fixture)"
  FAILED=1
fi

# --- T-297 D9 / #193: rollout-flag LIVENESS gate (prod slot only). T-282
# root cause: CONSOLIDATION_PERCENTAGE=0 in prod silently voided the whole
# consolidation pipeline while assert-env-keys.sh only checked the key was
# PRESENT. These cases prove the mechanism reads the LIVE-GATE /
# PROD-REQUIRED-TRUE markers straight off the real
# scraper/src/config/feature-flags.ts and fails the deploy on a zeroed or
# disabled live-gating flag -- and that reverting the guard (T-285 P3-1
# mutation lesson) would flip these back to green. ---
run_case_grep "prod slot, CONSOLIDATION_PERCENTAGE=0 -> fail naming the flag (T-282 class, #193)" 1 \
  "CONSOLIDATION_PERCENTAGE=0" \
  "$FIXTURES/slot/prod/web.env.local" "$FIXTURES/slot/prod/scraper.env.rollout-zero" "$REAL_SCRAPER_SRC"

run_case "prod slot, CONSOLIDATION_PERCENTAGE missing entirely -> fail (implicit 0, #193)" 1 \
  "$FIXTURES/slot/prod/web.env.local" "$FIXTURES/slot/prod/scraper.env.rollout-missing" "$REAL_SCRAPER_SRC"

run_case "prod slot, CONSOLIDATION_PERCENTAGE=25 (genuine staged rollout) -> pass (#193)" 0 \
  "$FIXTURES/slot/prod/web.env.local" "$FIXTURES/slot/prod/scraper.env.rollout-staged" "$REAL_SCRAPER_SRC"

run_case_grep "prod slot, ENABLE_DATA_CONSOLIDATION=false -> fail (PROD-REQUIRED-TRUE, #193)" 1 \
  "ENABLE_DATA_CONSOLIDATION=false" \
  "$FIXTURES/slot/prod/web.env.local" "$FIXTURES/slot/prod/scraper.env.rollout-disabled-flag" "$REAL_SCRAPER_SRC"

run_case "prod slot, CONSOLIDATION_PERCENTAGE=0 + ALLOW_ZERO_FLAGS=CONSOLIDATION_PERCENTAGE -> pass (deliberate ramp-down, #193)" 0 \
  "$FIXTURES/slot/prod/web.env.local" "$FIXTURES/slot/prod/scraper.env.rollout-allowed-zero" "$REAL_SCRAPER_SRC"

run_case "staging slot, CONSOLIDATION_PERCENTAGE=0 -> pass (rollout-liveness gate is prod-slot-only, #193)" 0 \
  "$FIXTURES/slot/staging/web.env.local" "$FIXTURES/slot/staging/scraper.env" "$REAL_SCRAPER_SRC"

# --- T-467 round 2 (Tier A findings) ---

# HIGH: a reworded/wrapped feature-flags.ts (key and marker no longer share
# a line) must FAIL LOUDLY naming "0 flags derived", never silently exit 0.
run_case_grep "prod slot, marker grep derives 0 flags (reworded/wrapped feature-flags.ts) -> fail naming it (T-467 round 2 HIGH)" 1 \
  "derived 0 flags" \
  "$FIXTURES/slot/prod/web.env.local" "$FIXTURES/slot/prod/scraper.env" "$FIXTURES/scraper-src-reworded"

# MEDIUM: a trailing-space value (which the app's own parseInt() accepts)
# must still pass -- the assert must trim before validating.
run_case "prod slot, CONSOLIDATION_PERCENTAGE=100 with trailing space -> pass (T-467 round 2 MEDIUM, trim)" 0 \
  "$FIXTURES/slot/prod/web.env.local" "$FIXTURES/slot/prod/scraper.env.rollout-trim" "$REAL_SCRAPER_SRC"

# MEDIUM (T-467 round 4): quoted value + trailing space -- trim must run
# BEFORE and AFTER quote-stripping, or the closing quote (sitting right
# before the trailing space) is left glued to the value.
run_case "prod slot, CONSOLIDATION_PERCENTAGE=\"100\" quoted with trailing space -> pass (T-467 round 4 MEDIUM, trim/quote order)" 0 \
  "$FIXTURES/slot/prod/web.env.local" "$FIXTURES/slot/prod/scraper.env.rollout-quoted-trim" "$REAL_SCRAPER_SRC"

# LOW: a live-gate flag at 0 on staging is not a failure, but must print one
# INFO line naming it (visibility, not enforcement).
run_case_grep "staging slot, CONSOLIDATION_PERCENTAGE=0 -> pass with an INFO line naming it (T-467 round 2 LOW)" 0 \
  "INFO: rollout flag CONSOLIDATION_PERCENTAGE=0 on slot 'staging'" \
  "$FIXTURES/slot/staging/web.env.local" "$FIXTURES/slot/staging/scraper.env" "$REAL_SCRAPER_SRC"

if [ "$FAILED" -ne 0 ]; then
  echo "assert-env-keys.test.sh: FAILED"
  exit 1
fi

echo "assert-env-keys.test.sh: all cases passed"
