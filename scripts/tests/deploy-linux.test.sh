#!/usr/bin/env bash
# T-242 M3 — self-test for scripts/deploy-linux.sh in --dry-run mode.
# Exercises the release-dir/atomic-flip/prune/mutex bookkeeping against a
# temp dir with fake build/pm2/probe steps (no real npm/next/pm2/box
# needed — mirrors gorefer's deploy.sh --dry-run precedent). Proves the
# migration plan's M3 gate shape: "two [green] deploys ... + one
# deliberately-broken build aborts with [current] untouched."
#
# Run: bash scripts/tests/deploy-linux.test.sh

set -uo pipefail
# A pre-push hook exports GIT_DIR; drop it so fixture git never hits the real repo (#1037).
. "$(dirname "${BASH_SOURCE[0]}")/lib/hermetic-git.sh"
hermetic_git_env

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEPLOY_SCRIPT="$SCRIPT_DIR/../deploy-linux.sh"
FAILED=0

# W-169b: EPIPE from an early-exiting grep/head must not fail the pipeline
# under `set -o pipefail` — on Linux, printf writing a large string into a
# pipe that its reader (grep -q/head) closes early gets SIGPIPE and a
# non-zero exit, which pipefail then propagates as a false assertion.
# `|| true` alone cannot catch it: SIGPIPE KILLS the writing subshell before
# `|| true` runs. Ignoring PIPE in that subshell turns the signal into an
# EPIPE write error that `|| true` absorbs (2026-09-30: cases 17-24 went red
# on a 79 KB script string under Git Bash without it).
emit() { ( trap '' PIPE; printf '%s' "$1" ) 2>/dev/null || true; }
emitn() { ( trap '' PIPE; printf '%s\n' "$1" ) 2>/dev/null || true; }

pass() { echo "PASS: $1"; }
fail() { echo "FAIL: $1"; FAILED=1; }
skip() { echo "SKIP: $1"; }

fresh_root() {
  local d
  d="$(mktemp -d)"
  printf '%s' "$d"
}

# Reads a `current`-style pointer whether it is a REAL symlink or the
# emulated marker file deploy-linux.sh's atomic_flip_current() falls back
# to on a filesystem without native symlink support (this repo's Windows
# dev box under MSYS bash — the real Linux target always has real
# symlinks; both shapes carry the same meaning).
current_target() {
  local link="$1"
  if [ -L "$link" ]; then
    readlink "$link"
  elif [ -f "$link" ]; then
    cat "$link"
  fi
}

# --- Case 1: a clean deploy creates a release dir + flips current -----------
ROOT1="$(fresh_root)"
export DEPLOY_ROOT="$ROOT1"
export DEPLOY_MUTEX_MAX_WAIT_SECONDS=2
export DEPLOY_MUTEX_POLL_SECONDS=1
unset DEPLOY_FAIL_BUILD DEPLOY_DRYRUN_SCRAPER_STATUS 2>/dev/null || true

if bash "$DEPLOY_SCRIPT" prod --dry-run --force >/tmp/deploy-test-1.log 2>&1; then
  TARGET1="$(current_target "$ROOT1/current")"
  if [ -n "$TARGET1" ] && [ -d "$TARGET1" ]; then
    pass "case 1: clean deploy points 'current' at a real release dir"
  else
    fail "case 1: 'current' does not resolve to a release dir (target='$TARGET1')"
  fi
  if [ -f "$ROOT1/DEPLOYED_SHA-prod" ]; then
    pass "case 1: DEPLOYED_SHA-prod written"
  else
    fail "case 1: DEPLOYED_SHA-prod missing"
  fi
else
  fail "case 1: clean --dry-run deploy exited non-zero"
  cat /tmp/deploy-test-1.log
fi

# --- Case 1.5: T-406 F1/F5 — preflight runs BEFORE pm2 stop / the flip ------
# Ordering, not just presence: the runtime preflight (T-406) must be gated
# ahead of `pm2 stop`/the atomic flip (round-2 F1 fix moved it out of the
# post-flip position where a FAIL used to start the scraper on the release
# it had just condemned). A future regression that moves the call back down
# would still print the same line — only its POSITION relative to the
# stop/flip lines proves the placement is correct.
PREFLIGHT_LINE="$(grep -n '^==> \[dry-run\] skipping runtime preflight' /tmp/deploy-test-1.log | head -1 | cut -d: -f1)"
STOP_LINE="$(grep -n "^==> \[dry-run\] skipping real 'pm2 stop" /tmp/deploy-test-1.log | head -1 | cut -d: -f1)"
FLIP_LINE="$(grep -n '^==> Flipping .* -> .* (atomic)$' /tmp/deploy-test-1.log | head -1 | cut -d: -f1)"
if [ -n "$PREFLIGHT_LINE" ] && [ -n "$STOP_LINE" ] && [ -n "$FLIP_LINE" ] \
  && [ "$PREFLIGHT_LINE" -lt "$STOP_LINE" ] && [ "$STOP_LINE" -lt "$FLIP_LINE" ]; then
  pass "case 1.5: runtime preflight line ($PREFLIGHT_LINE) precedes pm2 stop ($STOP_LINE) and the atomic flip ($FLIP_LINE)"
else
  fail "case 1.5: expected preflight < pm2-stop < flip ordering (preflight=$PREFLIGHT_LINE stop=$STOP_LINE flip=$FLIP_LINE)"
fi

# --- Case 2: a deliberately-broken build aborts, current untouched ----------
BEFORE_TARGET="$(current_target "$ROOT1/current")"

DEPLOY_FAIL_BUILD=1 bash "$DEPLOY_SCRIPT" prod --dry-run --force >/tmp/deploy-test-2.log 2>&1
RC=$?
if [ "$RC" -ne 0 ]; then
  pass "case 2: broken build exits non-zero"
else
  fail "case 2: broken build exited 0 (expected failure)"
fi

AFTER_TARGET="$(current_target "$ROOT1/current")"
if [ "$BEFORE_TARGET" = "$AFTER_TARGET" ] && [ -n "$AFTER_TARGET" ]; then
  pass "case 2: 'current' untouched by the broken build ($AFTER_TARGET)"
else
  fail "case 2: 'current' CHANGED after a broken build (before=$BEFORE_TARGET after=$AFTER_TARGET)"
fi

if grep -q "was NOT touched" /tmp/deploy-test-2.log; then
  pass "case 2: script logged that 'current' was not touched"
else
  fail "case 2: expected 'was NOT touched' message not found in output"
fi

# --- Case 2.5: T-406 round-3 — a failed runtime preflight aborts BEFORE ----
# pm2 stop / the flip, same as case 2's broken build. This is the dry-run
# self-test for run_runtime_preflight()'s FAIL path (deploy-linux.sh) —
# without DEPLOY_FAIL_PREFLIGHT, --dry-run always skips the real preflight
# and returns 0, so this path was previously UNEXERCISED by this suite.
BEFORE_TARGET_25="$(current_target "$ROOT1/current")"

DEPLOY_FAIL_PREFLIGHT=1 bash "$DEPLOY_SCRIPT" prod --dry-run --force >/tmp/deploy-test-2.5.log 2>&1
RC25=$?
if [ "$RC25" -ne 0 ]; then
  pass "case 2.5: failed runtime preflight exits non-zero"
else
  fail "case 2.5: failed runtime preflight exited 0 (expected failure)"
fi

AFTER_TARGET_25="$(current_target "$ROOT1/current")"
if [ "$BEFORE_TARGET_25" = "$AFTER_TARGET_25" ] && [ -n "$AFTER_TARGET_25" ]; then
  pass "case 2.5: 'current' untouched by the failed preflight ($AFTER_TARGET_25)"
else
  fail "case 2.5: 'current' CHANGED after a failed preflight (before=$BEFORE_TARGET_25 after=$AFTER_TARGET_25)"
fi

if grep -q "^==> \[dry-run\] skipping real 'pm2 stop" /tmp/deploy-test-2.5.log; then
  fail "case 2.5: found a 'pm2 stop' line even though the preflight failed — preflight gate did not block it"
else
  pass "case 2.5: no 'pm2 stop' line logged after the failed preflight"
fi

if grep -q '^==> Flipping .* -> .* (atomic)$' /tmp/deploy-test-2.5.log; then
  fail "case 2.5: found the atomic flip line even though the preflight failed — flip was not gated"
else
  pass "case 2.5: no atomic flip line logged after the failed preflight"
fi

if grep -q "current' was NOT touched" /tmp/deploy-test-2.5.log; then
  pass "case 2.5: script logged that 'current' was NOT touched"
else
  fail "case 2.5: expected \"current' was NOT touched\" message not found in output"
fi

# --- Case 2.6: item 1 (s16) — web/.next/cache lives in ONE per-slot dir ----
# --- under $ROOT/shared, not inside the release. 1.5 GB of a 3.1 GB       --
# --- release was a build cache never read at runtime; twelve failed       --
# --- deploys at 3.1 GB apiece filled the VPS root filesystem 2026-09-10.  --
#
# Placed here (early) deliberately: this suite dies partway through case 30
# onward on the Windows dev box (a pre-existing `grep -P` locale problem),
# so a case appended at the end would never run locally.
#
# `ln -s` on the Windows dev box under MSYS silently COPIES instead of
# linking, so every assertion below is written to be meaningful either way:
# the subject is always the SHARED TARGET, which lives outside the release
# tree in both shapes. Where a real symlink exists, the stronger claim (rm
# unlinks the symlink and does not descend into it) is asserted too.
SYMLINKS_OK=0
SLPROBE="$(mktemp -d)"
mkdir -p "$SLPROBE/t"
if ln -sfn "$SLPROBE/t" "$SLPROBE/l" 2>/dev/null && [ -L "$SLPROBE/l" ]; then
  SYMLINKS_OK=1
fi
rm -rf "$SLPROBE"
echo "note: native symlink support in this environment: SYMLINKS_OK=$SYMLINKS_OK"

# --- Case 2.6a: the cache target is created before the build, outside the --
# --- release, and the release's web/.next/cache points at it. -------------
ROOT26="$(fresh_root)"
CACHE26="$ROOT26/shared/next-cache/staging"
if [ -e "$CACHE26" ]; then
  fail "case 2.6a: precondition — $CACHE26 already exists in a fresh root"
fi
DEPLOY_ROOT="$ROOT26" bash "$DEPLOY_SCRIPT" staging --dry-run --force >/tmp/deploy-test-26a.log 2>&1
RC26A=$?
if [ "$RC26A" -ne 0 ]; then
  fail "case 2.6a: staging dry-run deploy exited $RC26A"
  cat /tmp/deploy-test-26a.log
fi
if [ -d "$CACHE26" ]; then
  pass "case 2.6a: per-slot cache target created when absent ($CACHE26)"
else
  fail "case 2.6a: cache target $CACHE26 was not created"
fi
# Read the target the SCRIPT actually chose out of its own log rather than
# re-asserting the constant above — a change that moved the cache back
# inside the release tree would otherwise pass this case untouched.
LOGGED26="$(grep -o "$ROOT26[^ ]*" /tmp/deploy-test-26a.log | grep 'next-cache' | head -1)"
if [ -z "$LOGGED26" ]; then
  fail "case 2.6a: the deploy log names no cache target under $ROOT26"
else
  case "$LOGGED26" in
    "$ROOT26"/releases*) fail "case 2.6a: the chosen cache target sits under the releases tree ($LOGGED26)" ;;
    "$ROOT26"/shared/*) pass "case 2.6a: the chosen cache target ($LOGGED26) is under shared/, outside every releases directory" ;;
    *) fail "case 2.6a: the chosen cache target is neither under shared/ nor recognisable ($LOGGED26)" ;;
  esac
fi

# Ordering: the cache must be wired BEFORE the build, or the build creates
# its own cache inside the release and the whole point is lost.
CACHE_LINE26="$(grep -n '^==> .*Next build cache' /tmp/deploy-test-26a.log | head -1 | cut -d: -f1)"
BUILD_LINE26="$(grep -n '^==> Building release' /tmp/deploy-test-26a.log | head -1 | cut -d: -f1)"
if [ -n "$CACHE_LINE26" ] && [ -n "$BUILD_LINE26" ] && [ "$CACHE_LINE26" -lt "$BUILD_LINE26" ]; then
  pass "case 2.6a: cache wired at line $CACHE_LINE26, before the build at line $BUILD_LINE26"
else
  fail "case 2.6a: expected the cache line before the build line (cache=$CACHE_LINE26 build=$BUILD_LINE26)"
fi

REL26="$(current_target "$ROOT26/current-staging")"
if [ "$SYMLINKS_OK" -eq 1 ]; then
  if [ -L "$REL26/web/.next/cache" ] && [ "$(readlink "$REL26/web/.next/cache")" = "$CACHE26" ]; then
    pass "case 2.6a: release web/.next/cache is a symlink to $CACHE26"
  else
    fail "case 2.6a: release web/.next/cache is not a symlink to the shared target"
  fi
else
  if grep -q 'emulated. Next build cache NOT linked' /tmp/deploy-test-26a.log; then
    pass "case 2.6a: no native symlinks here — the script declined to link rather than COPY the shared cache in"
  else
    fail "case 2.6a: expected the emulated-no-symlink line on a filesystem without native symlinks"
  fi
fi

# --- Case 2.6b: a second deploy REUSES the existing target, never --------
# --- clobbers what is already cached in it. -------------------------------
printf 'warm\n' > "$CACHE26/sentinel-2.6b"
sleep 1.1
DEPLOY_ROOT="$ROOT26" bash "$DEPLOY_SCRIPT" staging --dry-run --force >/tmp/deploy-test-26b.log 2>&1
if [ -f "$CACHE26/sentinel-2.6b" ]; then
  pass "case 2.6b: an existing cache directory is reused, its contents intact"
else
  fail "case 2.6b: the second deploy destroyed the existing cache contents"
fi

# --- Case 2.6c: retention pruning does NOT reach the shared target -------
# --- (the whole-deploy proof: KEEP=1 across three deploys). ---------------
ROOT26C="$(fresh_root)"
CACHE26C="$ROOT26C/shared/next-cache/prod"
for i in 1 2 3; do
  DEPLOY_ROOT="$ROOT26C" DEPLOY_KEEP_RELEASES=1 bash "$DEPLOY_SCRIPT" prod --dry-run --force \
    >/tmp/deploy-test-26c-$i.log 2>&1 || fail "case 2.6c: deploy #$i failed"
  printf 'warm\n' > "$CACHE26C/sentinel-2.6c"
  sleep 1.1
done
# shellcheck disable=SC2012  # release dir names are timestamp_sha, plain alphanumeric
COUNT26C="$(ls -1 "$ROOT26C/releases" 2>/dev/null | wc -l | tr -d ' ')"
if [ "$COUNT26C" -le 1 ]; then
  pass "case 2.6c: prune ran (kept $COUNT26C release)"
else
  fail "case 2.6c: prune did not run as expected (kept $COUNT26C releases) — the rest of this case proves nothing"
fi
if [ -f "$CACHE26C/sentinel-2.6c" ] && [ -d "$CACHE26C" ]; then
  pass "case 2.6c: the shared cache target survived the release prune"
else
  fail "case 2.6c: the release prune destroyed the shared cache target"
fi

# --- Case 2.6d: the rm form itself — `rm -rf dir` AND `rm -rf dir/` on a --
# --- release containing the cache link must leave the target intact. ------
# The trailing-slash form is the one where the answer could differ, so it is
# asserted separately rather than assumed to behave like the bare form.
for FORM in "bare" "trailing-slash"; do
  RMROOT="$(fresh_root)"
  RMTGT="$RMROOT/shared/next-cache/prod"
  RMREL="$RMROOT/releases/20260910-120000-abcdef1"
  mkdir -p "$RMTGT" "$RMREL/web/.next"
  printf 'warm\n' > "$RMTGT/sentinel"
  LINKED=0
  if ln -sfn "$RMTGT" "$RMREL/web/.next/cache" 2>/dev/null && [ -L "$RMREL/web/.next/cache" ]; then
    LINKED=1
  fi
  if [ "$FORM" = "bare" ]; then
    rm -rf "${RMREL:?}"
  else
    rm -rf "${RMREL:?}/"
  fi
  if [ -d "$RMREL" ]; then
    fail "case 2.6d ($FORM): the release directory was not removed"
  fi
  if [ -f "$RMTGT/sentinel" ]; then
    if [ "$LINKED" -eq 1 ]; then
      pass "case 2.6d ($FORM): rm -rf on the release unlinked the symlink and did NOT descend into the shared target"
    else
      pass "case 2.6d ($FORM): shared target intact after rm -rf on the release (no native symlink here — proves the target is out of the release tree, not the non-descent property)"
    fi
  else
    fail "case 2.6d ($FORM): rm -rf on the release DESTROYED the shared cache target — retention pruning follows the link"
  fi
  rm -rf "$RMROOT"
done

# --- Case 2.6e: prod and staging never share a cache. A shared one would --
# --- bake one slot's NEXT_PUBLIC_* values into the other slot's build. ----
ROOT26E="$(fresh_root)"
DEPLOY_ROOT="$ROOT26E" bash "$DEPLOY_SCRIPT" prod --dry-run --force >/tmp/deploy-test-26e-prod.log 2>&1
sleep 1.1
DEPLOY_ROOT="$ROOT26E" bash "$DEPLOY_SCRIPT" staging --dry-run --force >/tmp/deploy-test-26e-stg.log 2>&1
PTGT="$(grep -o '[^ ]*shared/next-cache/prod' /tmp/deploy-test-26e-prod.log | head -1)"
STGT="$(grep -o '[^ ]*shared/next-cache/staging' /tmp/deploy-test-26e-stg.log | head -1)"
if [ -n "$PTGT" ] && [ -n "$STGT" ] && [ "$PTGT" != "$STGT" ] \
   && [ -d "$ROOT26E/shared/next-cache/prod" ] && [ -d "$ROOT26E/shared/next-cache/staging" ]; then
  pass "case 2.6e: prod and staging resolve to different cache targets ($PTGT vs $STGT)"
else
  fail "case 2.6e: prod and staging did not resolve to distinct per-slot cache targets (prod='$PTGT' staging='$STGT')"
fi

# --- Case 2.6f: the target-path guard refuses anything outside the -------
# --- deploy root, and refuses BEFORE creating it or touching 'current'. ---
ROOT26F="$(fresh_root)"
OUTSIDE26F="$(fresh_root)/not-the-deploy-root/next-cache"
DEPLOY_ROOT="$ROOT26F" DEPLOY_TEST_NEXT_CACHE_DIR="$OUTSIDE26F" \
  bash "$DEPLOY_SCRIPT" prod --dry-run --force >/tmp/deploy-test-26f.log 2>&1
RC26F=$?
if [ "$RC26F" -ne 0 ]; then
  pass "case 2.6f: an out-of-root cache target aborts the deploy (exit $RC26F)"
else
  fail "case 2.6f: an out-of-root cache target was ACCEPTED (exit 0)"
fi
if grep -q 'not under .*shared/next-cache/' /tmp/deploy-test-26f.log; then
  pass "case 2.6f: the refusal names the path and why"
else
  fail "case 2.6f: expected a 'not under .../shared/next-cache/' refusal in the log"
fi
if [ -e "$OUTSIDE26F" ]; then
  fail "case 2.6f: the out-of-root target was CREATED before the guard refused it"
else
  pass "case 2.6f: the out-of-root target was never created"
fi
if [ -e "$ROOT26F/current" ]; then
  fail "case 2.6f: 'current' was flipped despite the refused cache target"
else
  pass "case 2.6f: 'current' untouched by the refused cache target"
fi

# --- Case 2.6g: a '..' traversal in the target is refused even when the ---
# --- prefix matches (the same hole safe_rm_venv_dir closed in W-111 r3). --
ROOT26G="$(fresh_root)"
DEPLOY_ROOT="$ROOT26G" DEPLOY_TEST_NEXT_CACHE_DIR="$ROOT26G/shared/next-cache/../../../escaped" \
  bash "$DEPLOY_SCRIPT" prod --dry-run --force >/tmp/deploy-test-26g.log 2>&1
RC26G=$?
if [ "$RC26G" -ne 0 ] && grep -q "contains " /tmp/deploy-test-26g.log; then
  pass "case 2.6g: a '..' traversal in the cache target is refused"
else
  fail "case 2.6g: expected a '..' refusal (exit $RC26G)"
fi

# --- Case 2.6h: SOURCE-level — vps-disk-hygiene.sh's prune_slot() can -----
# --- only consider entries under $releases_dir whose basename matches -----
# --- RELEASE_NAME_RE, so shared/next-cache/<slot> is structurally out of --
# --- its reach. A future change widening that glob would silently put the -
# --- shared cache back in range, and only a source assertion catches it. --
HYGIENE26="$SCRIPT_DIR/../vps-disk-hygiene.sh"
if [ ! -f "$HYGIENE26" ]; then
  fail "case 2.6h: $HYGIENE26 not found — has the hygiene script moved?"
else
  PRUNE_BODY26="$(awk '/^prune_slot\(\) \{/,/^\}/' "$HYGIENE26")"
  if emitn "$PRUNE_BODY26" | grep -q 'for d in "\$releases_dir"/\*' \
     && emitn "$PRUNE_BODY26" | grep -q 'RELEASE_NAME_RE' \
     && ! emitn "$PRUNE_BODY26" | grep -q 'shared'; then
    pass "case 2.6h: prune_slot() only walks \$releases_dir/* filtered by RELEASE_NAME_RE — never \$ROOT/shared"
  else
    fail "case 2.6h: prune_slot() no longer looks the way this change relies on — re-check that the shared cache is out of its reach"
  fi
fi

# --- Case 3: a second clean deploy succeeds after the broken one ------------
if bash "$DEPLOY_SCRIPT" prod --dry-run --force >/tmp/deploy-test-3.log 2>&1; then
  pass "case 3: second clean deploy after a broken build succeeds"
else
  fail "case 3: second clean deploy failed"
  cat /tmp/deploy-test-3.log
fi

# --- Case 4: staging slot uses its own releases dir / current-staging link --
ROOT4="$(fresh_root)"
DEPLOY_ROOT="$ROOT4" bash "$DEPLOY_SCRIPT" staging --dry-run --force >/tmp/deploy-test-4.log 2>&1
TARGET4="$(current_target "$ROOT4/current-staging")"
if [ -n "$TARGET4" ] && [ -d "$ROOT4/releases-staging" ] && [ ! -e "$ROOT4/current" ]; then
  pass "case 4: staging slot uses current-staging / releases-staging, not the prod paths"
else
  fail "case 4: staging slot did not use the expected slot-scoped paths"
  ls -la "$ROOT4"
fi

# --- Case 5: prune keeps only the newest N releases --------------------------
ROOT5="$(fresh_root)"
export DEPLOY_ROOT="$ROOT5"
export DEPLOY_KEEP_RELEASES=3
for i in 1 2 3 4 5; do
  # Distinct commits so each dry-run deploy gets a distinct release dir name.
  bash "$DEPLOY_SCRIPT" prod --dry-run --force >/tmp/deploy-test-5-$i.log 2>&1 || {
    fail "case 5: deploy #$i failed"
    cat /tmp/deploy-test-5-$i.log
  }
  sleep 1.1 # release names are timestamp+sha; force a distinct second-resolution stamp
done
# shellcheck disable=SC2012  # release dir names are timestamp_sha, plain alphanumeric — ls is safe
COUNT="$(ls -1 "$ROOT5/releases" 2>/dev/null | wc -l | tr -d ' ')"
if [ "$COUNT" -le 3 ]; then
  pass "case 5: prune kept <= 3 releases after 5 deploys (kept $COUNT)"
else
  fail "case 5: prune kept $COUNT releases, expected <= 3"
fi
CUR_TARGET5="$(current_target "$ROOT5/current")"
if [ -n "$CUR_TARGET5" ] && [ -d "$CUR_TARGET5" ]; then
  pass "case 5: 'current' still points at a release that was not pruned"
else
  fail "case 5: 'current' points at a PRUNED (or missing) release ($CUR_TARGET5)"
fi

# --- Case 33: item 01 - a FAILED deploy must not leave its release dir -----
# --- behind. Twelve failed staging deploys on 2026-09-10 left 15 dirs ------
# --- totalling 47GB and filled the VPS root filesystem; the prune in -------
# --- step 12 only ever runs on the success path. ---------------------------
unset DEPLOY_ROOT DEPLOY_KEEP_RELEASES DEPLOY_FAIL_BUILD DEPLOY_FAIL_PREFLIGHT DEPLOY_DRYRUN_VERSION_MISMATCH 2>/dev/null || true

count_releases() {
  # shellcheck disable=SC2012  # release dir names are timestamp-sha, plain alphanumeric
  ls -1 "$1" 2>/dev/null | wc -l | tr -d ' '
}

ROOT33="$(fresh_root)"
export DEPLOY_ROOT="$ROOT33"
export DEPLOY_MUTEX_MAX_WAIT_SECONDS=2
export DEPLOY_MUTEX_POLL_SECONDS=1

if bash "$DEPLOY_SCRIPT" prod --dry-run --force >/tmp/deploy-test-33-seed.log 2>&1; then
  :
else
  fail "case 33: seed deploy failed"
  cat /tmp/deploy-test-33-seed.log
fi
CUR33="$(current_target "$ROOT33/current")"
BEFORE33="$(count_releases "$ROOT33/releases")"

# --- Case 33a: failure AFTER the release dir is created (the build gate) ---
sleep 1.1 # distinct second-resolution release stamp
DEPLOY_FAIL_BUILD=1 bash "$DEPLOY_SCRIPT" prod --dry-run --force >/tmp/deploy-test-33a.log 2>&1
RC33A=$?
AFTER33A="$(count_releases "$ROOT33/releases")"
if [ "$RC33A" -ne 0 ]; then
  pass "case 33a: a build failure after the release dir exists still exits non-zero (rc=$RC33A)"
else
  fail "case 33a: a build failure exited 0"
fi
if [ "$AFTER33A" = "$BEFORE33" ]; then
  pass "case 33a: the failed deploy left NO orphaned release dir (count still $AFTER33A)"
else
  fail "case 33a: release dir count grew after a failed deploy (before=$BEFORE33 after=$AFTER33A)"
  ls -1 "$ROOT33/releases"
fi
if grep -q "^==> cleanup: removed the release dir this failed deploy created:" /tmp/deploy-test-33a.log; then
  pass "case 33a: the removal is logged with its path"
else
  fail "case 33a: no 'cleanup: removed the release dir' line in the deploy log"
fi
if grep -q "freed .* MB / .* KB" /tmp/deploy-test-33a.log; then
  pass "case 33a: the cleanup line names how much disk it freed"
else
  fail "case 33a: the cleanup line does not report freed space"
fi
# T-321 must survive: the deploy still NAMES its failure before exiting.
if grep -q "^FATAL: " /tmp/deploy-test-33a.log; then
  pass "case 33a: T-321 intact - the failure is still named on stderr before the exit"
else
  fail "case 33a: T-321 regression - no FATAL line printed by the failed deploy"
fi
if [ "$(current_target "$ROOT33/current")" = "$CUR33" ] && [ -d "$CUR33" ]; then
  pass "case 33a: 'current' still resolves to the same live release dir"
else
  fail "case 33a: 'current' moved or its target vanished (was=$CUR33)"
fi

# --- Case 33b: failure BEFORE the release dir is created (T-406 preflight) -
# The preflight runs 200+ lines ahead of the mkdir, so this abort allocates
# nothing - and the cleanup must stay completely silent, not log a no-op.
BEFORE33B="$(count_releases "$ROOT33/releases")"
sleep 1.1
DEPLOY_FAIL_PREFLIGHT=1 bash "$DEPLOY_SCRIPT" prod --dry-run --force >/tmp/deploy-test-33b.log 2>&1
RC33B=$?
AFTER33B="$(count_releases "$ROOT33/releases")"
if [ "$RC33B" -ne 0 ] && [ "$AFTER33B" = "$BEFORE33B" ]; then
  pass "case 33b: a pre-mkdir failure removes nothing (count still $AFTER33B)"
else
  fail "case 33b: pre-mkdir failure changed the release count (rc=$RC33B before=$BEFORE33B after=$AFTER33B)"
fi
if grep -q "^==> cleanup: " /tmp/deploy-test-33b.log; then
  fail "case 33b: spurious cleanup log line on a failure that created nothing"
  grep "cleanup: " /tmp/deploy-test-33b.log
else
  pass "case 33b: no spurious cleanup line when no release dir was created"
fi

# --- Case 33c: failure AFTER the 'current' flip - the SERVED directory -----
# --- must survive. A fresh root with no previous release takes the --------
# --- "No previous release to roll back to - fix forward" branch, which -----
# --- exits 1 with 'current' still pointing at the new release. -------------
ROOT33C="$(fresh_root)"
DEPLOY_ROOT="$ROOT33C" DEPLOY_DRYRUN_VERSION_MISMATCH=1 \
  bash "$DEPLOY_SCRIPT" prod --dry-run --force >/tmp/deploy-test-33c.log 2>&1
RC33C=$?
SERVED33C="$(current_target "$ROOT33C/current")"
CANON_SERVED33C="$(readlink -f "$SERVED33C" 2>/dev/null || printf '%s' "$SERVED33C")"
if [ "$RC33C" -ne 0 ]; then
  pass "case 33c: a post-flip verification failure exits non-zero (rc=$RC33C)"
else
  fail "case 33c: post-flip failure exited 0"
fi
if [ -n "$SERVED33C" ] && [ -d "$CANON_SERVED33C" ]; then
  pass "case 33c: the directory 'current' resolves to still exists after the failed deploy ($CANON_SERVED33C)"
else
  fail "case 33c: the SERVED release dir was deleted by the failed-deploy cleanup (current=$SERVED33C)"
  ls -1 "$ROOT33C/releases" 2>/dev/null
fi
if grep -q "^==> cleanup: keeping .* still resolves to it" /tmp/deploy-test-33c.log; then
  pass "case 33c: the cleanup logged that it kept the served release"
else
  fail "case 33c: expected a 'cleanup: keeping ... still resolves to it' line"
fi

# --- Case 33d: a PRE-EXISTING release dir this invocation did NOT create ---
# --- is never removed. Driven at function level (the release name is a ----
# --- runtime timestamp, so pre-creating it end-to-end would be a race) - ---
# --- same isolation technique as cases 9b/9c/9d. ---------------------------
CLEANUP_FN="$(sed -n '/^cleanup_failed_release_dir()/,/^}/p' "$DEPLOY_SCRIPT")"
RESOLVE_LINK_FN="$(sed -n '/^resolve_link_target()/,/^}/p' "$DEPLOY_SCRIPT")"
# Round-2 MAJOR: the cleanup now also consults collect_live_release_dirs(), so
# the function-level harness must carry it. Extracting it here ALSO proves it is
# defined ABOVE cleanup_failed_release_dir() in the script - if it slides back
# below the EXIT trap's reach, the trap would call an undefined function.
COLLECT_LIVE_FN="$(sed -n '/^collect_live_release_dirs()/,/^}/p' "$DEPLOY_SCRIPT")"
COLLECT_LINE="$(grep -n '^collect_live_release_dirs()' "$DEPLOY_SCRIPT" | head -1 | cut -d: -f1)"
CLEANUP_LINE="$(grep -n '^cleanup_failed_release_dir()' "$DEPLOY_SCRIPT" | head -1 | cut -d: -f1)"
TRAP_LINE="$(grep -n '^trap on_deploy_exit EXIT' "$DEPLOY_SCRIPT" | head -1 | cut -d: -f1)"
if [ -n "$COLLECT_LINE" ] && [ -n "$CLEANUP_LINE" ] && [ "$COLLECT_LINE" -lt "$CLEANUP_LINE" ]; then
  pass "case 33d: collect_live_release_dirs() is defined ABOVE cleanup_failed_release_dir() (line $COLLECT_LINE < $CLEANUP_LINE)"
else
  fail "case 33d: collect_live_release_dirs() must be defined before cleanup_failed_release_dir() (collect=$COLLECT_LINE cleanup=$CLEANUP_LINE)"
fi
if [ -n "$TRAP_LINE" ] && [ -n "$COLLECT_LINE" ] && [ "$COLLECT_LINE" -gt "$TRAP_LINE" ]; then
  pass "case 33d: collect_live_release_dirs() is defined after the EXIT trap is armed, so an abort between the two is covered by the RELEASE_DIR_CREATED=0 guard"
fi
if [ -z "$CLEANUP_FN" ] || [ -z "$RESOLVE_LINK_FN" ] || [ -z "$COLLECT_LIVE_FN" ]; then
  fail "case 33d: could not extract cleanup_failed_release_dir()/resolve_link_target()/collect_live_release_dirs() from $DEPLOY_SCRIPT - renamed?"
else
  CL_ROOT="$(mktemp -d)"
  mkdir -p "$CL_ROOT/releases/20260910-101112-abc1234"
  : > "$CL_ROOT/releases/20260910-101112-abc1234/marker"
  (
    eval "$RESOLVE_LINK_FN"
    eval "$COLLECT_LIVE_FN"
    eval "$CLEANUP_FN"
    DRY_RUN=1
    DEPLOY_DRYRUN_PM2_RELEASE_DIRS=""
    log() { echo "==> $*"; }
    warn() { echo "WARN: $*" >&2; }
    ROOT="$CL_ROOT"
    RELEASES_DIR="$CL_ROOT/releases"
    RELEASE_DIR="$CL_ROOT/releases/20260910-101112-abc1234"
    RELEASE_DIR_CREATED=0
    RELEASE_DIR_CLEANUP_DONE=0
    cleanup_failed_release_dir
  ) >/tmp/deploy-test-33d.log 2>&1
  if [ -d "$CL_ROOT/releases/20260910-101112-abc1234" ]; then
    pass "case 33d: a pre-existing release dir (RELEASE_DIR_CREATED=0) is NOT removed"
  else
    fail "case 33d: the cleanup deleted a release dir this invocation did not create"
  fi
  if grep -q "cleanup: " /tmp/deploy-test-33d.log; then
    fail "case 33d: spurious cleanup log line for a dir this invocation did not create"
  else
    pass "case 33d: no log line for a dir this invocation did not create"
  fi

  # Same function, RELEASE_DIR_CREATED=1 -> it IS removed (proves the harness
  # can observe a removal at all, so the PASS above is not vacuous), and a
  # second call is a no-op (double-cleanup guard).
  (
    eval "$RESOLVE_LINK_FN"
    eval "$COLLECT_LIVE_FN"
    eval "$CLEANUP_FN"
    DRY_RUN=1
    DEPLOY_DRYRUN_PM2_RELEASE_DIRS=""
    log() { echo "==> $*"; }
    warn() { echo "WARN: $*" >&2; }
    ROOT="$CL_ROOT"
    RELEASES_DIR="$CL_ROOT/releases"
    RELEASE_DIR="$CL_ROOT/releases/20260910-101112-abc1234"
    RELEASE_DIR_CREATED=1
    RELEASE_DIR_CLEANUP_DONE=0
    cleanup_failed_release_dir
    # The cleanup runs AT MOST ONCE per invocation. Re-create the directory
    # between the two calls so the `[ -d ]` existence check cannot stand in
    # for the RELEASE_DIR_CLEANUP_DONE flag: only the flag can stop the
    # second call from removing a directory that exists again.
    mkdir -p "$RELEASE_DIR"
    : > "$RELEASE_DIR/recreated"
    cleanup_failed_release_dir
  ) >/tmp/deploy-test-33d2.log 2>&1
  if [ -f "$CL_ROOT/releases/20260910-101112-abc1234/recreated" ]; then
    pass "case 33d: RELEASE_DIR_CREATED=1 removed the dir, and the second call left the re-created dir alone (double-cleanup guard)"
  else
    fail "case 33d: the second cleanup call removed a re-created dir - RELEASE_DIR_CLEANUP_DONE is not holding"
  fi
  REMOVED_LINES33D="$(grep -c "cleanup: removed the release dir" /tmp/deploy-test-33d2.log || true)"
  if [ "$REMOVED_LINES33D" = "1" ]; then
    pass "case 33d: two calls remove and log exactly once (non-vacuous: the first call did remove it)"
  else
    fail "case 33d: expected exactly 1 removal line from two calls, got $REMOVED_LINES33D"
  fi

  # Path guards: nothing outside $RELEASES_DIR, nothing containing '..',
  # nothing whose basename is not a <stamp>-<sha> release name.
  GUARD_FAILED33=0
  : > /tmp/deploy-test-33d3.log
  OUTSIDE33="$(mktemp -d)"
  : > "$OUTSIDE33/keepme"
  # Round-2 MINOR-1: the first three paths ALL fail the <stamp>-<sha> basename
  # regex, so the regex alone caught every one of them and the containment check
  # and the '..' branch were never exercised - mutating either away left the
  # suite green. The last two carry a PERFECTLY VALID release basename, so the
  # regex passes and only the containment / '..' branch can refuse them.
  for BAD in "$OUTSIDE33" "$CL_ROOT/releases/../releases" "$CL_ROOT/releases/not-a-release" \
             "$OUTSIDE33/20260910-101112-abc1234" "$CL_ROOT/releases/../20260910-101112-abc1234"; do
    mkdir -p "$BAD" 2>/dev/null || true
    (
      eval "$RESOLVE_LINK_FN"
      eval "$COLLECT_LIVE_FN"
      eval "$CLEANUP_FN"
      DRY_RUN=1
      DEPLOY_DRYRUN_PM2_RELEASE_DIRS=""
      log() { echo "==> $*"; }
      warn() { echo "WARN: $*" >&2; }
      ROOT="$CL_ROOT"
      RELEASES_DIR="$CL_ROOT/releases"
      RELEASE_DIR="$BAD"
      RELEASE_DIR_CREATED=1
      RELEASE_DIR_CLEANUP_DONE=0
      cleanup_failed_release_dir
    ) >>/tmp/deploy-test-33d3.log 2>&1
    if [ ! -d "$BAD" ]; then
      GUARD_FAILED33=1
      echo "  (cleanup removed a path it must refuse: $BAD)"
    fi
  done
  if [ "$GUARD_FAILED33" -eq 0 ]; then
    pass "case 33d: the cleanup refuses a path outside RELEASES_DIR (bad name AND valid name), a '..' path (bad name AND valid name), and a non-release name"
  else
    fail "case 33d: the cleanup removed at least one path it must refuse - see /tmp/deploy-test-33d3.log"
  fi
  rm -rf "$CL_ROOT" "$OUTSIDE33"
fi

# --- Case 33f: round-2 MAJOR - a directory pm2 is STILL RUNNING OUT OF is --
# --- never removed, even when `current` says otherwise. The rollback branch -
# --- flips `current` back to the previous release (deploy-linux.sh) and only -
# --- THEN moves pm2 off the new directory; anything that dies in between - a -
# --- DEPLOYED_SHA write failing on the full root filesystem this whole slice -
# --- exists for - leaves `current` on the PREVIOUS release while pm2 web is --
# --- still serving out of THIS one. Checking `current` alone deletes a live --
# --- release dir and 502s the site. Driven at function level for the same ---
# --- reason as 33d (the release name is a runtime timestamp).---------------
# DEPLOY_DRYRUN_PM2_RELEASE_DIRS is collect_live_release_dirs()'s dry-run knob
# and carries RELEASE DIRS (the real path applies `dirname` to each pm2 cwd, so
# a live cwd of <rel>/web arrives here as <rel>) - same contract case 4 uses.
if [ -n "$CLEANUP_FN" ] && [ -n "$COLLECT_LIVE_FN" ]; then
  run_cleanup_33f() {
    # $1 = value for DEPLOY_DRYRUN_PM2_RELEASE_DIRS, $2 = log file
    local pm2dirs="$1" logf="$2"
    F_ROOT="$(mktemp -d)"
    mkdir -p "$F_ROOT/releases/20260910-090000-prev111" "$F_ROOT/releases/20260910-101112-abc1234"
    : > "$F_ROOT/releases/20260910-101112-abc1234/marker"
    # `current` points at the PREVIOUS release - the rollback already flipped.
    printf '%s\n' "$F_ROOT/releases/20260910-090000-prev111" > "$F_ROOT/current"
    (
      eval "$RESOLVE_LINK_FN"
      eval "$COLLECT_LIVE_FN"
      eval "$CLEANUP_FN"
      log() { echo "==> $*"; }
      warn() { echo "WARN: $*" >&2; }
      DRY_RUN=1
      DEPLOY_DRYRUN_PM2_RELEASE_DIRS="${pm2dirs//@ROOT@/$F_ROOT}"
      ROOT="$F_ROOT"
      RELEASES_DIR="$F_ROOT/releases"
      RELEASE_DIR="$F_ROOT/releases/20260910-101112-abc1234"
      RELEASE_DIR_CREATED=1
      RELEASE_DIR_CLEANUP_DONE=0
      DEPLOY_ROLLED_BACK=0
      cleanup_failed_release_dir
    ) >"$logf" 2>&1
  }

  run_cleanup_33f "@ROOT@/releases/20260910-101112-abc1234" /tmp/deploy-test-33f.log
  if [ -f "$F_ROOT/releases/20260910-101112-abc1234/marker" ]; then
    pass "case 33f: a release dir a live pm2 process is running out of SURVIVES the failed-deploy cleanup, even though 'current' points elsewhere"
  else
    fail "case 33f: the cleanup deleted a release dir a live pm2 process was still serving from (the 502 class)"
    cat /tmp/deploy-test-33f.log
  fi
  if grep -q "^==> cleanup: keeping 20260910-101112-abc1234 - a live pm2 process is still running out of it" /tmp/deploy-test-33f.log; then
    pass "case 33f: the skip names its reason (a live pm2 process), not just 'kept'"
  else
    fail "case 33f: expected a 'cleanup: keeping ... a live pm2 process is still running out of it' line"
    cat /tmp/deploy-test-33f.log
  fi
  rm -rf "$F_ROOT"

  # Non-vacuous companion: identical inputs with NO live pm2 process -> removed.
  # Without this, case 33f above would still pass if the cleanup never removed
  # anything at all.
  run_cleanup_33f "" /tmp/deploy-test-33f2.log
  if [ ! -d "$F_ROOT/releases/20260910-101112-abc1234" ]; then
    pass "case 33f: with no live pm2 process the SAME dir is removed (the pm2 guard is what saved it, not inertia)"
  else
    fail "case 33f: the cleanup kept a dir that nothing was serving - 33f's PASS is vacuous"
    cat /tmp/deploy-test-33f2.log
  fi
  if [ -d "$F_ROOT/releases/20260910-090000-prev111" ]; then
    pass "case 33f: the PREVIOUS release 'current' points at is untouched either way"
  else
    fail "case 33f: the cleanup removed the previous release"
  fi
  rm -rf "$F_ROOT"
fi

# --- Case 33g: round-2 MINOR-4 - on AUTO-ROLLBACK the release dir is KEPT ---
# --- (the deploy just told the operator to investigate), and the keep is ----
# --- LOUD: the path and its size are logged so an operator knows there is ---
# --- both something to look at and something to remove. End-to-end, because -
# --- the flag is set on the real rollback branch. --------------------------
ROOT33G="$(fresh_root)"
DEPLOY_ROOT="$ROOT33G" bash "$DEPLOY_SCRIPT" prod --dry-run --force >/tmp/deploy-test-33g-1.log 2>&1 \
  || { fail "case 33g: seed deploy failed"; cat /tmp/deploy-test-33g-1.log; }
GOOD33G="$(current_target "$ROOT33G/current")"
BEFORE33G="$(count_releases "$ROOT33G/releases")"
sleep 1.1
DEPLOY_ROOT="$ROOT33G" DEPLOY_DRYRUN_VERSION_MISMATCH=1 \
  bash "$DEPLOY_SCRIPT" prod --dry-run --force >/tmp/deploy-test-33g-2.log 2>&1
RC33G=$?
AFTER33G="$(count_releases "$ROOT33G/releases")"
if [ "$RC33G" -ne 0 ] && grep -q "AUTO-ROLLBACK" /tmp/deploy-test-33g-2.log; then
  pass "case 33g: the run rolled back and exited non-zero (rc=$RC33G)"
else
  fail "case 33g: expected a non-zero AUTO-ROLLBACK run (rc=$RC33G)"
  cat /tmp/deploy-test-33g-2.log
fi
if [ "$AFTER33G" = "$((BEFORE33G + 1))" ]; then
  pass "case 33g: the rolled-back release dir is KEPT for investigation (count $BEFORE33G -> $AFTER33G)"
else
  fail "case 33g: expected the rolled-back release dir to survive (before=$BEFORE33G after=$AFTER33G)"
  ls -1 "$ROOT33G/releases"
fi
if grep -q "^==> cleanup: KEEPING .* MB) for investigation - this deploy rolled back; remove it when you are done$" /tmp/deploy-test-33g-2.log; then
  pass "case 33g: the keep is logged loudly with the path and its size"
else
  fail "case 33g: expected the 'cleanup: KEEPING <path> (<N> MB) for investigation' line"
  grep "cleanup: " /tmp/deploy-test-33g-2.log
fi
if [ "$(current_target "$ROOT33G/current")" = "$GOOD33G" ]; then
  pass "case 33g: 'current' is back on the last good release"
else
  fail "case 33g: 'current' did not roll back (expected=$GOOD33G)"
fi
unset DEPLOY_ROOT

# --- Case 33e: the SUCCESS path is unchanged - no cleanup, no new output ---
ROOT33E="$(fresh_root)"
if DEPLOY_ROOT="$ROOT33E" bash "$DEPLOY_SCRIPT" prod --dry-run --force >/tmp/deploy-test-33e.log 2>&1; then
  if grep -q "^==> cleanup: " /tmp/deploy-test-33e.log; then
    fail "case 33e: a SUCCESSFUL deploy emitted a cleanup line"
    grep "cleanup: " /tmp/deploy-test-33e.log
  else
    pass "case 33e: a successful deploy runs no cleanup and logs no cleanup line"
  fi
  T33E="$(current_target "$ROOT33E/current")"
  if [ -n "$T33E" ] && [ -d "$T33E" ]; then
    pass "case 33e: a successful deploy still leaves 'current' pointing at its release dir"
  else
    fail "case 33e: successful deploy left 'current' broken ($T33E)"
  fi
else
  fail "case 33e: the clean success-path deploy exited non-zero"
  cat /tmp/deploy-test-33e.log
fi
unset DEPLOY_ROOT DEPLOY_MUTEX_MAX_WAIT_SECONDS DEPLOY_MUTEX_POLL_SECONDS 2>/dev/null || true

# --- Case 6: the scraper mutex refuses to build while a cycle is in flight --
ROOT6="$(fresh_root)"
DEPLOY_ROOT="$ROOT6" DEPLOY_MUTEX_MAX_WAIT_SECONDS=2 DEPLOY_MUTEX_POLL_SECONDS=1 \
  DEPLOY_DRYRUN_SCRAPER_STATUS=online \
  bash "$DEPLOY_SCRIPT" prod --dry-run --force >/tmp/deploy-test-6.log 2>&1
RC=$?
if [ "$RC" -ne 0 ] && grep -q "refusing to build" /tmp/deploy-test-6.log; then
  pass "case 6: mutex refuses to build while the scraper is 'online' (mid-cycle)"
else
  fail "case 6: expected the mutex to refuse the build (rc=$RC)"
  cat /tmp/deploy-test-6.log
fi

unset DEPLOY_ROOT DEPLOY_MUTEX_MAX_WAIT_SECONDS DEPLOY_MUTEX_POLL_SECONDS DEPLOY_KEEP_RELEASES DEPLOY_FAIL_BUILD DEPLOY_DRYRUN_SCRAPER_STATUS

# --- Case 7: T-262 slot-safe prune — a release still referenced by a live --
# --- pm2 process (not just `current`) survives a prune that removes an -----
# --- unreferenced one. Reproduces the 2026-08-22 staging 502 shape: a ------
# --- release the running process is still pinned to must never be pruned --
# --- just because `current` has moved on. -----------------------------------
ROOT7="$(fresh_root)"
export DEPLOY_ROOT="$ROOT7"
export DEPLOY_KEEP_RELEASES=2

bash "$DEPLOY_SCRIPT" prod --dry-run --force >/tmp/deploy-test-7-1.log 2>&1 \
  || { fail "case 7: deploy #1 failed"; cat /tmp/deploy-test-7-1.log; }
RELEASE1="$(current_target "$ROOT7/current")"
sleep 1.1

bash "$DEPLOY_SCRIPT" prod --dry-run --force >/tmp/deploy-test-7-2.log 2>&1 \
  || { fail "case 7: deploy #2 failed"; cat /tmp/deploy-test-7-2.log; }
RELEASE2="$(current_target "$ROOT7/current")"
sleep 1.1

# Simulate a live pm2 process still pinned to RELEASE1 (as `pm2 reload`'s
# stale-pin bug used to leave it) even though `current` has moved past it.
export DEPLOY_DRYRUN_PM2_RELEASE_DIRS="$RELEASE1"

bash "$DEPLOY_SCRIPT" prod --dry-run --force >/tmp/deploy-test-7-3.log 2>&1 \
  || { fail "case 7: deploy #3 failed"; cat /tmp/deploy-test-7-3.log; }
sleep 1.1
bash "$DEPLOY_SCRIPT" prod --dry-run --force >/tmp/deploy-test-7-4.log 2>&1 \
  || { fail "case 7: deploy #4 failed"; cat /tmp/deploy-test-7-4.log; }

# 4 releases now exist, KEEP=2 -> releases 1 and 2 are prune candidates.
# RELEASE1 is "pm2-referenced" (must survive); RELEASE2 is not (must be pruned).
if [ -d "$RELEASE1" ]; then
  pass "case 7: pm2-referenced release survived the prune even though 'current' moved past it"
else
  fail "case 7: pm2-referenced release $RELEASE1 was PRUNED — slot-safety regression"
fi
if [ ! -d "$RELEASE2" ]; then
  pass "case 7: unreferenced release was pruned as expected"
else
  fail "case 7: unreferenced release $RELEASE2 survived — prune is not trimming correctly"
fi

unset DEPLOY_ROOT DEPLOY_KEEP_RELEASES DEPLOY_DRYRUN_PM2_RELEASE_DIRS

# --- Case 8: honest probe — a simulated /api/version SHA mismatch fails ----
# --- the deploy and triggers auto-rollback, even though /api/health would --
# --- have reported 200 (the exact gap `pm2 reload`'s stale-pin bug opened) -
ROOT8="$(fresh_root)"
export DEPLOY_ROOT="$ROOT8"

bash "$DEPLOY_SCRIPT" prod --dry-run --force >/tmp/deploy-test-8-1.log 2>&1 \
  || { fail "case 8: deploy #1 (good) failed"; cat /tmp/deploy-test-8-1.log; }
GOOD_RELEASE="$(current_target "$ROOT8/current")"
sleep 1.1

DEPLOY_DRYRUN_VERSION_MISMATCH=1 bash "$DEPLOY_SCRIPT" prod --dry-run --force >/tmp/deploy-test-8-2.log 2>&1
RC=$?
if [ "$RC" -ne 0 ]; then
  pass "case 8: simulated SHA mismatch exits non-zero"
else
  fail "case 8: simulated SHA mismatch exited 0 (expected failure)"
fi
if grep -q "SHA mismatch" /tmp/deploy-test-8-2.log; then
  pass "case 8: script logged the /api/version SHA mismatch"
else
  fail "case 8: expected 'SHA mismatch' message not found in output"
  cat /tmp/deploy-test-8-2.log
fi
if grep -q "AUTO-ROLLBACK" /tmp/deploy-test-8-2.log; then
  pass "case 8: mismatch triggered AUTO-ROLLBACK"
else
  fail "case 8: expected 'AUTO-ROLLBACK' not found in output"
  cat /tmp/deploy-test-8-2.log
fi
AFTER_TARGET8="$(current_target "$ROOT8/current")"
if [ "$AFTER_TARGET8" = "$GOOD_RELEASE" ]; then
  pass "case 8: 'current' rolled back to the last good release ($GOOD_RELEASE)"
else
  fail "case 8: 'current' did NOT roll back to the good release (expected=$GOOD_RELEASE actual=$AFTER_TARGET8)"
fi

unset DEPLOY_ROOT

# --- Case 8b: the REAL (non-dry-run) served-sha comparison at ---------------
# --- deploy-linux.sh:538-552 actually executes and rejects a mismatch ------
# T-287 P3-1: every deploy-linux.test.sh invocation runs `--dry-run`, and
# `verify_public_health`'s dry-run branch (deploy-linux.sh:507-514) returns
# BEFORE the real curl/node comparison ever runs — Case 8 above only proves
# the SIMULATED branch (`DEPLOY_DRYRUN_VERSION_MISMATCH=1`) works. Deleting
# the real block (lines 538-552) entirely still left 22/22 tests green. This
# case extracts `verify_public_health` in isolation, runs it with DRY_RUN=0
# against a fake curl/node returning a genuinely wrong served sha, and
# asserts the REAL (non-"[dry-run] simulated") failure path fires.
VERIFY_FN="$(sed -n '/^verify_public_health()/,/^}/p' "$DEPLOY_SCRIPT")"
if [ -z "$VERIFY_FN" ]; then
  fail "case 8b: could not extract verify_public_health() from $DEPLOY_SCRIPT — function renamed?"
else
  FAKEBIN8B="$(mktemp -d)"
  cat > "$FAKEBIN8B/curl" <<'EOSCRIPT'
#!/usr/bin/env bash
# Minimal curl stub covering the two shapes verify_public_health invokes:
# `curl -s -o /dev/null -w '%{http_code}' <url>/api/health` and
# `curl -s <url>/api/version`.
for a in "$@"; do
  case "$a" in
    *"/api/health") printf '200'; exit 0 ;;
    *"/api/version") printf '{"data":{"sha":"deadbee"}}'; exit 0 ;;
  esac
done
printf ''
EOSCRIPT
  chmod +x "$FAKEBIN8B/curl"

  ENVFILE8B="$(mktemp)"
  echo "PORT=39999" > "$ENVFILE8B"

  (
    eval "$VERIFY_FN"
    log() { echo "==> $*"; }
    DRY_RUN=0
    HEALTH_TIMEOUT=2
    WEB_ENV_FILE="$ENVFILE8B"
    SHORT_SHA="cafebabe"
    PATH="$FAKEBIN8B:$PATH"
    verify_public_health
  ) >/tmp/deploy-test-8b.log 2>&1
  RC8B=$?

  if [ "$RC8B" -ne 0 ]; then
    pass "case 8b: REAL (non-dry-run) served-sha comparison rejects a genuine mismatch"
  else
    fail "case 8b: REAL served-sha comparison exited 0 on a genuine mismatch (RC=$RC8B) — the deleted-block mutation would pass"
    cat /tmp/deploy-test-8b.log
  fi

  if grep -q "post-flip /api/version SHA mismatch" /tmp/deploy-test-8b.log \
     && ! grep -q '\[dry-run\] simulated' /tmp/deploy-test-8b.log; then
    pass "case 8b: real (non-simulated) SHA mismatch message present"
  else
    fail "case 8b: expected the REAL 'post-flip /api/version SHA mismatch' message (not the simulated one)"
    cat /tmp/deploy-test-8b.log
  fi

  rm -rf "$FAKEBIN8B"
  rm -f "$ENVFILE8B"
fi

unset DEPLOY_ROOT

# --- Case 9: T-262F — restart_pm2's dry-run emits the REAL pm2 command -----
# --- sequence for the web app (delete THEN start against the new release's -
# --- realpath), never `pm2 reload`. The checker that failed T-262 (#149) ---
# --- found that the prior one-line "[dry-run] would: ..." summary gave the -
# --- suite nothing to grep for — reverting delete+start back to `pm2 -------
# --- reload` still passed all 16 assertions. These checks close that gap. -
DELETE_LINE9="$(grep -n '^==> \[dry-run\] pm2 delete ipodhan-web$' /tmp/deploy-test-1.log | head -1 | cut -d: -f1)"
START_LINE9="$(grep -n '^==> \[dry-run\] TZ=UTC pm2 start .*--name ipodhan-web ' /tmp/deploy-test-1.log | head -1 | cut -d: -f1)"
if [ -n "$DELETE_LINE9" ] && [ -n "$START_LINE9" ] && [ "$DELETE_LINE9" -lt "$START_LINE9" ]; then
  pass "case 9: restart_pm2 dry-run emits 'pm2 delete ipodhan-web' before 'pm2 start ... --name ipodhan-web'"
else
  fail "case 9: expected 'pm2 delete ipodhan-web' then 'pm2 start ... --name ipodhan-web' in order (delete_line=$DELETE_LINE9 start_line=$START_LINE9)"
  cat /tmp/deploy-test-1.log
fi
WEB_START_CMD9="$(sed -n "${START_LINE9}p" /tmp/deploy-test-1.log)"
if emit "$WEB_START_CMD9" | grep -qE 'release=.*current$|release=/'; then
  # The realpath is whatever mktemp produced for TARGET1 (case 1) — assert
  # the logged 'release=' path is a real, existing directory, not a label.
  RELEASE_PATH9="$(emit "$WEB_START_CMD9" | sed -n 's/.*release=\(.*\))$/\1/p')"
  if [ -n "$RELEASE_PATH9" ] && [ -d "$RELEASE_PATH9" ]; then
    pass "case 9: logged 'release=' path is the real release directory ($RELEASE_PATH9)"
  else
    fail "case 9: logged 'release=' path does not resolve to a real directory ($RELEASE_PATH9)"
  fi
else
  fail "case 9: could not find 'release=<path>' in the logged pm2 start line: $WEB_START_CMD9"
fi
if grep -q 'pm2 reload' /tmp/deploy-test-1.log; then
  fail "case 9: dry-run log contains 'pm2 reload' for the web app — must be delete+start, never reload"
else
  pass "case 9: dry-run log does NOT contain 'pm2 reload' anywhere"
fi

# --- Case 9e: W-126 review round 1 — SOURCE-level assertion. A dry-run-log-
# --- string check (the round-1 version of this case) is mutation-blind: it
# --- proves nothing about the REAL pm2 invocations, and a per-site `env -u`
# --- prefix that a future edit silently drops from one call site (or a new
# --- pm2 call added without one) would still pass every existing dry-run
# --- assertion. The actual fix is a SINGLE `unset RUNNER_TRACKING_ID` before
# --- the first pm2 command in the script, covering every pm2 call (present
# --- and future) — so assert that shape directly against the script source:
# --- (i) a line matching '^\s*unset RUNNER_TRACKING_ID' exists, and
# --- (ii) its line number is smaller than the line number of the FIRST
# --- non-comment line invoking pm2 stop/delete/start/describe/jlist/list/save.
# Strip comment lines FIRST, then number the stripped stream — so both line
# numbers below are computed against the same consistently-numbered stream
# and the "before/after" comparison is apples-to-apples.
STRIPPED9E="$(grep -vE '^[[:space:]]*#' "$DEPLOY_SCRIPT")"
UNSET_LINE9E="$(emitn "$STRIPPED9E" | grep -n '^[[:space:]]*unset RUNNER_TRACKING_ID' | head -1 | cut -d: -f1)"
FIRST_PM2_LINE9E="$(emitn "$STRIPPED9E" | grep -n -E '\bpm2 (stop|delete|start|describe|jlist|list|save)\b' | head -1 | cut -d: -f1)"
if [ -n "$UNSET_LINE9E" ] && [ -n "$FIRST_PM2_LINE9E" ] && [ "$UNSET_LINE9E" -lt "$FIRST_PM2_LINE9E" ]; then
  pass "case 9e: 'unset RUNNER_TRACKING_ID' appears before the first pm2 stop/delete/start/describe/jlist/list/save call (unset_line=$UNSET_LINE9E, first_pm2_line=$FIRST_PM2_LINE9E)"
else
  fail "case 9e: expected 'unset RUNNER_TRACKING_ID' before the first pm2 stop/delete/start/describe/jlist/list/save call (unset_line=$UNSET_LINE9E, first_pm2_line=$FIRST_PM2_LINE9E)"
fi

# --- Case 10: T-262F — the AUTO-ROLLBACK path (case 8's SHA-mismatch run) --
# --- ALSO emits delete+start against PREVIOUS_RELEASE's realpath, never ----
# --- reload. Before this fix the rollback's pm2 calls were gated entirely -
# --- behind `if (( ! DRY_RUN ))`, so --dry-run tests had ZERO coverage of --
# --- the rollback command shape — a revert to reload there would have -----
# --- passed silently. -------------------------------------------------------
# test-8-2.log contains TWO restart_pm2 sequences: the primary flip (against
# the NEW/mismatched release) runs first, then AUTO-ROLLBACK's own delete+
# start (against PREVIOUS_RELEASE) — take the SECOND occurrence of each.
DELETE_LINE10="$(grep -n '^==> \[dry-run\] pm2 delete ipodhan-web$' /tmp/deploy-test-8-2.log | sed -n '2p' | cut -d: -f1)"
START_LINE10="$(grep -n '^==> \[dry-run\] TZ=UTC pm2 start .*--name ipodhan-web ' /tmp/deploy-test-8-2.log | sed -n '2p' | cut -d: -f1)"
if [ -n "$DELETE_LINE10" ] && [ -n "$START_LINE10" ] && [ "$DELETE_LINE10" -lt "$START_LINE10" ]; then
  pass "case 10: rollback dry-run emits 'pm2 delete ipodhan-web' before 'pm2 start ... --name ipodhan-web'"
else
  fail "case 10: expected rollback 'pm2 delete ipodhan-web' then 'pm2 start ... --name ipodhan-web' in order (delete_line=$DELETE_LINE10 start_line=$START_LINE10)"
  cat /tmp/deploy-test-8-2.log
fi
WEB_START_CMD10="$(sed -n "${START_LINE10}p" /tmp/deploy-test-8-2.log)"
ROLLBACK_RELEASE_PATH10="$(emit "$WEB_START_CMD10" | sed -n 's/.*release=\(.*\))$/\1/p')"
if [ "$ROLLBACK_RELEASE_PATH10" = "$GOOD_RELEASE" ]; then
  pass "case 10: rollback dry-run 'pm2 start' targets the previous good release ($GOOD_RELEASE)"
else
  fail "case 10: rollback dry-run 'pm2 start' targeted '$ROLLBACK_RELEASE_PATH10', expected '$GOOD_RELEASE'"
fi
if grep -q 'pm2 reload' /tmp/deploy-test-8-2.log; then
  fail "case 10: rollback dry-run log contains 'pm2 reload' for the web app — must be delete+start, never reload"
else
  pass "case 10: rollback dry-run log does NOT contain 'pm2 reload' anywhere"
fi

# --- Case 9b/9c/9d: T-327F — TZ=UTC on the REAL (non-dry-run) pm2 start ----
# --- command path, not just the dry-run echo string. Cases 9/10 above only -
# --- grep the '[dry-run] TZ=UTC pm2 start ...' log lines, which are SEPARATE
# --- string literals from the real invocations at deploy-linux.sh:530/537/
# --- 308/(rollback_start_web) — sed 's/&& TZ=UTC pm2 start /&& pm2 start /g'
# --- across all four real invocations left cases 9/10 fully green (same
# --- decoupled-dry-run-echo class T-321 already burned this repo on). These
# --- cases extract each real function in isolation (case 8b/11 pattern),
# --- put a fake `pm2` on PATH that records its own inherited environment
# --- (not the script source) to a file, run the REAL (DRY_RUN=0) start path
# --- against fixture release dirs, and assert TZ=UTC actually reached the
# --- pm2 process — proving runtime behavior, not just the source text.
# item 01 slice s5a: also records DEPLOY_SLOT the same way, so cases 9b/9c/9d
# prove DEPLOY_SLOT reaches the pm2 process at runtime, not just that the
# source line mentions it.
fake_pm2_recorder() {
  local dir="$1"
  cat > "$dir/pm2" <<'EOSCRIPT'
#!/usr/bin/env bash
if [ "$1" = "start" ]; then
  { printf 'ARGV: %s\n' "$*"; printf 'TZ=%s\n' "${TZ:-<unset>}"; printf 'DEPLOY_SLOT=%s\n' "${DEPLOY_SLOT:-<unset>}"; } >> "$PM2_CALL_LOG"
fi
exit 0
EOSCRIPT
  chmod +x "$dir/pm2"
}

RESOLVE_BIN_FN="$(sed -n '/^resolve_bin()/,/^}/p' "$DEPLOY_SCRIPT")"
# #1308: the web app's pm2 start now takes the web env file through
# run_with_env_file (and fails closed without it), so the pm2 cases below eval
# that helper and hand the start a minimal fixture env file.
RUN_WITH_ENV_FN="$(sed -n '/^run_with_env_file()/,/^}/p' "$DEPLOY_SCRIPT")"
WEB_ENV_9X="$(mktemp)"; printf 'PORT=3000\n' > "$WEB_ENV_9X"
if [ -z "$RESOLVE_BIN_FN" ]; then
  fail "case 9b/9c/9d: could not extract resolve_bin() from $DEPLOY_SCRIPT — function renamed?"
fi

# --- Case 9b: restart_pm2()'s REAL path — flip-web (deploy-linux.sh:530) ---
# --- and flip-scraper (deploy-linux.sh:537) --------------------------------
RESTART_FN="$(sed -n '/^restart_pm2()/,/^}/p' "$DEPLOY_SCRIPT")"
if [ -z "$RESTART_FN" ] || [ -z "$RESOLVE_BIN_FN" ]; then
  fail "case 9b: could not extract restart_pm2()/resolve_bin() from $DEPLOY_SCRIPT"
else
  FAKEBIN9B="$(mktemp -d)"
  fake_pm2_recorder "$FAKEBIN9B"
  CALLLOG9B="$(mktemp)"
  REL9B="$(mktemp -d)"
  mkdir -p "$REL9B/web/node_modules/next/dist/bin" "$REL9B/scraper/node_modules/tsx/dist"
  : > "$REL9B/web/node_modules/next/dist/bin/next"
  : > "$REL9B/scraper/node_modules/tsx/dist/cli.mjs"

  (
    eval "$RESOLVE_BIN_FN"
    eval "$RESTART_FN"
    eval "$RUN_WITH_ENV_FN"; WEB_ENV_FILE="$WEB_ENV_9X"
    log() { echo "==> $*"; }
    warn() { echo "WARN: $*" >&2; }
    DRY_RUN=0
    RELEASE_DIR="$REL9B"
    PM2_WEB_APP="ipodhan-web"
    PM2_SCRAPER_APP="ipodhan-scraper"
    DEPLOY_WEB_INSTANCES=2
    PYTHON_BIN_PATH="/tmp/fake-venv-9b/bin/python"
    SLOT="staging" # item 01 slice s5a: restart_pm2() reads $SLOT for DEPLOY_SLOT="$SLOT"
    PATH="$FAKEBIN9B:$PATH"
    export PM2_CALL_LOG="$CALLLOG9B"
    restart_pm2
  ) >/tmp/deploy-test-9b.log 2>&1

  TZ_COUNT9B="$(grep -c '^TZ=UTC$' "$CALLLOG9B" 2>/dev/null || echo 0)"
  SLOT_COUNT9B="$(grep -c '^DEPLOY_SLOT=staging$' "$CALLLOG9B" 2>/dev/null || echo 0)"
  if [ "$TZ_COUNT9B" = "2" ] && [ "$SLOT_COUNT9B" = "2" ] \
    && grep -q -- "--name ipodhan-web" "$CALLLOG9B" \
    && grep -q -- "--name ipodhan-scraper" "$CALLLOG9B"; then
    pass "case 9b: restart_pm2() REAL (non-dry-run) path sets TZ=UTC and DEPLOY_SLOT on both the web and scraper pm2 start (deploy-linux.sh:530,537)"
  else
    fail "case 9b: restart_pm2() REAL path did not set TZ=UTC/DEPLOY_SLOT on both real pm2 start invocations (tz_count=$TZ_COUNT9B, slot_count=$SLOT_COUNT9B)"
    cat "$CALLLOG9B" 2>/dev/null
    cat /tmp/deploy-test-9b.log
  fi

  rm -rf "$FAKEBIN9B" "$REL9B"
  rm -f "$CALLLOG9B"
fi

# --- Case 9c: resume_scraper()'s REAL path (deploy-linux.sh:308) — the ------
# --- EXIT-trap resume that ALWAYS restarts the scraper on any deploy exit --
RESUME_FN="$(sed -n '/^resume_scraper()/,/^}/p' "$DEPLOY_SCRIPT")"
if [ -z "$RESUME_FN" ] || [ -z "$RESOLVE_BIN_FN" ]; then
  fail "case 9c: could not extract resume_scraper()/resolve_bin() from $DEPLOY_SCRIPT"
else
  FAKEBIN9C="$(mktemp -d)"
  fake_pm2_recorder "$FAKEBIN9C"
  CALLLOG9C="$(mktemp)"
  REL9C="$(mktemp -d)"
  mkdir -p "$REL9C/scraper/node_modules/tsx/dist"
  : > "$REL9C/scraper/node_modules/tsx/dist/cli.mjs"
  mkdir -p "$REL9C/scripts"
  : > "$REL9C/scripts/scraper-wake.sh" # a release with the wake wrapper; case 9i covers one without

  (
    eval "$RESOLVE_BIN_FN"
    eval "$RESUME_FN"
    log() { echo "==> $*"; }
    warn() { echo "WARN: $*" >&2; }
    DRY_RUN=0
    RELEASE_DIR="$REL9C"
    SCRAPER_RESUME_TARGET="new"
    PM2_SCRAPER_APP="ipodhan-scraper"
    PYTHON_BIN_PATH="/tmp/fake-venv-9c/bin/python"
    SLOT="staging" # item 01 slice s5a: resume_scraper() reads $SLOT for DEPLOY_SLOT="$SLOT"
    PATH="$FAKEBIN9C:$PATH"
    export PM2_CALL_LOG="$CALLLOG9C"
    resume_scraper
  ) >/tmp/deploy-test-9c.log 2>&1

  TZ_COUNT9C="$(grep -c '^TZ=UTC$' "$CALLLOG9C" 2>/dev/null || echo 0)"
  SLOT_COUNT9C="$(grep -c '^DEPLOY_SLOT=staging$' "$CALLLOG9C" 2>/dev/null || echo 0)"
  if [ "$TZ_COUNT9C" = "1" ] && [ "$SLOT_COUNT9C" = "1" ] && grep -q -- "--name ipodhan-scraper" "$CALLLOG9C"; then
    pass "case 9c: resume_scraper() REAL (non-dry-run) path sets TZ=UTC and DEPLOY_SLOT on the scraper pm2 start (deploy-linux.sh:308)"
  else
    fail "case 9c: resume_scraper() REAL path did not set TZ=UTC/DEPLOY_SLOT on the scraper pm2 start (tz_count=$TZ_COUNT9C, slot_count=$SLOT_COUNT9C)"
    cat "$CALLLOG9C" 2>/dev/null
    cat /tmp/deploy-test-9c.log
  fi

  rm -rf "$FAKEBIN9C" "$REL9C"
  rm -f "$CALLLOG9C"
fi

# --- Case 9i (prod deploy 2026-12-13, run 49115672039): the release being ----
# --- resumed predates scripts/scraper-wake.sh. The failed deploy deleted the
# --- pm2 app, then "Script not found", and production data stopped. Such a
# --- release keeps its own pm2 registration: nothing is deleted or started.
if [ -z "$RESUME_FN" ]; then
  fail "case 9i: could not extract resume_scraper() from $DEPLOY_SCRIPT"
else
  for REGISTERED9I in yes no; do
    FAKEBIN9I="$(mktemp -d)"; CALLLOG9I="$(mktemp)"; ROOT9I="$(mktemp -d)"
    mkdir -p "$ROOT9I/releases/old/scraper"
    cat > "$FAKEBIN9I/pm2" <<EOSCRIPT
#!/usr/bin/env bash
printf 'PM2: %s\n' "\$*" >> "\$PM2_CALL_LOG"
[ "\$1" = "describe" ] && [ "$REGISTERED9I" = "no" ] && exit 1
exit 0
EOSCRIPT
    chmod +x "$FAKEBIN9I/pm2"
    (
      eval "$RESUME_FN"
      log() { echo "==> $*"; }
      warn() { echo "WARN: $*" >&2; }
      read_current_link() { printf '%s' "$ROOT9I/releases/old"; }
      DRY_RUN=0
      RELEASE_DIR="$ROOT9I/releases/new-that-failed"
      SCRAPER_RESUME_TARGET="current"
      PM2_SCRAPER_APP="ipodhan-scraper"
      PYTHON_BIN_PATH="/tmp/fake-venv-9i/bin/python"
      SLOT="prod"
      PATH="$FAKEBIN9I:$PATH"
      export PM2_CALL_LOG="$CALLLOG9I"
      resume_scraper; echo "RC=$?"
    ) >/tmp/deploy-test-9i.log 2>&1
    if grep -q '^RC=0$' /tmp/deploy-test-9i.log && grep -q '^PM2: describe ipodhan-scraper$' "$CALLLOG9I" \
       && ! grep -q -E '^PM2: (delete|start|stop)' "$CALLLOG9I"; then
      if [ "$REGISTERED9I" = "yes" ] && grep -q 'left as registered' /tmp/deploy-test-9i.log && ! grep -q 'is NOT scheduled' /tmp/deploy-test-9i.log; then
        pass "case 9i: a registered scraper of a release without scripts/scraper-wake.sh is left as it is (no delete, no start)"
      elif [ "$REGISTERED9I" = "no" ] && grep -q 'WARN: resume_scraper: .*is NOT scheduled' /tmp/deploy-test-9i.log; then
        pass "case 9i: an unregistered scraper of such a release is named in a WARN, and nothing is started"
      else
        fail "case 9i: wrong message for registered=$REGISTERED9I"; cat /tmp/deploy-test-9i.log
      fi
    else
      fail "case 9i: pre-wrapper release (registered=$REGISTERED9I) was deleted or started, or resume did not return 0"
      cat "$CALLLOG9I" 2>/dev/null; cat /tmp/deploy-test-9i.log
    fi
    rm -rf "$FAKEBIN9I" "$ROOT9I"; rm -f "$CALLLOG9I"
  done
fi

# --- Case 9g (#1007): resume_scraper() fires from the EXIT trap BEFORE the --
# --- script has been read down to preflight_scraper_wake()/install_scraper_-
# --- cron()/install_staging_window_cron()'s own definitions — a build failure
# --- early in deploy-linux.sh triggers exactly this. Bash only registers a
# --- function when execution reaches its `name() {` line, so calling one of
# --- these from resume_scraper() before that point is "command not found",
# --- not a graceful no-op. Deliberately extracts ONLY resume_scraper() +
# --- resolve_bin() (never the three callee functions) to reproduce that real
# --- ordering, unlike case 9c which is not testing this class.
if [ -z "$RESUME_FN" ] || [ -z "$RESOLVE_BIN_FN" ]; then
  fail "case 9g: could not extract resume_scraper()/resolve_bin() from $DEPLOY_SCRIPT"
else
  FAKEBIN9E="$(mktemp -d)"
  fake_pm2_recorder "$FAKEBIN9E"
  CALLLOG9E="$(mktemp)"
  REL9E="$(mktemp -d)"
  mkdir -p "$REL9E/scraper/node_modules/tsx/dist"
  : > "$REL9E/scraper/node_modules/tsx/dist/cli.mjs"
  mkdir -p "$REL9E/scripts"
  : > "$REL9E/scripts/scraper-wake.sh" # a release with the wake wrapper; case 9i covers one without

  (
    eval "$RESOLVE_BIN_FN"
    eval "$RESUME_FN"
    log() { echo "==> $*"; }
    warn() { echo "WARN: $*" >&2; }
    DRY_RUN=0
    RELEASE_DIR="$REL9E"
    SCRAPER_RESUME_TARGET="new"
    PM2_SCRAPER_APP="ipodhan-scraper"
    PYTHON_BIN_PATH="/tmp/fake-venv-9g/bin/python"
    SLOT="staging"
    PATH="$FAKEBIN9E:$PATH"
    export PM2_CALL_LOG="$CALLLOG9E"
    resume_scraper
    echo "RESUME_SCRAPER_EXIT=$?"
  ) >/tmp/deploy-test-9g.log 2>&1

  if grep -q 'command not found' /tmp/deploy-test-9g.log; then
    fail "case 9g: resume_scraper() called an undefined function ('command not found' — #1007 class); see /tmp/deploy-test-9g.log"
    cat /tmp/deploy-test-9g.log
  elif ! grep -q 'RESUME_SCRAPER_EXIT=0' /tmp/deploy-test-9g.log; then
    fail "case 9g: resume_scraper() did not return 0 when its callees are undefined; see /tmp/deploy-test-9g.log"
    cat /tmp/deploy-test-9g.log
  elif ! grep -q 'preflight_scraper_wake is not defined yet' /tmp/deploy-test-9g.log \
    || ! grep -q 'install_scraper_cron is not defined yet' /tmp/deploy-test-9g.log \
    || ! grep -q 'install_staging_window_cron is not defined yet' /tmp/deploy-test-9g.log; then
    fail "case 9g: resume_scraper() did not warn plainly that the three functions are not defined yet; see /tmp/deploy-test-9g.log"
    cat /tmp/deploy-test-9g.log
  else
    pass "case 9g: resume_scraper() degrades to an accurate warn (never 'command not found') when it fires before preflight_scraper_wake/install_scraper_cron/install_staging_window_cron are defined (#1007)"
  fi

  rm -rf "$FAKEBIN9E" "$REL9E"
  rm -f "$CALLLOG9E"
fi

# --- Case 9h (#804): preflight_scraper_wake() calls fatal() (an `exit 1`) ---
# --- internally. Called directly (not in a subshell) from inside resume_-
# --- scraper()'s `if ! preflight_scraper_wake ...; then warn`, that exit
# --- propagates out of the EXIT trap and replaces the deploy's real exit
# --- code — exactly the outcome the comment above the call says it avoids.
# --- Forces preflight_scraper_wake to hit its fatal() branch (a scraper-wake.
# --- sh that is not executable) and asserts resume_scraper still returns 0
# --- (soft-failure preserved) with the intended WARN, never a hard abort.
PREFLIGHT_FN="$(sed -n '/^preflight_scraper_wake()/,/^}/p' "$DEPLOY_SCRIPT")"
if [ -z "$RESUME_FN" ] || [ -z "$RESOLVE_BIN_FN" ] || [ -z "$PREFLIGHT_FN" ]; then
  fail "case 9h: could not extract resume_scraper()/resolve_bin()/preflight_scraper_wake() from $DEPLOY_SCRIPT"
else
  FAKEBIN9F="$(mktemp -d)"
  fake_pm2_recorder "$FAKEBIN9F"
  CALLLOG9F="$(mktemp)"
  REL9F="$(mktemp -d)"
  mkdir -p "$REL9F/scraper/node_modules/tsx/dist" "$REL9F/scripts"
  : > "$REL9F/scraper/node_modules/tsx/dist/cli.mjs"
  # Deliberately NOT executable — the exact condition preflight_scraper_wake
  # hits its first fatal() branch on ("is missing or not executable").
  : > "$REL9F/scripts/scraper-wake.sh"
  # install_scraper_cron/install_staging_window_cron are intentionally left
  # undefined here too (case 9g already proves that guard); this case isolates
  # #804 by stubbing crontab absent so it hits the same "not defined yet" warn
  # path and never masks whether resume_scraper's own exit code survived.

  (
    eval "$RESOLVE_BIN_FN"
    eval "$PREFLIGHT_FN"
    eval "$RESUME_FN"
    log() { echo "==> $*"; }
    warn() { echo "WARN: $*" >&2; }
    fatal() { echo "FATAL: $*" >&2; exit 1; }
    DRY_RUN=0
    RELEASE_DIR="$REL9F"
    SCRAPER_RESUME_TARGET="new"
    PM2_SCRAPER_APP="ipodhan-scraper"
    PYTHON_BIN_PATH="/tmp/fake-venv-9h/bin/python"
    SLOT="staging"
    PATH="$FAKEBIN9F:$PATH"
    export PM2_CALL_LOG="$CALLLOG9F"
    resume_scraper
    echo "RESUME_SCRAPER_EXIT=$?"
  ) >/tmp/deploy-test-9h.log 2>&1

  if ! grep -q 'RESUME_SCRAPER_EXIT=0' /tmp/deploy-test-9h.log; then
    fail "case 9h: resume_scraper() did not return 0 when preflight_scraper_wake() hit its fatal() branch (#804 — the soft-failure wrapper is not actually soft); see /tmp/deploy-test-9h.log"
    cat /tmp/deploy-test-9h.log
  elif ! grep -q 'the wake wrapper cannot run from' /tmp/deploy-test-9h.log; then
    fail "case 9h: resume_scraper() did not print its intended WARN when preflight_scraper_wake() failed; see /tmp/deploy-test-9h.log"
    cat /tmp/deploy-test-9h.log
  else
    pass "case 9h: resume_scraper() stays a soft failure (warns, returns 0) when preflight_scraper_wake() hits its fatal() branch, instead of that exit replacing the deploy's real exit code (#804)"
  fi

  rm -rf "$FAKEBIN9F" "$REL9F"
  rm -f "$CALLLOG9F"
fi

# --- Case 9d: rollback_start_web()'s REAL path — the AUTO-ROLLBACK web -----
# --- pm2 start (T-327F extracted this out of the inline rollback block so --
# --- it is testable the same way as restart_pm2/resume_scraper) -----------
ROLLBACK_FN="$(sed -n '/^rollback_start_web()/,/^}/p' "$DEPLOY_SCRIPT")"
if [ -z "$ROLLBACK_FN" ] || [ -z "$RESOLVE_BIN_FN" ]; then
  fail "case 9d: could not extract rollback_start_web()/resolve_bin() from $DEPLOY_SCRIPT — function renamed?"
else
  FAKEBIN9D="$(mktemp -d)"
  fake_pm2_recorder "$FAKEBIN9D"
  CALLLOG9D="$(mktemp)"
  REL9D="$(mktemp -d)"
  mkdir -p "$REL9D/web/node_modules/next/dist/bin"
  : > "$REL9D/web/node_modules/next/dist/bin/next"

  (
    eval "$RESOLVE_BIN_FN"
    eval "$ROLLBACK_FN"
    eval "$RUN_WITH_ENV_FN"; WEB_ENV_FILE="$WEB_ENV_9X"
    log() { echo "==> $*"; }
    warn() { echo "WARN: $*" >&2; }
    DRY_RUN=0
    PREVIOUS_RELEASE="$REL9D"
    PM2_WEB_APP="ipodhan-web"
    DEPLOY_WEB_INSTANCES=2
    SLOT="staging" # item 01 slice s5a: rollback_start_web() reads $SLOT for DEPLOY_SLOT="$SLOT"
    PATH="$FAKEBIN9D:$PATH"
    export PM2_CALL_LOG="$CALLLOG9D"
    rollback_start_web
  ) >/tmp/deploy-test-9d.log 2>&1

  TZ_COUNT9D="$(grep -c '^TZ=UTC$' "$CALLLOG9D" 2>/dev/null || echo 0)"
  SLOT_COUNT9D="$(grep -c '^DEPLOY_SLOT=staging$' "$CALLLOG9D" 2>/dev/null || echo 0)"
  if [ "$TZ_COUNT9D" = "1" ] && [ "$SLOT_COUNT9D" = "1" ] && grep -q -- "--name ipodhan-web" "$CALLLOG9D"; then
    pass "case 9d: rollback_start_web() REAL (non-dry-run) path sets TZ=UTC and DEPLOY_SLOT on the rollback web pm2 start"
  else
    fail "case 9d: rollback_start_web() REAL path did not set TZ=UTC/DEPLOY_SLOT on the rollback web pm2 start (tz_count=$TZ_COUNT9D, slot_count=$SLOT_COUNT9D)"
    cat "$CALLLOG9D" 2>/dev/null
    cat /tmp/deploy-test-9d.log
  fi

  rm -rf "$FAKEBIN9D" "$REL9D"
  rm -f "$CALLLOG9D"
fi

# --- Case 11: T-311F HARD finding — assert_pm2_logrotate_installed() must ---
# --- actually distinguish an installed pm2-logrotate module from an -------
# --- absent one. The original predicate (`pm2 conf pm2-logrotate`) exits 0 -
# --- REGARDLESS of install state (verified read-only on the real box where -
# --- the module is genuinely absent), so it could never warn. This ---------
# --- extracts the function in isolation (same pattern as case 8b) and -----
# --- stubs `pm2 jlist` to both shapes: absent (must WARN) and present -----
# --- (must log installed, no warn). -----------------------------------------
ASSERT_FN="$(sed -n '/^assert_pm2_logrotate_installed()/,/^}/p' "$DEPLOY_SCRIPT")"
if [ -z "$ASSERT_FN" ]; then
  fail "case 11: could not extract assert_pm2_logrotate_installed() from $DEPLOY_SCRIPT — function renamed?"
else
  FAKEBIN11="$(mktemp -d)"

  # --- 11a: module ABSENT — pm2 jlist has no pm2-logrotate entry -----------
  cat > "$FAKEBIN11/pm2" <<'EOSCRIPT'
#!/usr/bin/env bash
if [ "$1" = "jlist" ]; then
  printf '[{"name":"ipodhan-web","pm2_env":{"status":"online"}}]'
  exit 0
fi
exit 1
EOSCRIPT
  chmod +x "$FAKEBIN11/pm2"

  (
    eval "$ASSERT_FN"
    log() { echo "==> $*"; }
    warn() { echo "WARN: $*" >&2; }
    DRY_RUN=0
    PATH="$FAKEBIN11:$PATH"
    assert_pm2_logrotate_installed
  ) >/tmp/deploy-test-11a.log 2>&1

  if grep -q 'WARN:.*pm2-logrotate module NOT installed' /tmp/deploy-test-11a.log; then
    pass "case 11a: absent pm2-logrotate module produces a WARN (predicate actually fires)"
  else
    fail "case 11a: expected a 'pm2-logrotate module NOT installed' WARN when the module is absent"
    cat /tmp/deploy-test-11a.log
  fi
  if grep -q 'installed and configured\|pm2-logrotate: installed (' /tmp/deploy-test-11a.log && ! grep -q 'WARN' /tmp/deploy-test-11a.log; then
    fail "case 11a: logged 'installed' with no WARN even though the module is absent — the false-green regression"
  else
    pass "case 11a: did not falsely log 'installed' while the module is absent"
  fi

  # --- 11b: module PRESENT — pm2 jlist has a pm2-logrotate entry -----------
  cat > "$FAKEBIN11/pm2" <<'EOSCRIPT'
#!/usr/bin/env bash
if [ "$1" = "jlist" ]; then
  printf '[{"name":"ipodhan-web","pm2_env":{"status":"online"}},{"name":"pm2-logrotate","pm2_env":{"status":"online"}}]'
  exit 0
fi
exit 1
EOSCRIPT
  chmod +x "$FAKEBIN11/pm2"

  (
    eval "$ASSERT_FN"
    log() { echo "==> $*"; }
    warn() { echo "WARN: $*" >&2; }
    DRY_RUN=0
    PATH="$FAKEBIN11:$PATH"
    assert_pm2_logrotate_installed
  ) >/tmp/deploy-test-11b.log 2>&1

  if grep -q 'pm2-logrotate: installed' /tmp/deploy-test-11b.log; then
    pass "case 11b: present pm2-logrotate module logs 'installed', not a WARN"
  else
    fail "case 11b: expected 'pm2-logrotate: installed' when the module IS present"
    cat /tmp/deploy-test-11b.log
  fi
  if grep -q 'WARN' /tmp/deploy-test-11b.log; then
    fail "case 11b: unexpected WARN when the module IS present"
    cat /tmp/deploy-test-11b.log
  else
    pass "case 11b: no WARN when the module is present"
  fi

  rm -rf "$FAKEBIN11"
fi

# --- Case 12: T-311F MEDIUM — report_wired_jobs() emits one deploy-time ----
# --- log line per job T-311 wired into the one-shot cycle, read from the ---
# --- committed tree via `git show`, so the reader does not have to trust ---
# --- source comments to know what actually runs in prod. -------------------
for job_case12 in "duplicateSweep" "stageReconciler" "primarySourceDiscovery"; do
  if grep -q "job wired: $job_case12" /tmp/deploy-test-1.log; then
    pass "case 12: deploy log reports '$job_case12' as wired"
  else
    fail "case 12: expected a 'job wired: $job_case12' line in the deploy log"
    cat /tmp/deploy-test-1.log
  fi
done

# --- Case 13: T-321 — report_wired_jobs() must NEVER silently exit the -----
# --- whole deploy over a §GATE'd flag that is legitimately ABSENT from -----
# --- both env files (its normal off state, owner-gated-feature-flags.md). --
# --- Reproduces the real incident: `deploy-linux.yml` failed 4/4 runs with -
# --- "Process completed with exit code 1" and ZERO error message, right ----
# --- after logging "job wired: duplicateSweep" and before the next job -----
# --- line — because under `set -euo pipefail`, `grep` finding no match in --
# --- the ENABLE_STAGE_RECONCILER lookup made the whole pipeline (and the --
# --- variable assignment reading it) fail, which `set -e` treated as a -----
# --- fatal script error. This extracts report_wired_jobs() in isolation ----
# --- (same pattern as case 11) with NON-dry-run env files that genuinely ---
# --- omit both gated flags, under the SAME `set -euo pipefail` the real ----
# --- script runs under, and asserts the function completes AND reports all-
# --- three jobs instead of vanishing after the first.
REPORT_FN="$(sed -n '/^report_wired_jobs()/,/^}/p' "$DEPLOY_SCRIPT")"
if [ -z "$REPORT_FN" ]; then
  fail "case 13: could not extract report_wired_jobs() from $DEPLOY_SCRIPT — function renamed?"
else
  ENVDIR13="$(mktemp -d)"
  # Neither env file mentions the gated flags at all — their real off-state.
  echo "SOME_OTHER_KEY=1" > "$ENVDIR13/scraper.env"
  echo "SOME_OTHER_KEY=1" > "$ENVDIR13/web.env.local"

  set +e
  (
    set -euo pipefail
    eval "$REPORT_FN"
    log() { echo "==> $*"; }
    warn() { echo "WARN: $*" >&2; }
    DRY_RUN=0
    REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
    SHA="$(cd "$REPO_ROOT" && git rev-parse HEAD)"
    SHORT_SHA="${SHA:0:7}"
    SCRAPER_ENV_FILE="$ENVDIR13/scraper.env"
    WEB_ENV_FILE="$ENVDIR13/web.env.local"
    report_wired_jobs
  ) >/tmp/deploy-test-13.log 2>&1
  RC13=$?
  set -e

  if [ "$RC13" -ne 0 ]; then
    fail "case 13: report_wired_jobs() exited non-zero ($RC13) when a §GATE'd flag was legitimately absent from both env files — the T-321 silent-exit regression"
    cat /tmp/deploy-test-13.log
  else
    pass "case 13: report_wired_jobs() completes when a §GATE'd flag is absent from both env files"
  fi

  for job_case13 in "duplicateSweep" "stageReconciler" "primarySourceDiscovery"; do
    if grep -q "job wired: $job_case13" /tmp/deploy-test-13.log; then
      pass "case 13: reports '$job_case13' as wired even with gated flags absent"
    else
      fail "case 13: missing 'job wired: $job_case13' — report_wired_jobs() likely exited early (T-321 class)"
      cat /tmp/deploy-test-13.log
    fi
  done

  if grep -q "flag ENABLE_STAGE_RECONCILER=unset" /tmp/deploy-test-13.log; then
    pass "case 13: absent flag reports 'unset', not a crash"
  else
    fail "case 13: expected 'flag ENABLE_STAGE_RECONCILER=unset' in the report"
    cat /tmp/deploy-test-13.log
  fi

  rm -rf "$ENVDIR13"
fi

# --- Case 13b: #259 negative — a job name that appears ONLY inside a ------
# --- comment (never in a real `runStep(cycleId, 'job', triggerX)` or ------
# --- legacy `await triggerX()` call) MUST be reported NOT wired. Proves ---
# --- the substance check isn't fooled by a mention in prose, and that a ---
# --- genuinely-wired sibling job in the same file still reports wired. ----
if [ -z "$REPORT_FN" ]; then
  fail "case 13b: could not extract report_wired_jobs() from $DEPLOY_SCRIPT — function renamed?"
else
  set +e
  (
    set -euo pipefail
    eval "$REPORT_FN"
    log() { echo "==> $*"; }
    warn() { echo "WARN: $*" >&2; }
    DRY_RUN=1
    SHORT_SHA="deadbee"
    SHA="deadbee"
    REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
    # Shadow `git` so report_wired_jobs() (which shells out to
    # `git show "$SHA:scraper/src/index.ts"`) reads this synthetic file
    # instead of the real committed tree.
    git() {
      if [ "$1" = "show" ]; then
        cat <<'IDXEOF'
      // duplicateSweep used to run via runStep(cycleId, 'duplicateSweep', triggerDuplicateSweep)
      // but that call was removed below - only this comment still names it.
      await runStep(cycleId, 'stageReconciler', triggerStageReconciler);
      await runStep(cycleId, 'primarySourceDiscovery', triggerPrimarySourceDiscovery);
IDXEOF
      fi
    }
    report_wired_jobs
  ) >/tmp/deploy-test-13b.log 2>&1
  RC13B=$?
  set -e

  if [ "$RC13B" -ne 0 ]; then
    fail "case 13b: report_wired_jobs() exited non-zero ($RC13B) on a comment-only mention — should warn, not crash"
    cat /tmp/deploy-test-13b.log
  fi

  if grep -q "job NOT wired: duplicateSweep" /tmp/deploy-test-13b.log; then
    pass "case 13b: a job mentioned only in a comment is reported NOT wired"
  else
    fail "case 13b: expected 'job NOT wired: duplicateSweep' when the only mention is a comment"
    cat /tmp/deploy-test-13b.log
  fi

  if grep -q "job wired: stageReconciler" /tmp/deploy-test-13b.log; then
    pass "case 13b: a genuinely-wired sibling job in the same file still reports wired"
  else
    fail "case 13b: expected 'job wired: stageReconciler' for a genuinely wired sibling job"
    cat /tmp/deploy-test-13b.log
  fi
fi

# --- Case 13c: #264 round 2 negative — a `runStep(...)` call sitting -------
# --- entirely inside a `/* ... */` block comment MUST be reported NOT ------
# --- wired, even though the substance check in 13b already excludes bare ---
# --- `//` mentions. Proves the block-comment strip actually deletes the ----
# --- commented-out call rather than leaving it visible to the matcher. -----
if [ -z "$REPORT_FN" ]; then
  fail "case 13c: could not extract report_wired_jobs() from $DEPLOY_SCRIPT — function renamed?"
else
  set +e
  (
    set -euo pipefail
    eval "$REPORT_FN"
    log() { echo "==> $*"; }
    warn() { echo "WARN: $*" >&2; }
    DRY_RUN=1
    SHORT_SHA="deadbee"
    SHA="deadbee"
    REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
    git() {
      if [ "$1" = "show" ]; then
        cat <<'IDXEOF'
      /*
      await runStep(cycleId, 'duplicateSweep', triggerDuplicateSweep);
      */
      await runStep(cycleId, 'stageReconciler', triggerStageReconciler);
      await runStep(cycleId, 'primarySourceDiscovery', triggerPrimarySourceDiscovery);
IDXEOF
      fi
    }
    report_wired_jobs
  ) >/tmp/deploy-test-13c.log 2>&1
  RC13C=$?
  set -e

  if [ "$RC13C" -ne 0 ]; then
    fail "case 13c: report_wired_jobs() exited non-zero ($RC13C) on a block-comment-only mention — should warn, not crash"
    cat /tmp/deploy-test-13c.log
  fi

  if grep -q "job NOT wired: duplicateSweep" /tmp/deploy-test-13c.log; then
    pass "case 13c: a job mentioned only inside a /* */ block comment is reported NOT wired"
  else
    fail "case 13c: expected 'job NOT wired: duplicateSweep' when the only mention is inside a block comment"
    cat /tmp/deploy-test-13c.log
  fi

  if grep -q "job wired: stageReconciler" /tmp/deploy-test-13c.log; then
    pass "case 13c: a genuinely-wired sibling job outside the block comment still reports wired"
  else
    fail "case 13c: expected 'job wired: stageReconciler' for a genuinely wired sibling job"
    cat /tmp/deploy-test-13c.log
  fi
fi

# --- Case 13d: #264 round 2 negative — a `runStep(...)` call appearing -----
# --- only after a trailing `// ...` comment marker on the SAME line as -----
# --- real code MUST be reported NOT wired. 13b already covers a line that --
# --- IS a comment start-to-end; this covers a line that has real code -----
# --- BEFORE the `//`, which the old "drop whole-comment lines" filter -----
# --- could not catch. -------------------------------------------------------
if [ -z "$REPORT_FN" ]; then
  fail "case 13d: could not extract report_wired_jobs() from $DEPLOY_SCRIPT — function renamed?"
else
  set +e
  (
    set -euo pipefail
    eval "$REPORT_FN"
    log() { echo "==> $*"; }
    warn() { echo "WARN: $*" >&2; }
    DRY_RUN=1
    SHORT_SHA="deadbee"
    SHA="deadbee"
    REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
    git() {
      if [ "$1" = "show" ]; then
        cat <<'IDXEOF'
      noOpMarker(); // await runStep(cycleId, 'duplicateSweep', triggerDuplicateSweep);
      await runStep(cycleId, 'stageReconciler', triggerStageReconciler);
      await runStep(cycleId, 'primarySourceDiscovery', triggerPrimarySourceDiscovery);
IDXEOF
      fi
    }
    report_wired_jobs
  ) >/tmp/deploy-test-13d.log 2>&1
  RC13D=$?
  set -e

  if [ "$RC13D" -ne 0 ]; then
    fail "case 13d: report_wired_jobs() exited non-zero ($RC13D) on a trailing-comment-only mention — should warn, not crash"
    cat /tmp/deploy-test-13d.log
  fi

  if grep -q "job NOT wired: duplicateSweep" /tmp/deploy-test-13d.log; then
    pass "case 13d: a job mentioned only after a trailing // comment is reported NOT wired"
  else
    fail "case 13d: expected 'job NOT wired: duplicateSweep' when the only mention trails a // comment"
    cat /tmp/deploy-test-13d.log
  fi

  if grep -q "job wired: stageReconciler" /tmp/deploy-test-13d.log; then
    pass "case 13d: a genuinely-wired sibling job on its own line still reports wired"
  else
    fail "case 13d: expected 'job wired: stageReconciler' for a genuinely wired sibling job"
    cat /tmp/deploy-test-13d.log
  fi
fi

# --- Case 13e: #264 round 2 positive — a genuinely-wired call whose --------
# --- argument list contains a `https://` URL must NOT be truncated by the --
# --- trailing-`//`-comment strip (13d) and must still report wired. --------
# --- Guards against a naive `s://.*$::` that would truncate the real call -
# --- at the first `//` inside the URL. -------------------------------------
if [ -z "$REPORT_FN" ]; then
  fail "case 13e: could not extract report_wired_jobs() from $DEPLOY_SCRIPT — function renamed?"
else
  set +e
  (
    set -euo pipefail
    eval "$REPORT_FN"
    log() { echo "==> $*"; }
    warn() { echo "WARN: $*" >&2; }
    DRY_RUN=1
    SHORT_SHA="deadbee"
    SHA="deadbee"
    REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
    git() {
      if [ "$1" = "show" ]; then
        cat <<'IDXEOF'
      await runStep(cycleId, 'duplicateSweep', triggerDuplicateSweep); // notifies https://hooks.example.com/x
      await runStep(cycleId, 'stageReconciler', triggerStageReconciler);
      await runStep(cycleId, 'primarySourceDiscovery', triggerPrimarySourceDiscovery);
IDXEOF
      fi
    }
    report_wired_jobs
  ) >/tmp/deploy-test-13e.log 2>&1
  RC13E=$?
  set -e

  if [ "$RC13E" -ne 0 ]; then
    fail "case 13e: report_wired_jobs() exited non-zero ($RC13E) on a call with a https:// trailing comment"
    cat /tmp/deploy-test-13e.log
  fi

  if grep -q "job wired: duplicateSweep" /tmp/deploy-test-13e.log; then
    pass "case 13e: a real call followed by a https:// trailing comment still reports wired"
  else
    fail "case 13e: expected 'job wired: duplicateSweep' — the https:// comment strip must not truncate the real call"
    cat /tmp/deploy-test-13e.log
  fi
fi

# --- Case 13f: #264 round 2 positive — a `runStep(...)` call wrapped -------
# --- across multiple lines (the job name and the callback on separate ------
# --- lines) must still report wired once newlines are collapsed. -----------
if [ -z "$REPORT_FN" ]; then
  fail "case 13f: could not extract report_wired_jobs() from $DEPLOY_SCRIPT — function renamed?"
else
  set +e
  (
    set -euo pipefail
    eval "$REPORT_FN"
    log() { echo "==> $*"; }
    warn() { echo "WARN: $*" >&2; }
    DRY_RUN=1
    SHORT_SHA="deadbee"
    SHA="deadbee"
    REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
    git() {
      if [ "$1" = "show" ]; then
        cat <<'IDXEOF'
      await runStep(cycleId, 'duplicateSweep',
        triggerDuplicateSweep);
      await runStep(cycleId, 'stageReconciler', triggerStageReconciler);
      await runStep(cycleId, 'primarySourceDiscovery', triggerPrimarySourceDiscovery);
IDXEOF
      fi
    }
    report_wired_jobs
  ) >/tmp/deploy-test-13f.log 2>&1
  RC13F=$?
  set -e

  if [ "$RC13F" -ne 0 ]; then
    fail "case 13f: report_wired_jobs() exited non-zero ($RC13F) on a call wrapped across lines"
    cat /tmp/deploy-test-13f.log
  fi

  if grep -q "job wired: duplicateSweep" /tmp/deploy-test-13f.log; then
    pass "case 13f: a runStep(...) call wrapped across multiple lines still reports wired"
  else
    fail "case 13f: expected 'job wired: duplicateSweep' for a call wrapped across lines"
    cat /tmp/deploy-test-13f.log
  fi
fi

# --- Case 13g: #264 round 2 positive — a `runStep(...)` call whose third --
# --- argument is an inline arrow wrapping the trigger call (the real form -
# --- used by the `heartbeat` step at index.ts:434) must still report -------
# --- wired, despite the extra nested `()` the arrow introduces. ------------
if [ -z "$REPORT_FN" ]; then
  fail "case 13g: could not extract report_wired_jobs() from $DEPLOY_SCRIPT — function renamed?"
else
  set +e
  (
    set -euo pipefail
    eval "$REPORT_FN"
    log() { echo "==> $*"; }
    warn() { echo "WARN: $*" >&2; }
    DRY_RUN=1
    SHORT_SHA="deadbee"
    SHA="deadbee"
    REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
    git() {
      if [ "$1" = "show" ]; then
        cat <<'IDXEOF'
      await runStep(cycleId, 'duplicateSweep', async () => triggerDuplicateSweep());
      await runStep(cycleId, 'stageReconciler', triggerStageReconciler);
      await runStep(cycleId, 'primarySourceDiscovery', triggerPrimarySourceDiscovery);
IDXEOF
      fi
    }
    report_wired_jobs
  ) >/tmp/deploy-test-13g.log 2>&1
  RC13G=$?
  set -e

  if [ "$RC13G" -ne 0 ]; then
    fail "case 13g: report_wired_jobs() exited non-zero ($RC13G) on an arrow-wrapped call"
    cat /tmp/deploy-test-13g.log
  fi

  if grep -q "job wired: duplicateSweep" /tmp/deploy-test-13g.log; then
    pass "case 13g: a runStep(...) call wrapping the trigger in an arrow function still reports wired"
  else
    fail "case 13g: expected 'job wired: duplicateSweep' for an arrow-wrapped call"
    cat /tmp/deploy-test-13g.log
  fi
fi

# --- Case 14: T-321F — ERR trap must fire inside FUNCTION bodies too -------
# --- (checker finding: `set -euo pipefail` w/o `-E` does not inherit the ---
# --- ERR trap into functions/subshells/command substitutions, so the exact -
# --- class of bug that caused the real T-321 incident — an unguarded -------
# --- failing pipeline inside a function — would NOT have been named by the -
# --- "name-the-failure" backstop). Extracts the real prelude (the ----------
# --- `set -Eeuo pipefail` line through `trap on_deploy_error ERR`) straight
# --- from deploy-linux.sh so this test tracks the real script, then defines
# --- a function with an unguarded failing pipeline (same shape as the -----
# --- report_wired_jobs() bug) and asserts the FATAL line names the failing -
# --- line + command. RED/GREEN proof (manual, not asserted in-test): -------
# --- deleting `trap on_deploy_error ERR` from deploy-linux.sh turns this ---
# --- case RED (rc=0, no FATAL); restoring it turns the suite GREEN again. --
PRELUDE14="$(sed -n '/^set -Eeuo pipefail$/,/^trap on_deploy_error ERR$/p' "$DEPLOY_SCRIPT")"
if [ -z "$PRELUDE14" ]; then
  fail "case 14: could not extract the 'set -Eeuo pipefail' / trap prelude from $DEPLOY_SCRIPT — did the ERR-trap setup move or lose -E?"
else
  set +e
  (
    eval "$PRELUDE14"
    fn_with_unguarded_pipeline_case14() {
      local x
      x="$(grep '^NOPE=' /dev/null | tail -n1 | cut -d= -f2-)"
      echo "unreachable: $x"
    }
    fn_with_unguarded_pipeline_case14
  ) >/tmp/deploy-test-14.log 2>&1
  RC14=$?
  set -e

  if [ "$RC14" -eq 0 ]; then
    fail "case 14: fn_with_unguarded_pipeline_case14() exited 0 — the unguarded failing pipeline was not caught at all"
    cat /tmp/deploy-test-14.log
  elif grep -Eq '^FATAL: .*:[0-9]+ failed running:.*\(exit [0-9]+\)$' /tmp/deploy-test-14.log; then
    pass "case 14: ERR trap fires inside a function body and names the failing line + command"
  else
    fail "case 14: function-scoped failure exited non-zero but printed NO well-formed 'FATAL: <file>:<line> failed running: <cmd> (exit <n>)' line (the T-321F checker finding — trap not inherited without -E)"
    cat /tmp/deploy-test-14.log
  fi
fi

# --- Case 15: T-321F sibling — verify_public_health()'s PORT= lookup must --
# --- NOT silently exit the deploy when $WEB_ENV_FILE genuinely omits -------
# --- PORT= (the same class as case 13/report_wired_jobs(): a --------------
# --- grep|tail|cut pipeline with no match fails under pipefail even though -
# --- the very next line reads `${port:-3000}`, proving absence was always -
# --- meant to fall through to the default, not crash). Extracts the exact -
# --- port-assignment line from verify_public_health() and evals it --------
# --- standalone under the real `set -euo pipefail`.
PORT_LINE15="$(sed -n 's/^  local port; //p' "$DEPLOY_SCRIPT" | grep '^port=')"
if [ -z "$PORT_LINE15" ]; then
  fail "case 15: could not extract the PORT= lookup line from verify_public_health() in $DEPLOY_SCRIPT — line renamed/moved?"
else
  ENVDIR15="$(mktemp -d)"
  echo "SOME_OTHER_KEY=1" > "$ENVDIR15/web.env.local"   # no PORT= line at all — its normal off-state

  set +e
  (
    set -euo pipefail
    WEB_ENV_FILE="$ENVDIR15/web.env.local"
    eval "$PORT_LINE15"
    echo "port=[${port:-3000}]"
  ) >/tmp/deploy-test-15.log 2>&1
  RC15=$?
  set -e

  if [ "$RC15" -ne 0 ]; then
    fail "case 15: PORT= lookup exited non-zero ($RC15) when PORT= was absent from web.env.local — the T-321F sibling silent-exit"
    cat /tmp/deploy-test-15.log
  else
    pass "case 15: PORT= lookup completes when PORT= is absent from web.env.local"
  fi

  if grep -q '^port=\[3000\]$' /tmp/deploy-test-15.log; then
    pass "case 15: absent PORT= falls through to the 3000 default, not a crash"
  else
    fail "case 15: expected 'port=[3000]' (the \${port:-3000} default) in the output"
    cat /tmp/deploy-test-15.log
  fi

  rm -rf "$ENVDIR15"
fi

# --- Case 16: W-111/W-112 — scraper Python deps (pdfplumber/pypdfium2/ -----
# --- rapidocr-onnxruntime) are installed into a deploy-managed venv        -
# --- BEFORE the scraper is (re)started, and every REAL scraper pm2 start  -
# --- pins PYTHON_BIN to that venv. SOURCE-level assertion (same shape as  -
# --- case 9e): a dry-run-log-string check would prove nothing about the  --
# --- REAL 'pip install' / 'pm2 start' invocations actually carrying      --
# --- these — assert the shape directly against the script source:       --
# ---   (i)  the venv's real 'pip install -r requirements.txt' line      ---
# ---        exists and comes BEFORE restart_pm2()'s real (non-dry-run)  ---
# ---        scraper pm2 start line, and                                 ---
# ---   (ii) EVERY real (non-dry-run) scraper pm2 start line — both      ---
# ---        restart_pm2()'s and resume_scraper()'s — carries PYTHON_BIN=. -
# --- Red-then-green: deleting the pip-install line or either PYTHON_BIN= -
# --- assignment from deploy-linux.sh flips this case to FAIL.
# Item 7 slice 1: the scraper's pm2 start now invokes scripts/scraper-wake.sh
# (the lock-skip + 2h-ceiling wrapper) instead of tsx/dist/cli.mjs directly,
# so the detector below matches on the wrapper. The invariant it guards is
# unchanged: every REAL scraper pm2 start still carries PYTHON_BIN=.
STRIPPED16="$(grep -vE '^[[:space:]]*#' "$DEPLOY_SCRIPT")"
# W-111 round 2: pip is invoked as "<venv>/bin/python -m pip install", never
# "<venv>/bin/pip" (a moved venv's pip shebang would still point at its OLD
# path — see setup_python_venv()'s atomic-swap comment) — match on that
# shape rather than a literal venv-dir variable name.
PIP_INSTALL_LINE16="$(emitn "$STRIPPED16" | grep -n -E '/bin/python" -m pip install .*-r "\$req_file"' | head -1 | cut -d: -f1 || true)"
RESTART_SCRAPER_START_LINE16="$(emitn "$STRIPPED16" | grep -n -E 'pm2 start .*scraper-wake\.sh' | grep -v '\[dry-run\]' | tail -1 | cut -d: -f1 || true)"

if [ -n "$PIP_INSTALL_LINE16" ] && [ -n "$RESTART_SCRAPER_START_LINE16" ] && [ "$PIP_INSTALL_LINE16" -lt "$RESTART_SCRAPER_START_LINE16" ]; then
  pass "case 16: venv 'pip install -r requirements.txt' (setup_python_venv) appears before restart_pm2()'s real scraper pm2 start (pip_line=$PIP_INSTALL_LINE16, scraper_start_line=$RESTART_SCRAPER_START_LINE16)"
else
  fail "case 16: expected the venv pip-install step before restart_pm2()'s real scraper pm2 start (pip_line=$PIP_INSTALL_LINE16, scraper_start_line=$RESTART_SCRAPER_START_LINE16)"
fi

SCRAPER_START_LINES16="$(emitn "$STRIPPED16" | grep -n -E 'pm2 start .*scraper-wake\.sh' | grep -v '\[dry-run\]' || true)"
SCRAPER_START_COUNT16="$(emitn "$SCRAPER_START_LINES16" | grep -c . || true)"
SCRAPER_START_WITH_PYTHON_BIN16="$(emitn "$SCRAPER_START_LINES16" | grep -c 'PYTHON_BIN=' || true)"
SCRAPER_START_COUNT16="${SCRAPER_START_COUNT16:-0}"
SCRAPER_START_WITH_PYTHON_BIN16="${SCRAPER_START_WITH_PYTHON_BIN16:-0}"

if [ "$SCRAPER_START_COUNT16" -ge 2 ] && [ "$SCRAPER_START_COUNT16" = "$SCRAPER_START_WITH_PYTHON_BIN16" ]; then
  pass "case 16: every real (non-dry-run) scraper pm2 start carries PYTHON_BIN=... ($SCRAPER_START_WITH_PYTHON_BIN16/$SCRAPER_START_COUNT16 lines)"
else
  fail "case 16: expected every real scraper pm2 start to carry PYTHON_BIN=... (found $SCRAPER_START_WITH_PYTHON_BIN16/$SCRAPER_START_COUNT16 real scraper start lines with it)"
fi

# --- Case 17: W-111 round 2 hole 1 — pinned constraints file is installed -
# --- alongside requirements.txt (pip -c), so an unpinned transitive       -
# --- (numpy/onnxruntime/opencv-python/...) can't silently drift on a      -
# --- fresh venv build the way the direct rapidocr pin already guards      -
# --- against (W-112). Source-level: same shape as case 16.
if emitn "$STRIPPED16" | grep -q -E '/bin/python" -m pip install .*-r "\$req_file" -c "\$constraints_file"'; then
  pass "case 17: pip install passes both -r \$req_file and -c \$constraints_file (transitive deps pinned)"
else
  fail "case 17: expected the pip install line to pass -r \$req_file -c \$constraints_file"
fi

if [ -f "$SCRIPT_DIR/../../scraper/scripts/requirements-constraints.txt" ]; then
  pass "case 17: scraper/scripts/requirements-constraints.txt exists"
else
  fail "case 17: expected scraper/scripts/requirements-constraints.txt to exist"
fi

# --- Case 18: W-111 round 2 hole 2 — import smoke check runs before the ---
# --- venv is swapped in, and covers every third-party module the         -
# --- extractor scripts actually import.
SMOKE_LINE18="$(emitn "$STRIPPED16" | grep -n 'import pdfplumber' | head -1 | cut -d: -f1 || true)"
SWAP_LINE18="$(emitn "$STRIPPED16" | grep -n 'mv "\$new_dir" "\$PYTHON_VENV_DIR"' | head -1 | cut -d: -f1 || true)"
if [ -n "$SMOKE_LINE18" ] && [ -n "$SWAP_LINE18" ] && [ "$SMOKE_LINE18" -lt "$SWAP_LINE18" ]; then
  pass "case 18: import smoke check (line $SMOKE_LINE18) runs before the venv swap (line $SWAP_LINE18)"
else
  fail "case 18: expected the import smoke check before the venv swap (smoke_line=$SMOKE_LINE18, swap_line=$SWAP_LINE18)"
fi

for mod in pdfplumber pypdfium2 rapidocr_onnxruntime onnxruntime cv2 numpy; do
  if emitn "$STRIPPED16" | grep -q "import $mod"; then
    pass "case 18: smoke check imports '$mod'"
  else
    fail "case 18: expected the smoke check to import '$mod'"
  fi
done

if emitn "$STRIPPED16" | grep -q 'PINNED_RAPIDOCR_VERSION'; then
  pass "case 18: smoke check asserts the installed rapidocr-onnxruntime version against requirements.txt's own pin"
else
  fail "case 18: expected the smoke check to cross-check the installed rapidocr-onnxruntime version"
fi

# --- Case 19: W-111 round 2 hole 3 — the venv is slotted per-$SLOT, so ----
# --- prod and staging never share one build.
if grep -q 'PYTHON_VENV_DIR="\$ROOT/shared/venv/\$SLOT"' "$DEPLOY_SCRIPT"; then
  pass "case 19: PYTHON_VENV_DIR is slotted under \$ROOT/shared/venv/\$SLOT (prod and staging never share a venv)"
else
  fail "case 19: expected PYTHON_VENV_DIR to be slotted as \$ROOT/shared/venv/\$SLOT"
fi

# --- Case 20: W-111 round 2 hole 4 — the venv is built into a sibling -----
# --- '.new' dir and swapped only after a clean smoke test; a failed build -
# --- never destroys the last-good venv, and no rm -rf can escape          -
# --- $ROOT/shared/venv/.
if emitn "$STRIPPED16" | grep -q -E 'local new_dir="\$PYTHON_VENV_DIR\.new"'; then
  pass "case 20: setup_python_venv() builds into a sibling '.new' directory"
else
  fail "case 20: expected setup_python_venv() to build into \$PYTHON_VENV_DIR.new"
fi

if emitn "$STRIPPED16" | grep -q -E 'safe_rm_venv_dir\(\)'; then
  pass "case 20: a safe_rm_venv_dir() guard wraps rm -rf calls in the venv build/swap"
else
  fail "case 20: expected a safe_rm_venv_dir() guard around the venv build/swap rm -rf calls"
fi

# The || true matters: a prior case (13/14/15/16 area) leaves top-level
# `set -e` ON for the rest of this script (documented at case 14) — a bare
# assignment whose grep finds NO match (the expected/passing outcome here)
# would otherwise abort the whole test run instead of just yielding empty.
RM_RF_LINES20="$(emitn "$STRIPPED16" | grep -n -E 'rm -rf "\$(new_dir|old_dir)"' || true)"
if [ -z "$RM_RF_LINES20" ]; then
  pass "case 20: no bare 'rm -rf \"\$new_dir\"'/'rm -rf \"\$old_dir\"' outside the safe_rm_venv_dir() guard"
else
  fail "case 20: found bare 'rm -rf' directly on \$new_dir/\$old_dir outside the guard: $RM_RF_LINES20"
fi

# --- Case 21: W-111 round 2 hole 5 — resume_scraper() warns loudly when ---
# --- PYTHON_BIN_PATH is missing/not executable, and still starts the      -
# --- scraper with PYTHON_BIN set (no silent switch to system python).
RESUME_FN_BODY21="$(awk '/^resume_scraper\(\) \{/,/^\}/' "$DEPLOY_SCRIPT")"
if emitn "$RESUME_FN_BODY21" | grep -q -E '\[ ! -x "\$PYTHON_BIN_PATH" \]'; then
  pass "case 21: resume_scraper() checks whether \$PYTHON_BIN_PATH is executable"
else
  fail "case 21: expected resume_scraper() to check [ ! -x \"\$PYTHON_BIN_PATH\" ]"
fi

if emitn "$RESUME_FN_BODY21" | grep -q -E 'warn .*PYTHON_BIN.*venv missing'; then
  pass "case 21: resume_scraper() emits a loud warn naming PYTHON_BIN + 'venv missing' when the venv is absent"
else
  fail "case 21: expected a warn line in resume_scraper() containing PYTHON_BIN and 'venv missing'"
fi

# --- Case 22: W-111 round 3 CRITICAL-1 — setup_python_venv()'s venv swap --
# --- checks BOTH mv calls and never silently returns 0 with no venv at    -
# --- the final path. Reproduces: mv#1 ($PYTHON_VENV_DIR -> $old_dir)      -
# --- succeeds, mv#2 ($new_dir -> $PYTHON_VENV_DIR) fails (ENOSPC/perms)   -
# --- -> old code fell through to safe_rm_venv_dir "$old_dir" || true      -
# --- (unconditional) then an implicit return 0 -> caller believes the    -
# --- venv is healthy while $PYTHON_VENV_DIR has nothing in it. Source-    -
# --- level, same shape as case 16/20: extract setup_python_venv() and      -
# --- assert (i) each mv is guarded (`if ! mv` or `mv ... || {`), (ii) a    -
# --- restore-from-.old path exists, (iii) the function's last non-comment -
# --- line is `return 0`, preceded (within the last few lines) by an        -
# --- explicit -x check on $PYTHON_VENV_DIR/bin/python.
SETUP_FN_BODY22="$(awk '/^setup_python_venv\(\) \{/,/^\}/' "$DEPLOY_SCRIPT")"
if [ -z "$SETUP_FN_BODY22" ]; then
  fail "case 22: could not extract setup_python_venv() from $DEPLOY_SCRIPT — function renamed?"
else
  # (i) both mv calls are guarded, never bare/unchecked.
  if emitn "$SETUP_FN_BODY22" | grep -q -E '(if ! mv "\$PYTHON_VENV_DIR" "\$old_dir"|mv "\$PYTHON_VENV_DIR" "\$old_dir".*\|\|)'; then
    pass "case 22: mv \"\$PYTHON_VENV_DIR\" \"\$old_dir\" is guarded (checked, not bare)"
  else
    fail "case 22: expected mv \"\$PYTHON_VENV_DIR\" \"\$old_dir\" to be guarded (if ! mv ... / mv ... || ...)"
  fi

  if emitn "$SETUP_FN_BODY22" | grep -q -E '(if ! mv "\$new_dir" "\$PYTHON_VENV_DIR"|mv "\$new_dir" "\$PYTHON_VENV_DIR".*\|\|)'; then
    pass "case 22: mv \"\$new_dir\" \"\$PYTHON_VENV_DIR\" is guarded (checked, not bare)"
  else
    fail "case 22: expected mv \"\$new_dir\" \"\$PYTHON_VENV_DIR\" to be guarded (if ! mv ... / mv ... || ...)"
  fi

  # (ii) a restore-from-.old path exists (moves $old_dir back to $PYTHON_VENV_DIR).
  if emitn "$SETUP_FN_BODY22" | grep -q -E 'mv "\$old_dir" "\$PYTHON_VENV_DIR"'; then
    pass "case 22: a restore-from-.old path exists (mv \"\$old_dir\" \"\$PYTHON_VENV_DIR\")"
  else
    fail "case 22: expected a restore path moving \$old_dir back to \$PYTHON_VENV_DIR when the second mv fails"
  fi

  # (iii) the function ends with an explicit `return 0`, only after a final -x check.
  LAST_LINES22="$(emitn "$SETUP_FN_BODY22" | grep -vE '^\s*#|^\s*$' | tail -6 || true)"
  LAST_NONCOMMENT_LINE22="$(emitn "$SETUP_FN_BODY22" | grep -vE '^\s*#|^\s*$' | tail -1 || true)"
  # The extracted body includes the closing '}' as its last awk-matched line;
  # drop it to find the last real statement.
  if [ "$LAST_NONCOMMENT_LINE22" = "}" ]; then
    LAST_NONCOMMENT_LINE22="$(emitn "$SETUP_FN_BODY22" | grep -vE '^\s*#|^\s*$' | tail -2 | head -1 || true)"
  fi

  if [ "$(emit "$LAST_NONCOMMENT_LINE22" | sed -E 's/^\s+|\s+$//g')" = "return 0" ]; then
    pass "case 22: setup_python_venv()'s last non-comment statement is 'return 0'"
  else
    fail "case 22: expected setup_python_venv() to end with an explicit 'return 0', found: '$LAST_NONCOMMENT_LINE22'"
  fi

  if emitn "$LAST_LINES22" | grep -q -E '\[ -x "\$PYTHON_VENV_DIR/bin/python" \]'; then
    pass "case 22: the final 'return 0' is preceded by a -x check on \$PYTHON_VENV_DIR/bin/python"
  else
    fail "case 22: expected a [ -x \"\$PYTHON_VENV_DIR/bin/python\" ] check immediately before the final return 0"
  fi
fi

# --- Case 23: W-111 round 3 MAJOR-2 — the rapidocr-onnxruntime version -----
# --- cross-check is real, not vacuous. rapidocr_onnxruntime has NO         -
# --- __version__ attribute (verified on the VPS + dev laptop 2026-09-04),  -
# --- so the round-2 `getattr(..., "__version__", "")` check always reads  -
# --- an empty string and the mismatch branch never runs. Fix: use          -
# --- importlib.metadata.version(...) and FAIL when it differs from the    -
# --- pin, and FAIL when the pin itself is empty (parsing broke).
if emitn "$STRIPPED16" | grep -q -E 'importlib\.metadata\.version\("rapidocr-onnxruntime"\)'; then
  pass "case 23: smoke check reads the installed version via importlib.metadata.version(), not the (nonexistent) __version__ attribute"
else
  fail "case 23: expected the smoke check to use importlib.metadata.version(\"rapidocr-onnxruntime\") to read the installed version"
fi

EMPTY_PIN_BLOCK23="$(awk '/^if not expected:/,/^actual = /' "$DEPLOY_SCRIPT")"
if emitn "$EMPTY_PIN_BLOCK23" | grep -q 'sys.exit(1)'; then
  pass "case 23: smoke check fails (sys.exit(1)) when the pin (expected) itself is empty/unparsed"
else
  fail "case 23: expected the smoke check to sys.exit(1) when 'expected' (the pin read from requirements.txt) is empty"
fi

if emitn "$STRIPPED16" | grep -q -E 'actual != expected'; then
  pass "case 23: smoke check still compares installed vs pinned version and fails on mismatch"
else
  fail "case 23: expected the smoke check to compare the installed version against the pin and fail on mismatch"
fi

# --- Case 24: W-111 round 3 MAJOR-3 — the smoke check actually exercises --
# --- RapidOCR the way ocr_pages.py uses it, not just a bare import. A      -
# --- bare `import rapidocr_onnxruntime` succeeded on the broken 1.4.4      -
# --- build too (the W-112 outage) — verified today that RapidOCR()        -
# --- construction works on the VPS system python, so the smoke check must -
# --- construct it and check for the private attributes ocr_pages.py       -
# --- actually touches.
OCR_PAGES24="$SCRIPT_DIR/../../scraper/scripts/ocr_pages.py"
if [ -f "$OCR_PAGES24" ]; then
  pass "case 24: scraper/scripts/ocr_pages.py exists (source of the attribute list)"
else
  fail "case 24: expected scraper/scripts/ocr_pages.py to exist"
fi

if emitn "$STRIPPED16" | grep -q -E 'from rapidocr_onnxruntime import RapidOCR'; then
  pass "case 24: smoke check imports RapidOCR by name (from rapidocr_onnxruntime import RapidOCR)"
else
  fail "case 24: expected the smoke check to 'from rapidocr_onnxruntime import RapidOCR'"
fi

if emitn "$STRIPPED16" | grep -q -E 'RapidOCR\(\)'; then
  pass "case 24: smoke check actually constructs RapidOCR()"
else
  fail "case 24: expected the smoke check to construct RapidOCR()"
fi

for attr in text_recognizer text_detector load_img sorted_boxes get_crop_img_list use_angle_cls; do
  if [ -f "$OCR_PAGES24" ] && ! grep -q "$attr" "$OCR_PAGES24"; then
    # attribute list drifted from ocr_pages.py's real usage — not this case's job to fix ocr_pages.py, just flag it.
    :
  fi
  if emitn "$STRIPPED16" | grep -q "$attr"; then
    pass "case 24: smoke check asserts hasattr(...) (or equivalent) for '$attr' (used by ocr_pages.py)"
  else
    fail "case 24: expected the smoke check to assert the '$attr' attribute ocr_pages.py relies on"
  fi
done

if emitn "$STRIPPED16" | grep -q -E '^import PIL|^from PIL'; then
  pass "case 24: smoke check imports PIL"
else
  fail "case 24: expected the smoke check to import PIL"
fi

# --- Case 25: W-111 round 3 MINOR-6 — safe_rm_venv_dir() rejects any path -
# --- containing '..' even when the glob prefix matches, closing the        -
# --- directory-traversal hole in the $ROOT/shared/venv/* guard.
SAFE_RM_FN_BODY25="$(awk '/^safe_rm_venv_dir\(\) \{/,/^\}/' "$DEPLOY_SCRIPT")"
if [ -z "$SAFE_RM_FN_BODY25" ]; then
  fail "case 25: could not extract safe_rm_venv_dir() from $DEPLOY_SCRIPT — function renamed?"
else
  if emitn "$SAFE_RM_FN_BODY25" | grep -q -E '\*\.\.\*|case "\$dir" in.*\.\.'; then
    pass "case 25: safe_rm_venv_dir() rejects paths containing '..'"
  else
    fail "case 25: expected safe_rm_venv_dir() to explicitly reject any path containing '..'"
  fi
fi

# --- Case 26: W-134 — per-slot retention DEFAULT (no DEPLOY_KEEP_RELEASES --
# --- override): prod keeps 3, staging keeps 2, and 'current'/'current-  ---
# --- staging' is never pruned even when it is the oldest surviving one. ---
unset DEPLOY_KEEP_RELEASES 2>/dev/null || true

ROOT26="$(fresh_root)"
export DEPLOY_ROOT="$ROOT26"
for i in 1 2 3 4 5; do
  bash "$DEPLOY_SCRIPT" prod --dry-run --force >/tmp/deploy-test-26-prod-$i.log 2>&1 || {
    fail "case 26: prod deploy #$i failed"
    cat /tmp/deploy-test-26-prod-$i.log
  }
  sleep 1.1
done
# shellcheck disable=SC2012
COUNT26P="$(ls -1 "$ROOT26/releases" 2>/dev/null | wc -l | tr -d ' ')"
if [ "$COUNT26P" -le 3 ]; then
  pass "case 26: prod default retention kept <= 3 releases with no override (kept $COUNT26P)"
else
  fail "case 26: prod default retention kept $COUNT26P releases, expected <= 3"
fi
CUR_TARGET26P="$(current_target "$ROOT26/current")"
if [ -n "$CUR_TARGET26P" ] && [ -d "$CUR_TARGET26P" ]; then
  pass "case 26: prod 'current' survived the default-retention prune"
else
  fail "case 26: prod 'current' was pruned (or missing) under default retention ($CUR_TARGET26P)"
fi

for i in 1 2 3 4; do
  bash "$DEPLOY_SCRIPT" staging --dry-run --force >/tmp/deploy-test-26-staging-$i.log 2>&1 || {
    fail "case 26: staging deploy #$i failed"
    cat /tmp/deploy-test-26-staging-$i.log
  }
  sleep 1.1
done
# shellcheck disable=SC2012
COUNT26S="$(ls -1 "$ROOT26/releases-staging" 2>/dev/null | wc -l | tr -d ' ')"
if [ "$COUNT26S" -le 2 ]; then
  pass "case 26: staging default retention kept <= 2 releases with no override (kept $COUNT26S)"
else
  fail "case 26: staging default retention kept $COUNT26S releases, expected <= 2"
fi
CUR_TARGET26S="$(current_target "$ROOT26/current-staging")"
if [ -n "$CUR_TARGET26S" ] && [ -d "$CUR_TARGET26S" ]; then
  pass "case 26: staging 'current-staging' survived the default-retention prune"
else
  fail "case 26: staging 'current-staging' was pruned (or missing) under default retention ($CUR_TARGET26S)"
fi

unset DEPLOY_ROOT

# --- Case 27: W-136 — the pre-flip probe starts in its OWN process group ---
# --- and cleanup_probe() kills the whole group (not just the npm parent), --
# --- then verifies the probe port is actually free. A 2026-08-21 incident --
# --- left an orphaned `next-server` running for 14 days after `kill $pid` -
# --- killed only npm; `sh -c next start` / `next-server` survived it.     --
PROBE_FN_BODY27="$(awk '/^probe_release\(\) \{/,/^\}/' "$DEPLOY_SCRIPT")"
if [ -z "$PROBE_FN_BODY27" ]; then
  fail "case 27: could not extract probe_release() from $DEPLOY_SCRIPT — function renamed?"
else
  # MAJOR-4 (round 2): a file-wide grep for the word "setsid" also matches
  # the WARN-branch string ("Install setsid (util-linux) on this host") —
  # so removing setsid from the REAL start line still passed this assertion
  # (verified: mutating line 786 to drop setsid left this PASS). Anchor to
  # the exact line that starts the probe (contains both "npm run start" and
  # PORT="$PROBE_PORT") and require setsid on THAT line specifically.
  PROBE_START_LINE27="$(emitn "$PROBE_FN_BODY27" | grep -E 'npm run start' | grep -F 'PORT="$PROBE_PORT"' | head -n1)"
  if [ -z "$PROBE_START_LINE27" ]; then
    fail "case 27: could not find the probe start line (npm run start + PORT=\"\$PROBE_PORT\") — probe_release() restructured?"
  elif emit "$PROBE_START_LINE27" | grep -q -E '\bsetsid\b'; then
    pass "case 27: probe_release() starts the probe under setsid (own process group)"
  else
    fail "case 27: expected the probe start line to run under setsid so kill can target the whole group — line: $PROBE_START_LINE27"
  fi

  if emitn "$PROBE_FN_BODY27" | grep -q -E '\bkill\b.*-TERM.*-- -"?\$'; then
    pass "case 27: cleanup_probe() sends TERM to a NEGATIVE pgid (whole process group)"
  else
    fail "case 27: expected cleanup_probe() to kill -- -\$pgid (negative pgid = whole group), not just \$pid"
  fi

  if emitn "$PROBE_FN_BODY27" | grep -q -E 'ss .*sport|fuser .*PROBE_PORT|fuser .*\$PROBE_PORT'; then
    pass "case 27: cleanup_probe() verifies PROBE_PORT is actually free after the kill"
  else
    fail "case 27: expected a post-kill listener check on \$PROBE_PORT (ss/fuser), not a bare kill-and-hope"
  fi

  if emitn "$PROBE_FN_BODY27" | grep -q -E 'already in use|port.*in use|held by pid|fuser -n tcp "\$PROBE_PORT"'; then
    pass "case 27: probe_release() checks PROBE_PORT is free BEFORE starting the probe"
  else
    fail "case 27: expected probe_release() to refuse starting when \$PROBE_PORT is already held by a stale process"
  fi

  # MINOR(a) round 2: the pre-start "already in use" check must prefer
  # `ss -ltnp` (LISTENING sockets only) over `fuser -n tcp` (which also
  # matches OUTBOUND connections to a remote :$PROBE_PORT — a false-fatal).
  PROBE_PRESTART_BLOCK27="$(emitn "$PROBE_FN_BODY27" | awk '/already holding the/,/^  local pidfile=/')"
  if emitn "$PROBE_PRESTART_BLOCK27" | grep -q -E '\bss\b .*-ltnp.*sport'; then
    pass "case 27 MINOR(a): pre-start listener check uses ss -ltnp (listening sockets only), not fuser"
  else
    fail "case 27 MINOR(a): expected the pre-start check to use ss -ltnp before falling back to fuser"
  fi

  # MINOR(c) round 2: PROBE_PORT must be checked against the web app's own
  # live PORT (from WEB_ENV_FILE) before the probe ever starts.
  if emitn "$PROBE_FN_BODY27" | grep -q -E 'PROBE_PORT.*=.*web_port|web_port.*PORT='; then
    pass "case 27 MINOR(c): probe_release() guards PROBE_PORT against the web app's own PORT"
  else
    fail "case 27 MINOR(c): expected probe_release() to refuse when PROBE_PORT equals the web app's live PORT"
  fi
fi

# --- Case 28: W-136b — cleanup_probe() polls the PORT freeing up, not just --
# --- the leader pid. Root cause: the next-server CHILD process routinely  --
# --- outlives the `sh -c`/setsid leader by a few seconds after TERM, so   --
# --- the old "wait up to 5s for $pid, then check the port ONCE" sequence  --
# --- found the port still held on three of three real deploys and fell   --
# --- through to the fuser -k backstop every time ("WARN: PROBE_PORT ...  --
# --- still has a listener ... attempting fuser -k"). This extracts the   --
# --- REAL cleanup_probe() body and executes it for real against a fake   --
# --- `ss`/`fuser` (driven by a time-window + marker-file state dir, not   --
# --- a real socket/process-group — MSYS/Windows has no real `ss`/`fuser`/ --
# --- `setsid` and no reliable negative-pid process-group kill, so a      --
# --- real-socket harness was flaky here; the fakes make the polling/     --
# --- escalation CONTROL FLOW deterministic and portable) plus a REAL     --
# --- background process standing in for the probe leader (kill -0 on a   --
# --- real pid is reliable on every platform). This is dynamic execution,  --
# --- not a grep on the script text (case 27 already covers the static    --
# --- shape: setsid/negative-pgid/fuser-fallback presence).
CLEANUP_FN_28="$(awk '/^  cleanup_probe\(\) \{/,/^  \}$/' "$DEPLOY_SCRIPT")"
if [ -z "$CLEANUP_FN_28" ]; then
  fail "case 28: could not extract cleanup_probe() from $DEPLOY_SCRIPT — function renamed/restructured?"
else
  FAKEBIN28="$(mktemp -d)"
  cat > "$FAKEBIN28/ss" <<'FAKESS'
#!/usr/bin/env bash
# Fake `ss -ltn "( sport = :$PORT )"`, driven entirely by state files under
# CLEANUP_TEST_STATE_DIR (decoupled from any real socket/process — this
# box has no real `ss`). Three modes, read from mode-$port (default "time"):
#   time       — LISTEN until the case's free-after second count elapses
#                since its recorded start time (cases 28a/28c/28d).
#   killaware  — MUTATION-PROOF mode (case 28b, round-2 review finding):
#                LISTEN until kill-calls.log (written by the test's
#                shadowed `kill` function) records a -KILL signal — i.e.
#                this fake can ONLY be freed by the real escalation
#                actually firing, not by a wall clock, so deleting the
#                `kill -KILL` line in cleanup_probe() makes this fake
#                (and therefore case 28b) fail.
#   error      — exits 1 with NO output for the first errlimit-$port
#                polls (round-2 MINOR(3): ss erroring must be treated as
#                UNKNOWN, not "free"), then falls back to time mode.
argline="$*"
port="$(printf '%s' "$argline" | grep -oE ':[0-9]+' | tail -1 | tr -d ':')"
state_dir="${CLEANUP_TEST_STATE_DIR:?ss: CLEANUP_TEST_STATE_DIR not set}"
if [ -f "$state_dir/freed-$port" ]; then
  exit 0
fi
mode="$(cat "$state_dir/mode-$port" 2>/dev/null || echo time)"
if [ "$mode" = "killaware" ]; then
  if [ -f "$state_dir/kill-calls.log" ] && grep -q '^-KILL' "$state_dir/kill-calls.log" 2>/dev/null; then
    exit 0
  fi
  echo "LISTEN 0 1 127.0.0.1:$port 0.0.0.0:* users:((\"fake-next-server\",pid=99999,fd=3))"
  exit 0
fi
if [ "$mode" = "error" ]; then
  count_file="$state_dir/errcount-$port"
  n="$(cat "$count_file" 2>/dev/null || echo 0)"
  limit="$(cat "$state_dir/errlimit-$port" 2>/dev/null || echo 0)"
  if [ "$n" -lt "$limit" ]; then
    echo $((n + 1)) > "$count_file"
    exit 1
  fi
fi
free_after="$(cat "$state_dir/free-after-$port" 2>/dev/null || echo 999999)"
start_ts="$(cat "$state_dir/start-$port" 2>/dev/null || echo 0)"
now_ts="$(date +%s)"
elapsed=$(( now_ts - start_ts ))
if [ "$elapsed" -lt "$free_after" ]; then
  echo "LISTEN 0 1 127.0.0.1:$port 0.0.0.0:* users:((\"fake-next-server\",pid=99999,fd=3))"
fi
exit 0
FAKESS
  cat > "$FAKEBIN28/fuser" <<'FAKEFUSER'
#!/usr/bin/env bash
# Fake `fuser -n tcp $PORT` (query) and `fuser -k -n tcp $PORT` (kill).
# The kill form writes the freed-marker fake `ss` above checks for —
# i.e. this is what actually "frees" the port in case 28d.
state_dir="${CLEANUP_TEST_STATE_DIR:?fuser: CLEANUP_TEST_STATE_DIR not set}"
port="${@: -1}"
case " $* " in
  *" -k "*)
    touch "$state_dir/freed-$port"
    exit 0
    ;;
  *)
    echo " 99999"
    exit 0
    ;;
esac
FAKEFUSER
  chmod +x "$FAKEBIN28/ss" "$FAKEBIN28/fuser"

  # Runs a cleanup_probe() body (real or, for the mutation-proof step, a
  # deliberately mutated copy) against a fresh fake state dir.
  #   $1 fn_body (the extracted function source)  $2 mode ("time"|"killaware"|"error")
  #   $3 port  $4 free_after_secs (ignored for killaware)  $5 PROBE_CLEANUP_WAIT_SECS
  #   $6 leader_delay_secs  $7 "yes"|"no" (put fake ss/fuser on PATH)  $8 errlimit (mode=error only)
  # Shadows the `kill` BUILTIN with a bash FUNCTION (functions win over
  # builtins in bash's command lookup) that records every invocation to
  # kill-calls.log before forwarding to the real builtin via `command
  # kill` — this is what lets the "killaware" fake `ss` observe whether
  # cleanup_probe() actually issued a -KILL (round-2 review MAJOR finding:
  # a wall-clock-only fake let the escalation be deleted with all cases
  # still green).
  run_cleanup_probe_28_body() {
    local fn_body="$1" mode="$2" port="$3" free_after="$4" wait_secs="$5" leaderdelay="$6" use_fakes="$7" errlimit="${8:-0}"
    local NOSS_FAKEBIN28=""
    local statedir; statedir="$(mktemp -d)"
    date +%s > "$statedir/start-$port"
    echo "$free_after" > "$statedir/free-after-$port"
    echo "$mode" > "$statedir/mode-$port"
    echo "$errlimit" > "$statedir/errlimit-$port"
    ( sleep "$leaderdelay" ) &
    local leaderpid=$!
    local runpath="$PATH"
    if [ "$use_fakes" = "yes" ]; then
      runpath="$FAKEBIN28:$PATH"
    else
      # case 28c: an ubuntu CI runner HAS a real `ss` (unlike this
      # Windows dev box), so merely reusing "$PATH" does not simulate an
      # ss-less host there -- cleanup_probe() would see the real socket
      # table and never hit the fallback. Build a PATH that provably
      # lacks `ss`: a fresh dir with a wrapper for every external command
      # cleanup_probe()/fake-fuser actually need (kill is a bash
      # builtin/shadowed function, not resolved via PATH), resolved from
      # the CURRENT PATH via `command -v`, with `ss` itself excluded.
      local NOSS_FAKEBIN28; NOSS_FAKEBIN28="$(mktemp -d)"
      local REALBASH; REALBASH="$(command -v bash)"
      for c in bash sleep date grep awk sed cat tr cut head tail ps mktemp rm env; do
        real="$(command -v "$c" 2>/dev/null || true)"
        [ -n "$real" ] || continue
        # Absolute shebang -- NOT "#!/usr/bin/env bash": on this ss-less
        # PATH, /usr/bin/env would resolve `bash` to the wrapper NAMED
        # bash, whose own #!/usr/bin/env bash shebang re-invokes env bash
        # again -- infinite recursion (W-169e). An absolute shebang to the
        # real interpreter breaks the loop; `env` itself is also wrapped
        # (with the same absolute-bash form) so the fake fuser's
        # #!/usr/bin/env bash shebang still resolves.
        printf '#!%s
exec "%s" "$@"
' "$REALBASH" "$real" > "$NOSS_FAKEBIN28/$c"
        chmod +x "$NOSS_FAKEBIN28/$c"
      done
      cp "$FAKEBIN28/fuser" "$NOSS_FAKEBIN28/fuser"
      chmod +x "$NOSS_FAKEBIN28/fuser"
      runpath="$NOSS_FAKEBIN28"
      # Guard: if `ss` is STILL resolvable on this PATH, the simulation
      # leaked and the case would pass by accident (real ss present) --
      # fail loudly instead of silently validating nothing.
      if PATH="$runpath" command -v ss >/dev/null 2>&1; then
        fail "case 28c: harness leak: ss still resolvable on the ss-less PATH"
      fi
    fi
    (
      PATH="$runpath"
      PROBE_PORT="$port"
      pid="$leaderpid"
      PROBE_CLEANUP_FAILED=0
      PROBE_CLEANUP_WAIT_SECS="$wait_secs"
      export CLEANUP_TEST_STATE_DIR="$statedir"
      kill() {
        printf '%s\n' "$*" >> "$CLEANUP_TEST_STATE_DIR/kill-calls.log"
        command kill "$@"
      }
      log() { echo "==> $*"; }
      eval "$fn_body"
      cleanup_probe
      echo "PROBE_CLEANUP_FAILED=$PROBE_CLEANUP_FAILED"
    )
    rm -rf "$statedir"
    if [ -n "$NOSS_FAKEBIN28" ]; then rm -rf "$NOSS_FAKEBIN28"; fi
    return 0
  }
  run_cleanup_probe_28() {
    local name="$1" port="$2" free_after="$3" wait_secs="$4" leaderdelay="$5" use_fakes="$6"
    run_cleanup_probe_28_body "$CLEANUP_FN_28" time "$port" "$free_after" "$wait_secs" "$leaderdelay" "$use_fakes" 0
  }

  # 28a: child listener outlives the leader by ~3s -> cleaned by the PORT
  # wait, no fuser fallback, INFO "free after" line printed.
  OUT28A="$(run_cleanup_probe_28 a 45001 3 8 0.2 yes 2>&1)"
  if emit "$OUT28A" | grep -q 'probe port 45001 free after' \
     && ! emit "$OUT28A" | grep -qi 'surviving pid(s)' \
     && ! emit "$OUT28A" | grep -qi 'FATAL' \
     && emit "$OUT28A" | grep -q 'PROBE_CLEANUP_FAILED=0'; then
    pass "case 28a: child listener outlives leader by ~3s -> cleaned by the port wait, no fuser fallback"
  else
    fail "case 28a: expected a clean port-wait resolution with an INFO 'free after' line and no fuser fallback — got: $OUT28A"
  fi

  # 28b: port never frees during the initial (short) wait window -> KILL
  # escalation runs, port frees a couple seconds into the escalation's
  # own poll -> still no fuser fallback needed.
  # round 2: killaware mode — this fake can ONLY free the port once it
  # observes a recorded -KILL, so this genuinely proves the escalation
  # fired (see the mutation-proof step right after this case).
  OUT28B="$(run_cleanup_probe_28_body "$CLEANUP_FN_28" killaware 45002 0 2 0.2 yes 2>&1)"
  if emit "$OUT28B" | grep -q 'probe port 45002 free after' \
     && ! emit "$OUT28B" | grep -qi 'surviving pid(s)' \
     && ! emit "$OUT28B" | grep -qi 'FATAL' \
     && emit "$OUT28B" | grep -q 'PROBE_CLEANUP_FAILED=0'; then
    pass "case 28b: port survives the initial wait -> KILL escalation clears it, no fuser fallback"
  else
    fail "case 28b: expected KILL escalation to resolve it with an INFO 'free after' line and no fuser fallback — got: $OUT28B"
  fi

  # round 2 MAJOR mutation-proof: strip the `kill -KILL` escalation from a
  # temp copy of the real script and rerun case 28b's exact scenario
  # against the MUTANT body. The killaware fake ss can only free the port
  # via a recorded -KILL, so with the escalation gone it must stay
  # listening forever and case 28b's assertions must FAIL — if they don't,
  # this test isn't actually exercising the escalation.
  MUTANT_SCRIPT_28="$(mktemp)"
  sed 's/kill -KILL -- -"\$pgid" 2>\/dev\/null || kill -KILL "\$pid" 2>\/dev\/null || true/: # MUTATED for the mutation-proof test: escalation removed/' \
    "$DEPLOY_SCRIPT" > "$MUTANT_SCRIPT_28"
  MUTANT_FN_28="$(awk '/^  cleanup_probe\(\) \{/,/^  \}$/' "$MUTANT_SCRIPT_28")"
  if emitn "$MUTANT_FN_28" | grep -qE 'kill -KILL -- -"$pgid"'; then
    fail "case 28b mutation-proof: the sed mutation did not actually remove the -KILL escalation from the extracted body — mutation setup is broken"
  else
    MUT_OUT28B="$(run_cleanup_probe_28_body "$MUTANT_FN_28" killaware 45012 0 2 0.2 yes 2>&1)"
    if emit "$MUT_OUT28B" | grep -q 'probe port 45012 free after' \
       && ! emit "$MUT_OUT28B" | grep -qi 'surviving pid(s)'; then
      fail "case 28b mutation-proof: removing the KILL escalation should have broken case 28b's assertions, but the mutant still passed — the test does not actually depend on the escalation"
    else
      pass "case 28b mutation-proof: removing the KILL escalation correctly makes case 28b's pass condition fail (mutant output: $MUT_OUT28B)"
    fi
  fi
  rm -f "$MUTANT_SCRIPT_28"

  # 28c: `ss` absent -> falls back to a leader-only wait with the WARN
  # fallback log line, and does not hang/crash (leader dies quickly so
  # the fallback loop exits well before PROBE_CLEANUP_WAIT_SECS).
  OUT28C="$(run_cleanup_probe_28 c 45003 3 3 0.3 no 2>&1)"
  if emit "$OUT28C" | grep -qi 'ss not found' \
     && emit "$OUT28C" | grep -qi 'leader-only wait' \
     && ! emit "$OUT28C" | grep -qi 'FATAL' \
     && emit "$OUT28C" | grep -q 'PROBE_CLEANUP_FAILED=0'; then
    pass "case 28c: ss absent -> leader-only wait with the fallback log line, no crash"
  else
    fail "case 28c: expected the ss-absent fallback WARN + leader-only wait, no crash — got: $OUT28C"
  fi

  # 28d: port never frees on its own (real "stray process" shape) ->
  # both the port-wait and the KILL escalation's re-check still see a
  # listener -> falls through to the EXISTING fuser -k last resort,
  # which (in this fake) actually frees it -> no FATAL.
  OUT28D="$(run_cleanup_probe_28 d 45004 999999 2 0.2 yes 2>&1)"
  if emit "$OUT28D" | grep -qi 'trying a direct listener kill first' \
     && ! emit "$OUT28D" | grep -qi 'FATAL' \
     && emit "$OUT28D" | grep -q 'PROBE_CLEANUP_FAILED=0'; then
    pass "case 28d: existing fuser-last-resort still fires and clears a truly stubborn listener"
  else
    fail "case 28d: expected the fuser -k last resort to fire and succeed with no FATAL — got: $OUT28D"
  fi

  # 28e (round 2 MINOR(3)): `ss` itself EXITS NON-ZERO (a real error, not
  # "zero matches") for the first 2 polls. That must be treated as
  # UNKNOWN (keep waiting), never as "free" — a bug here would show up as
  # a bogus "free after 0s"/"free after 1s" line fired during the error
  # polls, before the port has actually had time to free.
  OUT28E="$(run_cleanup_probe_28_body "$CLEANUP_FN_28" error 45005 2 6 0.2 yes 2 2>&1)"
  if emit "$OUT28E" | grep -qE 'free after [2-9][0-9]*s' \
     && ! emit "$OUT28E" | grep -qE 'free after [01]s' \
     && ! emit "$OUT28E" | grep -qi 'FATAL' \
     && emit "$OUT28E" | grep -q 'PROBE_CLEANUP_FAILED=0'; then
    pass "case 28e: ss exiting non-zero is treated as UNKNOWN (kept waiting), not falsely reported as free"
  else
    fail "case 28e: expected ss errors to be treated as unknown/keep-waiting, not an immediate false 'free after 0s/1s' — got: $OUT28E"
  fi

  # 28f (round 2 MINOR(2)): PROBE_CLEANUP_WAIT_SECS is not a non-negative
  # integer -> logs a WARN and falls back to the 10s default instead of
  # crashing or misbehaving (e.g. an unbounded/negative loop bound).
  OUT28F="$(run_cleanup_probe_28_body "$CLEANUP_FN_28" time 45006 1 "not-a-number" 0.2 yes 0 2>&1)"
  if emit "$OUT28F" | grep -qi "PROBE_CLEANUP_WAIT_SECS='not-a-number' is not a non-negative integer" \
     && emit "$OUT28F" | grep -q 'probe port 45006 free after' \
     && ! emit "$OUT28F" | grep -qi 'FATAL' \
     && emit "$OUT28F" | grep -q 'PROBE_CLEANUP_FAILED=0'; then
    pass "case 28f: an invalid PROBE_CLEANUP_WAIT_SECS logs a WARN and falls back to the 10s default"
  else
    fail "case 28f: expected a WARN + fallback to the 10s default for a non-integer PROBE_CLEANUP_WAIT_SECS — got: $OUT28F"
  fi


  # --- Case 29: W-169 --- cleanup_probe()'s new direct-listener-kill step.
  # Root cause (staging 4de93a3f, 2026-09-06 00:0x IST): the group TERM/KILL
  # only ever reaches pids in $pgid; the next-server CHILD routinely lands
  # OUTSIDE that group (npm/next spawn their own session on some npm/Next
  # versions), so the group kill never reaches it and cleanup fell straight
  # to a blind, unguarded `fuser -k`. This targets the ACTUAL listener pid
  # by port (ss -ltnp reporting pid=NNN) and TERMs/KILLs it directly, with a
  # pm2-ownership guard. Dedicated fakebin: `ss` reports a REAL background
  # process (a stand-in listener, distinct from the group leader) as
  # LISTENING for as long as that real pid is alive (kill -0), so real
  # TERM/KILL semantics (a plain sleep dies on TERM; a TERM-trapping one
  # needs KILL) drive the scenario rather than scripted state. `ps` returns
  # scripted pgid/ppid/cmd for that pid (to drive the pm2 guard).
  FAKEBIN29="$(mktemp -d)"
  cat > "$FAKEBIN29/ss" <<'FAKESS29'
#!/usr/bin/env bash
argline="$*"
port="$(printf '%s' "$argline" | grep -oE ':[0-9]+' | tail -1 | tr -d ':')"
state_dir="${CLEANUP_TEST_STATE_DIR29:?ss: CLEANUP_TEST_STATE_DIR29 not set}"
lpid="$(cat "$state_dir/lpid-$port" 2>/dev/null || echo 88888)"
if kill -0 "$lpid" 2>/dev/null; then
  echo "LISTEN 0 1 127.0.0.1:$port 0.0.0.0:* users:((\"node\",pid=$lpid,fd=3))"
fi
exit 0
FAKESS29
  cat > "$FAKEBIN29/fuser" <<'FAKEFUSER29'
#!/usr/bin/env bash
# Last-resort fallback fake: never frees anything on its own — case 29's
# scenarios are proven entirely by the direct-listener-kill step, so this
# only needs to exist so the old fallback path doesn't crash if reached.
exit 0
FAKEFUSER29
  cat > "$FAKEBIN29/ps" <<'FAKEPS29'
#!/usr/bin/env bash
field="" pid=""
while [ $# -gt 0 ]; do
  case "$1" in
    -o) shift; field="$1" ;;
    -p) shift; pid="$1" ;;
  esac
  shift
done
state_dir="${CLEANUP_TEST_STATE_DIR29:?ps: CLEANUP_TEST_STATE_DIR29 not set}"
case "$field" in
  pgid=) cat "$state_dir/pgid-$pid" 2>/dev/null || echo "$pid" ;;
  ppid=) cat "$state_dir/ppid-$pid" 2>/dev/null || echo 1 ;;
  cmd=) cat "$state_dir/cmd-$pid" 2>/dev/null || echo "node fake-next-server" ;;
  lstart=) cat "$state_dir/lstart-$pid" 2>/dev/null || date '+%a %b %e %H:%M:%S %Y' ;;
  *) exit 1 ;;
esac
exit 0
FAKEPS29
  chmod +x "$FAKEBIN29/ss" "$FAKEBIN29/fuser" "$FAKEBIN29/ps"

  # Runs the REAL cleanup_probe() body (CLEANUP_FN_28 -- cleanup_probe() is
  # the same function, extracted once in case 28) with the case-29 fakebin
  # ahead of PATH, a real short-lived leader pid (so the group TERM/KILL
  # step resolves quickly without freeing the port), and a REAL background
  # process standing in for the escaped listener (so TERM/KILL against it
  # have genuine effect, unlike a synthetic pid).
  #   $1 listener_cmd (spawns the stand-in listener)  $2 port
  #   $3 pgid-for-listener  $4 cmd-for-pgid (drives the pm2 guard)
  run_cleanup_probe_29() {
    local listener_cmd="$1" port="$2" lpgid_marker="$3" lcmd="$4" lstart_mode="${5:-recent}"
    local statedir; statedir="$(mktemp -d)"
    # W-169 round 3: probe_start_ts is now real "now" (not a pinned 0) so
    # case 29d's "old" lstart (year 2000) is genuinely BEFORE it -- a
    # hardcoded probe_start_ts=0 made every real lstart look "newer",
    # which would silently defeat the age guard's skip path.
    local probe_start_ts_val; probe_start_ts_val="$(date +%s)"
    eval "$listener_cmd" &
    local lpid=$!
    echo "LISTENER_PID=$lpid"
    local real_lpgid="$lpid"
    [ "$lpgid_marker" = "self" ] && real_lpgid="$lpid"
    echo "$lpid" > "$statedir/lpid-$port"
    echo "$real_lpgid" > "$statedir/pgid-$lpid"
    echo 1 > "$statedir/ppid-$lpid"
    echo "$lcmd" > "$statedir/cmd-$real_lpgid"
    case "$lstart_mode" in
      old) echo "Mon Jan  1 00:00:00 2000" > "$statedir/lstart-$lpid" ;;
      bad) echo "not-a-real-date" > "$statedir/lstart-$lpid" ;;
      *) date '+%a %b %e %H:%M:%S %Y' > "$statedir/lstart-$lpid" ;;
    esac
    ( sleep 0.2 ) &
    local leaderpid=$!
    (
      PATH="$FAKEBIN29:$PATH"
      PROBE_PORT="$port"
      pid="$leaderpid"
      PROBE_CLEANUP_FAILED=0
      PROBE_CLEANUP_WAIT_SECS=2
      probe_start_ts="$probe_start_ts_val"
      export CLEANUP_TEST_STATE_DIR29="$statedir"
      kill() {
        printf '%s\n' "$*" >> "$CLEANUP_TEST_STATE_DIR29/kill-calls.log"
        command kill "$@"
      }
      log() { echo "==> $*"; }
      eval "$CLEANUP_FN_28"
      cleanup_probe
      echo "PROBE_CLEANUP_FAILED=$PROBE_CLEANUP_FAILED"
    )
    echo "--- kill-calls.log ---"
    cat "$statedir/kill-calls.log" 2>/dev/null || true
    kill -KILL "$lpid" 2>/dev/null || true
    wait "$lpid" 2>/dev/null || true
    rm -rf "$statedir"
  }

  # 29a: listener pid is NOT in the probe's process group (a distinct, real,
  # non-pm2 pid that dies on a plain TERM, matching an ordinary next-server
  # child) -> freed by the direct TERM, no old-fuser fallback reached, INFO
  # "free after ... (direct listener kill)" line printed.
  OUT29A="$(run_cleanup_probe_29 '( sleep 30 )' 45101 self "node /app/web/node_modules/.bin/next-server" 2>&1)"
  if emit "$OUT29A" | grep -q 'free after.*direct listener kill' \
     && ! emit "$OUT29A" | grep -qi 'surviving pid' \
     && ! emit "$OUT29A" | grep -qi 'FATAL' \
     && emit "$OUT29A" | grep -q 'PROBE_CLEANUP_FAILED=0'; then
    pass "case 29a: listener outside the group dies on direct TERM -> freed, no fuser, 'free after' printed"
  else
    fail "case 29a: expected a clean direct-TERM resolution with no fuser fallback -- got: $OUT29A"
  fi

  # 29b: listener ignores TERM (traps it) -> the direct TERM has no effect,
  # the direct KILL escalation frees it -> still no old-fuser fallback.
  # W-169 round 2: `trap "" TERM; sleep 30` is not reliably TERM-immune
  # under Windows/Git-Bash's (MSYS) signal emulation -- a limitation of
  # the LOCAL harness platform, not the shell logic under test (the
  # direct-KILL escalation code path is identical to the already-proven
  # W-136b group-KILL escalation). Skip on non-Linux; kept live on Linux,
  # where the pr-gate `deploy-script-tests` job runs this suite for real.
  if [ "$(uname -s 2>/dev/null)" = "Linux" ]; then
    OUT29B="$(run_cleanup_probe_29 '( trap "" TERM; sleep 30 )' 45102 self "node /app/web/node_modules/.bin/next-server" 2>&1)"
    if emit "$OUT29B" | grep -q 'free after.*direct listener kill' \
       && emitn "$OUT29B" | grep -Eq -- '-KILL [0-9]+' \
       && ! emit "$OUT29B" | grep -qi 'FATAL' \
       && emit "$OUT29B" | grep -q 'PROBE_CLEANUP_FAILED=0'; then
      pass "case 29b: listener ignores TERM -> direct KILL escalation frees it"
    else
      fail "case 29b: expected TERM to fail and a direct KILL to free the listener -- got: $OUT29B"
    fi
  else
    skip "case 29b (W-169): trap-TERM-immune listener not reliably provable under non-Linux (MSYS) signal emulation -- proven on Linux in pr-gate's deploy-script-tests job"
  fi

  # 29c: listener's process-group leader cmdline names pm2 (the PM2 God
  # Daemon shape) -> WARN'd and left alone, NEVER signaled with TERM/KILL.
  # W-169 round 3: actually assert kill-calls.log has no -TERM/-KILL entry
  # for this pid (the comment used to claim this without checking it).
  OUT29C="$(run_cleanup_probe_29 '( sleep 30 )' 45103 self "PM2 v5.3.0: God Daemon (/root/.pm2)" 2>&1)"
  LPID29C="$(emitn "$OUT29C" | grep -oE 'LISTENER_PID=[0-9]+' | head -1 | cut -d= -f2)"
  if [ -n "$LPID29C" ] \
     && emit "$OUT29C" | grep -qi 'pm2-managed' \
     && emit "$OUT29C" | grep -qi 'left to pm2, NOT killed' \
     && ! emitn "$OUT29C" | grep -qE -- "-(TERM|KILL) $LPID29C\$"; then
    pass "case 29c: pm2-managed listener is WARN'd and never signaled directly (kill-calls.log verified)"
  else
    fail "case 29c: expected a pm2-managed listener to be WARN'd, left unsignaled, and absent from kill-calls.log -- got: $OUT29C"
  fi

  # 29d: listener's lstart predates this probe (an unrelated, pre-existing
  # process that merely happens to be bound to PROBE_PORT) -> WARN'd and
  # left alone, no -TERM/-KILL issued for it.
  OUT29D="$(run_cleanup_probe_29 '( sleep 30 )' 45104 self "node /app/web/node_modules/.bin/next-server" old 2>&1)"
  LPID29D="$(emitn "$OUT29D" | grep -oE 'LISTENER_PID=[0-9]+' | head -1 | cut -d= -f2)"
  if [ -n "$LPID29D" ] \
     && emit "$OUT29D" | grep -qi 'started before this probe' \
     && ! emitn "$OUT29D" | grep -qE -- "-(TERM|KILL) $LPID29D\$"; then
    pass "case 29d: listener predating the probe is WARN'd and left unsignaled"
  else
    fail "case 29d: expected a pre-existing listener to be WARN'd (started before this probe) and left unsignaled -- got: $OUT29D"
  fi

  # 29e: listener's lstart is unparseable (`date -d` fails) -> the age
  # guard must FAIL SAFE (skip + WARN naming the pid and raw lstart), not
  # fail open and kill it.
  OUT29E="$(run_cleanup_probe_29 '( sleep 30 )' 45105 self "node /app/web/node_modules/.bin/next-server" bad 2>&1)"
  LPID29E="$(emitn "$OUT29E" | grep -oE 'LISTENER_PID=[0-9]+' | head -1 | cut -d= -f2)"
  if [ -n "$LPID29E" ] \
     && emit "$OUT29E" | grep -qi 'unparseable/unknown start time' \
     && emit "$OUT29E" | grep -q "pid=$LPID29E" \
     && emit "$OUT29E" | grep -q "lstart='not-a-real-date'" \
     && ! emitn "$OUT29E" | grep -qE -- "-(TERM|KILL) $LPID29E\$"; then
    pass "case 29e: unparseable lstart is skipped fail-safe with a WARN naming the pid and raw lstart"
  else
    fail "case 29e: expected an unparseable lstart to fail safe (skip + WARN naming pid+lstart), not fail open -- got: $OUT29E"
  fi

  rm -rf "$FAKEBIN29"
  rm -rf "$FAKEBIN28"
fi

# --- Case 30: W-176 --- release_scraper_cycle_locks() releases the two
# --- Redis cycle locks the scraper holds when `pm2 stop` interrupts it   --
# --- mid-cycle. Root cause (staging 2026-09-05 21:25-22:39Z): the locks   --
# --- (`lock:resource:scraper:cycle`, `lock:resource:filing-auto-persist:  --
# --- cycle` — DistributedLock's `lock:resource:<id>` key shape) survive  --
# --- the scraper process being stopped, with their TTLs intact, so the   --
# --- next 1-2 deploy cycles see them held and skip all work. This        --
# --- extracts the REAL function body and runs it against a fake          --
# --- `redis-cli` that records every invocation and answers GET/TTL/DEL.  --
RELEASE_LOCKS_FN_30="$(awk '/^release_scraper_cycle_locks\(\) \{/,/^}$/' "$DEPLOY_SCRIPT")"
# #1241: the release asks live_cron_wake_pids (and its pattern helper) first.
CRON_WAKE_FNS_30="$(awk '/^cron_wake_pattern\(\) \{/,/^}$/' "$DEPLOY_SCRIPT")
$(awk '/^live_cron_wake_pids\(\) \{/,/^}$/' "$DEPLOY_SCRIPT")"
if [ -z "$RELEASE_LOCKS_FN_30" ]; then
  fail "case 30 setup: could not extract release_scraper_cycle_locks() body from $DEPLOY_SCRIPT"
else
  # Static case: release_scraper_cycle_locks is invoked AFTER the real
  # `pm2 stop "$PM2_SCRAPER_APP"` line, not before it (the locks' only
  # holder must already be stopped before we delete its locks).
  STOP_LINE_30="$(grep -n 'pm2 stop "\$PM2_SCRAPER_APP"' "$DEPLOY_SCRIPT" | head -1 | cut -d: -f1)"
  CALL_LINE_30="$(grep -n '^release_scraper_cycle_locks || true$' "$DEPLOY_SCRIPT" | head -1 | cut -d: -f1)"
  if [ -n "$STOP_LINE_30" ] && [ -n "$CALL_LINE_30" ] && [ "$CALL_LINE_30" -gt "$STOP_LINE_30" ]; then
    pass "case 30 static: release_scraper_cycle_locks is called after the real 'pm2 stop', not before"
  else
    fail "case 30 static: expected release_scraper_cycle_locks (line ${CALL_LINE_30:-?}) to be called AFTER the real 'pm2 stop' (line ${STOP_LINE_30:-?})"
  fi

  FAKEBIN30="$(mktemp -d)"
  ENVDIR30="$(mktemp -d)"
  printf 'REDIS_URL=redis://localhost:6379/1\n' > "$ENVDIR30/scraper.env"
  printf 'DATABASE_URL=postgresql://ipodhan_app@db:5432/ipodhan_staging\n' >> "$ENVDIR30/scraper.env"

  # run_release_locks_30 sources the REAL function body with a fake
  # `log`/`warn` and a fake `redis-cli` ahead of PATH (or no redis-cli at
  # all, for case 30c), then invokes it and returns stdout+stderr plus the
  # fake's argv log.
  #   $1 = "held-both" | "held-none" | "no-redis-cli" | "token-changed"
  #   $2 = DRY_RUN (0/1)
  # The fake strips "-t N" and "-u URL" before reading the command, so it
  # works regardless of flag order. EVAL simulates the compare-and-delete
  # Lua script server-side: it only "deletes" (returns 1) when ARGV[1]
  # still equals the token GET returned earlier -- "token-changed" models
  # a scraper cron-restart grabbing a fresh lock between our GET and EVAL.
  # DEL is instrumented to yell if the function ever calls it directly
  # (it must only ever be invoked from inside the EVAL script).
  run_release_locks_30() {
    local scenario="$1" dry_run="${2:-0}"
    local rc_log; rc_log="$(mktemp)"
    if [ "$scenario" != "no-redis-cli" ]; then
      cat > "$FAKEBIN30/redis-cli" <<FAKERC30
#!/usr/bin/env bash
printf '%s\n' "\$*" >> '$rc_log'
args=("\$@")
filtered=()
i=0
while [ \$i -lt \${#args[@]} ]; do
  case "\${args[\$i]}" in
    -t|-u|-h|-p|-n|--user) i=\$((i+2)); continue ;;
    *) filtered+=("\${args[\$i]}"); i=\$((i+1)) ;;
  esac
done
cmd="\${filtered[0]}"
case "\$cmd" in
  GET)
    if [ "$scenario" = "held-both" ] || [ "$scenario" = "token-changed" ]; then
      echo "tok-abc"
    else
      echo ""
    fi
    ;;
  TTL) echo "111" ;;
  EVAL)
    argv1="\${filtered[4]}"
    if [ "$scenario" = "token-changed" ]; then
      echo 0
    elif [ "\$argv1" = "tok-abc" ]; then
      echo 1
    else
      echo 0
    fi
    ;;
  DEL)
    echo "DEL-CALLED-DIRECTLY" >&2
    echo "1"
    ;;
esac
FAKERC30
      chmod +x "$FAKEBIN30/redis-cli"
    else
      rm -f "$FAKEBIN30/redis-cli"
    fi
    # #1241: fake pgrep. PGREP30=none (default: no live wake, exit 1),
    # live (one live cron wake, pid 4242), broken (pgrep errors, exit 3),
    # absent (no pgrep on PATH). Its argv is printed as PGREP-ARGV lines
    # BEFORE the rc-log marker, so 30f's exact redis-cli call count holds.
    local pg_mode="${PGREP30:-none}"
    rm -f "$FAKEBIN30/pgrep"
    if [ "$pg_mode" != "absent" ]; then
      cat > "$FAKEBIN30/pgrep" <<FAKEPG30
#!/usr/bin/env bash
echo "PGREP-ARGV: \$*" >> '$rc_log.pg'
case "$pg_mode" in
  live) echo 4242; exit 0 ;;
  broken) exit 3 ;;
  *) exit 1 ;;
esac
FAKEPG30
      chmod +x "$FAKEBIN30/pgrep"
    fi
    (
      log() { echo "LOG: $*"; }
      warn() { echo "WARN: $*" >&2; }
      DRY_RUN="$dry_run"
      SCRAPER_ENV_FILE="$ENVDIR30/scraper.env"
      if [ "$scenario" = "no-redis-cli" ]; then
        PATH="/usr/bin:/bin"
      elif [ "$pg_mode" = "absent" ]; then
        # No pgrep: the seam points at a path that does not exist.
        PATH="$FAKEBIN30:$PATH"
        DEPLOY_PGREP_BIN="$FAKEBIN30/no-such-pgrep"
      else
        PATH="$FAKEBIN30:$PATH"
      fi
      SLOT="${SLOT30:-}"
      CURRENT_LINK="/var/www/ipodhan/current-staging"
      if [ -z "${NO_SLOT_LIB30:-}" ]; then
        . "$SCRIPT_DIR/../lib/redis-slot-prefix.sh"
      fi
      if [ -z "${NO_AUTH_LIB30:-}" ]; then
        . "$SCRIPT_DIR/../lib/redis-cli-auth.sh"
      fi
      eval "$CRON_WAKE_FNS_30"
      eval "${RELEASE_FN_OVERRIDE30:-$RELEASE_LOCKS_FN_30}"
      release_scraper_cycle_locks
    ) 2>&1
    cat "$rc_log.pg" 2>/dev/null || true
    echo "--- rc-log ---"
    cat "$rc_log" 2>/dev/null || true
    rm -f "$rc_log" "$rc_log.pg"
  }

  # 30a: both keys held -> both released, correct GET/TTL/DEL sequence per
  # key, using the REDIS_URL from the temp env file (asserts the `-u` URL
  # form is passed), and the final summary line.
  OUT30A="$(run_release_locks_30 held-both 0)"
  if emit "$OUT30A" | grep -q 'releasing staging:lock:resource:scraper:cycle (held: 111s remaining)' \
     && emit "$OUT30A" | grep -q 'releasing staging:lock:resource:filing-auto-persist:cycle (held: 111s remaining)' \
     && emit "$OUT30A" | grep -q 'cycle locks released: 2' \
     && emitn "$OUT30A" | grep -q -- '-h localhost -p 6379 -n 1 GET staging:lock:resource:scraper:cycle' \
     && emitn "$OUT30A" | grep -q -- '-h localhost -p 6379 -n 1 GET staging:lock:resource:filing-auto-persist:cycle' \
     && emitn "$OUT30A" | grep -qE -- '-h localhost -p 6379 -n 1 EVAL .*staging:lock:resource:scraper:cycle tok-abc$' \
     && emitn "$OUT30A" | grep -qE -- '-h localhost -p 6379 -n 1 EVAL .*staging:lock:resource:filing-auto-persist:cycle tok-abc$' \
     && ! emit "$OUT30A" | grep -q 'DEL-CALLED-DIRECTLY'; then
    pass "case 30a: both cycle locks held -> released via EVAL compare-and-delete on the GET token, DEL never issued directly"
  else
    fail "case 30a: expected EVAL-based compare-and-delete keyed on the GET token (never a direct DEL) — got: $OUT30A"
  fi

  # 30b: neither key held -> both logged 'not held', released 0.
  OUT30B="$(run_release_locks_30 held-none 0)"
  if emit "$OUT30B" | grep -q 'staging:lock:resource:scraper:cycle not held' \
     && emit "$OUT30B" | grep -q 'staging:lock:resource:filing-auto-persist:cycle not held' \
     && emit "$OUT30B" | grep -q 'cycle locks released: 0' \
     && ! emit "$OUT30B" | grep -qi 'releasing'; then
    pass "case 30b: neither cycle lock held -> both 'not held', released 0"
  else
    fail "case 30b: expected both keys reported not held and released 0 — got: $OUT30B"
  fi

  # 30u (#1259 round 2): a key whose value IS this deploy's own lock token
  # (acquire_deploy_scraper_locks) is never released as stale - it is kept
  # and logged, and no EVAL is issued for it. The fake GET answers tok-abc,
  # so a deploy token of tok-abc models "the deploy holds both keys".
  OUT30U="$(DEPLOY_LOCK_TOKEN=tok-abc run_release_locks_30 held-both 0)"
  if emit "$OUT30U" | grep -q 'staging:lock:resource:scraper:cycle is held by this deploy (token=tok-abc); kept' \
     && emit "$OUT30U" | grep -q 'cycle locks released: 0' \
     && ! emitn "$OUT30U" | grep -q -- ' EVAL ' \
     && ! emit "$OUT30U" | grep -q 'releasing staging:lock:resource:scraper:cycle'; then
    pass "case 30u: release_scraper_cycle_locks keeps a key held by this deploy's own token (no EVAL, released 0)"
  else
    fail "case 30u: expected the deploy's own lock kept, never released - got: $OUT30U"
  fi

  # 30c: redis-cli absent from PATH -> WARN + return 0, deploy continues
  # (no GET/TTL/DEL attempted, nothing fatal).
  OUT30C="$(run_release_locks_30 no-redis-cli 0)"
  if emit "$OUT30C" | grep -qi 'redis-cli not found' \
     && emit "$OUT30C" | grep -qi 'cycle locks left to expire' \
     && ! emit "$OUT30C" | grep -qi 'FATAL' \
     && ! emit "$OUT30C" | grep -qi 'released:'; then
    pass "case 30c: redis-cli absent -> WARN and return 0, no crash"
  else
    fail "case 30c: expected a WARN naming redis-cli absence and a clean return — got: $OUT30C"
  fi

  # 30d: dry-run -> no redis-cli call at all, only the dry-run log line.
  OUT30D="$(run_release_locks_30 held-both 1)"
  if emit "$OUT30D" | grep -qi '\[dry-run\] skipping scraper cycle-lock release' \
     && ! emit "$OUT30D" | grep -q ' GET '; then
    pass "case 30d: dry-run skips redis-cli entirely, logs the dry-run line only"
  else
    fail "case 30d: expected dry-run to skip redis-cli and log the dry-run line only — got: $OUT30D"
  fi

  # 30e: the token changes between GET and EVAL (the scraper's pm2
  # --cron-restart=*/30 grabbed a fresh lock in that window) -> EVAL's
  # compare returns 0, the key is left alone, and the summary reflects 0
  # released (never a false "released" claim for a lock we didn't own).
  OUT30E="$(run_release_locks_30 token-changed 0)"
  if emit "$OUT30E" | grep -q 'releasing staging:lock:resource:scraper:cycle (held: 111s remaining)' \
     && emit "$OUT30E" | grep -q 'staging:lock:resource:scraper:cycle token changed, not released' \
     && emit "$OUT30E" | grep -q 'staging:lock:resource:filing-auto-persist:cycle token changed, not released' \
     && emit "$OUT30E" | grep -q 'cycle locks released: 0' \
     && ! emit "$OUT30E" | grep -q 'DEL-CALLED-DIRECTLY'; then
    pass "case 30e: token changed between GET and EVAL -> 'token changed, not released', released count 0"
  else
    fail "case 30e: expected 'token changed, not released' + a released-0 summary when EVAL loses the race — got: $OUT30E"
  fi

  # 30f: the full argv log for a held-both run is EXACTLY six calls — one
  # GET, one TTL, one EVAL per key, nothing else (no stray key, no
  # additional command). #719: no call carries a "-t 3" flag — it is not a
  # real redis-cli option in any version, and the deployed redis-cli
  # 7.0.15 refuses it outright ("Unrecognized option ... '-t'"), which is
  # exactly why every real GET/TTL/EVAL used to come back empty. The 3s
  # bound now comes from the outer `timeout 3` wrapper, invisible to
  # redis-cli's own argv.
  RC_LOG_30F="$(emitn "$OUT30A" | awk '/^--- rc-log ---$/{f=1;next} f')"
  RC_LINES_30F="$(printf '%s\n' "$RC_LOG_30F" | grep -c .)"
  if [ "$RC_LINES_30F" -eq 6 ] \
     && [ "$(printf '%s\n' "$RC_LOG_30F" | grep -c ' GET ')" -eq 2 ] \
     && [ "$(printf '%s\n' "$RC_LOG_30F" | grep -c ' TTL ')" -eq 2 ] \
     && [ "$(printf '%s\n' "$RC_LOG_30F" | grep -c ' EVAL ')" -eq 2 ] \
     && [ "$(printf '%s\n' "$RC_LOG_30F" | grep -c ' DEL ')" -eq 0 ] \
     && [ "$(printf '%s\n' "$RC_LOG_30F" | grep -c -- '-t 3')" -eq 0 ] \
     && [ "$(printf '%s\n' "$RC_LOG_30F" | grep -c -- ' -u ')" -eq 0 ] \
     && [ "$(printf '%s\n' "$RC_LOG_30F" | grep -c 'staging:lock:resource:scraper:cycle')" -eq 3 ] \
     && [ "$(printf '%s\n' "$RC_LOG_30F" | grep -c 'staging:lock:resource:filing-auto-persist:cycle')" -eq 3 ]; then
    pass "case 30f: argv log is exactly GET/TTL/EVAL for the two known keys, no -t 3 on any call (#719), no other key or command"
  else
    fail "case 30f: expected exactly 6 calls (GET/TTL/EVAL x2 keys), none carrying -t 3, no stray key/command — got: $RC_LOG_30F"
  fi

  # 30g (#151): the keys carry the slot prefix derived from the scraper's
  # DATABASE_URL. No derivable database -> nothing is released (never the
  # unprefixed key, which is the other slot's lock or nobody's), WARN, rc 0.
  cp "$ENVDIR30/scraper.env" "$ENVDIR30/scraper.env.bak"
  printf 'REDIS_URL=redis://localhost:6379/1\n' > "$ENVDIR30/scraper.env"
  OUT30G="$(run_release_locks_30 held-both 0)"
  cp "$ENVDIR30/scraper.env.bak" "$ENVDIR30/scraper.env"
  if emit "$OUT30G" | grep -q 'cannot derive the Redis slot prefix' \
     && emit "$OUT30G" | grep -q 'cycle locks left to expire' \
     && ! emitn "$OUT30G" | grep -q ' GET '; then
    pass "case 30g: no DATABASE_URL in the scraper env -> no slot prefix -> WARN, no redis-cli call"
  else
    fail "case 30g: expected a WARN and zero redis-cli calls when the slot prefix cannot be derived — got: $OUT30G"
  fi

  # 30h (#151): the slot being deployed disagrees with the scraper env's
  # database (a prod deploy reading a staging DATABASE_URL) -> refuse.
  OUT30H="$(SLOT30=prod run_release_locks_30 held-both 0)"
  if emit "$OUT30H" | grep -q 'DEPLOY_SLOT=prod disagrees' \
     && ! emitn "$OUT30H" | grep -q ' GET '; then
    pass "case 30h: deploy slot prod vs staging database -> WARN naming the disagreement, no redis-cli call"
  else
    fail "case 30h: expected the slot/database disagreement to block the release — got: $OUT30H"
  fi

  # 30i (#151): matching slot -> prefixed keys, same as 30a.
  OUT30I="$(SLOT30=staging run_release_locks_30 held-both 0)"
  if emitn "$OUT30I" | grep -q -- '-h localhost -p 6379 -n 1 GET staging:lock:resource:scraper:cycle' \
     && emit "$OUT30I" | grep -q 'cycle locks released: 2'; then
    pass "case 30i: deploy slot staging + staging database -> staging:-prefixed keys released"
  else
    fail "case 30i: expected staging:-prefixed keys with a matching slot — got: $OUT30I"
  fi

  # 30j (#151): helper library absent -> WARN, nothing released.
  OUT30J="$(NO_SLOT_LIB30=1 run_release_locks_30 held-both 0)"
  if emit "$OUT30J" | grep -q 'redis-slot-prefix.sh not loaded' \
     && ! emitn "$OUT30J" | grep -q ' GET '; then
    pass "case 30j: slot helper not loaded -> WARN, no redis-cli call"
  else
    fail "case 30j: expected a WARN and no redis-cli call without the slot helper — got: $OUT30J"
  fi

  # --- Case 30m-30t (#1241): scheduled runs are cron-launched wakes
  # ($CURRENT_LINK/scripts/scraper-wake.sh), invisible to pm2. The lock value
  # is a UUID, so the owner test is a process test: a live wake of this slot
  # -> release NOTHING; no live scraper process -> the held lock is stale and
  # released with a line naming the owner token; unknowable -> keep.
  # 30m (a): a live cron wake of the slot -> no key read, none released.
  OUT30M="$(PGREP30=live run_release_locks_30 held-both 0)"
  if emit "$OUT30M" | grep -q 'cron-launched scraper wake of slot .* still running (pids: 4242' \
     && emit "$OUT30M" | grep -q 'none released' \
     && emitn "$OUT30M" | grep -qF 'PGREP-ARGV: -f /var/www/ipodhan/current-staging/(scripts/[s]craper-wake[.]sh|[^ ]*node_modules/[t]sx/dist/)' \
     && ! emitn "$OUT30M" | grep -q ' EVAL ' \
     && ! emitn "$OUT30M" | grep -q ' GET ' \
     && ! emit "$OUT30M" | grep -q 'released: '; then
    pass "case 30m: a live cron-launched wake of the slot -> its cycle locks are never read or released"
  else
    fail "case 30m: expected no GET/EVAL and a 'still running (pids: 4242)' line while a cron wake is alive — got: $OUT30M"
  fi

  # 30n (b): no live wake -> released as before, and pgrep WAS asked first.
  OUT30N="$(PGREP30=none run_release_locks_30 held-both 0)"
  if emitn "$OUT30N" | grep -q 'PGREP-ARGV: ' \
     && emit "$OUT30N" | grep -q 'cycle locks released: 2'; then
    pass "case 30n: no live cron wake -> pgrep consulted, both locks released as today"
  else
    fail "case 30n: expected a pgrep consult and 'cycle locks released: 2' — got: $OUT30N"
  fi

  # 30o (c): a held lock with no live owner is stale -> released, and the log
  # names the stale owner token for each key.
  if emit "$OUT30N" | grep -q 'staging:lock:resource:scraper:cycle stale: owner token=tok-abc has no live scraper process' \
     && emit "$OUT30N" | grep -q 'staging:lock:resource:filing-auto-persist:cycle stale: owner token=tok-abc has no live scraper process'; then
    pass "case 30o: a stale lock (owner process gone) is released with a line naming the owner token"
  else
    fail "case 30o: expected a 'stale: owner token=tok-abc' line per released key — got: $OUT30N"
  fi

  # 30p/30q: pgrep absent or erroring -> unknowable -> keep the locks.
  OUT30P="$(PGREP30=absent run_release_locks_30 held-both 0)"
  OUT30Q="$(PGREP30=broken run_release_locks_30 held-both 0)"
  if emit "$OUT30P" | grep -q 'cannot list cron-launched scraper wakes' \
     && ! emitn "$OUT30P" | grep -q ' GET ' \
     && emit "$OUT30Q" | grep -q 'cannot list cron-launched scraper wakes' \
     && ! emitn "$OUT30Q" | grep -q ' GET '; then
    pass "case 30p/30q: pgrep missing or failing -> WARN, no key read, locks left to expire"
  else
    fail "case 30p/30q: expected a WARN and no GET when liveness is unknowable — absent: $OUT30P / broken: $OUT30Q"
  fi

  # 30r: the pattern matches this slot's cron command lines only, and never
  # its own text (built at run time, bracketed; owner rule).
  PAT30R="$( CURRENT_LINK=/var/www/ipodhan/current; eval "$CRON_WAKE_FNS_30"; cron_wake_pattern )"
  if printf '%s\n' '/bin/sh -c SCRAPER_WAKE_TRIGGER=schedule /var/www/ipodhan/current/scripts/scraper-wake.sh data >> /var/log/ipodhan-scraper-wake-prod.log 2>&1' | grep -qE "$PAT30R" \
     && printf '%s\n' '/bin/sh /var/www/ipodhan/current/scripts/scraper-wake.sh live' | grep -qE "$PAT30R" \
     && ! printf '%s\n' '/bin/sh /var/www/ipodhan/current-staging/scripts/scraper-wake.sh data' | grep -qE "$PAT30R" \
     && ! printf '%s\n' "pgrep -f $PAT30R" | grep -qE "$PAT30R" \
     && printf '%s\n' '/usr/bin/node /var/www/ipodhan/current/scraper/node_modules/tsx/dist/cli.mjs src/index.ts --source=all data' | grep -qE "$PAT30R" \
     && printf '%s\n' 'timeout --signal=TERM --kill-after=60 7200 setsid sh -c echo $$ > "$0"; exec "$@" /tmp/g /usr/bin/node /var/www/ipodhan/current/node_modules/tsx/dist/cli.mjs src/index.ts' | grep -qE "$PAT30R" \
     && ! printf '%s\n' '/usr/bin/node /var/www/ipodhan/current-staging/scraper/node_modules/tsx/dist/cli.mjs src/index.ts' | grep -qE "$PAT30R" \
     && ! printf '%s\n' '/usr/bin/node /var/www/ipodhan/releases/20260929-1-abc/scraper/node_modules/tsx/dist/cli.mjs src/index.ts' | grep -qE "$PAT30R"; then
    pass "case 30r: the wake pattern ($PAT30R) matches this slot's cron wakes AND their timeout/tsx children (#1259 item 2: a SIGKILLed wake shell's child is still seen), not the other slot's, not pm2's releases/ path, not its own argv"
  else
    fail "case 30r: wake pattern '$PAT30R' matched wrongly (own slot / other slot / its own argv)"
  fi

  # 30s: the idle wait also waits (bounded) on a live cron wake, then
  # proceeds without refusing; with none it says so. Real function, stubs.
  WAIT_FN_30S="$(awk '/^wait_for_scraper_idle\(\) \{/,/^}$/' "$DEPLOY_SCRIPT")
$(awk '/^refuse_or_override_live_run\(\) \{/,/^}$/' "$DEPLOY_SCRIPT")
$(awk '/^wait_for_no_live_cron_wake\(\) \{/,/^}$/' "$DEPLOY_SCRIPT")"
  run_wait_30s() {
    ( log() { echo "LOG: $*"; }; warn() { echo "WARN: $*"; }; fatal() { echo "FATAL: $*"; exit 1; }
      sleep() { :; }; pm2_app_status() { printf 'stopped'; }
      DRY_RUN=1; SLOT=prod; CURRENT_LINK=/var/www/ipodhan/current; PM2_SCRAPER_APP=ipodhan-scraper
      MUTEX_MAX_WAIT=2; MUTEX_POLL=1; DEPLOY_DRYRUN_CRON_WAKE_PIDS="$1"
      eval "$CRON_WAKE_FNS_30"; eval "${2:-$WAIT_FN_30S}"; wait_for_scraper_idle; echo "RC=$?" ) 2>&1
  }
  OUT30S_LIVE="$(run_wait_30s 4242)" || true
  OUT30S_NONE="$(run_wait_30s '')" || true
  OUT30S_OVR="$(DEPLOY_ALLOW_LIVE_RUN=1 run_wait_30s 4242)" || true
  OUT30S_UNK="$(run_wait_30s UNKNOWABLE)" || true
  # #1259: at the bound the wait now REFUSES (fatal) unless the explicit override.
  if [ "$(emitn "$OUT30S_LIVE" | grep -c 'Cron-launched scraper wake of slot prod in flight (pids: 4242)')" -eq 2 ] \
     && emit "$OUT30S_LIVE" | grep -q "FATAL: refusing to deploy slot prod: a cron-launched scraper run of this slot is live before step 'build' (pids: 4242, still running after 2s" \
     && ! emit "$OUT30S_LIVE" | grep -q 'RC=' \
     && emit "$OUT30S_OVR" | grep -q "WARN: DEPLOY_ALLOW_LIVE_RUN=1: PROCEEDING to step 'build'" \
     && emit "$OUT30S_OVR" | grep -q 'RC=0' \
     && emit "$OUT30S_UNK" | grep -q 'FATAL: refusing .*liveness unknowable' \
     && ! emit "$OUT30S_UNK" | grep -q 'RC=' \
     && emit "$OUT30S_NONE" | grep -q 'No cron-launched scraper wake of slot prod running' \
     && emit "$OUT30S_NONE" | grep -q 'RC=0' \
     && ! emit "$OUT30S_NONE" | grep -q 'in flight'; then
    pass "case 30s: idle wait polls a live cron wake for the bounded window, then REFUSES (override proceeds with a WARN; unknowable refuses); none -> no wait"
  else
    fail "case 30s: expected two bounded polls then a refusal, override -> WARN + RC=0, unknowable -> refusal, none -> no wait — live: $OUT30S_LIVE / override: $OUT30S_OVR / unknowable: $OUT30S_UNK / none: $OUT30S_NONE"
  fi

  # 30t: mutation proofs, each on an in-memory copy of the extracted text
  # (sed on a string, never the file).
  M30_NOGUARD="$(printf '%s\n' "$RELEASE_LOCKS_FN_30" | sed 's/\[ -n "\$live_pids" \]/false/')"
  M30_ALWAYS="$(printf '%s\n' "$RELEASE_LOCKS_FN_30" | sed 's/\[ -n "\$live_pids" \]/true/')"
  M30_NOUNKNOWN="$(printf '%s\n' "$RELEASE_LOCKS_FN_30" | sed 's/if ! live_pids="\$(live_cron_wake_pids)"; then/live_pids="$(live_cron_wake_pids)" || true; if false; then/')"
  M30_NOSTALE="$(printf '%s\n' "$RELEASE_LOCKS_FN_30" | grep -v 'stale: owner token=')"
  M30S_NOWAIT="$(printf '%s\n' "$WAIT_FN_30S" | sed 's/if \[ -z "\$pids" \]; then/if true; then/')"
  M30S_ALWAYSOVR="$(printf '%s\n' "$WAIT_FN_30S" | sed 's/if \[ "\${DEPLOY_ALLOW_LIVE_RUN:-0}" = "1" \]; then/if true; then/')"
  M30S_UNKPASS="$(printf '%s\n' "$WAIT_FN_30S" | sed 's/refuse_or_override_live_run "\$step" "liveness unknowable: pgrep missing or failed"/:/')"
  if [ "$M30_NOGUARD" = "$RELEASE_LOCKS_FN_30" ] || [ "$M30_ALWAYS" = "$RELEASE_LOCKS_FN_30" ] \
     || [ "$M30_NOUNKNOWN" = "$RELEASE_LOCKS_FN_30" ] || [ "$M30_NOSTALE" = "$RELEASE_LOCKS_FN_30" ] \
     || [ "$M30S_NOWAIT" = "$WAIT_FN_30S" ] || [ "$M30S_ALWAYSOVR" = "$WAIT_FN_30S" ] \
     || [ "$M30S_UNKPASS" = "$WAIT_FN_30S" ]; then
    fail "case 30t: a mutation did not apply (pattern drifted) — every mutant must change the text"
  else
    MO_A="$(RELEASE_FN_OVERRIDE30="$M30_NOGUARD" PGREP30=live run_release_locks_30 held-both 0)"
    MO_B="$(RELEASE_FN_OVERRIDE30="$M30_ALWAYS" PGREP30=none run_release_locks_30 held-both 0)"
    MO_P="$(RELEASE_FN_OVERRIDE30="$M30_NOUNKNOWN" PGREP30=broken run_release_locks_30 held-both 0)"
    MO_C="$(RELEASE_FN_OVERRIDE30="$M30_NOSTALE" PGREP30=none run_release_locks_30 held-both 0)"
    MO_W="$(run_wait_30s 4242 "$M30S_NOWAIT")" || true
    if emit "$MO_A" | grep -q 'cycle locks released: 2'; then
      pass "case 30t mutation (a): without the live-wake guard a live cron run's locks ARE released — 30m's guard is load-bearing"
    else
      fail "case 30t mutation (a): removing the guard should release the live run's locks — got: $MO_A"
    fi
    if ! emit "$MO_B" | grep -q 'cycle locks released: 2'; then
      pass "case 30t mutation (b): a guard that always fires releases nothing with no live wake — 30n tells them apart"
    else
      fail "case 30t mutation (b): an always-true guard should block the no-live-wake release — got: $MO_B"
    fi
    if emit "$MO_P" | grep -q 'cycle locks released: 2'; then
      pass "case 30t mutation (unknowable): without the pgrep-failure fallback the locks are released blind — 30q is load-bearing"
    else
      fail "case 30t mutation (unknowable): dropping the fallback should release blind — got: $MO_P"
    fi
    if ! emit "$MO_C" | grep -q 'stale: owner token='; then
      pass "case 30t mutation (c): dropping the stale-owner line is caught by 30o's assertion"
    else
      fail "case 30t mutation (c): the stale line survived its own removal — got: $MO_C"
    fi
    if ! emit "$MO_W" | grep -q 'in flight (pids: 4242)'; then
      pass "case 30t mutation (wait): an idle wait that ignores cron wakes never polls — 30s is load-bearing"
    else
      fail "case 30t mutation (wait): the mutant still waited — got: $MO_W"
    fi
    MO_OVR="$(run_wait_30s 4242 "$M30S_ALWAYSOVR")" || true
    MO_UNK="$(run_wait_30s UNKNOWABLE "$M30S_UNKPASS")" || true
    if emit "$MO_OVR" | grep -q 'RC=0' && ! emit "$MO_OVR" | grep -q 'FATAL: refusing'; then
      pass "case 30t mutation (#1259 refuse): an override check that always passes lets a live run through — 30s's refusal assertion is load-bearing"
    else
      fail "case 30t mutation (#1259 refuse): the always-override mutant still refused — got: $MO_OVR"
    fi
    if emit "$MO_UNK" | grep -q 'RC=0' && ! emit "$MO_UNK" | grep -q 'FATAL: refusing'; then
      pass "case 30t mutation (#1259 unknowable): dropping the unknowable refusal proceeds blind — 30s's unknowable assertion is load-bearing"
    else
      fail "case 30t mutation (#1259 unknowable): the mutant still refused — got: $MO_UNK"
    fi
  fi

  rm -rf "$FAKEBIN30" "$ENVDIR30"

  # --- Case 30k (#151 round 1, finding 3): the AUTO-ROLLBACK restarts OLD
  # --- code, which reads the old UNPREFIXED cache keys - entries up to 7 days
  # --- old, some with no TTL, written before the flip to the slot namespace.
  # --- The rollback must clear those cache keys by the known cache-key
  # --- namespaces (SCAN, never KEYS), and must NEVER delete a lock key, a
  # --- non-cache state key, or any slot-prefixed / box-wide key.
  CLEAR_LEGACY_FN_30K="$(awk '/^clear_legacy_unprefixed_cache_keys\(\) \{/,/^}$/' "$DEPLOY_SCRIPT")"
  NS_LINE_30K="$(grep -E '^LEGACY_CACHE_KEY_NAMESPACES=' "$DEPLOY_SCRIPT" || true)"
  STATE_LINE_30K="$(grep -E '^LEGACY_NON_CACHE_KEY_PATTERNS=' "$DEPLOY_SCRIPT" || true)"
  STORE30K="$(mktemp)"; RCLOG30K="$(mktemp)"; FAKEBIN30K="$(mktemp -d)"; ENVDIR30K="$(mktemp -d)"
  printf 'REDIS_URL=redis://localhost:6379/0\n' > "$ENVDIR30K/web.env.local"
  printf 'DATABASE_URL=postgresql://u@db:5432/ipodhan\n' >> "$ENVDIR30K/web.env.local"
  printf 'REDIS_URL=redis://wrong:6379/9\n' > "$ENVDIR30K/scraper.env"
  printf '%s\n' \
    'ipo:slug:acme' 'ipo:list:all' 'gmp:latest:12' 'subscription:latest:12' 'calendar:2026-09' \
    'lock:resource:scraper:cycle' 'lock:resource:ipo:acme' 'lock:resource:filing-auto-persist:cycle' \
    'prod:ipo:slug:acme' 'staging:gmp:latest:12' 'db-ipodhan_test:ipo:x' \
    'subscription:suppressed-cycles:12' 'unrelated:key' > "$STORE30K"
  cat > "$FAKEBIN30K/redis-cli" <<FAKERC30K
#!/usr/bin/env bash
printf '%s\n' "\$*" >> '$RCLOG30K'
args=("\$@"); f=(); i=0; pattern=""; scan=0
while [ \$i -lt \${#args[@]} ]; do
  case "\${args[\$i]}" in
    -u|-n|-h|-p|--user) i=\$((i+2)); continue ;;
    --scan) scan=1; i=\$((i+1)); continue ;;
    --pattern) pattern="\${args[\$((i+1))]}"; i=\$((i+2)); continue ;;
    *) f+=("\${args[\$i]}"); i=\$((i+1)) ;;
  esac
done
if [ "\$scan" = 1 ]; then
  while IFS= read -r k; do
    case "\$k" in \$pattern) printf '%s\n' "\$k" ;; esac
  done < '$STORE30K'
  exit 0
fi
case "\${f[0]}" in
  UNLINK|DEL)
    n=0
    for k in "\${f[@]:1}"; do
      if grep -qxF -- "\$k" '$STORE30K'; then grep -vxF -- "\$k" '$STORE30K' > '$STORE30K.t'; mv '$STORE30K.t' '$STORE30K'; n=\$((n+1)); fi
    done
    echo "\$n" ;;
  KEYS) echo "KEYS-CALLED" >&2; exit 1 ;;
  *) echo "unexpected \${f[0]}" >&2; exit 1 ;;
esac
FAKERC30K
  chmod +x "$FAKEBIN30K/redis-cli"
  OUT30K="$(
    log() { echo "LOG: $*"; }
    warn() { echo "WARN: $*" >&2; }
    DRY_RUN=0
    WEB_ENV_FILE="$ENVDIR30K/web.env.local"
    SCRAPER_ENV_FILE="$ENVDIR30K/scraper.env"
    PATH="$FAKEBIN30K:$PATH"
    . "$SCRIPT_DIR/../lib/redis-cli-auth.sh"
    eval "$NS_LINE_30K"; eval "$STATE_LINE_30K"
    eval "$CLEAR_LEGACY_FN_30K"
    clear_legacy_unprefixed_cache_keys
  2>&1)"
  LEFT30K="$(sort "$STORE30K" | tr '\n' ' ')"
  WANT30K="$(printf '%s\n' 'db-ipodhan_test:ipo:x' 'lock:resource:filing-auto-persist:cycle' 'lock:resource:ipo:acme' 'lock:resource:scraper:cycle' 'prod:ipo:slug:acme' 'staging:gmp:latest:12' 'subscription:suppressed-cycles:12' 'unrelated:key' | sort | tr '\n' ' ')"
  if [ -n "$CLEAR_LEGACY_FN_30K" ] && [ "$LEFT30K" = "$WANT30K" ] \
     && emit "$OUT30K" | grep -q 'legacy unprefixed cache keys cleared: 5' \
     && grep -q -- '--scan --pattern ipo:\*' "$RCLOG30K" \
     && grep -q -- '-h localhost -p 6379 -n 0' "$RCLOG30K" \
     && ! grep -q 'redis://wrong' "$RCLOG30K" \
     && ! grep -qE '(^| )KEYS( |$)' "$RCLOG30K"; then
    pass "case 30k: rollback clears exactly the 5 unprefixed cache keys (SCAN, web REDIS_URL), never a lock, a state key, or a prod:/staging:/db- key"
  else
    fail "case 30k: expected only the unprefixed cache keys removed. left=[$LEFT30K] want=[$WANT30K] out=$OUT30K log=$(cat "$RCLOG30K")"
  fi

  # 30k-static: the AUTO-ROLLBACK branch calls it after the flip back and
  # BEFORE the old web process starts (so the first request it serves never
  # reads a stale unprefixed entry).
  RB_BLOCK_30K="$(awk '/log "AUTO-ROLLBACK to /,/rollback_start_web$/' "$DEPLOY_SCRIPT")"
  if emit "$RB_BLOCK_30K" | grep -q '^ *clear_legacy_unprefixed_cache_keys || true$' \
     && [ "$(emitn "$RB_BLOCK_30K" | grep -n 'clear_legacy_unprefixed_cache_keys' | cut -d: -f1)" -lt "$(emitn "$RB_BLOCK_30K" | grep -n 'rollback_start_web' | cut -d: -f1)" ]; then
    pass "case 30k static: the AUTO-ROLLBACK branch clears legacy cache keys before rollback_start_web"
  else
    fail "case 30k static: expected 'clear_legacy_unprefixed_cache_keys || true' before rollback_start_web in the AUTO-ROLLBACK branch — got: $RB_BLOCK_30K"
  fi

  # 30k-parity: the shell namespace list is exactly the set of top-level
  # namespaces in every cache-key definition file: the two cache-keys.ts files
  # plus the shared admin-queue key module (OD-136/OD-142; web re-exports it,
  # the scraper imports it). A new cache namespace added there without being
  # added here would survive a rollback, stale.
  NS_TS_30K="$(cat "$SCRIPT_DIR/../../web/lib/cache/cache-keys.ts" "$SCRIPT_DIR/../../packages/shared/src/cache/cache-keys.ts" \
    "$SCRIPT_DIR/../../packages/shared/src/utils/admin-queue-cache-keys.ts" \
    | grep -oE "[\`'][a-z_-]+:" | tr -d "\`'" | tr -d ':' | sort -u | tr '\n' ' ')"
  NS_SH_30K="$(eval "$NS_LINE_30K"; printf '%s\n' $LEGACY_CACHE_KEY_NAMESPACES | sort -u | tr '\n' ' ')"
  if [ -n "$NS_TS_30K" ] && [ "$NS_TS_30K" = "$NS_SH_30K" ]; then
    pass "case 30k parity: LEGACY_CACHE_KEY_NAMESPACES matches the namespaces in every cache-key definition file"
  else
    fail "case 30k parity: cache-keys.ts namespaces [$NS_TS_30K] != deploy-linux.sh LEGACY_CACHE_KEY_NAMESPACES [$NS_SH_30K]"
  fi
  rm -rf "$STORE30K" "$STORE30K.t" "$RCLOG30K" "$FAKEBIN30K" "$ENVDIR30K"

  # --- Case 30L (#719 round 1 review, MAJOR 2 — secret leak): a REDIS_URL
  # --- WITH a password must not leave REDISCLI_AUTH exported in the calling
  # --- shell after clear_legacy_unprefixed_cache_keys returns. That function
  # --- runs on the AUTO-ROLLBACK path, in the SAME shell that then starts
  # --- pm2 apps (rollback_start_web, the EXIT trap's resume_scraper) — an
  # --- exported secret there would show up in `pm2 env <id>`. Checked in
  # --- the SAME shell the function ran in (not the test's own shell), which
  # --- is the shell that matters.
  ENVDIR30L="$(mktemp -d)"
  FAKEBIN30L="$(mktemp -d)"
  printf 'REDIS_URL=redis://:FAKEPW@localhost:6379/0\n' > "$ENVDIR30L/web.env.local"  # secret-scan:allow (dummy test password FAKEPW, not a real credential)
  printf 'REDIS_URL=redis://:FAKEPW@localhost:6379/0\n' > "$ENVDIR30L/scraper.env"  # secret-scan:allow (dummy test password FAKEPW, not a real credential)
  printf '%s\n' '#!/bin/sh' 'if [ "$1" = "--scan" ] || [ "$1" = "-h" ]; then :; fi' 'exit 0' > "$FAKEBIN30L/redis-cli"
  chmod +x "$FAKEBIN30L/redis-cli"
  OUT30L="$(
    log() { echo "LOG: $*"; }
    warn() { echo "WARN: $*" >&2; }
    DRY_RUN=0
    WEB_ENV_FILE="$ENVDIR30L/web.env.local"
    SCRAPER_ENV_FILE="$ENVDIR30L/scraper.env"
    PATH="$FAKEBIN30L:$PATH"
    . "$SCRIPT_DIR/../lib/redis-cli-auth.sh"
    eval "$NS_LINE_30K"; eval "$STATE_LINE_30K"
    eval "$CLEAR_LEGACY_FN_30K"
    clear_legacy_unprefixed_cache_keys >/dev/null 2>&1
    if [ -n "${REDISCLI_AUTH+x}" ]; then
      echo "LEAKED:REDISCLI_AUTH=$REDISCLI_AUTH"
    else
      echo "CLEAN"
    fi
  )"
  if printf '%s' "$OUT30L" | grep -qx "CLEAN"; then
    pass "case 30L: REDISCLI_AUTH is not exported into the calling shell after clear_legacy_unprefixed_cache_keys"
  else
    fail "case 30L: REDISCLI_AUTH leaked into the calling shell — got: $OUT30L"
  fi
  rm -rf "$ENVDIR30L" "$FAKEBIN30L"
fi


# --- Case 34: every deploy PRINTS the release size and the shared Next cache
# --- size (item 23 S1). s16 moved the build cache out of the release dir on a
# --- size claim the deploy never measured; DoD 1 of item 23 needs a `du -sh`
# --- of the release on every deploy so the artifact threshold has real
# --- build-mode numbers to be set against.
ROOT34="$(fresh_root)"
export DEPLOY_ROOT="$ROOT34"
unset DEPLOY_FAIL_BUILD 2>/dev/null || true
if bash "$DEPLOY_SCRIPT" prod --dry-run --force >/tmp/deploy-test-34.log 2>&1; then
  if grep -q '^==> Release size: ' /tmp/deploy-test-34.log; then
    pass "case 34: the deploy prints a labelled release size"
  else
    fail "case 34: no 'Release size:' line in the deploy log"
    grep -i size /tmp/deploy-test-34.log || true
  fi
  if grep -q '^==> Next build cache size: ' /tmp/deploy-test-34.log; then
    pass "case 34: the deploy prints the shared Next cache size separately"
  else
    fail "case 34: no 'Next build cache size:' line in the deploy log"
  fi
  if grep -q '^==> Release size: size unavailable' /tmp/deploy-test-34.log; then
    fail "case 34: release size came back unavailable on a healthy run (du should have worked)"
  else
    pass "case 34: the release size is a real measurement, not the fallback"
  fi
else
  fail "case 34: dry-run deploy exited non-zero"
  cat /tmp/deploy-test-34.log
fi
unset DEPLOY_ROOT

# --- Case 34b (mutation): a BROKEN `du` must not fail the deploy — it prints
# --- an honest "size unavailable: <reason>" and the deploy still succeeds.
# --- A deploy must never die measuring itself.
ROOT34B="$(fresh_root)"
DU_STUB_DIR="$(fresh_root)/broken-du"
mkdir -p "$DU_STUB_DIR"
printf '#!/bin/sh
exit 1
' > "$DU_STUB_DIR/du"
chmod +x "$DU_STUB_DIR/du"
export DEPLOY_ROOT="$ROOT34B"
if PATH="$DU_STUB_DIR:$PATH" bash "$DEPLOY_SCRIPT" prod --dry-run --force >/tmp/deploy-test-34b.log 2>&1; then
  if grep -q '^==> Release size: size unavailable: du exited ' /tmp/deploy-test-34b.log; then
    pass "case 34b: a failing du prints an honest 'size unavailable: <reason>' line"
  else
    fail "case 34b: expected an honest size-unavailable line when du fails"
    grep -i size /tmp/deploy-test-34b.log || true
  fi
  TARGET34B="$(current_target "$ROOT34B/current")"
  if [ -n "$TARGET34B" ] && [ -d "$TARGET34B" ]; then
    pass "case 34b: the deploy still completed and flipped 'current' with du broken"
  else
    fail "case 34b: 'current' did not resolve to a release dir after a du failure"
  fi
else
  fail "case 34b: a failing du KILLED the deploy — the measurement must never be fatal"
  cat /tmp/deploy-test-34b.log
fi
unset DEPLOY_ROOT


# --- Case 44 (B16b, OD-186 step 2): the REAL apply_migrations, decide_and_take_dump and -----------
# --- stage_promotion_prereqs. A deploy with nothing to apply never needs a dump; any journal -----
# --- entry to apply is dumped BEFORE the skipped-entry apply and the migrate, and a failed dump ---
# --- stops everything with the database unchanged. Fake node, npx and dump script only. ----------
DUMP44_FN="$(sed -n '/^decide_and_take_dump()/,/^}/p' "$DEPLOY_SCRIPT")"
MIGR44_FN="$(sed -n '/^apply_migrations()/,/^}/p' "$DEPLOY_SCRIPT")"
STAGE44_FN="$(sed -n '/^stage_promotion_prereqs()/,/^}$/p' "$DEPLOY_SCRIPT")"
HELPER44_FN="$(sed -n '/^run_with_env_file()/,/^}/p' "$DEPLOY_SCRIPT")"
SKIP44_FN="$(sed -n '/^apply_skipped_journal_entries()/,/^}/p' "$DEPLOY_SCRIPT")"
ASSERT44_FN="$(sed -n '/^assert_journal_recorded()/,/^}/p' "$DEPLOY_SCRIPT")"
if [ -z "$DUMP44_FN" ] || [ -z "$MIGR44_FN" ] || [ -z "$STAGE44_FN" ] || [ -z "$HELPER44_FN" ]; then
  fail "case 44: could not extract decide_and_take_dump/apply_migrations/stage_promotion_prereqs/run_with_env_file - renamed?"
else
  REL44="$(mktemp -d)"; BIN44="$(mktemp -d)"; ENV44="$(mktemp -d)"; SD44="$(mktemp -d)"; LOG44="$(mktemp)"
  mkdir -p "$REL44/scripts/deploy" "$REL44/web/drizzle/migrations/meta"
  printf 'DATABASE_URL=postgresql://fake-44/db\n' > "$ENV44/web.env"
  printf '#!/usr/bin/env bash\necho "assert-migrations" >> "$LOG44_FILE"\nexit 0\n' > "$SD44/assert-migrations-applied.sh"
  # fake dump script: records, fails when FAKE_DUMP_FAIL is set
  printf '#!/usr/bin/env bash\necho "dump" >> "$LOG44_FILE"\n[ -z "${FAKE_DUMP_FAIL:-}" ] || { echo "REFUSED: fake" >&2; exit 1; }\necho "DUMP_OK fake"\n' > "$REL44/scripts/deploy/dump-before-delete.sh"
  # fake node: verify answers by FAKE_VERIFY (none|pending|error), promotion status by FAKE_PROMO
  cat > "$BIN44/node" <<'EONODE'
#!/usr/bin/env bash
case "$1" in
  *skipped-migrations.mjs)
    case "$2" in
      verify)
        # the first verify is the dump decision; later ones (after the migrate) see a recorded ledger
        n=$(cat "$LOG44_FILE.v" 2>/dev/null || echo 0); echo $((n+1)) > "$LOG44_FILE.v"
        [ "$n" -eq 0 ] || exit 0
        case "${FAKE_VERIFY:-none}" in
          none) exit 0 ;;
          pending) echo "FATAL: 0 skipped and 2 pending journal entr(ies) are not recorded in this database." >&2; exit 1 ;;
          error) echo "connect ECONNREFUSED postgresql://u:pw@h/db" >&2; exit 1 ;;
        esac ;;
      apply) echo "apply-skipped" >> "$LOG44_FILE"; exit 0 ;;
    esac ;;
  *staged-promotion-prereqs.mjs) [ "$2" = status ] && { echo "${FAKE_PROMO:-applied}"; exit 0; }; echo "stage" >> "$LOG44_FILE"; exit 1 ;;
esac
exit 0
EONODE
  printf '#!/usr/bin/env bash\ncase "$1" in drizzle-kit) echo "migrate" >> "$LOG44_FILE" ;; esac\nexit 0\n' > "$BIN44/npx"
  chmod +x "$BIN44/node" "$BIN44/npx" "$SD44/assert-migrations-applied.sh" "$REL44/scripts/deploy/dump-before-delete.sh"
  run_44() { # $1 verify state, $2 dump fail (1/""), $3 promo state, $4 extra shell before apply_migrations
    : > "$LOG44"; rm -f "$LOG44.v"
    (
      eval "$HELPER44_FN"; eval "$DUMP44_FN"; eval "$MIGR44_FN"; eval "$STAGE44_FN"; eval "$SKIP44_FN"; eval "$ASSERT44_FN"
      log() { echo "==> $*"; }
      DRY_RUN=0; RELEASE_DIR="$REL44"; SCRIPT_DIR="$SD44"; WEB_ENV_FILE="$ENV44/web.env"; SLOT="staging"
      ROOT="$ENV44"; RELEASE_NAME="rel44"; PROMOTION_TAG="tag44"
      export FAKE_VERIFY="$1" FAKE_DUMP_FAIL="$2" FAKE_PROMO="$3" LOG44_FILE="$LOG44"
      PATH="$BIN44:$PATH"
      eval "$4"
      apply_migrations; echo "rc=$?"
    ) 2>&1
  }
  seq44() { tr '\n' ' ' < "$LOG44" | sed 's/ $//'; }
  bad44=""
  OUT="$(run_44 none "" applied "")"
  [ "$(seq44)" = "apply-skipped migrate assert-migrations" ] && echo "$OUT" | grep -q 'DUMP_SKIPPED SKIPPED=0 PENDING=0' || bad44="$bad44 A-nothing-pending($(seq44))"
  OUT="$(run_44 pending "" applied "")"
  [ "$(seq44)" = "dump apply-skipped migrate assert-migrations" ] && echo "$OUT" | grep -q 'DUMP_NEEDED SKIPPED=0 PENDING=2' && ! echo "$OUT" | grep -q '^FATAL' || bad44="$bad44 B-pending-dump-first($(seq44))"
  OUT="$(run_44 pending 1 applied "")"
  [ "$(seq44)" = "dump" ] && echo "$OUT" | grep -q 'FATAL: no usable database dump' && echo "$OUT" | grep -q 'rc=1' || bad44="$bad44 C-dump-failure-stops($(seq44))"
  OUT="$(run_44 error "" applied "")"
  echo "$OUT" | grep -q 'DUMP_NEEDED verify error: ' && ! echo "$OUT" | grep -q 'pw@' && [ "$(seq44)" = "dump apply-skipped migrate assert-migrations" ] || bad44="$bad44 F-verify-error-dumps-and-hides-url($(seq44))"
  # D: pending promotion, real stage_promotion_prereqs. With the dump taken it reaches stage (fake fails there); the dump ran exactly once, first.
  OUT="$(run_44 pending "" pending "")"
  [ "$(seq44)" = "dump apply-skipped" ] || [ "$(seq44)" = "dump apply-skipped stage" ] || bad44="$bad44 D-promotion-pending-dump-once-first($(seq44))"
  # D2 / guard 2: stage_promotion_prereqs called with no dump taken refuses before any stage call.
  OUT="$(run_44 none "" pending 'apply_migrations() { local DUMP_STATE=""; stage_promotion_prereqs "postgresql://fake-44/db" "$REL44/j.json"; echo "rc=$?"; }')"
  echo "$OUT" | grep -q 'no database dump was taken this run' && echo "$OUT" | grep -q 'rc=1' && [ ! -s "$LOG44" ] || bad44="$bad44 D2-guard2-refuses($(seq44))"
  # E: guard 1: decide_and_take_dump stubbed to a no-op, apply_migrations refuses before any migrate step.
  OUT="$(run_44 none "" applied 'decide_and_take_dump() { return 0; }')"
  echo "$OUT" | grep -q 'no dump decision was made' && [ ! -s "$LOG44" ] || bad44="$bad44 E-guard1-refuses($(seq44))"
  if [ -z "$bad44" ]; then
    pass "case 44 (B16b): no dump when nothing is pending; dump once and first when something is; failed dump stops before any apply or migrate; both guards refuse a missing decision; verify errors dump and never print a URL"
  else
    fail "case 44 (B16b):$bad44"
  fi
  rm -rf "$REL44" "$BIN44" "$ENV44" "$SD44"; rm -f "$LOG44"
fi
if [ "$FAILED" -ne 0 ]; then
  echo "deploy-linux.test.sh: FAILED"
  exit 1
fi

echo "deploy-linux.test.sh: all cases passed"

# --- Case 31 (item 7 slice 1, REWRITTEN): the pm2 kill switch is GONE and --
# --- --no-autorestart SURVIVES. This case previously asserted the OPPOSITE  --
# --- (that pm2 start carried --cron-restart=<per-slot cron>). That flag was  --
# --- the only thing bounding a hung scraper, and it bounded it by KILLING it  --
# --- every 30 minutes - which is exactly what OD-55 ("let the scraper take    --
# --- whatever time it needs", owner 2026-09-11) forbids. It is removed, and   --
# --- scripts/scraper-wake.sh's external `timeout` ceiling is the new bound.   --
# ---                                                                         --
# --- BOTH halves are asserted, deliberately: dropping the wrong flag is the   --
# --- realistic mistake here. --no-autorestart going would turn a one-shot     --
# --- cycle into a hot restart loop; --cron-restart staying would keep the     --
# --- 30-minute kill that makes the 2-hour ceiling decorative.                 --
unset SCRAPER_CRON_OVERRIDE 2>/dev/null || true

ROOT31="$(fresh_root)"
export DEPLOY_ROOT="$ROOT31"

bash "$DEPLOY_SCRIPT" prod --dry-run --force >/tmp/deploy-test-31-prod.log 2>&1 || fail "case 31: prod dry-run failed"

# Half 1: the kill switch is gone from the scraper's pm2 start line.
if grep -F -- '--cron-restart' /tmp/deploy-test-31-prod.log >/dev/null 2>&1; then
  fail "case 31: pm2 start still carries --cron-restart - the 30-minute kill switch is back and the 2-hour ceiling is decorative"
  grep -F -- '--cron-restart' /tmp/deploy-test-31-prod.log
else
  pass "case 31: pm2 start no longer carries --cron-restart (the kill switch is gone)"
fi

# Half 2: --no-autorestart survives. Without it the scraper stops being a
# one-shot and pm2 restarts it the instant each cycle exits - a hot loop.
if grep -F -- '--no-autorestart' /tmp/deploy-test-31-prod.log >/dev/null 2>&1; then
  pass "case 31: pm2 start still carries --no-autorestart (still a one-shot, not a restart loop)"
else
  fail "case 31: --no-autorestart was dropped - the scraper would hot-restart on every cycle exit"
fi

# Half 3: pm2 now starts the WAKE WRAPPER, not the tsx entrypoint directly.
# This is what makes the lock-skip and the ceiling reachable at all: a pm2
# entry pointing straight at src/index.ts bypasses both.
if grep -F -- 'pm2 start scripts/scraper-wake.sh' /tmp/deploy-test-31-prod.log >/dev/null 2>&1; then
  pass "case 31: pm2 starts scripts/scraper-wake.sh (lock-skip + ceiling are in the path)"
else
  fail "case 31: pm2 does not start scripts/scraper-wake.sh - the wrapper is not what runs, so neither guard is reachable"
  grep -F -- 'pm2 start' /tmp/deploy-test-31-prod.log || true
fi

# Half 4: STATIC, on the real (non-dry-run) code path. The dry-run log is a
# separate literal from the real invocation and the two have drifted in this
# script before (that is why case 8b/11/32e exist). Assert the real pm2 start
# lines for BOTH scraper start sites - restart_pm2 and resume_scraper - carry
# no --cron-restart.
if grep -n 'pm2 start' "$DEPLOY_SCRIPT" | grep -F 'scraper-wake.sh' >/dev/null 2>&1; then
  pass "case 31: the real (non-dry-run) pm2 start path references scraper-wake.sh"
else
  fail "case 31: no real pm2 start line references scraper-wake.sh"
fi
if grep -F -- '--cron-restart=' "$DEPLOY_SCRIPT" | grep -F 'pm2 start' >/dev/null 2>&1; then
  fail "case 31: a real pm2 start line in the deploy script still passes --cron-restart="
else
  pass "case 31: no real pm2 start line in the deploy script passes --cron-restart="
fi

unset DEPLOY_ROOT

# --- Case 31d: W-178 round 2 Opus MINOR-4 — a malformed SCRAPER_CRON_OVERRIDE
# --- (not exactly 5 whitespace-separated fields, or a field with characters
# --- outside [0-9*,/-]) must abort BEFORE any pm2 delete/stop — proven here
# --- by asserting the fatal message fires and the log never reaches a
# --- 'pm2 delete' line, not just that the process exits non-zero.
ROOT31D="$(fresh_root)"
export DEPLOY_ROOT="$ROOT31D"
export SCRAPER_CRON_OVERRIDE="not a valid cron"
if bash "$DEPLOY_SCRIPT" prod --dry-run --force >/tmp/deploy-test-31d.log 2>&1; then
  fail "case 31d: a malformed SCRAPER_CRON_OVERRIDE should have aborted the deploy, but it exited 0"
else
  if grep -q 'FATAL: SCRAPER_CRON_OVERRIDE is not a 5-field cron' /tmp/deploy-test-31d.log; then
    pass "case 31d: malformed SCRAPER_CRON_OVERRIDE aborts with the expected FATAL message"
  else
    fail "case 31d: expected the FATAL SCRAPER_CRON_OVERRIDE message in the log"
    cat /tmp/deploy-test-31d.log
  fi
  if grep -q 'pm2 delete' /tmp/deploy-test-31d.log; then
    fail "case 31d: log reached 'pm2 delete' — the cron validation did not abort early enough"
  else
    pass "case 31d: no 'pm2 delete' reached before the malformed-cron abort"
  fi
fi
unset SCRAPER_CRON_OVERRIDE
unset DEPLOY_ROOT

# --- Case 32: G-I (#194) — deployed-sha lineage gate before the flip -------
# T-264 P2-4: prod once served 1a0b76f, a commit that existed only on an
# unmerged branch, while missing main's merged fix. The served-SHA probe
# only proves served==deployed; it never proved deployed is ON origin/main.
# These cases exercise the REAL `git fetch origin main` + `git merge-base
# --is-ancestor` check via the DEPLOY_TEST_LINEAGE_SHA dry-run test hook —
# NOT against $SHA (which in dry-run defaults to the test runner's own PR
# branch tip, never yet an ancestor of origin/main pre-merge; checking it
# for real would fail every OTHER case in this suite).
#
# Round 3 (PR #353 review): the ORIGINAL setup fetched/cloned THIS repo's
# real 'origin' (github.com/abhayla/IPODhan) — exit 128 on the hosted
# pr-gate runner, whose checkout has no network/credentials for that.
# Every case-32 sub-case now runs against a fully LOCAL git fixture: a bare
# "upstream" repo (stands in for origin) plus a work clone that adds an
# 'unmerged' branch never pushed upstream — all under mktemp, all file://,
# no network anywhere in this block.
FIXTURE_UPSTREAM="$(fresh_root)/upstream.git"
git init -q --bare "$FIXTURE_UPSTREAM"

FIXTURE_WORK="$(fresh_root)/work"
mkdir -p "$FIXTURE_WORK" && assert_hermetic_repo "$FIXTURE_WORK"
git init -q "$FIXTURE_WORK"
(
  cd "$FIXTURE_WORK" || exit 1
  assert_hermetic_repo "$FIXTURE_WORK"
  git config user.email "test@example.com"
  git config user.name "deploy-linux fixture"
  git checkout -q -b main
  for i in 1 2 3 4 5 6; do
    echo "commit $i" > "file$i.txt"
    git add "file$i.txt"
    git commit -q -m "main commit $i"
  done
  git remote add origin "$FIXTURE_UPSTREAM"
  git push -q origin main
  # 'unmerged' branch: one extra commit that is NEVER pushed to the
  # upstream — exactly the "commit exists only on an unmerged branch" shape
  # from T-264 P2-4. Created (and its objects thereby retained locally)
  # BEFORE the check-repo clone below, so that clone's object store has it.
  git checkout -q -b unmerged
  echo "unmerged change" > unmerged.txt
  git add unmerged.txt
  git commit -q -m "unmerged commit (never merged to main, never pushed)"
) >/tmp/deploy-test-32-fixture-setup.log 2>&1 \
  || { fail "case 32 fixture setup failed"; cat /tmp/deploy-test-32-fixture-setup.log; }

ORIGIN_MAIN_SHA="$(cd "$FIXTURE_WORK" && git rev-parse main)"
OLDER_ANCESTOR_SHA="$(cd "$FIXTURE_WORK" && git rev-parse main~5)"
NON_ANCESTOR_SHA="$(cd "$FIXTURE_WORK" && git rev-parse unmerged)"

# The repo assert_deployed_sha_lineage() actually runs its git commands
# against (via DEPLOY_LINEAGE_REPO_ROOT) for every case-32 sub-case below —
# a clone of FIXTURE_WORK (so it holds the unmerged commit's OBJECTS too),
# with 'origin' repointed at the bare upstream (which never received
# 'unmerged') so `git merge-base --is-ancestor` sees exactly what a real
# unmerged-branch deploy would: the sha is a real, resolvable commit, but
# not reachable from origin/main.
FIXTURE_CHECK_REPO="$(fresh_root)/check-repo"
git clone -q "$FIXTURE_WORK" "$FIXTURE_CHECK_REPO" >/tmp/deploy-test-32-clone.log 2>&1 \
  || { fail "case 32 fixture clone failed"; cat /tmp/deploy-test-32-clone.log; }
(cd "$FIXTURE_CHECK_REPO" && git remote set-url origin "$FIXTURE_UPSTREAM")
export DEPLOY_LINEAGE_REPO_ROOT="$FIXTURE_CHECK_REPO"

# --- Case 32a: ancestor of origin/main -> proceeds, logs "lineage OK" ------
ROOT32A="$(fresh_root)"
export DEPLOY_ROOT="$ROOT32A"
export DEPLOY_TEST_LINEAGE_SHA="$ORIGIN_MAIN_SHA"
if bash "$DEPLOY_SCRIPT" prod --dry-run --force >/tmp/deploy-test-32a.log 2>&1; then
  if grep -qF "lineage OK: $ORIGIN_MAIN_SHA is on origin/main" /tmp/deploy-test-32a.log; then
    pass "case 32a: sha on origin/main proceeds and logs lineage OK"
  else
    fail "case 32a: expected a 'lineage OK' line naming $ORIGIN_MAIN_SHA"
    cat /tmp/deploy-test-32a.log
  fi
else
  fail "case 32a: dry-run deploy of an origin/main-ancestor sha should have exited 0"
  cat /tmp/deploy-test-32a.log
fi
unset DEPLOY_TEST_LINEAGE_SHA DEPLOY_ROOT

# --- Case 32b: NOT an ancestor of origin/main -> exit 1, FATAL names the ---
# --- sha, and 'current' is never flipped ($NON_ANCESTOR_SHA is the local  -
# --- fixture's 'unmerged' branch tip, set up above: a real, resolvable    -
# --- commit that was never pushed to the bare upstream, i.e. exactly the  -
# --- "unmerged branch" shape from T-264 P2-4).
ROOT32B="$(fresh_root)"
export DEPLOY_ROOT="$ROOT32B"
export DEPLOY_TEST_LINEAGE_SHA="$NON_ANCESTOR_SHA"
if bash "$DEPLOY_SCRIPT" prod --dry-run --force >/tmp/deploy-test-32b.log 2>&1; then
  fail "case 32b: an unmerged-branch sha should have refused to deploy, but it exited 0"
  cat /tmp/deploy-test-32b.log
else
  if grep -qF "FATAL: $NON_ANCESTOR_SHA is not an ancestor of origin/main" /tmp/deploy-test-32b.log; then
    pass "case 32b: unmerged-branch sha exits non-zero with a FATAL line naming the sha"
  else
    fail "case 32b: expected a FATAL line naming $NON_ANCESTOR_SHA"
    cat /tmp/deploy-test-32b.log
  fi
  if grep -q '==> Flipping ' /tmp/deploy-test-32b.log; then
    fail "case 32b: log reached the flip line — the lineage gate did not abort before it"
  else
    pass "case 32b: no flip line reached before the lineage abort"
  fi
  # Round 2 HIGH finding: the gate used to run right before the flip (step
  # 8.5), AFTER the build, the venv swap, and 'drizzle-kit migrate' against
  # the live DB — an unmerged sha would already have migrated prod and left
  # a ~3GB orphaned release dir before being refused. It now runs at step
  # 0.5, immediately after $SHA is resolved, before any of that. Prove it by
  # asserting the build/migrate log lines never appear at all.
  if grep -qF 'Building release (npm ci' /tmp/deploy-test-32b.log; then
    fail "case 32b: the build step ran before the lineage abort — gate is not early enough"
  else
    pass "case 32b: no build line reached before the lineage abort"
  fi
  if grep -qF "skipping real 'drizzle-kit migrate'" /tmp/deploy-test-32b.log || grep -qF 'Applying database migrations' /tmp/deploy-test-32b.log; then
    fail "case 32b: the migrate step ran before the lineage abort — gate is not early enough"
  else
    pass "case 32b: no migrate line reached before the lineage abort"
  fi
fi
unset DEPLOY_TEST_LINEAGE_SHA DEPLOY_ROOT

# --- Case 32c: escape hatch ALLOW_UNMERGED_DEPLOY=1 -> proceeds, logs loudly
ROOT32C="$(fresh_root)"
export DEPLOY_ROOT="$ROOT32C"
export DEPLOY_TEST_LINEAGE_SHA="$NON_ANCESTOR_SHA"
export ALLOW_UNMERGED_DEPLOY=1
if bash "$DEPLOY_SCRIPT" prod --dry-run --force >/tmp/deploy-test-32c.log 2>&1; then
  if grep -qF "ALLOW_UNMERGED_DEPLOY=1" /tmp/deploy-test-32c.log && grep -qF "$NON_ANCESTOR_SHA" /tmp/deploy-test-32c.log; then
    pass "case 32c: escape hatch proceeds and logs loudly, naming the sha"
  else
    fail "case 32c: expected a loud ALLOW_UNMERGED_DEPLOY log line naming $NON_ANCESTOR_SHA"
    cat /tmp/deploy-test-32c.log
  fi
  if grep -q '==> Flipping ' /tmp/deploy-test-32c.log; then
    pass "case 32c: deploy proceeded to the flip under the escape hatch"
  else
    fail "case 32c: escape hatch should have let the deploy reach the flip"
  fi
else
  fail "case 32c: ALLOW_UNMERGED_DEPLOY=1 should have let the deploy proceed, but it exited non-zero"
  cat /tmp/deploy-test-32c.log
fi
unset DEPLOY_TEST_LINEAGE_SHA DEPLOY_ROOT ALLOW_UNMERGED_DEPLOY

# --- Case 32d: shallow checkout — the check must deepen, not false-refuse -
# --- a real ancestor it simply can't see yet at depth 1. Round 3: uses a  -
# --- REAL `--depth 1` clone of the LOCAL bare fixture upstream (file://,  -
# --- no network) instead of the real GitHub origin, which exit-128'd on   -
# --- the hosted pr-gate runner (no credentials/network for that clone).
SHALLOW_DIR="$(fresh_root)/shallow"
# --depth is silently ignored by git on a plain local-path clone ("use
# file:// instead") — an explicit file:// URL is required for a REAL
# shallow clone to be created here.
if git clone -q --depth 1 --branch main "file://$FIXTURE_UPSTREAM" "$SHALLOW_DIR" >/tmp/deploy-test-32d-clone.log 2>&1 \
  && [ "$(cd "$SHALLOW_DIR" && git rev-parse --is-shallow-repository 2>/dev/null)" = "true" ]; then
  ROOT32D="$(fresh_root)"
  export DEPLOY_ROOT="$ROOT32D"
  export DEPLOY_TEST_LINEAGE_SHA="$OLDER_ANCESTOR_SHA"
  export DEPLOY_LINEAGE_REPO_ROOT="$SHALLOW_DIR"
  if bash "$DEPLOY_SCRIPT" prod --dry-run --force >/tmp/deploy-test-32d.log 2>&1; then
    if grep -qF "shallow checkout detected" /tmp/deploy-test-32d.log \
      && grep -qF "lineage OK" /tmp/deploy-test-32d.log; then
      pass "case 32d: shallow checkout deepens then confirms lineage OK for a real ancestor"
    else
      fail "case 32d: expected a shallow-deepen line then a lineage OK line"
      cat /tmp/deploy-test-32d.log
    fi
  else
    fail "case 32d: a real ancestor sha should proceed even from a shallow checkout (after deepening)"
    cat /tmp/deploy-test-32d.log
  fi
  unset DEPLOY_TEST_LINEAGE_SHA DEPLOY_ROOT
else
  fail "case 32d: could not create a local --depth 1 clone of the fixture upstream — see /tmp/deploy-test-32d-clone.log"
  cat /tmp/deploy-test-32d-clone.log
fi
unset DEPLOY_LINEAGE_REPO_ROOT

# --- Case 32e: non-dry-run path also calls the lineage check (no test hook
# --- gate) — proven statically since a real deploy needs a real box; the
# --- guard is that assert_deployed_sha_lineage "$SHA" appears in the
# --- non-DRY_RUN branch, not behind a dry-run-only conditional.
if grep -qF 'assert_deployed_sha_lineage "$SHA"' "$DEPLOY_SCRIPT"; then
  pass "case 32e: the real (non-dry-run) deploy path calls the lineage check unconditionally"
else
  fail "case 32e: expected assert_deployed_sha_lineage \"\$SHA\" wired into the real deploy path"
fi

# --- Case 35 (#621): every step in deploy-linux.yml whose intent is "this ---
# --- deploy did not complete" must ALSO fire on a CANCELLATION. GitHub's ---
# --- `failure()` is FALSE for a cancelled job, so a step guarded by --------
# --- `failure()` alone is BLIND to it. Measured 2026-09-11: run -----------
# --- 34549307959 was cancelled when unattended-upgrades restarted the ------
# --- self-hosted runner service mid-build; the reporting step never ran, ---
# --- so no Notifier page and no deploy-failure STATUS row were produced, ---
# --- and the cancelled deploy was noticed only by a human reading the ------
# --- Actions tab hours later. These are STATIC assertions on the workflow --
# --- file: a real cancellation cannot be exercised offline, and -----------
# --- deliberately cancelling a live deploy is itself the half-built- -------
# --- release hazard that `cancel-in-progress: false` exists to avoid.
WORKFLOW_FILE="$SCRIPT_DIR/../../.github/workflows/deploy-linux.yml"

if [ ! -f "$WORKFLOW_FILE" ]; then
  fail "case 35: $WORKFLOW_FILE not found - workflow renamed or moved?"
else
  # The reporting step both pages the Notifier AND writes the deploy-failure
  # STATUS row (scripts/deploy-status.mjs set), so one guard covers both.
  REPORT_STEP="$(sed -n '/- name: Report owner on deploy failure or cancellation/,$p' "$WORKFLOW_FILE")"

  if [ -z "$REPORT_STEP" ]; then
    fail "case 35: could not locate the deploy-reporting step in $WORKFLOW_FILE - step renamed? (#621 guard is now blind)"
  else
    if emitn "$REPORT_STEP" | grep -qF 'if: failure() || cancelled()'; then
      pass "case 35: the deploy-reporting step fires on a cancellation, not only a failure"
    else
      fail "case 35: the deploy-reporting step is NOT guarded by 'failure() || cancelled()' - a cancelled deploy would page nobody (#621)"
      emitn "$REPORT_STEP" | grep -F 'if:' || true
    fi

    if emitn "$REPORT_STEP" | grep -qF 'deploy-status.mjs set'; then
      pass "case 35: the deploy-failure STATUS write shares the cancellation-aware guard"
    else
      fail "case 35: 'deploy-status.mjs set' is no longer inside the cancellation-aware reporting step (#621) - it may have moved to a failure()-only step"
    fi
  fi

  # No step may keep a BARE `if: failure()` - every one of them means "did not
  # complete". A future step that genuinely wants failure-but-not-cancel must
  # say so explicitly and update this case with the reason.
  if grep -nE '^[[:space:]]*if:[[:space:]]*failure\(\)[[:space:]]*$' "$WORKFLOW_FILE" > /tmp/deploy-test-33-bare.log 2>&1; then
    fail "case 35: a bare 'if: failure()' remains in deploy-linux.yml - it is blind to cancellations (#621)"
    cat /tmp/deploy-test-33-bare.log
  else
    pass "case 35: no bare 'if: failure()' guard remains in deploy-linux.yml"
  fi

  # --- Case 35b: the report TEXT must distinguish cancelled from failed. A
  # --- cancellation reported as "deploy FAILED" sends the reader hunting for
  # --- a build error that does not exist.
  if grep -qF 'JOB_STATUS="${{ job.status }}"' "$WORKFLOW_FILE"; then
    pass "case 35b: the reporting step reads job.status to tell cancelled from failed"
  else
    fail "case 35b: the reporting step does not read job.status - its text cannot distinguish a cancellation (#621)"
  fi

  if grep -qF 'OUTCOME_WORD="CANCELLED"' "$WORKFLOW_FILE" && grep -qF 'OUTCOME_WORD="FAILED"' "$WORKFLOW_FILE"; then
    pass "case 35b: both CANCELLED and FAILED outcome words are defined"
  else
    fail "case 35b: expected both OUTCOME_WORD=\"CANCELLED\" and OUTCOME_WORD=\"FAILED\" in the reporting step (#621)"
  fi

  if grep -qF 'deploy-linux ${OUTCOME_WORD} ${SHA} ${SLOT}' "$WORKFLOW_FILE"; then
    pass "case 35b: the Notifier title carries the outcome word, not a hardcoded FAILED"
  else
    fail "case 35b: the Notifier title does not interpolate OUTCOME_WORD - a cancellation would still page 'deploy-linux FAILED' (#621)"
  fi
fi

# --- Case 36 (#706): the `decide` job (the first ~170 lines of the file, ---
# --- everything before `  deploy:`) must ALSO report failure/cancellation --
# --- - only `deploy` had a reporting step (added by #627). A runner --------
# --- restart during `decide` - the measured root cause behind #621, which -
# --- hit the OTHER job - pages nobody unless `decide` has its own guard. --
if [ ! -f "$WORKFLOW_FILE" ]; then
  fail "case 36: $WORKFLOW_FILE not found - workflow renamed or moved?"
else
  # Isolate the `decide:` job's own text (everything from `  decide:` up to
  # but not including `  deploy:`), so this case can never accidentally
  # match the `deploy` job's own, differently-named reporting step.
  DECIDE_JOB="$(awk '/^  decide:/{f=1} /^  deploy:/{f=0} f{print}' "$WORKFLOW_FILE")"

  if [ -z "$DECIDE_JOB" ]; then
    fail "case 36: could not isolate the 'decide:' job body in $WORKFLOW_FILE - job renamed/reordered? (#706 guard is now blind)"
  else
    if emitn "$DECIDE_JOB" | grep -qF -- '- name: Report owner on decide failure or cancellation'; then
      pass "case 36: the decide job has its own failure/cancellation reporting step"
    else
      fail "case 36: no 'Report owner on decide failure or cancellation' step found inside the decide job (#706)"
    fi

    DECIDE_REPORT_STEP="$(emitn "$DECIDE_JOB" | sed -n '/- name: Report owner on decide failure or cancellation/,$p')"
    if emitn "$DECIDE_REPORT_STEP" | grep -qF 'if: failure() || cancelled()'; then
      pass "case 36: the decide-reporting step fires on a cancellation, not only a failure"
    else
      fail "case 36: the decide-reporting step is NOT guarded by 'failure() || cancelled()' - a cancelled decide would page nobody (#706)"
    fi

    if emitn "$DECIDE_REPORT_STEP" | grep -qF 'JOB_STATUS="${{ job.status }}"'; then
      pass "case 36: the decide-reporting step reads job.status to tell cancelled from failed"
    else
      fail "case 36: the decide-reporting step does not read job.status - its text cannot distinguish a cancellation (#706)"
    fi

    if emitn "$DECIDE_REPORT_STEP" | grep -qF 'OUTCOME_WORD="CANCELLED"' && emitn "$DECIDE_REPORT_STEP" | grep -qF 'OUTCOME_WORD="FAILED"'; then
      pass "case 36: both CANCELLED and FAILED outcome words are defined for decide"
    else
      fail "case 36: expected both OUTCOME_WORD values in the decide-reporting step (#706)"
    fi

    if emitn "$DECIDE_REPORT_STEP" | grep -qF 'deploy-linux decide ${OUTCOME_WORD} ${SHA} ${SLOT}'; then
      pass "case 36: the decide Notifier title carries the outcome word, not a hardcoded FAILED"
    else
      fail "case 36: the decide Notifier title does not interpolate OUTCOME_WORD (#706)"
    fi
  fi

  # No step inside `decide:` may keep a bare `if: failure()` - it would be
  # blind to a cancellation the same way #621 was.
  if emitn "$DECIDE_JOB" | grep -nE '^[[:space:]]*if:[[:space:]]*failure\(\)[[:space:]]*$' > /tmp/deploy-test-36-bare.log 2>&1; then
    fail "case 36: a bare 'if: failure()' remains inside the decide job - it is blind to cancellations (#706)"
    cat /tmp/deploy-test-36-bare.log
  else
    pass "case 36: no bare 'if: failure()' guard remains inside the decide job"
  fi
fi

# --- Case 37 (#649): BEHAVIOUR test, not a text grep. Round-1 review --------
# --- (Tier A, REVISE) found that a text-grep-only case 37 stayed green -----
# --- under mutations that: set the success condition to `if true`, delete -
# --- the public curl line, invert the condition, or move the probe after --
# --- the blind `exit 0`. This version extracts the gate step's OWN `run:` -
# --- block out of the real workflow file and actually EXECUTES it (with a -
# --- fake `curl` on PATH standing in for the network), so a mutation that -
# --- changes behaviour is caught by an assertion on the real $GITHUB_OUTPUT
# --- `proceed=` value, not by matching a comment or a variable name.
if [ ! -f "$WORKFLOW_FILE" ]; then
  fail "case 37: $WORKFLOW_FILE not found - workflow renamed or moved?"
else
  GATE_RUN_BLOCK="/tmp/deploy-test-37-gate-block.sh"
  # Extract the bash body of the "Decide whether a window staging deploy is
  # needed" step's `run: |` block: start at the first `run: |` line after
  # its `id: gate` marker, stop at the next step (`      - name:`, 6-space
  # indent). Trailing comment lines belonging to the NEXT step may be
  # swept in too (this extraction is indentation-agnostic, unlike YAML's
  # own block-scalar rule) - harmless, since a `#`-led line is a valid bash
  # comment regardless of its column.
  awk '
    /id: gate/ {ingate=1}
    ingate && /^        run: \|/ && !started {capture=1; started=1; next}
    capture && /^      - name:/ {capture=0; exit}
    capture {print}
  ' "$WORKFLOW_FILE" > "$GATE_RUN_BLOCK"

  if [ ! -s "$GATE_RUN_BLOCK" ]; then
    fail "case 37: could not extract the gate step's run: block from $WORKFLOW_FILE (#649 behaviour harness cannot run - step renamed/restructured?)"
  else
    if ! bash -n "$GATE_RUN_BLOCK" 2>/tmp/deploy-test-37-syntax.log; then
      fail "case 37: the extracted gate run: block is not valid bash - see /tmp/deploy-test-37-syntax.log"
      cat /tmp/deploy-test-37-syntax.log
    else
      pass "case 37: the extracted gate run: block is valid, executable bash"
    fi

    # Fake `curl` on PATH: routes by URL. The loopback probe (127.0.0.1)
    # ALWAYS fails here - simulating "PORT_FILE readable-but-wrong, or the
    # loopback port firewalled/dead" (#649's own scenario) - so every case
    # below reaches the public-fallback branch under test. The public
    # staging endpoint's response is controlled by FAKE_PUBLIC_MODE.
    FAKE_BIN_DIR="$(mktemp -d)"
    cat > "$FAKE_BIN_DIR/curl" <<'FAKECURL'
#!/usr/bin/env bash
url="${@: -1}"
case "$url" in
  http://127.0.0.1:*)
    exit 7
    ;;
  https://staging.ipodhan.com/api/version\?*)
    case "${FAKE_PUBLIC_MODE:-fail}" in
      head) printf '{"data":{"sha":"%s"}}' "$FAKE_HEAD_SHA" ;;
      unknown) printf '{"data":{"sha":"unknown"}}' ;;
      garbage) printf 'not-json-at-all' ;;
      *) exit 7 ;;
    esac
    ;;
  *)
    exit 1
    ;;
esac
FAKECURL
    chmod +x "$FAKE_BIN_DIR/curl"

    # Runs the real gate block as a real subprocess with the fake curl
    # first on PATH, a real $GITHUB_OUTPUT file, and MODE=window (the only
    # mode where this branch is reachable at all). Sets $LAST_PROCEED to the
    # `proceed=` value the block actually wrote (empty if none), and writes
    # the block's full stdout/stderr to $2 (a case-specific log file) so
    # callers can assert on WHICH branch actually ran, not only the final
    # proceed value - two different branches can produce the same proceed
    # value (the #649 public-fallback branch, and the pre-existing
    # git-cat-file "served sha is not a commit in this clone" branch further
    # down both end in proceed=true), so the proceed value alone is not
    # enough to prove the RIGHT branch ran. Round-1 review measured exactly
    # this: mutating the fallback's own success/failure check to `if true`
    # still landed on proceed=true for the fail/unknown/garbage cases via
    # that OTHER branch, staying green under a proceed-only assertion.
    LAST_PROCEED=""
    run_gate_case() {
      local public_mode="$1" log_file="$2" head_sha="$3" out_file
      out_file="$(mktemp)"
      (
        PATH="$FAKE_BIN_DIR:$PATH"
        export PATH FAKE_PUBLIC_MODE="$public_mode" FAKE_HEAD_SHA="$head_sha"
        export MODE=window SLOT=staging HEAD_SHA="$head_sha" RUN_ID=999999
        export GITHUB_OUTPUT="$out_file"
        unset GITHUB_STEP_SUMMARY NOTIFIER_URL NOTIFIER_KEY 2>/dev/null
        # Round 2 (#1091): production runs this step's `run:` block via the
        # step's own explicit `shell: bash --noprofile --norc -o pipefail
        # {0}` (no -e), but the schedule-gate test suite deliberately also
        # exercises it under -e as defense-in-depth against a future shell
        # override - and that run caught a real bug (RUN_ID unbound under
        # -u when not exported). Match that here too: -e -o pipefail.
        bash --noprofile --norc -e -o pipefail "$GATE_RUN_BLOCK" >"$log_file" 2>&1
      )
      LAST_PROCEED="$(grep -E '^proceed=' "$out_file" 2>/dev/null | tail -n1 | cut -d= -f2)"
      rm -f "$out_file"
    }

    FIXED_HEAD_SHA="deadbeef00000000000000000000000000000000"
    LOG_HEAD="/tmp/deploy-test-37-log-head.txt"
    LOG_FAIL="/tmp/deploy-test-37-log-fail.txt"
    LOG_UNKNOWN="/tmp/deploy-test-37-log-unknown.txt"
    LOG_GARBAGE="/tmp/deploy-test-37-log-garbage.txt"

    run_gate_case head "$LOG_HEAD" "$FIXED_HEAD_SHA"
    if [ "$LAST_PROCEED" = "false" ]; then
      pass "case 37: public fallback reports staging already serves HEAD -> proceed=false (no deploy needed)"
    else
      fail "case 37: expected proceed=false when the public fallback reports HEAD's own sha - got '$LAST_PROCEED' (#649)"
    fi
    if grep -qF 'Public fallback succeeded' "$LOG_HEAD"; then
      pass "case 37: the HEAD case took the public-fallback SUCCESS branch (not a coincidental proceed value)"
    else
      fail "case 37: the HEAD case did not log 'Public fallback succeeded' - proceed=false may be coming from a different branch (#649)"
    fi

    run_gate_case fail "$LOG_FAIL" "$FIXED_HEAD_SHA"
    if [ "$LAST_PROCEED" = "true" ]; then
      pass "case 37: both loopback and public curl fail -> proceed=true (deploy blind, per #649's own erring-toward-deploy design)"
    else
      fail "case 37: expected proceed=true when both the loopback and public reads fail - got '$LAST_PROCEED' (#649)"
    fi
    # This is the assertion that catches the round-1 'if true' mutation: it
    # proves the code actually took the #649 blind-deploy ELSE branch (whose
    # note() text is unique - "was probed as a second read") rather than
    # coincidentally landing on proceed=true via the unrelated git-cat-file
    # "not a commit in this clone" branch further down the script.
    if grep -qF 'was probed as a second read' "$LOG_FAIL"; then
      pass "case 37: the fail case actually took the #649 blind-deploy branch (not a coincidental proceed value via the unrelated git-cat-file fallback)"
    else
      fail "case 37: proceed=true did not come from the #649 blind-deploy branch - the public-fallback success check may have been mutated to always succeed (e.g. 'if true') (#649)"
    fi

    run_gate_case unknown "$LOG_UNKNOWN" "$FIXED_HEAD_SHA"
    if [ "$LAST_PROCEED" = "true" ]; then
      pass "case 37: public probe returns the literal 'unknown' placeholder -> proceed=true (deploy blind)"
    else
      fail "case 37: expected proceed=true when the public probe returns 'unknown' - got '$LAST_PROCEED' (#649)"
    fi
    if grep -qF 'was probed as a second read' "$LOG_UNKNOWN"; then
      pass "case 37: the unknown case actually took the #649 blind-deploy branch (not a coincidental proceed value)"
    else
      fail "case 37: proceed=true for the 'unknown' case did not come from the #649 blind-deploy branch (#649)"
    fi

    run_gate_case garbage "$LOG_GARBAGE" "$FIXED_HEAD_SHA"
    if [ "$LAST_PROCEED" = "true" ]; then
      pass "case 37: public probe returns unparseable garbage -> proceed=true (deploy blind)"
    else
      fail "case 37: expected proceed=true when the public probe returns unparseable garbage - got '$LAST_PROCEED' (#649)"
    fi
    if grep -qF 'was probed as a second read' "$LOG_GARBAGE"; then
      pass "case 37: the garbage case actually took the #649 blind-deploy branch (not a coincidental proceed value)"
    else
      fail "case 37: proceed=true for the garbage case did not come from the #649 blind-deploy branch (#649)"
    fi

    rm -f "$LOG_HEAD" "$LOG_FAIL" "$LOG_UNKNOWN" "$LOG_GARBAGE"

    # Static, cheap checks that complement the behaviour cases above: the
    # real hostname (never a placeholder) and a cache-busting query param
    # are present in the actual workflow source.
    if grep -qF 'https://staging.ipodhan.com/api/version' "$GATE_RUN_BLOCK"; then
      pass "case 37: the gate step probes the real public staging hostname (staging.ipodhan.com), not a placeholder"
    else
      fail "case 37: expected a probe against https://staging.ipodhan.com/api/version in the gate step (#649) - never invent a hostname, grep the repo for the real one"
    fi

    if grep -qE 'PUBLIC_VERSION_URL="https://staging\.ipodhan\.com/api/version\?[a-zA-Z0-9_]+=' "$GATE_RUN_BLOCK"; then
      pass "case 37: the public probe URL carries a cache-busting query param"
    else
      fail "case 37: the public probe URL is not cache-busted with a query param (#649 - staging is behind Cloudflare/nginx)"
    fi

    rm -rf "$FAKE_BIN_DIR"
  fi
fi

# --- Case 38 (#698): every wake says what launched it ----------------------
# scripts/assert-repair-held.mjs counts only scheduled cycles. It can only tell
# a scheduled wake from a deploy restart if the two launch sites label
# themselves: every crontab line install_scraper_cron() writes carries
# SCRAPER_WAKE_TRIGGER=schedule, and every REAL scraper `pm2 start` carries
# SCRAPER_WAKE_TRIGGER=deploy. The cron half runs the real function against a
# fake crontab seeded with an OLD unlabelled line, so it also proves the
# upgrade replaces that line rather than adding a second one (idempotent).
CRON_FN38="$(sed -n '/^install_scraper_cron()/,/^}/p' "$DEPLOY_SCRIPT")"
if [ -z "$CRON_FN38" ]; then
  fail "case 38: could not extract install_scraper_cron() from $DEPLOY_SCRIPT - renamed?"
else
  C38="$(mktemp -d)"
  mkdir -p "$C38/bin"
  cat > "$C38/bin/crontab" <<'FAKECRON'
#!/bin/sh
case "${1:-}" in
  -l) [ -f "$FAKE_CRONTAB_FILE" ] && cat "$FAKE_CRONTAB_FILE"; exit 0 ;;
  -)  cat > "$FAKE_CRONTAB_FILE"; exit 0 ;;
  *)  echo "fake crontab: unexpected args: $*" >&2; exit 2 ;;
esac
FAKECRON
  chmod +x "$C38/bin/crontab"
  for slot38 in prod staging; do
    FAKE_CRONTAB_FILE="$C38/table-$slot38"
    export FAKE_CRONTAB_FILE
    printf '%s\n' '0 3 * * * /usr/local/bin/some-other-job.sh' \
      "*/30 * * * * $C38/current/scripts/scraper-wake.sh data >> $C38/wake.log 2>&1 # ipodhan-scraper-wake:$slot38" > "$FAKE_CRONTAB_FILE"
    (
      PATH="$C38/bin:$PATH"; export PATH
      DRY_RUN=0
      SLOT="$slot38"
      if [ "$slot38" = prod ]; then SCRAPER_CRON='*/30 * * * *'; else SCRAPER_CRON='15,45 * * * *'; fi
      CURRENT_LINK="$C38/current"
      SCRAPER_CRON_MARKER="# ipodhan-scraper-wake:$SLOT"
      SCRAPER_WAKE_LOG="$C38/wake.log"
      log() { :; }
      warn() { echo "WARN: $*" >&2; }
      eval "$CRON_FN38"
      install_scraper_cron
      install_scraper_cron
    ) > "$C38/install-$slot38.log" 2>&1
    STORED38="$(cat "$FAKE_CRONTAB_FILE")"
    WAKE_TOTAL38="$(printf '%s\n' "$STORED38" | grep -cF 'scraper-wake.sh' || true)"
    WAKE_LABELLED38="$(printf '%s\n' "$STORED38" | grep -F 'scraper-wake.sh' | grep -cE ' SCRAPER_WAKE_TRIGGER=schedule [^ ]*scraper-wake\.sh ' || true)"
    DATA_LINES38="$(printf '%s\n' "$STORED38" | grep -cF "ipodhan-scraper-wake:$slot38" || true)"
    OTHER38="$(printf '%s\n' "$STORED38" | grep -cF 'some-other-job.sh' || true)"
    if [ "${WAKE_TOTAL38:-0}" -ge 5 ] && [ "$WAKE_TOTAL38" = "$WAKE_LABELLED38" ] && [ "$DATA_LINES38" = 1 ] && [ "$OTHER38" = 1 ]; then
      pass "case 38: $slot38 - every installed scraper cron line ($WAKE_LABELLED38/$WAKE_TOTAL38) carries SCRAPER_WAKE_TRIGGER=schedule; the old unlabelled data line was replaced (1 data line after two installs), the unrelated entry kept"
    else
      fail "case 38: $slot38 - expected every scraper cron line labelled schedule, 1 data line, 1 unrelated entry (labelled=$WAKE_LABELLED38 total=$WAKE_TOTAL38 data=$DATA_LINES38 other=$OTHER38)"
      printf '%s\n' "$STORED38"
    fi
    if printf '%s\n' "$STORED38" | grep -F 'ipodhan-scraper-wake:' | grep -qE '^(\*/30|15,45) \* \* \* \* '; then
      pass "case 38: $slot38 - the data line still starts with its cadence (the #663 crontab check reads it with startsWith)"
    else
      fail "case 38: $slot38 - the data line no longer starts with its cadence"
    fi
  done
  rm -rf "$C38"
fi

STRIPPED38="$(grep -vE '^[[:space:]]*#' "$DEPLOY_SCRIPT")"
PM2_LINES38="$(emitn "$STRIPPED38" | grep -E 'pm2 start .*scraper-wake\.sh' | grep -v '\[dry-run\]' || true)"
PM2_COUNT38="$(emitn "$PM2_LINES38" | grep -c . || true)"
PM2_LABELLED38="$(emitn "$PM2_LINES38" | grep -c 'SCRAPER_WAKE_TRIGGER=deploy ' || true)"
if [ "${PM2_COUNT38:-0}" -ge 2 ] && [ "$PM2_COUNT38" = "$PM2_LABELLED38" ]; then
  pass "case 38: every real scraper pm2 start ($PM2_LABELLED38/$PM2_COUNT38) carries SCRAPER_WAKE_TRIGGER=deploy"
else
  fail "case 38: expected every real scraper pm2 start to carry SCRAPER_WAKE_TRIGGER=deploy (labelled=$PM2_LABELLED38 total=$PM2_COUNT38)"
fi

# --- Case 39: #630 - orphan release-dir + orphan build cleanup at deploy ---
# --- start. A deploy killed mid-build (unattended-upgrades restarting the --
# --- Actions runner mid-job) skips the EXIT trap (SIGKILL cannot be -------
# --- trapped), so cleanup_failed_release_dir() never runs for that --------
# --- invocation and its half-built release dir + build process survive ----
# --- indefinitely. Driven at function level (release names are runtime ----
# --- timestamps) - same isolation technique as case 33d/33f. --------------
CLEANUP_ORPHAN_FN="$(sed -n '/^cleanup_orphan_release_dirs()/,/^}/p' "$DEPLOY_SCRIPT")"
if [ -n "$CLEANUP_ORPHAN_FN" ] && [ -n "$RESOLVE_LINK_FN" ] && [ -n "$COLLECT_LIVE_FN" ]; then
  run_orphan_cleanup_39() {
    # $1 = fixture root, $2 = log file, $3 = this invocation's own (not-yet-created) RELEASE_DIR
    local froot="$1" logf="$2" reldir="$3"
    (
      eval "$RESOLVE_LINK_FN"
      eval "$COLLECT_LIVE_FN"
      eval "$CLEANUP_ORPHAN_FN"
      log() { echo "==> $*"; }
      warn() { echo "WARN: $*" >&2; }
      fatal() { echo "FATAL: $*" >&2; exit 1; }
      DRY_RUN=1
      DEPLOY_DRYRUN_PM2_RELEASE_DIRS=""
      ROOT="$froot"
      RELEASES_DIR="$froot/releases"
      RELEASE_DIR="$reldir"
      cleanup_orphan_release_dirs
    ) >"$logf" 2>&1
  }

  # --- 39a: a half-built orphan (no marker, no pidfile) OLDER than the -----
  # --- newest completed release is removed; `current`'s target and a -------
  # --- retention-kept older COMPLETED release both survive. ----------------
  R39A="$(mktemp -d)"
  mkdir -p "$R39A/releases/20260901-090000-1111111" \
           "$R39A/releases/20260905-101112-3333333" \
           "$R39A/releases/20260910-120000-2222222"
  : > "$R39A/releases/20260901-090000-1111111/.deploy-complete"
  : > "$R39A/releases/20260910-120000-2222222/.deploy-complete"
  printf '%s\n' "$R39A/releases/20260910-120000-2222222" > "$R39A/current"
  run_orphan_cleanup_39 "$R39A" /tmp/deploy-test-39a.log "$R39A/releases/20260915-000000-8888888"
  if [ -d "$R39A/releases/20260905-101112-3333333" ]; then
    fail "case 39a: the half-built orphan (no marker, no pidfile, older than a later completed release) was NOT removed"
  else
    pass "case 39a: the half-built orphan with no marker and no pidfile, older than a later completed release, was removed"
  fi
  if [ -d "$R39A/releases/20260901-090000-1111111" ] && [ -d "$R39A/releases/20260910-120000-2222222" ]; then
    pass "case 39a: both completed releases (current, and a retention-kept older one) survive"
  else
    fail "case 39a: a completed release was removed"
  fi
  if grep -q "orphan-cleanup: removed orphan release dir" /tmp/deploy-test-39a.log; then
    pass "case 39a: the removal is logged with its path"
  else
    fail "case 39a: no 'orphan-cleanup: removed orphan release dir' log line"
  fi
  rm -rf "$R39A"

  # --- 39b: a stale pidfile (recorded pid is dead) -> pidfile removed, the --
  # --- half-built dir removed. -----------------------------------------------
  R39B="$(mktemp -d)"
  mkdir -p "$R39B/releases/20260901-090000-1111111" "$R39B/releases/20260905-101112-4444444"
  : > "$R39B/releases/20260901-090000-1111111/.deploy-complete"
  printf '%s\n' "$R39B/releases/20260901-090000-1111111" > "$R39B/current"
  ( : ) & DEADPID39=$!
  wait "$DEADPID39" 2>/dev/null || true
  echo "$DEADPID39" > "$R39B/releases/20260905-101112-4444444/.build.pid"
  run_orphan_cleanup_39 "$R39B" /tmp/deploy-test-39b.log "$R39B/releases/20260915-000000-8888888"
  if [ -d "$R39B/releases/20260905-101112-4444444" ]; then
    fail "case 39b: a dir with a stale (dead-pid) build pidfile was NOT removed"
  else
    pass "case 39b: a dir with a stale build pidfile (dead pid) was removed"
  fi
  if grep -q "orphan-cleanup: removing stale build pidfile" /tmp/deploy-test-39b.log; then
    pass "case 39b: the stale-pidfile removal is logged"
  else
    fail "case 39b: no 'orphan-cleanup: removing stale build pidfile' log line"
  fi
  rm -rf "$R39B"

  # --- 39c: a LIVE pid (a build genuinely still running - another deploy, --
  # --- or the orphan build process #630 describes) is never killed by ------
  # --- this cleanup; it refuses to proceed instead (owner rule 5: a -------
  # --- process-stop must never match on a bare/reused pid without proof). --
  # No spawned/backgrounded process here on purpose: after ~38 prior cases'
  # worth of background jobs (probes, fake pm2 apps, mutex holders) in one
  # long-running shell, a freshly `sleep N &`-ed job proved flaky under this
  # harness's job control (hung intermittently past this point on a slow/
  # loaded box). This test's own PID ($$) is unconditionally alive for the
  # whole duration of this script and needs no spawn/kill/wait at all - it
  # exercises the exact same `kill -0 "$pid"` liveness branch with zero
  # background-job risk.
  R39C="$(mktemp -d)"
  mkdir -p "$R39C/releases/20260901-090000-1111111" "$R39C/releases/20260905-101112-5555555"
  : > "$R39C/releases/20260901-090000-1111111/.deploy-complete"
  printf '%s\n' "$R39C/releases/20260901-090000-1111111" > "$R39C/current"
  echo "$$" > "$R39C/releases/20260905-101112-5555555/.build.pid"
  set +e
  run_orphan_cleanup_39 "$R39C" /tmp/deploy-test-39c.log "$R39C/releases/20260915-000000-8888888"
  RC39C=$?
  set -e
  if [ "$RC39C" -ne 0 ] && grep -q "^FATAL: orphan-cleanup: .*LIVE build process" /tmp/deploy-test-39c.log; then
    pass "case 39c: a live build pidfile refuses to proceed (rc=$RC39C) instead of touching anything"
  else
    fail "case 39c: expected a non-zero rc and a FATAL '...LIVE build process' line (rc=$RC39C)"
    cat /tmp/deploy-test-39c.log
  fi
  if [ -d "$R39C/releases/20260905-101112-5555555" ]; then
    pass "case 39c: the directory with a live build was left untouched"
  else
    fail "case 39c: the directory with a live build was removed"
  fi
  # Static, mutation-proof check that the cleanup structurally CANNOT signal
  # a build process (owner rule 5): the only `kill` call in the function
  # body is the `kill -0` liveness probe, never a `kill -TERM`/`kill -9`/
  # bare `kill <pid>` that would actually stop it.
  KILL_CALLS_39C="$(printf '%s\n' "$CLEANUP_ORPHAN_FN" | grep -oE 'kill[[:space:]]+-?[A-Za-z0-9]*' || true)"
  KILL_NOT_DASH0_39C="$(printf '%s\n' "$KILL_CALLS_39C" | grep -v -- '-0' | grep -c . || true)"
  if [ -n "$KILL_CALLS_39C" ] && [ "${KILL_NOT_DASH0_39C:-0}" -eq 0 ]; then
    pass "case 39c: cleanup_orphan_release_dirs() contains only 'kill -0' liveness checks, never a signal that stops the process"
  else
    fail "case 39c: expected only 'kill -0' in cleanup_orphan_release_dirs() - found: $KILL_CALLS_39C"
  fi
  rm -rf "$R39C"

  # --- 39d: a marker-less dir is left alone when NO completed release ------
  # --- exists yet to compare it against - the grandfather case for the -----
  # --- very first deploy after this mechanism ships (nothing has a marker --
  # --- yet; must not wipe pre-existing, legitimately retained history). ----
  R39D="$(mktemp -d)"
  mkdir -p "$R39D/releases/20260905-101112-6666666"
  run_orphan_cleanup_39 "$R39D" /tmp/deploy-test-39d.log "$R39D/releases/20260915-000000-8888888"
  if [ -d "$R39D/releases/20260905-101112-6666666" ]; then
    pass "case 39d: a marker-less dir is left alone when no completed release exists yet to compare against"
  else
    fail "case 39d: a marker-less dir was removed with nothing completed to compare against - would wipe pre-existing history on the first run after shipping"
  fi
  rm -rf "$R39D"

  # --- 39e: a release kept for investigation after an auto-rollback --------
  # --- (.deploy-rolled-back) is never swept as orphan debris. --------------
  R39E="$(mktemp -d)"
  mkdir -p "$R39E/releases/20260901-090000-1111111" "$R39E/releases/20260905-101112-7777777"
  : > "$R39E/releases/20260901-090000-1111111/.deploy-complete"
  : > "$R39E/releases/20260905-101112-7777777/.deploy-rolled-back"
  printf '%s\n' "$R39E/releases/20260901-090000-1111111" > "$R39E/current"
  run_orphan_cleanup_39 "$R39E" /tmp/deploy-test-39e.log "$R39E/releases/20260915-000000-8888888"
  if [ -d "$R39E/releases/20260905-101112-7777777" ]; then
    pass "case 39e: a release kept for investigation after an auto-rollback is never swept as orphan debris"
  else
    fail "case 39e: a rolled-back (kept-for-investigation) release dir was removed"
  fi
  if grep -q "orphan-cleanup: keeping .* kept for investigation" /tmp/deploy-test-39e.log; then
    pass "case 39e: the keep is logged with its reason"
  else
    fail "case 39e: no 'orphan-cleanup: keeping ... kept for investigation' log line"
  fi
  rm -rf "$R39E"

  # --- 39f: review round 1 MAJOR - a pre-PR (marker-less) release layout ---
  # --- must survive TWO consecutive deploys, not just one. The grandfather -
  # --- guard (39d) protects a marker-less dir only while NO completed ------
  # --- release exists yet in that slot; the very next deploy after this ----
  # --- ships marks ITS OWN release complete, and from then on every ---------
  # --- pre-existing marker-less release reads as "unmarked and older than --
  # --- the newest completed release" - exactly this function's own --------
  # --- definition of orphan debris. Simulated (owner-reported, matches the -
  # --- real prod layout): releases 0905/0906/0907-f0c66b6b, current at -----
  # --- f0c66b6b, none marked. D1 (this mechanism's first run against this --
  # --- slot) must backfill every one of them; D2 must then find every dir --
  # --- already marked and delete nothing that retention would keep. -------
  # Mutation harness: every mutant runs against a TEMP COPY of the extracted
  # function TEXT (never the real file on disk) - $DEPLOY_SCRIPT is hashed
  # before and after and must be byte-identical throughout.
  ORIG_SHA256_39F="$(sha256sum "$DEPLOY_SCRIPT" | cut -d' ' -f1)"

  run_39f_scenario() {
    # $1 = the cleanup_orphan_release_dirs() function TEXT to use (real or a
    # mutant), $2 = log file. Prints the fixture root on stdout.
    local cleanup_fn_text="$1" logf="$2" froot
    froot="$(mktemp -d)"
    mkdir -p "$froot/releases/20260905-153542-d38b72aa" \
             "$froot/releases/20260906-152438-f9b67d0a" \
             "$froot/releases/20260907-170024-f0c66b6b"
    printf '%s\n' "$froot/releases/20260907-170024-f0c66b6b" > "$froot/current"
    # --- deploy D1: this mechanism's first-ever run against this slot -----
    (
      eval "$RESOLVE_LINK_FN"
      eval "$COLLECT_LIVE_FN"
      eval "$cleanup_fn_text"
      log() { echo "==> $*"; }
      warn() { echo "WARN: $*" >&2; }
      fatal() { echo "FATAL: $*" >&2; exit 1; }
      DRY_RUN=1
      DEPLOY_DRYRUN_PM2_RELEASE_DIRS=""
      ROOT="$froot"
      RELEASES_DIR="$froot/releases"
      RELEASE_DIR="$froot/releases/20261001-160000-aaaaaaaa"
      cleanup_orphan_release_dirs
    ) >"$logf" 2>&1
    # D1 succeeds: new release, marker, flip, prune to the newest 3 (drop the
    # oldest) - the same bookkeeping step 12 performs on a real success.
    mkdir -p "$froot/releases/20261001-160000-aaaaaaaa"
    : > "$froot/releases/20261001-160000-aaaaaaaa/.deploy-complete"
    printf '%s\n' "$froot/releases/20261001-160000-aaaaaaaa" > "$froot/current"
    rm -rf "$froot/releases/20260905-153542-d38b72aa"
    # --- deploy D2: the deploy this bug actually breaks -------------------
    (
      eval "$RESOLVE_LINK_FN"
      eval "$COLLECT_LIVE_FN"
      eval "$cleanup_fn_text"
      log() { echo "==> $*"; }
      warn() { echo "WARN: $*" >&2; }
      fatal() { echo "FATAL: $*" >&2; exit 1; }
      DRY_RUN=1
      DEPLOY_DRYRUN_PM2_RELEASE_DIRS=""
      ROOT="$froot"
      RELEASES_DIR="$froot/releases"
      RELEASE_DIR="$froot/releases/20261002-160000-bbbbbbbb"
      cleanup_orphan_release_dirs
    ) >>"$logf" 2>&1
    printf '%s' "$froot"
  }

  # --- the real function: every retention-kept release survives both -------
  F39F_REAL="$(run_39f_scenario "$CLEANUP_ORPHAN_FN" /tmp/deploy-test-39f-real.log)"
  if [ -d "$F39F_REAL/releases/20260906-152438-f9b67d0a" ] && [ -d "$F39F_REAL/releases/20260907-170024-f0c66b6b" ] && [ -d "$F39F_REAL/releases/20261001-160000-aaaaaaaa" ]; then
    pass "case 39f: two consecutive deploys over a marker-less pre-PR layout keep every retention-kept release (0906, f0c66b6b, and D1's own release all survive D2)"
  else
    fail "case 39f: a retention-kept pre-PR release was deleted across two consecutive deploys"
    ls -1 "$F39F_REAL/releases" 2>/dev/null
  fi
  if grep -q "orphan-cleanup: backfilled completion marker" /tmp/deploy-test-39f-real.log; then
    pass "case 39f: the backfill is logged for each grandfathered release"
  else
    fail "case 39f: no 'orphan-cleanup: backfilled completion marker' log line from D1"
  fi
  rm -rf "$F39F_REAL"

  # --- mutant 1: the backfill body can never run (guard forced false) ------
  # An inverted-condition mutant (`-eq 1`) is NOT enough here: by D2's start
  # a real marker already exists (D1's own release, stamped by this
  # harness's "D1 succeeds" step regardless of what happened inside D1's
  # cleanup call), so `any_marker` legitimately becomes 1 on D2 too - an
  # inverted condition would then fire the backfill anyway, for the wrong
  # reason, and hide the mutation. Forcing the guard to `false` disables the
  # backfill body unconditionally, in every deploy, which is what "the
  # backfill never ran" actually means.
  MUT_NO_BACKFILL_39F="$(printf '%s\n' "$CLEANUP_ORPHAN_FN" | sed 's/if \[ "\$any_marker" -eq 0 \]; then/if false; then/')"
  if [ "$MUT_NO_BACKFILL_39F" = "$CLEANUP_ORPHAN_FN" ]; then
    fail "case 39f mutation setup: the any_marker sed did not change anything - mutation setup is broken"
  else
    F39F_NB="$(run_39f_scenario "$MUT_NO_BACKFILL_39F" /tmp/deploy-test-39f-nobackfill.log)"
    if [ -d "$F39F_NB/releases/20260906-152438-f9b67d0a" ] && [ -d "$F39F_NB/releases/20260907-170024-f0c66b6b" ]; then
      fail "case 39f mutation-proof: disabling the backfill should have let D2 delete the marker-less pre-PR releases, but the mutant still kept them - 39f does not actually depend on the backfill"
    else
      pass "case 39f mutation-proof: disabling the backfill correctly makes 39f fail (mutant deleted a pre-PR release on D2)"
    fi
    rm -rf "$F39F_NB"
  fi

  # --- mutant 2: the `current`-target skip never matches -------------------
  # This needs its OWN minimal scenario, not the two-deploy 39f dance: in
  # 39f's own scenario, by the time `current` moves onto a NEW release
  # (D1's aaaaaaaa), that release is ALSO independently protected by its own
  # `.deploy-complete` marker (this harness stamps it, mirroring the real
  # success path) - so removing the current-skip alone can never turn 39f
  # red there, no matter how correct the assertion is, because a SECOND,
  # independent guard already covers that exact directory. The current-skip
  # is only load-bearing on its OWN when `current` points at a dir that has
  # NO marker while at least one OTHER dir in the slot does (any_marker=1,
  # so backfill does not run) - e.g. `current` was hand-repointed without
  # ever going through this mechanism. One cleanup call is enough to show it.
  # `current` must point at the OLDER, unmarked dir here, and the marked
  # dir must be NEWER - otherwise guard 6's own "not older than the newest
  # completed release" grandfather clause protects it on its own, and the
  # current-skip mutation can never be shown to matter (verified: got this
  # backwards on the first attempt and the mutant stayed green).
  R39F_CUR="$(mktemp -d)"
  mkdir -p "$R39F_CUR/releases/20260901-090000-1111111" "$R39F_CUR/releases/20260905-101112-2222222"
  : > "$R39F_CUR/releases/20260905-101112-2222222/.deploy-complete"
  printf '%s\n' "$R39F_CUR/releases/20260901-090000-1111111" > "$R39F_CUR/current"
  run_cleanup_39f_once() {
    local cleanup_fn_text="$1" froot="$2" logf="$3" collect_fn_text="${4:-$COLLECT_LIVE_FN}"
    (
      eval "$RESOLVE_LINK_FN"
      eval "$collect_fn_text"
      eval "$cleanup_fn_text"
      log() { echo "==> $*"; }
      warn() { echo "WARN: $*" >&2; }
      fatal() { echo "FATAL: $*" >&2; exit 1; }
      DRY_RUN=1
      DEPLOY_DRYRUN_PM2_RELEASE_DIRS=""
      ROOT="$froot"
      RELEASES_DIR="$froot/releases"
      RELEASE_DIR="$froot/releases/20260915-000000-8888888"
      cleanup_orphan_release_dirs
    ) >"$logf" 2>&1
  }
  run_cleanup_39f_once "$CLEANUP_ORPHAN_FN" "$R39F_CUR" /tmp/deploy-test-39f-curreal.log
  if [ -d "$R39F_CUR/releases/20260901-090000-1111111" ]; then
    pass "case 39f: 'current' pointing at an OLDER unmarked release survives even though a NEWER release is already marked complete (guard 6 alone would call it orphan debris)"
  else
    fail "case 39f: 'current' (unmarked, older than the newest completed release) was deleted - the current-target skip is not holding"
  fi

  # collect_live_release_dirs() ALSO resolves current/current-* on its own
  # (pre-existing behaviour, unrelated to this PR - it treats them as "live"
  # dirs for the pm2-cwd cross-check) - so cleanup_orphan_release_dirs()'s
  # OWN current-link loop is redundant belt-and-braces protection today.
  # Mutating only cleanup_orphan_release_dirs()'s copy leaves the OTHER
  # copy still protecting `current`, and the mutant stays green for the
  # wrong reason (verified: this is exactly what happened on the first
  # attempt). To isolate THIS function's own guard, both copies of the
  # identical loop are mutated together.
  MUT_NO_CURRENT_39F="$(printf '%s\n' "$CLEANUP_ORPHAN_FN" | sed 's/for link in "\$ROOT"\/current "\$ROOT"\/current-\*; do/for link in "\$ROOT"\/__none_39f__; do/')"
  MUT_NO_CURRENT_COLLECT_39F="$(printf '%s\n' "$COLLECT_LIVE_FN" | sed 's/for link in "\$ROOT"\/current "\$ROOT"\/current-\*; do/for link in "\$ROOT"\/__none_39f__; do/')"
  if [ "$MUT_NO_CURRENT_39F" = "$CLEANUP_ORPHAN_FN" ] || [ "$MUT_NO_CURRENT_COLLECT_39F" = "$COLLECT_LIVE_FN" ]; then
    fail "case 39f mutation setup: the current-link sed did not change anything - mutation setup is broken"
  else
    R39F_CUR_MUT="$(mktemp -d)"
    mkdir -p "$R39F_CUR_MUT/releases/20260901-090000-1111111" "$R39F_CUR_MUT/releases/20260905-101112-2222222"
    : > "$R39F_CUR_MUT/releases/20260905-101112-2222222/.deploy-complete"
    printf '%s\n' "$R39F_CUR_MUT/releases/20260901-090000-1111111" > "$R39F_CUR_MUT/current"
    run_cleanup_39f_once "$MUT_NO_CURRENT_39F" "$R39F_CUR_MUT" /tmp/deploy-test-39f-curmut.log "$MUT_NO_CURRENT_COLLECT_39F"
    if [ -d "$R39F_CUR_MUT/releases/20260901-090000-1111111" ]; then
      fail "case 39f mutation-proof: disabling the 'current' skip should have let cleanup delete current's own (unmarked, older) target, but the mutant still kept it - the current-target skip is not actually exercised"
    else
      pass "case 39f mutation-proof: disabling the 'current' skip correctly makes cleanup delete current's own target - the skip is load-bearing"
    fi
    rm -rf "$R39F_CUR_MUT"
  fi
  rm -rf "$R39F_CUR"

  NEW_SHA256_39F="$(sha256sum "$DEPLOY_SCRIPT" | cut -d' ' -f1)"
  if [ "$NEW_SHA256_39F" = "$ORIG_SHA256_39F" ]; then
    pass "case 39f: $DEPLOY_SCRIPT is byte-identical after the mutation checks (sha256 $NEW_SHA256_39F) - every mutant ran only against an in-memory copy of the extracted function text"
  else
    fail "case 39f: $DEPLOY_SCRIPT changed on disk during the mutation checks (was $ORIG_SHA256_39F, now $NEW_SHA256_39F)"
  fi
else
  fail "case 39: could not extract cleanup_orphan_release_dirs()/resolve_link_target()/collect_live_release_dirs() from $DEPLOY_SCRIPT - renamed?"
fi

# --- Case 40 (#1259): a deploy never mutates what a LIVE old scraper run ----
# --- depends on. Scheduled runs are cron-launched wakes of the slot         --
# --- ($CURRENT_LINK/scripts/scraper-wake.sh), invisible to pm2. Before       --
# --- #1259 the idle wait only WARNED after MUTEX_MAX_WAIT and went on to    --
# --- swap the shared per-slot venv and run migrations under the old run,    --
# --- and a keep-N prune could delete the release dir the old run executes  --
# --- from. Now: refuse (exit non-zero, reason line naming pids and the      --
# --- override) before ANY mutation; re-check right before the venv swap and --
# --- the migrations; never prune a release a live wake's cwd is inside.     --
# --- DEPLOY_ALLOW_LIVE_RUN=1 is the only way past, and it is logged loudly. --
unset DEPLOY_ROOT DEPLOY_KEEP_RELEASES DEPLOY_FAIL_BUILD DEPLOY_FAIL_PREFLIGHT DEPLOY_DRYRUN_SCRAPER_STATUS \
  DEPLOY_DRYRUN_CRON_WAKE_PIDS DEPLOY_DRYRUN_CRON_WAKE_AT DEPLOY_ALLOW_LIVE_RUN DEPLOY_PROC_ROOT 2>/dev/null || true
ROOT40="$(fresh_root)"
export DEPLOY_ROOT="$ROOT40"
export DEPLOY_MUTEX_MAX_WAIT_SECONDS=2
export DEPLOY_MUTEX_POLL_SECONDS=1
if ! bash "$DEPLOY_SCRIPT" prod --dry-run --force >/tmp/deploy-test-40-seed.log 2>&1; then
  fail "case 40: seed deploy failed"
  cat /tmp/deploy-test-40-seed.log
fi
CUR40="$(current_target "$ROOT40/current")"
N40="$(count_releases "$ROOT40/releases")"

# 40a: a live wake past MAX_WAIT at step 2 -> refuse before pm2 stop, the
# venv swap, the migrations, the flip and the prune; nothing on disk changes.
sleep 1.1
DEPLOY_DRYRUN_CRON_WAKE_PIDS=4242 bash "$DEPLOY_SCRIPT" prod --dry-run --force >/tmp/deploy-test-40a.log 2>&1 && RC40A=0 || RC40A=$?
if [ "$RC40A" -ne 0 ] \
   && grep -q "^FATAL: refusing to deploy slot prod: a cron-launched scraper run of this slot is live before step 'build'" /tmp/deploy-test-40a.log \
   && grep -q 'pids: 4242' /tmp/deploy-test-40a.log \
   && grep -q 'DEPLOY_ALLOW_LIVE_RUN=1' /tmp/deploy-test-40a.log \
   && ! grep -q "skipping real 'pm2 stop" /tmp/deploy-test-40a.log \
   && ! grep -q 'Setting up scraper Python venv' /tmp/deploy-test-40a.log \
   && ! grep -q "skipping real 'drizzle-kit migrate'" /tmp/deploy-test-40a.log \
   && ! grep -q '^==> Flipping' /tmp/deploy-test-40a.log \
   && ! grep -q '^==> Pruning old releases' /tmp/deploy-test-40a.log \
   && [ "$(current_target "$ROOT40/current")" = "$CUR40" ] \
   && [ "$(count_releases "$ROOT40/releases")" = "$N40" ]; then
  pass "case 40a: a live cron wake past MAX_WAIT -> deploy REFUSES (rc=$RC40A) before pm2 stop/venv/migrations/flip/prune, reason names pids + override, disk untouched"
else
  fail "case 40a: expected a refusal before any mutation (rc=$RC40A) - log:"
  cat /tmp/deploy-test-40a.log
fi

# 40b: liveness unknowable (pgrep missing/failing) -> refuse the same way.
DEPLOY_DRYRUN_CRON_WAKE_PIDS=UNKNOWABLE bash "$DEPLOY_SCRIPT" prod --dry-run --force >/tmp/deploy-test-40b.log 2>&1 && RC40B=0 || RC40B=$?
if [ "$RC40B" -ne 0 ] \
   && grep -q "^FATAL: refusing to deploy slot prod: .*before step 'build' (liveness unknowable" /tmp/deploy-test-40b.log \
   && ! grep -q 'Setting up scraper Python venv' /tmp/deploy-test-40b.log \
   && [ "$(current_target "$ROOT40/current")" = "$CUR40" ]; then
  pass "case 40b: pgrep unknowable -> deploy refuses (fail closed), nothing mutated"
else
  fail "case 40b: expected a fail-closed refusal when liveness is unknowable (rc=$RC40B) - log:"
  cat /tmp/deploy-test-40b.log
fi

# 40c: a wake that STARTS mid-build (cron fires every 30 min; a build takes
# ~15) is caught by the re-check right before the venv swap and right before
# the migrations. DEPLOY_DRYRUN_CRON_WAKE_AT makes the dry-run wake visible
# only at that one checkpoint.
for STEP40 in venv migrations; do
  sleep 1.1
  DEPLOY_DRYRUN_CRON_WAKE_PIDS=4242 DEPLOY_DRYRUN_CRON_WAKE_AT="$STEP40" \
    bash "$DEPLOY_SCRIPT" prod --dry-run --force >"/tmp/deploy-test-40c-$STEP40.log" 2>&1 && RC40C=0 || RC40C=$?
  L40="/tmp/deploy-test-40c-$STEP40.log"
  VENV_SEEN=0; grep -q 'Setting up scraper Python venv' "$L40" && VENV_SEEN=1
  EXPECT_VENV=0; [ "$STEP40" = "migrations" ] && EXPECT_VENV=1
  # #1259 round 2: the refusal says what was already touched at THIS step
  # (at 'migrations' the shared venv HAS been swapped; at 'venv' nothing
  # shared was), and the EXIT trap still resumes the scraper.
  if [ "$STEP40" = "migrations" ]; then
    STEPMSG40="^FATAL: refusing .*live before step 'migrations'.* HAS ALREADY been swapped for this release (step 6.5); no migration ran"
  else
    STEPMSG40="^FATAL: refusing .*live before step 'venv'.* The new release was built but nothing shared was touched: no venv swap"
  fi
  if [ "$RC40C" -ne 0 ] \
     && grep -q "No cron-launched scraper wake of slot prod running .* safe to proceed to: build" "$L40" \
     && grep -q "^FATAL: refusing to deploy slot prod: .*live before step '$STEP40'" "$L40" \
     && grep -q "$STEPMSG40" "$L40" \
     && grep -q 'would resume scraper' "$L40" \
     && grep -q "would release this deploy's scraper locks" "$L40" \
     && [ "$VENV_SEEN" -eq "$EXPECT_VENV" ] \
     && ! grep -q "skipping real 'drizzle-kit migrate'" "$L40" \
     && ! grep -q '^==> Flipping' "$L40" \
     && [ "$(current_target "$ROOT40/current")" = "$CUR40" ] \
     && [ "$(count_releases "$ROOT40/releases")" = "$N40" ]; then
    pass "case 40c ($STEP40): a wake that starts mid-build is refused right before the $STEP40 step; current untouched, the new release dir cleaned up"
  else
    fail "case 40c ($STEP40): expected a refusal at the $STEP40 checkpoint (rc=$RC40C, venv seen=$VENV_SEEN) - log:"
    cat "$L40"
  fi
done

# 40d: the explicit override proceeds, and says so loudly at every checkpoint.
sleep 1.1
DEPLOY_ALLOW_LIVE_RUN=1 DEPLOY_DRYRUN_CRON_WAKE_PIDS=4242 bash "$DEPLOY_SCRIPT" prod --dry-run --force >/tmp/deploy-test-40d.log 2>&1 && RC40D=0 || RC40D=$?
if [ "$RC40D" -eq 0 ] \
   && [ "$(grep -c '^WARN: DEPLOY_ALLOW_LIVE_RUN=1: PROCEEDING' /tmp/deploy-test-40d.log)" -eq 3 ] \
   && grep -q '^==> Flipping' /tmp/deploy-test-40d.log; then
  pass "case 40d: DEPLOY_ALLOW_LIVE_RUN=1 proceeds, with a WARN at each of the 3 checkpoints (build, venv, migrations)"
else
  fail "case 40d: expected rc 0 and 3 override WARN lines (rc=$RC40D) - log:"
  cat /tmp/deploy-test-40d.log
fi

# 40e: the prune never deletes a release a live wake's cwd is inside. Seed
# R1, R2 (current), then deploy R3 with keep 1 under the override while a
# wake (pid 4242) runs from R1. /proc/<pid>/cwd is emulated by a plain file
# (DEPLOY_PROC_ROOT; the box reads the real symlink). R1 kept, R2 pruned.
ROOT40E="$(fresh_root)"
PROC40E="$(mktemp -d)"
DEPLOY_ROOT="$ROOT40E" bash "$DEPLOY_SCRIPT" prod --dry-run --force >/tmp/deploy-test-40e-1.log 2>&1 || fail "case 40e: seed deploy 1 failed"
R1_40E="$(current_target "$ROOT40E/current")"
sleep 1.1
DEPLOY_ROOT="$ROOT40E" bash "$DEPLOY_SCRIPT" prod --dry-run --force >/tmp/deploy-test-40e-2.log 2>&1 || fail "case 40e: seed deploy 2 failed"
R2_40E="$(current_target "$ROOT40E/current")"
mkdir -p "$PROC40E/4242"
printf '%s\n' "$R1_40E/scraper" > "$PROC40E/4242/cwd"
sleep 1.1
DEPLOY_ROOT="$ROOT40E" DEPLOY_KEEP_RELEASES=1 DEPLOY_ALLOW_LIVE_RUN=1 DEPLOY_DRYRUN_CRON_WAKE_PIDS=4242 \
  DEPLOY_PROC_ROOT="$PROC40E" bash "$DEPLOY_SCRIPT" prod --dry-run --force >/tmp/deploy-test-40e-3.log 2>&1 && RC40E=0 || RC40E=$?
if [ "$RC40E" -eq 0 ] && [ -n "$R1_40E" ] && [ "$R1_40E" != "$R2_40E" ] \
   && [ -d "$R1_40E" ] && [ ! -d "$R2_40E" ] \
   && grep -q "keeping $(basename "$R1_40E") (a live cron-launched scraper wake of slot prod runs from it" /tmp/deploy-test-40e-3.log; then
  pass "case 40e: the prune keeps the release a live wake runs from ($(basename "$R1_40E")) and still prunes the idle one"
else
  fail "case 40e: expected R1 kept (live wake cwd) and R2 pruned (rc=$RC40E, R1=$R1_40E R2=$R2_40E) - log:"
  cat /tmp/deploy-test-40e-3.log
fi

# 40f: liveness unknowable at prune time (override set) -> skip the prune
# entirely rather than prune blind; every release survives.
N40F_BEFORE="$(count_releases "$ROOT40E/releases")"
sleep 1.1
DEPLOY_ROOT="$ROOT40E" DEPLOY_KEEP_RELEASES=1 DEPLOY_ALLOW_LIVE_RUN=1 DEPLOY_DRYRUN_CRON_WAKE_PIDS=UNKNOWABLE \
  bash "$DEPLOY_SCRIPT" prod --dry-run --force >/tmp/deploy-test-40f.log 2>&1 && RC40F=0 || RC40F=$?
if [ "$RC40F" -eq 0 ] \
   && grep -q '^WARN: prune skipped' /tmp/deploy-test-40f.log \
   && [ "$(count_releases "$ROOT40E/releases")" -eq "$((N40F_BEFORE + 1))" ]; then
  pass "case 40f: wake liveness unknowable at prune time -> prune skipped, no release deleted"
else
  fail "case 40f: expected 'prune skipped' and no deletion (rc=$RC40F, before=$N40F_BEFORE after=$(count_releases "$ROOT40E/releases")) - log:"
  cat /tmp/deploy-test-40f.log
fi
# 40g (#1259 round 2): a run that took the slot's scraper:cycle lock after the
# step-2 check makes the deploy's own SET NX fail -> refuse at 'cycle-lock',
# before the venv swap / migrations / flip, and the scraper is resumed.
CUR40G="$(current_target "$ROOT40/current")"  # 40d flipped it: compare to now
sleep 1.1
DEPLOY_ROOT="$ROOT40" DEPLOY_DRYRUN_SCRAPER_LOCK=held \
  bash "$DEPLOY_SCRIPT" prod --dry-run --force >/tmp/deploy-test-40g.log 2>&1 && RC40G=0 || RC40G=$?
if [ "$RC40G" -ne 0 ] \
   && grep -q "^FATAL: refusing to deploy slot prod: .*live before step 'cycle-lock' (lock prod:lock:resource:scraper:cycle held" /tmp/deploy-test-40g.log \
   && grep -q 'Nothing shared was touched' /tmp/deploy-test-40g.log \
   && grep -q 'would resume scraper' /tmp/deploy-test-40g.log \
   && ! grep -q 'Setting up scraper Python venv' /tmp/deploy-test-40g.log \
   && ! grep -q "skipping real 'drizzle-kit migrate'" /tmp/deploy-test-40g.log \
   && ! grep -q '^==> Flipping' /tmp/deploy-test-40g.log \
   && [ -n "$CUR40G" ] && [ "$(current_target "$ROOT40/current")" = "$CUR40G" ]; then
  pass "case 40g: the slot's scraper:cycle lock held when the deploy takes it -> refuse at 'cycle-lock' before venv/migrations/flip, scraper resumed"
else
  fail "case 40g: expected a 'cycle-lock' refusal before any shared mutation (rc=$RC40G) - log:"
  cat /tmp/deploy-test-40g.log
fi
rm -rf "$ROOT40" "$ROOT40E" "$PROC40E"
unset DEPLOY_ROOT 2>/dev/null || true

# --- Case 41 (#1259 round 2): the deploy HOLDS the slot's scraper locks ----
# --- (`<slot>:lock:resource:scraper:cycle` / `scraper:live`, the exact keys --
# --- scraper-wake.sh GETs and DistributedLock SETs) from right after the     --
# --- step-2 check until just before restart_pm2 / the EXIT trap. Driven at   --
# --- function level: the REAL acquire/release/refuse/on_deploy_exit bodies   --
# --- run in a child bash against a stateful file-backed fake redis-cli.      --
set +e
ACQ_FNS_41="$(awk '/^DEPLOY_SCRAPER_LOCK_RESOURCES=/,/^DEPLOY_HELD_LOCK_KEYS=\(\)$/' "$DEPLOY_SCRIPT")
$(awk '/^acquire_deploy_scraper_locks\(\) \{/,/^}$/' "$DEPLOY_SCRIPT")
$(awk '/^release_deploy_scraper_locks\(\) \{/,/^}$/' "$DEPLOY_SCRIPT")
$(awk '/^refuse_or_override_live_run\(\) \{/,/^}$/' "$DEPLOY_SCRIPT")
$(awk '/^cron_wake_pattern\(\) \{/,/^}$/' "$DEPLOY_SCRIPT")
$(awk '/^on_deploy_exit\(\) \{/,/^}$/' "$DEPLOY_SCRIPT")"
if ! printf '%s' "$ACQ_FNS_41" | grep -q '^acquire_deploy_scraper_locks() {' \
   || ! printf '%s' "$ACQ_FNS_41" | grep -q '^release_deploy_scraper_locks() {' \
   || ! printf '%s' "$ACQ_FNS_41" | grep -q '^on_deploy_exit() {'; then
  fail "case 41 setup: could not extract acquire/release_deploy_scraper_locks / on_deploy_exit from $DEPLOY_SCRIPT"
else
  # Static order: taken after the EXIT trap is armed (so every exit path
  # releases it); released before restart_pm2 (so the post-deploy wake is
  # not lock-skipped by the deploy's own key).
  TRAP_L41="$(grep -n '^trap on_deploy_exit EXIT$' "$DEPLOY_SCRIPT" | head -1 | cut -d: -f1)"
  ACQ_L41="$(grep -n '^acquire_deploy_scraper_locks$' "$DEPLOY_SCRIPT" | head -1 | cut -d: -f1)"
  REL_L41="$(grep -n '^release_deploy_scraper_locks || true$' "$DEPLOY_SCRIPT" | head -1 | cut -d: -f1)"
  PM2_L41="$(grep -n '^restart_pm2$' "$DEPLOY_SCRIPT" | head -1 | cut -d: -f1)"
  STEP2_L41="$(grep -n '^  wait_for_no_live_cron_wake build$' "$DEPLOY_SCRIPT" | head -1 | cut -d: -f1)"
  if [ -n "$TRAP_L41" ] && [ -n "$ACQ_L41" ] && [ -n "$REL_L41" ] && [ -n "$PM2_L41" ] && [ -n "$STEP2_L41" ] \
     && [ "$ACQ_L41" -gt "$TRAP_L41" ] && [ "$ACQ_L41" -gt "$STEP2_L41" ] && [ "$REL_L41" -lt "$PM2_L41" ] && [ "$REL_L41" -gt "$ACQ_L41" ]; then
    pass "case 41 static: locks taken after the step-2 check and the EXIT trap (line $ACQ_L41), released before restart_pm2 (line $REL_L41 < $PM2_L41)"
  else
    fail "case 41 static: order wrong (step2=$STEP2_L41 trap=$TRAP_L41 acquire=$ACQ_L41 release=$REL_L41 restart_pm2=$PM2_L41)"
  fi

  FAKEBIN41="$(mktemp -d)"
  ENVDIR41="$(mktemp -d)"
  printf 'REDIS_URL=redis://localhost:6379/1\n' > "$ENVDIR41/scraper.env"
  printf 'DATABASE_URL=postgresql://ipodhan_app@db:5432/ipodhan_staging\n' >> "$ENVDIR41/scraper.env"
  # Stateful fake: one file per key under $STORE41 (the name with ':' -> '_').
  # SET k v NX ... -> OK and stores v when k is absent, empty line (redis-cli's
  # non-tty nil) when present. GET/TTL/EVAL(compare-and-delete). FAIL41=set
  # makes SET exit 1 (connection refused shape).
  cat > "$FAKEBIN41/redis-cli" <<'FAKERC41'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$STORE41/argv.log"
args=("$@"); f=(); i=0
while [ $i -lt ${#args[@]} ]; do
  case "${args[$i]}" in
    -t|-u|-h|-p|-n|--user) i=$((i+2)); continue ;;
    *) f+=("${args[$i]}"); i=$((i+1)) ;;
  esac
done
kf() { printf '%s/k_%s' "$STORE41" "$(printf '%s' "$1" | tr ':' '_')"; }
case "${f[0]}" in
  SET)
    if [ "${FAIL41:-}" = "set" ]; then echo "Could not connect to Redis at localhost:6379: Connection refused" >&2; exit 1; fi
    nx=0; for a in "${f[@]:3}"; do [ "$a" = "NX" ] && nx=1; done
    if [ "$nx" = 1 ] && [ -f "$(kf "${f[1]}")" ]; then echo ""; else printf '%s' "${f[2]}" > "$(kf "${f[1]}")"; echo OK; fi ;;
  GET) [ -f "$(kf "${f[1]}")" ] && cat "$(kf "${f[1]}")"; echo ;;
  TTL) echo 1234 ;;
  EVAL)
    # Honour the script: compare-and-delete only if it compares to ARGV[1].
    k="${f[3]}"; tok="${f[4]}"
    case "${f[1]}" in
      *"==ARGV[1]"*) if [ -f "$(kf "$k")" ] && [ "$(cat "$(kf "$k")")" = "$tok" ]; then rm -f "$(kf "$k")"; echo 1; else echo 0; fi ;;
      *) if [ -f "$(kf "$k")" ]; then rm -f "$(kf "$k")"; echo 1; else echo 0; fi ;;
    esac ;;
  *) echo "UNEXPECTED ${f[0]}" >&2; exit 9 ;;
esac
FAKERC41
  chmod +x "$FAKEBIN41/redis-cli"

  # run_41 <body>: a child bash with the real functions, log/warn/fatal as in
  # the script, stubbed resume/cleanup, the EXIT trap armed exactly as the
  # script arms it, then <body>. Prints output; the caller reads $?.
  run_41() {
    STORE41="$STORE41" FAIL41="${FAIL41:-}" PATH="$FAKEBIN41:$PATH" \
    SCRIPT_DIR41="$SCRIPT_DIR" ENVFILE41="${ENVFILE41:-$ENVDIR41/scraper.env}" FNS41="$ACQ_FNS_41" BODY41="$1" \
      bash -c '
        log() { echo "==> $*"; }
        warn() { echo "WARN: $*" >&2; }
        fatal() { echo "FATAL: $*" >&2; exit 1; }
        resume_scraper() { echo "==> would resume scraper (stub)"; }
        cleanup_failed_release_dir() { :; }
        DRY_RUN=0; SLOT=staging; RELEASE_NAME=R41; CURRENT_LINK=/var/www/ipodhan/current-staging
        PYTHON_VENV_DIR=/var/www/ipodhan/venv-staging
        SCRAPER_ENV_FILE="$ENVFILE41"
        . "$SCRIPT_DIR41/../lib/redis-slot-prefix.sh"
        . "$SCRIPT_DIR41/../lib/redis-cli-auth.sh"
        eval "$FNS41"
        trap on_deploy_exit EXIT
        eval "$BODY41"
      ' 2>&1
  }
  k41() { printf '%s/k_%s' "$STORE41" "$(printf '%s' "$1" | tr ':' '_')"; }
  CYC41="staging:lock:resource:scraper:cycle"
  LIV41="staging:lock:resource:scraper:live"

  # 41a+b: empty store -> both keys taken with SET NX EX 2700 and the deploy
  # token; a wake/scraper-style SET NX on the held key then FAILS (the key
  # keeps the deploy token); the success-path release deletes both.
  STORE41="$(mktemp -d)"
  OUT41A="$(run_41 '
    acquire_deploy_scraper_locks
    echo "HOLD-CYCLE=$(redis-cli -h localhost -p 6379 -n 1 GET '"$CYC41"')"
    echo "WAKE-SET=[$(redis-cli -h localhost -p 6379 -n 1 SET '"$CYC41"' scraper-uuid NX PX 10000)]"
    echo "AFTER-WAKE=$(redis-cli -h localhost -p 6379 -n 1 GET '"$CYC41"')"
    release_deploy_scraper_locks
    trap - EXIT
  ')"; RC41A=$?
  if [ "$RC41A" -eq 0 ] \
     && grep -qE -- "-n 1 SET $CYC41 deploy:staging:R41:[0-9]+ NX EX 2700$" "$STORE41/argv.log" \
     && grep -qE -- "-n 1 SET $LIV41 deploy:staging:R41:[0-9]+ NX EX 2700$" "$STORE41/argv.log" \
     && emit "$OUT41A" | grep -q "Took $CYC41 for this deploy (token=deploy:staging:R41:" \
     && emit "$OUT41A" | grep -qE '^HOLD-CYCLE=deploy:staging:R41:[0-9]+$' \
     && emit "$OUT41A" | grep -q '^WAKE-SET=\[\]$' \
     && emit "$OUT41A" | grep -qE '^AFTER-WAKE=deploy:staging:R41:[0-9]+$' \
     && emit "$OUT41A" | grep -q "Released $CYC41" \
     && emit "$OUT41A" | grep -q "Released $LIV41" \
     && [ ! -f "$(k41 "$CYC41")" ] && [ ! -f "$(k41 "$LIV41")" ]; then
    pass "case 41a/b: both slot keys taken with SET NX EX 2700 + deploy token; a wake-style SET NX during the deploy fails and the key keeps the deploy token; released on success"
  else
    fail "case 41a/b: expected both keys taken, a concurrent SET NX refused, both released (rc=$RC41A) - got: $OUT41A / argv: $(cat "$STORE41/argv.log" 2>/dev/null)"
  fi
  rm -rf "$STORE41"

  # 41c+d: scraper:live already held by a foreign token -> SET NX fails ->
  # refuse (rc!=0, reason names key+holder); the EXIT trap releases ONLY the
  # deploy's own scraper:cycle; the foreign scraper:live survives untouched.
  STORE41="$(mktemp -d)"
  printf '%s' 'scraper-uuid-live' > "$(k41 "$LIV41")"
  OUT41C="$(run_41 'acquire_deploy_scraper_locks; echo SHOULD-NOT-REACH')"; RC41C=$?
  if [ "$RC41C" -ne 0 ] \
     && emit "$OUT41C" | grep -q "^FATAL: refusing to deploy slot staging: .*live before step 'cycle-lock' (lock $LIV41 held by token=scraper-uuid-live (1234s left)" \
     && ! emit "$OUT41C" | grep -q 'SHOULD-NOT-REACH' \
     && emit "$OUT41C" | grep -q "Released $CYC41" \
     && emit "$OUT41C" | grep -q 'would resume scraper' \
     && [ ! -f "$(k41 "$CYC41")" ] \
     && [ "$(cat "$(k41 "$LIV41")")" = "scraper-uuid-live" ]; then
    pass "case 41c/d: a held slot lock -> SET NX fails -> refuse (rc=$RC41C, names key+holder); the EXIT trap deletes only the deploy's own key, the foreign token survives"
  else
    fail "case 41c/d: expected refusal + own-key-only release (rc=$RC41C) - got: $OUT41C"
  fi
  rm -rf "$STORE41"

  # 41c2: the deploy's key expired and was retaken by a scraper before a
  # failure exit -> the EXIT trap's compare-and-delete leaves the new owner.
  STORE41="$(mktemp -d)"
  OUT41C2="$(run_41 '
    acquire_deploy_scraper_locks
    printf "%s" scraper-uuid-new > "$STORE41/k_staging_lock_resource_scraper_cycle"
    fatal "simulated build failure"
  ')"; RC41C2=$?
  if [ "$RC41C2" -ne 0 ] \
     && [ "$(cat "$(k41 "$CYC41")" 2>/dev/null)" = "scraper-uuid-new" ] \
     && [ ! -f "$(k41 "$LIV41")" ] \
     && emit "$OUT41C2" | grep -q "$CYC41 no longer holds this deploy's token (expired or retaken); left alone"; then
    pass "case 41c2: on a failure exit the trap deletes only keys still holding the deploy token; a retaken key keeps its new owner"
  else
    fail "case 41c2: expected the retaken key left alone and ours released (rc=$RC41C2) - got: $OUT41C2"
  fi
  rm -rf "$STORE41"

  # 41d2: redis-cli fails on SET (lock state unknowable) -> refuse.
  STORE41="$(mktemp -d)"
  OUT41D2="$(FAIL41=set run_41 'acquire_deploy_scraper_locks; echo SHOULD-NOT-REACH')"; RC41D2=$?
  if [ "$RC41D2" -ne 0 ] \
     && emit "$OUT41D2" | grep -q "^FATAL: refusing .*before step 'cycle-lock' (cannot take $CYC41, lock state unknowable: redis-cli failed" \
     && ! emit "$OUT41D2" | grep -q 'SHOULD-NOT-REACH'; then
    pass "case 41d2: redis-cli failing on SET NX (lock state unknowable) -> refuse, fail closed"
  else
    fail "case 41d2: expected a fail-closed refusal (rc=$RC41D2) - got: $OUT41D2"
  fi
  rm -rf "$STORE41"

  # 41e: DEPLOY_ALLOW_LIVE_RUN=1 with scraper:live held -> proceeds (rc 0),
  # WARN at 'cycle-lock', still takes the free scraper:cycle.
  STORE41="$(mktemp -d)"
  printf '%s' 'scraper-uuid-live' > "$(k41 "$LIV41")"
  OUT41E="$(DEPLOY_ALLOW_LIVE_RUN=1 run_41 'acquire_deploy_scraper_locks; echo REACHED; release_deploy_scraper_locks; trap - EXIT')"; RC41E=$?
  if [ "$RC41E" -eq 0 ] \
     && emit "$OUT41E" | grep -q "^WARN: DEPLOY_ALLOW_LIVE_RUN=1: PROCEEDING to step 'cycle-lock' of slot staging" \
     && emit "$OUT41E" | grep -q '^REACHED$' \
     && emit "$OUT41E" | grep -q "Took $CYC41 for this deploy" \
     && [ "$(cat "$(k41 "$LIV41")")" = "scraper-uuid-live" ]; then
    pass "case 41e: DEPLOY_ALLOW_LIVE_RUN=1 proceeds past a held slot lock with a WARN, never touching the foreign key"
  else
    fail "case 41e: expected the override to proceed (rc=$RC41E) - got: $OUT41E"
  fi
  rm -rf "$STORE41"

  # 41m: missing configuration (no REDIS_URL) -> no lock, says so, rc 0.
  STORE41="$(mktemp -d)"
  printf 'DATABASE_URL=postgresql://ipodhan_app@db:5432/ipodhan_staging\n' > "$ENVDIR41/noredis.env"
  OUT41M="$(ENVFILE41="$ENVDIR41/noredis.env" run_41 'acquire_deploy_scraper_locks; echo REACHED; trap - EXIT')"; RC41M=$?
  if [ "$RC41M" -eq 0 ] && emit "$OUT41M" | grep -q 'REDIS_URL not found .*no deploy lock taken' \
     && [ ! -s "$STORE41/argv.log" ]; then
    pass "case 41m: no REDIS_URL -> no deploy lock, logged, no redis-cli call, deploy continues"
  else
    fail "case 41m: expected a logged no-lock path (rc=$RC41M) - got: $OUT41M"
  fi
  rm -rf "$STORE41" "$FAKEBIN41" "$ENVDIR41"
fi


# --- Case 42 (#1308): each env file reaches ONLY the process that needs it --
# --- build_release/apply_migrations used to `set -a; . "$WEB_ENV_FILE"` in ---
# --- the MAIN deploy shell, so every secret in it (REDIS_URL with its -------
# --- password, DATABASE_URL, tokens) rode into every later child: npm ci, --
# --- tsc, the scraper's pm2 start, curl, redis-cli. This case runs the REAL --
# --- functions in deploy order in ONE shell, with fake npm/npx/pm2 that ----
# --- record only whether a FAKE secret key was present (never a value), ----
# --- and asserts: the build and the migration tool and the web app get the -
# --- web env; npm ci, tsc and the scraper's pm2 start do not; and after ----
# --- every function returns the deploy shell itself holds no key from it. --
BUILD42_FN="$(sed -n '/^build_release()/,/^}/p' "$DEPLOY_SCRIPT")"
MIGR42_FN="$(sed -n '/^apply_migrations()/,/^}/p' "$DEPLOY_SCRIPT")"
RESTART42_FN="$(sed -n '/^restart_pm2()/,/^}/p' "$DEPLOY_SCRIPT")"
ROLLBACK42_FN="$(sed -n '/^rollback_start_web()/,/^}/p' "$DEPLOY_SCRIPT")"
RESUME42_FN="$(sed -n '/^resume_scraper()/,/^}/p' "$DEPLOY_SCRIPT")"
HELPER42_FN="$(sed -n '/^run_with_env_file()/,/^}/p' "$DEPLOY_SCRIPT")"
if [ -z "$BUILD42_FN" ] || [ -z "$MIGR42_FN" ] || [ -z "$RESTART42_FN" ] || [ -z "$ROLLBACK42_FN" ] || [ -z "$RESUME42_FN" ] || [ -z "$RESOLVE_BIN_FN" ]; then
  fail "case 42: could not extract build_release/apply_migrations/restart_pm2/rollback_start_web/resume_scraper/resolve_bin from $DEPLOY_SCRIPT - renamed?"
else
  FAKEBIN42="$(mktemp -d)"; LOG42="$(mktemp)"; REL42="$(mktemp -d)"; SD42="$(mktemp -d)"; ENV42="$(mktemp -d)"
  mkdir -p "$REL42/web/node_modules/next/dist/bin" "$REL42/scraper/node_modules/tsx/dist" "$REL42/packages/shared" "$REL42/scripts"
  : > "$REL42/web/node_modules/next/dist/bin/next"
  : > "$REL42/scraper/node_modules/tsx/dist/cli.mjs"
  : > "$REL42/scripts/scraper-wake.sh"
  # Fake values only (standing rule: never a real secret in a test).
  printf 'C4_FAKE_SECRET=fake-not-a-secret-1308\nDATABASE_URL=postgresql://fake-1308/db\nPORT=4123\n' > "$ENV42/web.env"
  printf 'C4_FAKE_SCRAPER_ONLY=fake-scraper-1308\n' > "$ENV42/scraper.env"
  # Each fake records "<tool> <first args> secret=<yes|no> port=<value|->".
  for tool in npm npx pm2; do
    cat > "$FAKEBIN42/$tool" <<EOSCRIPT
#!/usr/bin/env bash
printf '%s %s %s secret=%s port=%s buildsha=%s\n' "$tool" "\${1:-}" "\${2:-}" "\${C4_FAKE_SECRET:+yes}" "\${PORT:--}" "\${NEXT_PUBLIC_BUILD_SHA:+yes}" >> "\$LOG42_FILE"
exit 0
EOSCRIPT
    chmod +x "$FAKEBIN42/$tool"
  done
  cat > "$SD42/assert-migrations-applied.sh" <<'EOSCRIPT'
#!/usr/bin/env bash
[ "$1" = "postgresql://fake-1308/db" ] && echo "assert-migrations dburl=matches" >> "$LOG42_FILE" || echo "assert-migrations dburl=WRONG" >> "$LOG42_FILE"
exit 0
EOSCRIPT
  (
    eval "$HELPER42_FN"
    eval "$RESOLVE_BIN_FN"; eval "$BUILD42_FN"; eval "$MIGR42_FN"
    eval "$RESTART42_FN"; eval "$ROLLBACK42_FN"; eval "$RESUME42_FN"
    # The staged row-key upgrade has its own helper tests; this case only proves env isolation.
    stage_promotion_prereqs() { return 0; }
    apply_skipped_journal_entries() { return 0; }; assert_journal_recorded() { return 0; }
    decide_and_take_dump() { DUMP_STATE=skipped; return 0; }  # B16b: the dump decision has its own case 44
    log() { echo "==> $*"; }
    warn() { echo "WARN: $*" >&2; }
    preflight_scraper_wake() { :; }; install_scraper_cron() { :; }; install_staging_window_cron() { :; }
    DRY_RUN=0; RELEASE_DIR="$REL42"; PREVIOUS_RELEASE="$REL42"; SCRIPT_DIR="$SD42"
    WEB_ENV_FILE="$ENV42/web.env"; SCRAPER_ENV_FILE="$ENV42/scraper.env"
    SHORT_SHA="abc1234"; SLOT="staging"; SCRAPER_RESUME_TARGET="new"
    PM2_WEB_APP="ipodhan-web"; PM2_SCRAPER_APP="ipodhan-scraper"; DEPLOY_WEB_INSTANCES=2
    PYTHON_BIN_PATH="/tmp/fake-venv-42/bin/python"
    PATH="$FAKEBIN42:$PATH"
    export LOG42_FILE="$LOG42"
    build_release; echo "rc build=$?"
    apply_migrations; echo "rc migrations=$?"
    restart_pm2; rollback_start_web; resume_scraper
    # The deploy shell itself, after every function returned.
    if env | grep -q -E '^(C4_FAKE_SECRET|C4_FAKE_SCRAPER_ONLY|DATABASE_URL)='; then echo "SHELL-AFTER leaked"; else echo "SHELL-AFTER clean"; fi
  ) >/tmp/deploy-test-42.log 2>&1
  bad42=""
  grep -q '^npm ci .* secret= ' "$LOG42"                     || bad42="$bad42 npm-ci-got-web-env"
  grep -q '^npx tsc  secret= ' "$LOG42"                      || bad42="$bad42 tsc-got-web-env"
  grep -q '^npm run build secret=yes port=4123 buildsha=yes' "$LOG42" || bad42="$bad42 build-missing-web-env"
  grep -q '^npx drizzle-kit migrate secret=yes' "$LOG42"     || bad42="$bad42 migrate-missing-web-env"
  grep -q '^assert-migrations dburl=matches' "$LOG42"        || bad42="$bad42 assert-missing-dburl"
  [ "$(grep -c '^pm2 start .* secret=yes port=4123' "$LOG42")" = "2" ] || bad42="$bad42 web-pm2-start(restart+rollback)-missing-web-env"
  [ "$(grep -c '^pm2 start .*scraper-wake.sh secret= port=- ' "$LOG42")" = "2" ] || bad42="$bad42 scraper-pm2-start-got-web-env"
  grep -q '^SHELL-AFTER clean' /tmp/deploy-test-42.log       || bad42="$bad42 deploy-shell-holds-env-after"
  if [ -z "$bad42" ]; then
    pass "case 42 (#1308): web env reaches only build, migrate and the web app; npm ci, tsc and the scraper start get none; the deploy shell holds none afterwards"
  else
    fail "case 42 (#1308): env-file scope broken:$bad42"
    sed 's/^/    /' "$LOG42"; sed 's/^/    /' /tmp/deploy-test-42.log
  fi
  rm -rf "$FAKEBIN42" "$REL42" "$SD42" "$ENV42"; rm -f "$LOG42" /tmp/deploy-test-42.log
fi

# --- Case 42b (#1308, class sweep, fails closed): the slot env files are ----
# --- sourced in exactly ONE place, run_with_env_file(), which sources in a -
# --- subshell. Any other `. "$WEB_ENV_FILE"` / `source "$SCRAPER_ENV_FILE"` -
# --- (the shape that leaked) is a regression, whatever function it is in. --
if [ -z "$(sed -n '/^run_with_env_file()/,/^}/p' "$DEPLOY_SCRIPT")" ]; then
  fail "case 42b: run_with_env_file() not found in $DEPLOY_SCRIPT - the single env-file sourcing site is missing"
else
  OUTSIDE42B="$(awk '/^run_with_env_file\(\)/{inside=1} inside&&/^}/{inside=0; next} !inside' "$DEPLOY_SCRIPT" \
    | grep -v -E '^[[:space:]]*#' \
    | grep -n -E '(^|[;&|[:space:](])(\.|source)[[:space:]]+"?\$\{?(WEB|SCRAPER)_ENV_FILE' || true)"
  if [ -z "$OUTSIDE42B" ]; then
    pass "case 42b (#1308): no slot env file is sourced outside run_with_env_file()"
  else
    fail "case 42b (#1308): slot env file sourced outside run_with_env_file(): $OUTSIDE42B"
  fi
fi

# --- Case 43 (#1137): every Redis call the deploy makes addresses the db ---
# --- the app's own client uses. getRedisClient() builds -----------------
# --- `new Redis(REDIS_URL, { db: REDIS_DB })`; ioredis applies the URL's ---
# --- fields first and fills only what it lacks, so the URL's /N wins and --
# --- REDIS_DB applies only when the URL names no db. The deploy's lock ----
# --- take/release and cycle-lock release ignored REDIS_DB (db 0 on a URL --
# --- without /N), and the rollback cache clear let REDIS_DB OVERRIDE the --
# --- URL's db (the opposite of the app). A non-numeric REDIS_DB fails -----
# --- closed: no redis-cli call. Stub redis-cli records "<phase> <argv>". --
FNS43="$(awk '/^DEPLOY_SCRAPER_LOCK_RESOURCES=/,/^DEPLOY_HELD_LOCK_KEYS=\(\)$/' "$DEPLOY_SCRIPT")
$(grep -E '^LEGACY_(CACHE_KEY_NAMESPACES|NON_CACHE_KEY_PATTERNS)=' "$DEPLOY_SCRIPT")
$(awk '/^acquire_deploy_scraper_locks\(\) \{/,/^}$/' "$DEPLOY_SCRIPT")
$(awk '/^release_deploy_scraper_locks\(\) \{/,/^}$/' "$DEPLOY_SCRIPT")
$(awk '/^release_scraper_cycle_locks\(\) \{/,/^}$/' "$DEPLOY_SCRIPT")
$(awk '/^clear_legacy_unprefixed_cache_keys\(\) \{/,/^}$/' "$DEPLOY_SCRIPT")
$(awk '/^refuse_or_override_live_run\(\) \{/,/^}$/' "$DEPLOY_SCRIPT")"
if ! printf '%s' "$FNS43" | grep -q '^release_scraper_cycle_locks() {' || ! printf '%s' "$FNS43" | grep -q '^clear_legacy_unprefixed_cache_keys() {' \
   || ! printf '%s' "$FNS43" | grep -q '^acquire_deploy_scraper_locks() {'; then
  fail "case 43 setup: could not extract the Redis lock/cache functions from $DEPLOY_SCRIPT"
else
  FAKEBIN43="$(mktemp -d)"; ENV43="$(mktemp -d)"; LOG43="$(mktemp)"
  cat > "$FAKEBIN43/redis-cli" <<'EOSCRIPT'
#!/usr/bin/env bash
printf '%s %s\n' "${PHASE43:-?}" "$*" >> "$LOG43_FILE"
for a in "$@"; do case "$a" in SET) echo OK; exit 0 ;; GET) echo stale-token-43; exit 0 ;; TTL) echo 99; exit 0 ;; EVAL) echo 1; exit 0 ;; --scan) exit 0 ;; esac; done
exit 0
EOSCRIPT
  chmod +x "$FAKEBIN43/redis-cli"
  printf 'REDIS_URL=redis://localhost:6379\nREDIS_DB=3\nDATABASE_URL=postgresql://ipodhan_app@db:5432/ipodhan_staging\n' > "$ENV43/scraper.env"  # secret-scan:allow (fake fixture, no password: the scanner joins REDIS_URL and DATABASE_URL across one printf line)
  printf 'REDIS_URL=redis://localhost:6379/1\nREDIS_DB=3\n' > "$ENV43/web.env"
  printf 'REDIS_URL=redis://localhost:6379\nREDIS_DB=3 -a x\nDATABASE_URL=postgresql://ipodhan_app@db:5432/ipodhan_staging\n' > "$ENV43/bad.env"  # secret-scan:allow (fake fixture, no password: the scanner joins REDIS_URL and DATABASE_URL across one printf line)
  run_43() {
    LOG43_FILE="$LOG43" PATH="$FAKEBIN43:$PATH" LIBDIR43="$SCRIPT_DIR/../lib" FNS43="$FNS43" \
    SENV43="$1" WENV43="$ENV43/web.env" BODY43="$2" bash -c '
      log() { echo "==> $*"; }; warn() { echo "WARN: $*" >&2; }; fatal() { echo "FATAL: $*" >&2; exit 1; }
      live_cron_wake_pids() { :; }; cron_wake_pattern() { echo "pattern"; }
      DRY_RUN=0; SLOT=staging; SCRAPER_ENV_FILE="$SENV43"; WEB_ENV_FILE="$WENV43"
      . "$LIBDIR43/redis-slot-prefix.sh"; . "$LIBDIR43/redis-cli-auth.sh"
      eval "$FNS43"
      eval "$BODY43"' 2>&1
  }
  OUT43="$(run_43 "$ENV43/scraper.env" 'export PHASE43=lock; acquire_deploy_scraper_locks; release_deploy_scraper_locks; export PHASE43=cycle; release_scraper_cycle_locks; export PHASE43=cache; clear_legacy_unprefixed_cache_keys')"
  bad43=""
  LOCKN43="$(grep -c -E '^(lock|cycle) ' "$LOG43")"
  [ "$LOCKN43" -gt 0 ] || bad43="$bad43 no-lock-calls-recorded"
  [ "$(grep -E '^(lock|cycle) ' "$LOG43" | grep -c -v -- ' -n 3 ')" = "0" ] || bad43="$bad43 lock-call-without-REDIS_DB(-n 3)"
  grep -q '^cache .* -n 1 ' "$LOG43" || bad43="$bad43 cache-clear-not-in-url-db-1"
  if grep -q '^cache .* -n 3 ' "$LOG43"; then bad43="$bad43 cache-clear-let-REDIS_DB-override-the-url"; fi
  if [ -z "$bad43" ]; then
    pass "case 43 (#1137): deploy lock take/release and cycle-lock release use REDIS_DB when the URL has no db ($LOCKN43 calls, all -n 3); the cache clear keeps the URL's db 1 (ioredis parity)"
  else
    fail "case 43 (#1137):$bad43"; sed 's/^/    /' "$LOG43"; printf '%s\n' "$OUT43" | sed 's/^/    /'
  fi
  : > "$LOG43"
  OUT43B="$(run_43 "$ENV43/bad.env" 'export PHASE43=cycle; release_scraper_cycle_locks; export PHASE43=lock; acquire_deploy_scraper_locks')"
  if [ ! -s "$LOG43" ]; then
    pass "case 43b (#1137): a non-numeric REDIS_DB reaches no redis-cli call (fails closed)"
  else
    fail "case 43b (#1137): a non-numeric REDIS_DB still reached redis-cli:"; sed 's/^/    /' "$LOG43"
  fi
  rm -rf "$FAKEBIN43" "$ENV43"; rm -f "$LOG43"
fi

# --- Case 43c (#1137, class sweep, fails closed): every Redis call in the --
# --- deploy and wake scripts goes through the REDIS_DB-aware form. A bare -
# --- `redis_cli_run N URL ...` or a one-argument redis_cli_prepare_auth ---
# --- would silently drop REDIS_DB again.
BARE43C="$(grep -n -E 'redis_cli_run [0-9]|redis_cli_prepare_auth "[^"]*"[[:space:]]*(;|$|\))' "$DEPLOY_SCRIPT" "$SCRIPT_DIR/../scraper-wake.sh" | grep -v -E ':[0-9]+:[[:space:]]*#' || true)"
N43C="$(grep -c -E 'redis_cli_run_env [0-9]|redis_cli_prepare_auth "[^"]*" "' "$DEPLOY_SCRIPT" "$SCRIPT_DIR/../scraper-wake.sh" | awk -F: '{s+=$2} END{print s+0}')"
if [ -z "$BARE43C" ] && [ "$N43C" -ge 9 ]; then
  pass "case 43c (#1137): all $N43C Redis call sites in deploy-linux.sh + scraper-wake.sh pass REDIS_DB; none bare"
else
  fail "case 43c (#1137): REDIS_DB-blind Redis call sites (or fewer than 9 aware ones, found $N43C): $BARE43C"
fi
if [ "$FAILED" -ne 0 ]; then
  echo "deploy-linux.test.sh: FAILED"
  exit 1
fi
echo "deploy-linux.test.sh: all cases passed (including case 32)"
