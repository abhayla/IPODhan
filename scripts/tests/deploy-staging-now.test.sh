#!/usr/bin/env bash
#
# Regression guard for scripts/ops/deploy-staging-now.sh, the manual
# staging-deploy button. Covers: --reason is required, --dry-run never
# dispatches or records, there is no daily cap (D163), an open staging hold
# refuses unless --override, and the record is keyed on the IST day.
#
# Usage: bash scripts/tests/deploy-staging-now.test.sh

set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SCRIPT="$REPO_ROOT/scripts/ops/deploy-staging-now.sh"

if [ ! -f "$SCRIPT" ]; then
  echo "FAIL: script not found at $SCRIPT" >&2
  exit 1
fi

bash -n "$SCRIPT" || { echo "FAIL: $SCRIPT is not valid bash" >&2; exit 1; }

FAILED=0
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

mkdir -p "$TMP/bin"
cat > "$TMP/bin/gh" <<'STUB'
#!/usr/bin/env bash
if [ "$1" = "api" ]; then echo "${STUB_HOLDS:-[]}"; exit 0; fi
echo "STUB-GH: $*" >> "${STUB_GH_LOG:?}"
exit 0
STUB
chmod +x "$TMP/bin/gh"
STUB_LOG="$TMP/gh-calls.log"

# --- --reason is required ---
: > "$STUB_LOG"
if PATH="$TMP/bin:$PATH" STUB_GH_LOG="$STUB_LOG" STAGING_NOW_STATE_DIR="$TMP/state-noreason" bash "$SCRIPT" >/dev/null 2>&1; then
  echo "FAIL: dispatch without --reason should have been refused" >&2
  FAILED=1
else
  echo "PASS: dispatch without --reason exits non-zero"
fi
if [ -s "$STUB_LOG" ]; then
  echo "FAIL: gh was invoked despite the missing --reason" >&2
  FAILED=1
else
  echo "PASS: gh is never invoked when --reason is missing"
fi

# --- --dry-run: prints the gh command, never dispatches, never counts ---
: > "$STUB_LOG"
STATE_DIR="$TMP/state-dryrun"
OUT="$(PATH="$TMP/bin:$PATH" STUB_GH_LOG="$STUB_LOG" STAGING_NOW_STATE_DIR="$STATE_DIR" bash "$SCRIPT" --reason "checking" --dry-run)"
EXPECTED="gh workflow run deploy-linux.yml --repo abhayla/IPODhan --ref main -f slot=staging -f mode=manual"
if [ "$OUT" = "$EXPECTED" ]; then
  echo "PASS: --dry-run prints the exact gh command"
else
  echo "FAIL: --dry-run output mismatch: got '$OUT'" >&2
  FAILED=1
fi
if [ -s "$STUB_LOG" ]; then
  echo "FAIL: --dry-run invoked gh" >&2
  FAILED=1
else
  echo "PASS: --dry-run never invokes gh"
fi
if [ -d "$STATE_DIR" ] && [ -n "$(ls -A "$STATE_DIR" 2>/dev/null)" ]; then
  echo "FAIL: --dry-run wrote to the per-day record" >&2
  FAILED=1
else
  echo "PASS: --dry-run does not touch the per-day record"
fi

# --- no daily cap: a 3rd and 4th dispatch the same day go through ---
: > "$STUB_LOG"
STATE_DIR2="$TMP/state-cap"
run_button() {
  PATH="$TMP/bin:$PATH" STUB_GH_LOG="$STUB_LOG" STAGING_NOW_STATE_DIR="$STATE_DIR2" bash "$SCRIPT" "$@"
}
for n in first second third fourth; do
  run_button --reason "$n" >"$TMP/out-$n.log" 2>&1 || { echo "FAIL: dispatch '$n' was refused" >&2; cat "$TMP/out-$n.log" >&2; FAILED=1; }
done

# --- a staging hold refuses, --override goes through and says so ---
HELD='[{"number":7,"body":"C39 proof\nuntil: 2099-01-01T00:00:00+05:30"}]'
if STUB_HOLDS="$HELD" run_button --reason "held" >"$TMP/out-held.log" 2>&1; then
  echo "FAIL: a dispatch during a staging hold should have been refused" >&2
  FAILED=1
elif grep -qF "#7" "$TMP/out-held.log"; then
  echo "PASS: a staging hold refuses and names the issue"
else
  echo "FAIL: the refusal did not name the hold" >&2
  cat "$TMP/out-held.log" >&2
  FAILED=1
fi
if STUB_HOLDS="$HELD" run_button --reason "held-override" --override >"$TMP/out-ovr.log" 2>&1 && grep -qF "OVERRIDE" "$TMP/out-ovr.log"; then
  echo "PASS: --override dispatches through a hold and says so"
