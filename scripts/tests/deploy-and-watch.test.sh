#!/usr/bin/env bash
# T-501 — self-test for scripts/ops/deploy-and-watch.sh (signal-ownership.md
# R7: a windowed deploy is dispatched + watched by one command that does not
# depend on session idleness). Uses a fake `gh` shim on PATH so no real
# GitHub Actions run is touched. Run: bash scripts/tests/deploy-and-watch.test.sh
set -uo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib/hermetic-git.sh"
hermetic_git_env

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
DEPLOY_SCRIPT="$REPO_ROOT/scripts/ops/deploy-and-watch.sh"
FAILED=0

pass() { echo "PASS: $1"; }
fail() { echo "FAIL: $1"; FAILED=1; }

fresh_dir() { mktemp -d; }

# --- fake git repo with a release/prod-<date> branch at a known sha --------
GIT_REPO="$(fresh_dir)"
assert_hermetic_repo "$GIT_REPO"
git -C "$GIT_REPO" init -q -b main
assert_hermetic_repo "$GIT_REPO"
git -C "$GIT_REPO" config user.email test@example.com
git -C "$GIT_REPO" config user.name test
echo one > "$GIT_REPO/a.txt"
git -C "$GIT_REPO" add a.txt
git -C "$GIT_REPO" commit -qm "feat: seed"
GOOD_SHA="$(git -C "$GIT_REPO" rev-parse --short HEAD)"
git -C "$GIT_REPO" branch "release/prod-2026-09-08"
# a second commit that is NOT on the release branch, to test the mismatch case
echo two > "$GIT_REPO/b.txt"
git -C "$GIT_REPO" add b.txt
git -C "$GIT_REPO" commit -qm "feat: drift"
DRIFT_SHA="$(git -C "$GIT_REPO" rev-parse --short HEAD)"
git -C "$GIT_REPO" checkout -q "release/prod-2026-09-08"
# a fake "origin" remote pointing at itself (fetch of origin/<ref> must resolve)
git -C "$GIT_REPO" remote add origin "$GIT_REPO"
# also seed one prod-* tag on the release branch for the rollback-sha case
git -C "$GIT_REPO" tag -a "prod-2026-09-01" "$GOOD_SHA" -m "prior release"

run_deploy() {
  local outcome="$1"; shift
  local logfile="$1"; shift
  local bindir
  bindir="$(fresh_dir)"
  cat > "$bindir/gh" <<SHIM
#!/usr/bin/env bash
echo "\$@" >> "$GH_ARGV_LOG"
case "\$1" in
  workflow)
    # workflow run ...
    exit 0
    ;;
  run)
    case "\$2" in
      list)
        # Round 2: simulate a STAGING run (databaseId 111, createdAt BEFORE
        # dispatch) landing alongside the real PROD run (databaseId 999,
        # createdAt AFTER dispatch) on the same workflow. Apply the caller's
        # real --jq expression against this fixture with the real `jq`
        # binary, so the test proves the script's own filter (createdAt >=
        # dispatch time) picks 999, not the first-listed 111.
        JQ_EXPR=""
        prev=""
        for a in "\$@"; do
          if [ "\$prev" = "--jq" ]; then JQ_EXPR="\$a"; fi
          prev="\$a"
        done
        FIXTURE='[{"databaseId":111,"createdAt":"2020-01-01T00:00:00Z","headBranch":"release/prod-2026-09-08"},{"databaseId":999,"createdAt":"2099-01-01T00:00:00Z","headBranch":"release/prod-2026-09-08"}]'
        if [ -n "\$JQ_EXPR" ]; then
          echo "\$FIXTURE" | jq -r "\$JQ_EXPR"
        else
          echo '999'
        fi
        exit 0
        ;;
      watch)
        if [ "$outcome" = "success" ]; then exit 0; else exit 1; fi
        ;;
      view)
        cat <<'LOG'
probe port 3000 responded 200
release_scraper_cycle_locks acquired
Deploying release 20260908-abc1234
rollback plan: revert symlink
migrat: none pending
LOG
        exit 0
        ;;
    esac
    ;;
esac
exit 1
SHIM
  chmod +x "$bindir/gh"
  PATH="$bindir:$PATH" "$@" > "$logfile" 2>&1
  return $?
}

# Re-point deploy script's repo root resolution at our fake repo for every
# case. The script does `git -C "$REPO_ROOT" fetch origin "$REF"`; REPO_ROOT
# is derived from the script's own path (two dirs up), which is the real
# repo root — not our fake one. So we run a copy of the script with
# REPO_ROOT overridden via a tiny wrapper.
WRAPPED="$(fresh_dir)/deploy-and-watch.sh"
sed "s#^REPO_ROOT=.*#REPO_ROOT=\"$GIT_REPO\"#" "$DEPLOY_SCRIPT" > "$WRAPPED"
chmod +x "$WRAPPED"
# The dispatcher runs "$REPO_ROOT/scripts/deploy/final-review-gate.mjs": copy the REAL gate into the fake repo
# (no override flag, so the check really runs). It is not committed there; the script only reads the file.
mkdir -p "$GIT_REPO/scripts/deploy"
cp "$(dirname "$DEPLOY_SCRIPT")/../deploy/final-review-gate.mjs" "$GIT_REPO/scripts/deploy/final-review-gate.mjs"
GOOD_FULL="$(git -C "$GIT_REPO" rev-parse --verify -q "release/prod-2026-09-08^{commit}")"
GOOD_PTR="R6@${GOOD_FULL:0:12}"

