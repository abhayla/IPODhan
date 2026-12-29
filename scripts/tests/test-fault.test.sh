#!/usr/bin/env bash
# The planted job fault (scripts/lib/test-fault.sh) through the REAL wake wrapper: honoured once on the test site,
# impossible anywhere else, and nothing left behind.
set -u
HERE="$(cd "$(dirname "$0")/../.." && pwd)"
FAILED=0
pass() { echo "PASS: $1"; }
fail() { echo "FAIL: $1"; FAILED=1; }
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
# The server's layout: current and current-staging are SYMLINKS to a release folder one level deeper.
for d in current-staging current; do
  r="$TMP/releases-$d/r1"
  mkdir -p "$r/scripts" "$r/scraper"
  cp -r "$HERE/scripts/scraper-wake.sh" "$HERE/scripts/lib" "$HERE/scripts/ops" "$r/scripts/"
  ln -s "$r" "$TMP/$d"
done
FAULTS="$TMP/shared/test-faults/staging"
mkdir -p "$FAULTS"
printf '#!/bin/sh\necho "STUB-RAN args=$* NODE_OPTIONS=${NODE_OPTIONS:-}"\n' > "$TMP/job.sh"
chmod +x "$TMP/job.sh"

# wake DIR DEPLOY_SLOT DATABASE TRIGGER
wake() {
  env -i PATH="$PATH" SCRAPER_WAKE_CMD="$TMP/job.sh" SCRAPER_WAKE_FAKE_LOCK_TTL="${LOCK:-free}" \
    DEPLOY_SLOT="$2" DATABASE_URL="postgresql://u:p@localhost:5432/$3" SCRAPER_WAKE_TRIGGER="$4" \
    sh "$TMP/$1/scripts/scraper-wake.sh" opening 2>&1
}
plant() { printf '%s %s\n' "$1" "${2:-$(( $(date -u +%s) + 600 ))}" > "$FAULTS/opening"; }
ran() { grep -q 'STUB-RAN' <<<"$1"; }
blocked() { grep -q 'job-fault-block-network' <<<"$1"; }

plant skip
out="$(wake current-staging staging ipodhan_staging schedule)"
if ! ran "$out" && grep -q 'wake-test-fault: job=opening mode=skip' <<<"$out" && [ ! -e "$FAULTS/opening" ]; then pass "skip: the job is not started and the request is used up"; else fail "skip: $out"; fi
out="$(wake current-staging staging ipodhan_staging schedule)"
if ran "$out" && ! blocked "$out"; then pass "skip: the next run is normal"; else fail "after skip: $out"; fi

plant fail
out="$(wake current-staging staging ipodhan_staging schedule)"
if ran "$out" && blocked "$out" && [ ! -e "$FAULTS/opening" ]; then pass "fail: the run gets the network block, once"; else fail "fail: $out"; fi
out="$(wake current-staging staging ipodhan_staging schedule)"
if ran "$out" && ! blocked "$out"; then pass "fail: the next run is normal"; else fail "after fail: $out"; fi

# The live site: its own folder, a wrong slot variable, a wrong database. None may read the request.
refused() { # NAME DIR SLOT DB TRIGGER
  plant skip
  local out
  out="$(wake "$2" "$3" "$4" "$5")"
  if grep -q 'wake-test-fault' <<<"$out" || blocked "$out" || [ ! -e "$FAULTS/opening" ]; then fail "$1: $out"; else pass "$1: not honoured"; fi
}
refused "live release folder" current prod ipodhan schedule
refused "live folder with DEPLOY_SLOT=staging" current staging ipodhan_staging schedule
refused "test folder on the live database" current-staging staging ipodhan schedule
refused "test folder with slot prod" current-staging prod ipodhan schedule
refused "a deploy restart, not a scheduled run" current-staging staging ipodhan_staging deploy

plant skip 1
out="$(wake current-staging staging ipodhan_staging schedule)"
if ran "$out" && [ ! -e "$FAULTS/opening" ]; then pass "an expired request is removed and ignored"; else fail "expired: $out"; fi

plant skip
LOCK=100 out="$(LOCK=100 wake current-staging staging ipodhan_staging schedule)"
if grep -q 'wake-skipped' <<<"$out" && [ -e "$FAULTS/opening" ]; then pass "a wake skipped on a held lock does not use the request"; else fail "held lock: $out"; fi

[ "$FAILED" = 0 ] && echo "ALL PASS" || echo "FAILURES"
exit "$FAILED"
