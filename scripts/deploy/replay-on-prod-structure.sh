#!/usr/bin/env bash
# Replay a release's deploy migration steps on a scratch copy of a slot's REAL database structure.
#
# Why (R0b step 3 gap, 2026-12-13): rehearse-upgrade-path.sh builds its scratch database from the old
# release's migrations, so it cannot see an object production's hand-built schema lacks or has extra
# (prod never had idx_ipos_slug; the drift assert refused the flip after every migration had committed)
# or a ledger with wrongly dated rows (three migrations skipped). This restores a schema-only dump of the
# slot plus its migration ledger rows, then runs the same steps scripts/deploy-linux.sh apply_migrations
# runs, from this checkout. Row-dependent steps (backfills, dedupes) need rows: they are read on the real
# database by schema-readings.yml Reading 3, not here.
#
# Usage: scripts/deploy/replay-on-prod-structure.sh <scratch DATABASE_URL ending in _rehearse> <dump dir>
#   <dump dir> holds structure.sql (pg_dump --schema-only) and ledger.sql (data of drizzle.__drizzle_migrations).
#   The scratch database is DROPPED and recreated.
set -euo pipefail
[ "$#" -eq 2 ] || { echo "usage: $0 <scratch DATABASE_URL ending in _rehearse> <dump dir>" >&2; exit 2; }
URL="$1"; DUMP="$2"
DB="${URL##*/}"; DB="${DB%%\?*}"
case "$DB" in *_rehearse) ;; *) echo "REFUSED: database '$DB' does not end in _rehearse" >&2; exit 1 ;; esac
for f in structure.sql ledger.sql; do
  [ -s "$DUMP/$f" ] || { echo "REFUSED: $DUMP/$f missing or empty" >&2; exit 1; }
done
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
MIG="$ROOT/web/drizzle/migrations"
PROMOTION_TAG="20261206190738_promote_gated_c3_e1_e2"
SK="$ROOT/scripts/deploy/skipped-migrations.mjs"
ST="$ROOT/scripts/deploy/staged-promotion-prereqs.mjs"
ADMIN_URL="${URL%/*}/postgres"
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT

echo "==> 1/7 restore the slot's structure and migration ledger into $DB"
psql "$ADMIN_URL" -v ON_ERROR_STOP=1 -q -c "DROP DATABASE IF EXISTS \"$DB\"" -c "CREATE DATABASE \"$DB\""
psql "$URL" -v ON_ERROR_STOP=1 -q -f "$DUMP/structure.sql" >"$WORK/restore.log" 2>&1 || { tail -n 20 "$WORK/restore.log"; echo "PREFLIGHT FAILED: the structure dump did not restore" >&2; exit 1; }
psql "$URL" -v ON_ERROR_STOP=1 -q -f "$DUMP/ledger.sql" >>"$WORK/restore.log" 2>&1 || { tail -n 20 "$WORK/restore.log"; echo "PREFLIGHT FAILED: the ledger rows did not restore" >&2; exit 1; }
psql "$URL" -v ON_ERROR_STOP=1 -qAt -c "SELECT setval(pg_get_serial_sequence('drizzle.__drizzle_migrations','id'), COALESCE(MAX(id),1)) FROM drizzle.__drizzle_migrations" >/dev/null
echo "    ledger rows: $(psql "$URL" -Atc 'SELECT count(*) FROM drizzle.__drizzle_migrations')"

echo "==> 2/7 journal entries migrate() would skip on this ledger"
node "$SK" status "$URL" "$MIG"
node "$SK" apply "$URL" "$MIG"

echo "==> 3/7 staged upgrade before the row-key promotion (stage 1 only; backfills need rows)"
state="$(node "$ST" status "$URL" "$MIG/meta/_journal.json" "$PROMOTION_TAG")"
if [ "$state" = "pending" ]; then
  staged="$WORK/staged"
  kept="$(node "$ST" stage "$MIG" "$PROMOTION_TAG" "$staged")"
  cat > "$WORK/stage1.config.mjs" <<CFG
export default { dialect: 'postgresql', schema: '$ROOT/packages/shared/src/db/schema.ts', out: '$staged', dbCredentials: { url: process.env.DATABASE_URL } };
CFG
  ( cd "$ROOT/web" && DATABASE_URL="$URL" npx drizzle-kit migrate --config "$WORK/stage1.config.mjs" ) >"$WORK/stage1.log" 2>&1 \
    || { grep -E 'cause|error|Failed query' "$WORK/stage1.log" | head -n 20; echo "PREFLIGHT FAILED: stage-1 migrate ($kept entries)" >&2; exit 1; }
  echo "    stage 1 applied ($kept journal entries)"
else
  echo "    row-key promotion already applied: no staged upgrade"
fi

echo "==> 4/7 drizzle-kit migrate (this checkout)"
( cd "$ROOT/web" && DATABASE_URL="$URL" npx drizzle-kit migrate ) >"$WORK/migrate.log" 2>&1 \
  || { grep -E 'cause|error|Failed query' "$WORK/migrate.log" | head -n 20; echo "PREFLIGHT FAILED: migrate" >&2; exit 1; }
echo "==> 5/7 migrations-applied assert"
bash "$ROOT/scripts/assert-migrations-applied.sh" "$URL" "$MIG/meta/_journal.json"
echo "==> 6/7 every journal entry recorded"
node "$SK" verify "$URL" "$MIG"
echo "==> 7/7 schema drift (same flags as the deploy)"
( cd "$ROOT" && SCHEMA_DRIFT_IGNORE_GATED=1 npx tsx scripts/assert-schema-drift.ts "$URL" )
echo "PREFLIGHT REPLAY PASSED on $(git -C "$ROOT" rev-parse --short HEAD)"