# B24c: production's served sha is read from a file:// stand-in for /api/version (the default rollback target)
VERSION_FILE="$(mktemp)"
printf '{"success":true,"data":{"sha":"%s"}}' "$GOOD_SHA" > "$VERSION_FILE"
export DEPLOY_WATCH_VERSION_URL="file://$VERSION_FILE"

# --- Case 1: sha mismatch -> refuses, never dispatches ----------------------
GH_ARGV_LOG="$(mktemp)"
: > "$GH_ARGV_LOG"
LOG1="$(mktemp)"
run_deploy success "$LOG1" "$WRAPPED" 2026-09-08 "$DRIFT_SHA" --final-review "$GOOD_PTR" > /dev/null 2>&1
RC1=$?
if [ "$RC1" -ne 0 ] && grep -q "refusing" "$LOG1"; then
  pass "case 1: sha mismatch refuses (exit $RC1)"
else
  fail "case 1: expected non-zero exit + 'refusing' message, got rc=$RC1"; cat "$LOG1"
fi
if [ ! -s "$GH_ARGV_LOG" ]; then
  pass "case 1: gh never invoked on a sha mismatch"
else
  fail "case 1: gh was invoked despite sha mismatch"; cat "$GH_ARGV_LOG"
fi

# --- Case 2: sha match -> dispatches the exact gh workflow run command -----
GH_ARGV_LOG="$(mktemp)"
: > "$GH_ARGV_LOG"
LOG2="$(mktemp)"
run_deploy success "$LOG2" "$WRAPPED" 2026-09-08 "$GOOD_SHA" --final-review "$GOOD_PTR"
RC2=$?
if [ "$RC2" -eq 0 ]; then
  pass "case 2: matching sha deploy exits 0"
else
  fail "case 2: matching sha deploy exited $RC2"; cat "$LOG2"
fi
EXPECTED_DISPATCH="workflow run deploy-linux.yml --ref release/prod-2026-09-08 -f slot=prod -f ref=$GOOD_SHA -f final_review=$GOOD_PTR"
if grep -qF "$EXPECTED_DISPATCH" "$GH_ARGV_LOG"; then
  pass "case 2: dispatches exactly '$EXPECTED_DISPATCH'"
else
  fail "case 2: expected dispatch line not found"; cat "$GH_ARGV_LOG"
fi
if grep -qF "run watch 999 --exit-status" "$GH_ARGV_LOG"; then
  pass "case 2: watches with 'gh run watch <id> --exit-status'"
else
  fail "case 2: expected watch line not found"; cat "$GH_ARGV_LOG"
fi
if grep -qF -- "--branch release/prod-2026-09-08 --event workflow_dispatch" "$GH_ARGV_LOG"; then
  pass "case 2: run list scoped to the release branch + workflow_dispatch event"
else
  fail "case 2: run list not scoped as expected"; cat "$GH_ARGV_LOG"
fi
if grep -qF "run id: 999" "$LOG2" && ! grep -qF "run id: 111" "$LOG2"; then
  pass "case 2: picks the prod run (999) not the earlier-created staging run (111)"
else
  fail "case 2: did not pick the correct (dispatch-time-scoped) run id"; cat "$LOG2"
fi
if grep -q "probe port 3000 responded 200" "$LOG2" && grep -q "release_scraper_cycle_locks acquired" "$LOG2"; then
  pass "case 2: prints the grep of key proof log lines"
else
  fail "case 2: proof log lines missing from output"; cat "$LOG2"
fi
STATE_FILE="$(grep -oE 'wrote state file: .*' "$LOG2" | sed 's/wrote state file: //')"
if [ -n "$STATE_FILE" ] && [ -f "$STATE_FILE" ] && grep -q '"runId":"999"' "$STATE_FILE"; then
  pass "case 2: writes the run id to a state file"
else
  fail "case 2: state file missing or wrong run id"; cat "$STATE_FILE" 2>/dev/null
fi

# --- Case 3: watch fails -> non-zero exit + rollback command printed -------
GH_ARGV_LOG="$(mktemp)"
: > "$GH_ARGV_LOG"
LOG3="$(mktemp)"
run_deploy fail "$LOG3" "$WRAPPED" 2026-09-08 "$GOOD_SHA" --final-review "$GOOD_PTR"
RC3=$?
if [ "$RC3" -ne 0 ]; then
  pass "case 3: failed run watch exits non-zero (rc=$RC3)"
else
  fail "case 3: failed run watch exited 0"
fi
if grep -qF "rollback command: gh workflow run deploy-linux.yml --ref release/prod-2026-09-08 -f slot=prod -f ref=$GOOD_SHA" "$LOG3"; then
  pass "case 3: prints rollback command with the sha production served before the deploy ($GOOD_SHA)"
