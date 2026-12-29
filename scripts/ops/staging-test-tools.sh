#!/usr/bin/env bash
# Tools for the Workflow 1 full-day test, TEST SITE only (row E-full-day-test-tools). Run by the manual workflows
# staging-copy-live-values.yml and staging-test-fault.yml.
#
#   staging-test-tools.sh copy                  live IPO values -> test-site database (live is only read)
#   staging-test-tools.sh restore <backup name> put the test site's rows from before a copy back
#   staging-test-tools.sh hold "<who, why>"     a release holds the test site: copy and faults are refused
#   staging-test-tools.sh lift                  remove the hold
#   staging-test-tools.sh fault skip|fail <job> the NEXT scheduled run of that job is skipped, or fails; once
#   staging-test-tools.sh fault clear           remove any request not yet used
#   staging-test-tools.sh status
#
# There is no slot argument: every write goes to the test site. ROOT is the deploy root (a test overrides it).
set -euo pipefail

ROOT="${ROOT:-/var/www/ipodhan}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=/dev/null
. "$HERE/../lib/redis-slot-prefix.sh"
# shellcheck source=/dev/null
. "$HERE/../lib/redis-cli-auth.sh"

HOLD_FILE="$ROOT/shared/staging-hold"
FAULT_DIR="$ROOT/shared/test-faults/staging"
BACKUP_DIR="$ROOT/shared/backups/staging-before-copy"
JOBS="data live closed opening price"
FAULT_HOURS=26
LOCK_SECONDS=1800
BACKUPS_KEPT=2
CACHE_NAMESPACES="admin anchor calendar details documents financial financials ipo ipos listing peers pipeline reference registrar registrars review reviews score subscription protection conflicts demand field-source field-sources market_holidays sectors"

# stderr, so that a refusal inside $( ) is still seen.
refuse() { echo "REFUSED: $1" >&2; exit 1; }

env_value() { # FILE KEY
  [ -r "$1" ] || refuse "$1 missing or unreadable"
  ( set -a; . "$1" >/dev/null 2>&1 || exit 1; set +a; printf '%s' "${!2:-}" )
}

refuse_if_held() {
  [ ! -f "$HOLD_FILE" ] || refuse "a release holds the test site: $(head -n1 "$HOLD_FILE")"
}

check_job() {
  case " $JOBS " in *" $1 "*) : ;; *) refuse "unknown job '$1' (one of: $JOBS)" ;; esac
}