else
  echo "FAIL: --override during a hold" >&2
  cat "$TMP/out-ovr.log" >&2
  FAILED=1
fi

DISPATCH_COUNT="$(grep -c "STUB-GH: workflow run" "$STUB_LOG" || true)"
if [ "$DISPATCH_COUNT" -eq 5 ]; then
  echo "PASS: exactly 5 real gh dispatches happened (no cap; the held one refused)"
else
  echo "FAIL: expected 5 real gh dispatches, got $DISPATCH_COUNT" >&2
  FAILED=1
fi

# --- #1064: the per-day cap is keyed on the IST day, not the UTC day ---
# (.claude/rules/ist-timezone.md: every schedule/cadence is IST). Mirrors
# deploy-config.test.sh cases 17a/17b. STAGING_NOW_NOW (epoch seconds)
# injects the clock instead of reading the real one.
: > "$STUB_LOG"
STATE_DIR_IST_A="$TMP/state-ist-a"
NOW_2359_IST="$(date -u -d '2026-01-01T18:29:00Z' +%s)"   # 2026-01-01 23:59 IST
NOW_0001_IST="$(date -u -d '2026-01-01T18:31:00Z' +%s)"   # 2026-01-02 00:01 IST

PATH="$TMP/bin:$PATH" STUB_GH_LOG="$STUB_LOG" STAGING_NOW_STATE_DIR="$STATE_DIR_IST_A" \
  STAGING_NOW_NOW="$NOW_2359_IST" bash "$SCRIPT" --reason "case-ist-a 23:59 IST" >/dev/null 2>&1
PATH="$TMP/bin:$PATH" STUB_GH_LOG="$STUB_LOG" STAGING_NOW_STATE_DIR="$STATE_DIR_IST_A" \
  STAGING_NOW_NOW="$NOW_0001_IST" bash "$SCRIPT" --reason "case-ist-a 00:01 IST" >/dev/null 2>&1

IST_A_FILE_COUNT="$(ls -1 "$STATE_DIR_IST_A" 2>/dev/null | wc -l | tr -d ' ')"
if [ "$IST_A_FILE_COUNT" -eq 2 ]; then
  echo "PASS: case-ist-a: 23:59 IST and 00:01 IST (2 min apart, crossing IST midnight) land in different day-state files"
else
  echo "FAIL: case-ist-a expected 2 day-state files (IST midnight crossed), got $IST_A_FILE_COUNT" >&2
  ls -la "$STATE_DIR_IST_A" >&2 || true
  FAILED=1
fi

STATE_DIR_IST_B="$TMP/state-ist-b"
NOW_0529_IST="$(date -u -d '2026-01-01T23:59:00Z' +%s)"   # 2026-01-02 05:29 IST
NOW_0531_IST="$(date -u -d '2026-01-02T00:01:00Z' +%s)"   # 2026-01-02 05:31 IST

PATH="$TMP/bin:$PATH" STUB_GH_LOG="$STUB_LOG" STAGING_NOW_STATE_DIR="$STATE_DIR_IST_B" \
  STAGING_NOW_NOW="$NOW_0529_IST" bash "$SCRIPT" --reason "case-ist-b 05:29 IST" >/dev/null 2>&1
PATH="$TMP/bin:$PATH" STUB_GH_LOG="$STUB_LOG" STAGING_NOW_STATE_DIR="$STATE_DIR_IST_B" \
  STAGING_NOW_NOW="$NOW_0531_IST" bash "$SCRIPT" --reason "case-ist-b 05:31 IST" >/dev/null 2>&1

IST_B_FILE_COUNT="$(ls -1 "$STATE_DIR_IST_B" 2>/dev/null | wc -l | tr -d ' ')"
if [ "$IST_B_FILE_COUNT" -eq 1 ]; then
  DISPATCH_IN_FILE="$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).length)' "$STATE_DIR_IST_B"/*.json)"
  if [ "$DISPATCH_IN_FILE" -eq 2 ]; then
    echo "PASS: case-ist-b: 05:29 IST and 05:31 IST (crossing UTC midnight, same IST day) land in the same day-state file"
  else
    echo "FAIL: case-ist-b same file but expected 2 dispatches recorded, got $DISPATCH_IN_FILE" >&2
    FAILED=1
  fi
else
  echo "FAIL: case-ist-b expected 1 day-state file (same IST day), got $IST_B_FILE_COUNT" >&2
  ls -la "$STATE_DIR_IST_B" >&2 || true
  FAILED=1
fi

if [ "$FAILED" -eq 0 ]; then
  echo "deploy-staging-now.test.sh: PASSED"
else
  echo "deploy-staging-now.test.sh: FAILED"
fi
exit "$FAILED"