else
  fail "case 3: rollback command missing or wrong sha"; cat "$LOG3"
fi

# --- Case 4 (OD-200): missing / wrong / ROLLBACK pointer -> refuses before any gh call --------
for BAD in "" "R6@ffffffffffff" "ROLLBACK@${GOOD_FULL:0:12}"; do
  GH_ARGV_LOG="$(mktemp)"; : > "$GH_ARGV_LOG"; LOG4="$(mktemp)"
  if [ -n "$BAD" ]; then run_deploy success "$LOG4" "$WRAPPED" 2026-09-08 "$GOOD_SHA" --final-review "$BAD" > /dev/null 2>&1
  else run_deploy success "$LOG4" "$WRAPPED" 2026-09-08 "$GOOD_SHA" > /dev/null 2>&1; fi
  RC4=$?
  if [ "$RC4" -ne 0 ] && grep -q "refusing to dispatch: pass --final-review" "$LOG4" && [ ! -s "$GH_ARGV_LOG" ]; then
    pass "case 4: pointer '${BAD:-<none>}' refused before any gh call"
  else
    fail "case 4: pointer '${BAD:-<none>}' rc=$RC4 or gh was called"; cat "$LOG4"; cat "$GH_ARGV_LOG"
  fi
done

# --- Case 5 (OD-200): the printed rollback text carries the outage form with the real 12 hex ---
if grep -qF -- "-f final_review=ROLLBACK@${GOOD_FULL:0:12} -f preflight_waiver=" "$LOG3"; then
  pass "case 5: failed deploy prints the outage rollback form with the real 12 hex"
else
  fail "case 5: outage rollback form missing or wrong hex"; cat "$LOG3"
fi

# --- Case 6 (OD-200): --final-review as the last argument with no value exits, never loops ---
timeout 10 bash "$WRAPPED" 2026-09-08 "$GOOD_SHA" --final-review > /dev/null 2>&1 < /dev/null
RC6=$?
if [ "$RC6" -eq 2 ]; then pass "case 6: --final-review without a value exits 2"; else fail "case 6: rc=$RC6 (124 = hang)"; fi

# --- Case 5b (B24c, D-B24c-6): the printed waiver template is refused as printed; filled it passes for this sha only ---
GATE_JS="$REPO_ROOT/scripts/deploy/preflight-waiver-gate.mjs"
PRINTED="$(sed -n 's/.*-f preflight_waiver="\([^"]*\)".*/\1/p' "$LOG3" | head -1)"
if [ -n "$PRINTED" ] && ! WAIVER="$PRINTED" node "$GATE_JS" "$GOOD_FULL" > /dev/null 2>&1; then
  pass "case 5b: the unfilled template as printed is refused"
else
  fail "case 5b: printed template '$PRINTED' was accepted or not found"; cat "$LOG3"
fi
FILLED="${PRINTED/<tracker row id>/B24c}"
FILLED="${FILLED/<written reason, 20+ chars>/the production outage blocks the pre-flight read}"
if WAIVER="$FILLED" node "$GATE_JS" "$GOOD_FULL" > /dev/null 2>&1 && ! WAIVER="$FILLED" node "$GATE_JS" "$(printf 'c%.0s' $(seq 1 40))" > /dev/null 2>&1; then
  pass "case 5b: the filled template is accepted for this sha and refused for another"
else
  fail "case 5b: filled template '$FILLED' wrong"
fi

# --- Case 7 (B24c): production unreadable before the deploy -> no prod-* tag fallback, placeholder printed ---
GH_ARGV_LOG="$(mktemp)"; : > "$GH_ARGV_LOG"; LOG7="$(mktemp)"
DEPLOY_WATCH_VERSION_URL="file:///nonexistent-version-file" run_deploy fail "$LOG7" "$WRAPPED" 2026-09-08 "$GOOD_SHA" --final-review "$GOOD_PTR"
if grep -qF "ref=<previous served sha>" "$LOG7" && ! grep -F "rollback command:" "$LOG7" | grep -qF "ref=$GOOD_SHA" && ! grep -q "prod-2026-09-01" "$LOG7"; then
  pass "case 7: unreadable /api/version prints a placeholder, never a prod-* tag sha"
else
  fail "case 7: tag fallback still present or placeholder missing"; cat "$LOG7"
fi

# --- Case 8 (B24c): --rollback-to wins over the served sha ---
LOG8="$(mktemp)"; : > "$GH_ARGV_LOG"
run_deploy fail "$LOG8" "$WRAPPED" 2026-09-08 "$GOOD_SHA" --final-review "$GOOD_PTR" --rollback-to "$DRIFT_SHA"
if grep -qF "rollback command: gh workflow run deploy-linux.yml --ref release/prod-2026-09-08 -f slot=prod -f ref=$DRIFT_SHA" "$LOG8"; then
  pass "case 8: --rollback-to overrides the served sha"
else
  fail "case 8: --rollback-to ignored"; cat "$LOG8"
fi


echo
if [ "$FAILED" -eq 0 ]; then
  echo "ALL PASS"
  exit 0
else
  echo "SOME TESTS FAILED"
  exit 1
fi
