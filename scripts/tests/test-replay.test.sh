#!/usr/bin/env bash
# The replay request (rows E-replay-exchange-answers) through the REAL wake wrapper: taken once on the test site,
# nothing anywhere else, the row saved before the run and put back after. The database tool is a stub that records
# its calls; the tool itself is tested in replay-exchange.test.mjs.
set -u
HERE="$(cd "$(dirname "$0")/../.." && pwd)"
FAILED=0
pass() { echo "PASS: $1"; }
fail() { echo "FAIL: $1"; FAILED=1; }
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
for d in current-staging current; do
  r="$TMP/releases-$d/r1"
  mkdir -p "$r/scripts" "$r/scraper"
  cp -r "$HERE/scripts/scraper-wake.sh" "$HERE/scripts/lib" "$HERE/scripts/ops" "$r/scripts/"
  cat > "$r/scripts/ops/replay-row.mjs" <<'STUB'
import { writeFileSync, rmSync, appendFileSync, existsSync } from 'node:fs';
const [command, a, b] = process.argv.slice(2);
appendFileSync(process.env.CALLS, `${command} ${b ?? ''}\n`);
if (command === 'save') {
  if (process.env.SAVE_FAILS) process.exit(1);
  writeFileSync(b, '{}');
}
if (command === 'restore' && b !== '--due' && existsSync(a)) rmSync(a);
console.log(`stub ${command}`);
STUB
  ln -s "$r" "$TMP/$d"
done
DIR="$TMP/shared/test-faults"
mkdir -p "$DIR/staging"
printf '#!/bin/sh\necho "STUB-RAN NODE_OPTIONS=${NODE_OPTIONS:-}"\nexit ${JOB_EXIT:-0}\n' > "$TMP/job.sh"
chmod +x "$TMP/job.sh"

# wake DIR DEPLOY_SLOT DATABASE TRIGGER
wake() {
  : > "$TMP/calls"
  env -i PATH="$PATH" CALLS="$TMP/calls" SCRAPER_WAKE_CMD="$TMP/job.sh" SCRAPER_WAKE_FAKE_LOCK_TTL=free \
    JOB_EXIT="${JOB_EXIT:-0}" SAVE_FAILS="${SAVE_FAILS:-}" \
    DEPLOY_SLOT="$2" DATABASE_URL="postgresql://u:p@localhost:5432/$3" SCRAPER_WAKE_TRIGGER="$4" \
    sh "$TMP/$1/scripts/scraper-wake.sh" live 2>&1
}
plant() {
  rm -f "$DIR/replay-saved.json"
  printf 'replay %s\n' "$(( $(date -u +%s) + 600 ))" > "$DIR/staging/live"
  echo '{}' > "$DIR/staging/live.replay.json"
}
replayed() { grep -q 'job-replay-exchange' <<<"$1"; }
calls() { tr '\n' ',' < "$TMP/calls"; }

plant
out="$(wake current-staging staging ipodhan_staging schedule)"
if replayed "$out" && [ "$(calls)" = "save $DIR/replay-saved.json,mark ran," ] && [ -f "$DIR/replay-saved.json" ] && [ ! -e "$DIR/staging/live" ]; then
  pass "taken once: saved before the run, marked after it"; else fail "replay: $(calls) $out"; fi
out="$(wake current-staging staging ipodhan_staging schedule)"
if ! replayed "$out" && [ "$(calls)" = "restore --due," ]; then pass "the next run is normal and asks for the row to be put back"; else fail "after: $(calls) $out"; fi

plant
out="$(JOB_EXIT=1 wake current-staging staging ipodhan_staging schedule)"
if [ "$(calls)" = "save $DIR/replay-saved.json,mark failed,restore ," ] && [ ! -e "$DIR/replay-saved.json" ]; then pass "a failed run is put back at once"; else fail "failed run: $(calls) $out"; fi

plant
out="$(SAVE_FAILS=1 wake current-staging staging ipodhan_staging schedule)"
if ! replayed "$out" && grep -q 'STUB-RAN' <<<"$out"; then pass "no saved row, no replay"; else fail "save fails: $out"; fi

refused() { # NAME DIR SLOT DB
  plant
  echo '{}' > "$DIR/replay-saved.json"
  local out
  out="$(wake "$2" "$3" "$4" schedule)"
  if replayed "$out" || [ -s "$TMP/calls" ] || [ ! -e "$DIR/staging/live" ]; then fail "$1: $(calls) $out"; else pass "$1: neither replayed nor restored"; fi
}
refused "live release folder" current prod ipodhan
refused "live folder with DEPLOY_SLOT=staging" current staging ipodhan_staging
refused "test folder on the live database" current-staging staging ipodhan
refused "test folder with slot prod" current-staging prod ipodhan

# Nothing armed on the test site: the row tool is not called, nothing is preloaded, no replay line is written.
rm -f "$DIR/replay-saved.json" "$DIR/staging/live" "$DIR/staging/live.replay.json"
out="$(wake current-staging staging ipodhan_staging schedule)"
if [ ! -s "$TMP/calls" ] && grep -q '^STUB-RAN NODE_OPTIONS=$' <<<"$out" && grep -q 'wake-complete:' <<<"$out" && ! grep -qi 'replay' <<<"$out"; then
  pass "test site with nothing armed: a normal wake"; else fail "nothing armed: $(calls) $out"; fi

[ "$FAILED" = 0 ] && echo "ALL PASS" || echo "FAILURES"
exit "$FAILED"
