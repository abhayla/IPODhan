#!/usr/bin/env bash
# Rehearse a production database upgrade on a scratch database BEFORE a release is cut.
#
# Why: staging and production do not share a migration history. Prod deploy 2026-12-13
# (run 49115672039) failed at migrate on a state staging never had; nothing had replayed
# production's own history. This builds a scratch database with the migrations of the
# release production serves, then runs the deploy's migration steps from this checkout:
# skipped-migrations apply, drizzle-kit migrate, ledger verify, schema-drift assert.
# An empty scratch database proves the DDL chain only; row-dependent prechecks are read
# on the real database by schema-readings.yml Reading 3.
#
# Usage: scripts/deploy/rehearse-upgrade-path.sh <git ref production serves> <scratch DATABASE_URL>
#   The scratch database is DROPPED and recreated: its name must end in _rehearse.
set -euo pipefail
[ "$#" -eq 2 ] || { echo "usage: $0 <old-ref> <scratch DATABASE_URL ending in _rehearse>" >&2; exit 2; }
OLD_REF="$1"; URL="$2"
DB="${URL##*/}"; DB="${DB%%\?*}"
case "$DB" in *_rehearse) ;; *) echo "REFUSED: database '$DB' does not end in _rehearse" >&2; exit 1 ;; esac
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
ADMIN_URL="${URL%/*}/postgres"
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT

git -C "$ROOT" cat-file -e "$OLD_REF^{commit}" || { echo "REFUSED: $OLD_REF is not a commit in this checkout (fetch it first)" >&2; exit 1; }
git -C "$ROOT" archive "$OLD_REF" web/drizzle/migrations | tar -x -C "$WORK"
psql "$ADMIN_URL" -v ON_ERROR_STOP=1 -q -c "DROP DATABASE IF EXISTS \"$DB\"" -c "CREATE DATABASE \"$DB\""
cat > "$WORK/old.config.mjs" <<CFG
export default { dialect: 'postgresql', schema: '$ROOT/packages/shared/src/db/schema.ts', out: '$WORK/web/drizzle/migrations', dbCredentials: { url: process.env.DATABASE_URL } };
CFG
echo "==> 1/5 build the scratch database at $OLD_REF"
( cd "$ROOT/web" && DATABASE_URL="$URL" npx drizzle-kit migrate --config "$WORK/old.config.mjs" ) >"$WORK/old.log" 2>&1 || { tail -n 30 "$WORK/old.log"; echo "REHEARSAL FAILED: the old release's own migrations did not apply" >&2; exit 1; }
echo "==> 2/5 journal entries migrate() would skip"
node "$ROOT/scripts/deploy/skipped-migrations.mjs" apply "$URL" "$ROOT/web/drizzle/migrations"
echo "==> 3/5 drizzle-kit migrate (this checkout)"
( cd "$ROOT/web" && DATABASE_URL="$URL" npx drizzle-kit migrate ) >"$WORK/new.log" 2>&1 || { grep -E 'cause|error|Failed query' "$WORK/new.log" | head -n 20; echo "REHEARSAL FAILED: migrate" >&2; exit 1; }
echo "==> 4/5 every journal entry recorded"
node "$ROOT/scripts/deploy/skipped-migrations.mjs" verify "$URL" "$ROOT/web/drizzle/migrations"
echo "==> 5/5 schema drift"
( cd "$ROOT" && SCHEMA_DRIFT_IGNORE_GATED=1 npx tsx scripts/assert-schema-drift.ts "$URL" ) | grep -v '^alias-preflight' 
echo "REHEARSAL PASSED: $OLD_REF -> $(git -C "$ROOT" rev-parse --short HEAD)"
