#!/usr/bin/env bash
# The deploy's EXIT trap must work on an EARLY exit: a refusal before the build reaches it while the functions
# defined further down are not registered yet, and a cancelled run (SIGTERM) must run it at all
# (staging runs 49194625510 and 49193764827, 14 Dec 2026). Runs the real trap region of
# scripts/deploy-linux.sh with stubs for what it calls.
set -uo pipefail
DEPLOY="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/deploy-linux.sh"
D="$(mktemp -d)"; trap 'rm -rf "$D"' EXIT
FAILED=0
chk() { if [ "$2" = "$3" ]; then echo "PASS: $1"; else echo "FAIL: $1 (got '$3', want '$2')"; FAILED=1; fi; }

sed -n '/^resolve_link_target() {/,/^trap .exit 129. HUP$/p' "$DEPLOY" > "$D/region.sh"
[ -s "$D/region.sh" ] || { echo "FAIL: could not extract the trap region"; exit 1; }
cat > "$D/head.sh" <<STUB
log() { :; }
warn() { echo "WARN: \$*" >> "$D/out"; }
fatal() { echo "FATAL: \$*" >> "$D/out"; exit 1; }
release_deploy_scraper_locks() { echo LOCKS_RELEASED >> "$D/out"; }
pm2() { return 0; }
DRY_RUN=0
CURRENT_LINK="$D/current"
SCRAPER_RESUME_TARGET=prev
PM2_SCRAPER_APP=scraper
STUB
ln -s "$D/rel" "$D/current"; mkdir "$D/rel"

: > "$D/out"
bash -c "source $D/head.sh; source $D/region.sh; exit 3" 2> "$D/err"; RC=$?
chk "an early exit keeps its own exit code" 3 "$RC"
grep -q LOCKS_RELEASED "$D/out"; chk "an early exit releases the locks" 0 $?
! grep -q "command not found" "$D/err"; chk "no helper is missing when the trap fires before the build" 0 $?
! grep -q "no valid release dir" "$D/out"; chk "resume finds the current release (read_current_link is defined)" 0 $?

: > "$D/out"
bash -c "source $D/head.sh; source $D/region.sh; sleep 30 & wait" 2> "$D/err" &
PID=$!
sleep 1; kill -TERM "$PID" 2>/dev/null; wait "$PID"; RC=$?
chk "a cancelled run (SIGTERM) exits 143" 143 "$RC"
grep -q LOCKS_RELEASED "$D/out"; chk "a cancelled run releases the locks" 0 $?

# INT is not testable from a `&` job: a non-interactive shell starts background jobs with SIGINT ignored,
# and an ignored signal cannot be trapped (TERM is the load-bearing signal on the runner).
for sig in HUP; do
  : > "$D/out"
  bash -c "source $D/head.sh; source $D/region.sh; sleep 30 & wait" 2> "$D/err" &
  PID=$!; sleep 1; kill -$sig "$PID" 2>/dev/null; wait "$PID"; RC=$?
  chk "$sig exits with its own code and releases the locks" "$([ $sig = INT ] && echo 130 || echo 129):1" "$RC:$(grep -c LOCKS_RELEASED "$D/out")"
done

: > "$D/out"
bash -c "source $D/head.sh; source $D/region.sh; release_deploy_scraper_locks() { sleep 2; echo LOCKS_RELEASED >> $D/out; }; resume_scraper() { echo RESUMED >> $D/out; }; sleep 30 & wait" 2> "$D/err" &
PID=$!; sleep 1; kill -TERM "$PID"; sleep 0.3; kill -TERM "$PID" 2>/dev/null; wait "$PID"; RC=$?
chk "a second signal during cleanup does not abort it" "143:1:1" "$RC:$(grep -c LOCKS_RELEASED "$D/out"):$(grep -c RESUMED "$D/out")"

# Ordering on the REAL file: the helpers the trap needs are defined before the trap is armed.
trap_line="$(grep -n '^trap on_deploy_exit EXIT$' "$DEPLOY" | head -1 | cut -d: -f1)"
for fn in resolve_link_target read_current_link resume_scraper release_deploy_scraper_locks; do
  def="$(grep -n "^$fn() {" "$DEPLOY" | head -1 | cut -d: -f1)"
  [ -n "$def" ] && [ "$def" -lt "$trap_line" ]; chk "$fn is defined before the EXIT trap is armed" 0 $?
done
grep -q 'declare -F cleanup_failed_release_dir' "$DEPLOY"; chk "cleanup_failed_release_dir is guarded in the trap" 0 $?
exit "$FAILED"