status() {
  if [ -f "$HOLD_FILE" ]; then echo "HOLD: $(head -n1 "$HOLD_FILE")"; else echo "HOLD: none"; fi
  local f found=0
  for f in "$FAULT_DIR"/*; do
    [ -f "$f" ] || continue
    found=1
    echo "FAULT: $(basename "$f") $(head -n1 "$f")"
  done
  [ "$found" = 1 ] || echo "FAULT: none waiting"
  ls -1 "$BACKUP_DIR" 2>/dev/null | sed 's/^/BACKUP: /' || true
}

fault() {
  case "${1:-}" in
    clear) rm -rf "$FAULT_DIR"; echo "all waiting requests removed" ;;
    skip|fail)
      check_job "${2:-}"
      refuse_if_held
      mkdir -p "$FAULT_DIR"
      printf '%s %s\n' "$1" "$(( $(date -u '+%s') + FAULT_HOURS * 3600 ))" > "$FAULT_DIR/.$2.new"
      mv "$FAULT_DIR/.$2.new" "$FAULT_DIR/$2"
      echo "planted: the next scheduled '$2' run on the test site will $1 (once; unused after $FAULT_HOURS h it expires)"
      ;;
    *) refuse "usage: fault skip|fail <job> | fault clear" ;;
  esac
}

# --- copy / restore ---------------------------------------------------------
LOCK_TOKEN="test-copy-$$-$(date -u '+%s')"
HELD_LOCKS=""

redis() { redis_cli_run_env 5 "$REDIS_URL_STAGING" "$REDIS_DB_STAGING" "$@"; }

release_locks() {
  local key
  for key in $HELD_LOCKS; do
    redis EVAL "if redis.call('get',KEYS[1])==ARGV[1] then return redis.call('del',KEYS[1]) else return 0 end" 1 "$key" "$LOCK_TOKEN" >/dev/null 2>&1 \
      || echo "WARN: lock $key not released; it expires in at most $LOCK_SECONDS s"
  done
}

# Both scraper locks are held for the whole load, so no scheduled job starts; a job already running makes this refuse.
take_job_locks() {
  local scraper_env="$ROOT/shared/env/staging/scraper.env" prefix key
  REDIS_URL_STAGING="$(env_value "$scraper_env" REDIS_URL)"
  REDIS_DB_STAGING="$(env_value "$scraper_env" REDIS_DB)"
  [ -n "$REDIS_URL_STAGING" ] || refuse "REDIS_URL not set in $scraper_env; a running data job cannot be ruled out"
  prefix="$(redis_slot_prefix "$TEST_URL" "" "" "" staging)" || refuse "the test-site database is not ipodhan_staging"
  [ "$prefix" = "staging:" ] || refuse "lock prefix is '$prefix', not staging:"
  trap release_locks EXIT
  for key in "${prefix}lock:resource:scraper:cycle" "${prefix}lock:resource:scraper:live"; do
    [ "$(redis SET "$key" "$LOCK_TOKEN" NX EX "$LOCK_SECONDS" 2>/dev/null)" = "OK" ] \
      || refuse "a data job is running on the test site ($key is held or Redis did not answer)"
    HELD_LOCKS="$HELD_LOCKS $key"
  done
  # A job that runs without a lock: any wake of the test site still alive.
  if pgrep -f "$ROOT/current-staging/(scripts/[s]craper-wake[.]sh|[^ ]*node_modules/[t]sx/dist/)" >/dev/null 2>&1; then
    refuse "a scraper process of the test site is running"
  fi
}

clear_test_cache() {
  local ns key n=0
  for ns in $CACHE_NAMESPACES; do
    while IFS= read -r key; do
      [ -n "$key" ] || continue
      redis DEL "$key" >/dev/null 2>&1 && n=$((n + 1))
    done < <(redis --scan --pattern "staging:$ns:*" 2>/dev/null || true)
  done
  echo "test-site cache keys cleared: $n"
}

pg_from() {
  if [ -n "${PG_FROM:-}" ]; then return 0; fi
  PG_FROM="$(readlink -f "$ROOT/current-staging")/scraper/package.json"
  [ -f "$PG_FROM" ] || refuse "no served release at $ROOT/current-staging"
  export PG_FROM
}

prepare_load() {
  refuse_if_held
  TEST_URL="$(env_value "$ROOT/shared/env/staging/web.env.local" DATABASE_URL)"
  [ -n "$TEST_URL" ] || refuse "DATABASE_URL not set for the test site"
  # Client errors name hosts and users, and this log is public: their stderr is not printed.
  [ "$(psql "$TEST_URL" -Atc 'SELECT current_database()' 2>/dev/null)" = "ipodhan_staging" ] || refuse "the target is not the test-site database ipodhan_staging"
  pg_from
  take_job_locks
}

copy() {
  local live_url work
  prepare_load
  live_url="$(env_value "$ROOT/shared/env/prod/web.env.local" DATABASE_URL)"
  [ -n "$live_url" ] || refuse "DATABASE_URL not set for the live site"
  umask 077
  work="$BACKUP_DIR/$(date -u '+%Y%m%dT%H%M%SZ')"
  mkdir -p "$work"
  pg_dump "$TEST_URL" -Fc -f "$work/test-site-before.dump" 2>"$work/pg_dump.log" || refuse "the copy of the test-site database failed; nothing was changed"
  echo "test-site database saved: $work/test-site-before.dump"
  local rc=0
  LIVE_DATABASE_URL="$live_url" TEST_DATABASE_URL="$TEST_URL" node "$HERE/copy-live-values.mjs" copy "$work" || rc=$?
  rm -rf "$work/live"
  # A failed copy changed nothing, so its backup is removed and never pushes a good one out.
  if [ "$rc" -ne 0 ]; then rm -rf "$work"; exit "$rc"; fi
  # Newest kept, older removed (names are UTC stamps, so they sort by age).
  ls -1d "$BACKUP_DIR"/*/ 2>/dev/null | head -n -"$BACKUPS_KEPT" | xargs -r rm -rf
  clear_test_cache
  echo "to undo: staging-test-tools.sh restore $(basename "$work")"
}

restore() {
  local name="${1:-}"
  case "$name" in ''|*[!0-9TZ]*) refuse "usage: restore <backup name, see status>" ;; esac
  [ -d "$BACKUP_DIR/$name/backup" ] || refuse "no backup $name"
  prepare_load
  umask 077
  local saved="$BACKUP_DIR/$name/test-site-before-restore.dump"
  pg_dump "$TEST_URL" -Fc -f "$saved" 2>/dev/null || refuse "the copy of the test-site database failed; nothing was changed"
  echo "test-site database saved: $saved"
  TEST_DATABASE_URL="$TEST_URL" node "$HERE/copy-live-values.mjs" restore "$BACKUP_DIR/$name/backup"
  clear_test_cache
}

case "${1:-}" in
  copy) copy ;;
  restore) restore "${2:-}" ;;
  hold)
    [ -n "${2:-}" ] || refuse "say who holds the test site and why"
    mkdir -p "$ROOT/shared"
    printf '%s (set %s)\n' "$2" "$(TZ=Asia/Kolkata date '+%d %b %Y %H:%M IST')" > "$HOLD_FILE"
    rm -rf "$FAULT_DIR"
    status
    ;;
  lift) rm -f "$HOLD_FILE"; status ;;
  fault) fault "${2:-}" "${3:-}" ;;
  status) status ;;
  *) refuse "usage: copy | restore <name> | hold <why> | lift | fault skip|fail <job> | fault clear | status" ;;
esac
