#!/usr/bin/env bash
# Proves the W12 DB lock on a DISPOSABLE local Postgres database (never prod or staging).
# Needs: a local Postgres superuser reachable as `postgres`, and a database with the IPODhan schema
# to copy (default ipodhan_test). Creates ipodhan_locktest, runs apply -> checks -> rollback -> checks, drops it.
set -euo pipefail
SRC_DB="${SRC_DB:-ipodhan_test}"
DB=ipodhan_locktest
cd "$(dirname "$0")/../../.."
PSQL() { su postgres -c "psql -v ON_ERROR_STOP=1 -X -q -t -A $*"; }
render() { npx tsx scripts/db/write-lock/render.ts "$@" --db "$DB"; }
expect_fail() { # <label> <sql> : the statement must be refused with permission denied
  if out=$(su postgres -c "psql -X -q -d $DB -c \"$2\"" 2>&1); then echo "FAIL: $1 succeeded"; exit 1; fi
  echo "$out" | grep -q "permission denied" || { echo "FAIL: $1 failed for another reason: $out"; exit 1; }
  echo "ok: $1 refused"
}
cleanup() { PSQL -d postgres -c "\"DROP DATABASE IF EXISTS $DB\"" >/dev/null 2>&1 || true; }
trap cleanup EXIT
cleanup
PSQL -d postgres -c "\"CREATE DATABASE $DB TEMPLATE $SRC_DB\""
PSQL -d "$DB" -c "\"DO \\\$\\\$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='ipodhan_app') THEN CREATE ROLE ipodhan_app LOGIN; END IF; END \\\$\\\$; GRANT ALL ON ALL TABLES IN SCHEMA public TO ipodhan_app; GRANT USAGE ON SCHEMA public TO ipodhan_app;\""

echo "== wrong database is refused"
if render apply | sed "s/$DB/ipodhan_other/" | su postgres -c "psql -X -q -d $DB" >/dev/null 2>&1; then echo "FAIL: ran in wrong db"; exit 1; fi; echo "ok"

echo "== apply"
render apply | su postgres -c "psql -X -q -d $DB"
echo "== apply twice is refused (start state no longer holds write privileges)"
if render apply | su postgres -c "psql -X -q -d $DB" >/dev/null 2>&1; then echo "FAIL: second apply ran"; exit 1; fi; echo "ok"

expect_fail "app INSERT ipos"        "SET ROLE ipodhan_app; INSERT INTO ipos (company_name, slug, offering_type, status) VALUES ('x','x-lock-proof','IPO','UPCOMING');"
expect_fail "app UPDATE ipo_details" "SET ROLE ipodhan_app; UPDATE ipo_details SET id = id;"
expect_fail "app DELETE ipos"        "SET ROLE ipodhan_app; DELETE FROM ipos;"
expect_fail "app TRUNCATE ipos"      "SET ROLE ipodhan_app; TRUNCATE ipos;"
PSQL -d "$DB" -c "\"SET ROLE ipodhan_app; SELECT count(*) FROM ipos;\"" >/dev/null || { echo "FAIL: app SELECT"; exit 1; }; echo "ok: app SELECT ipos still works"
PSQL -d "$DB" -c "\"SET ROLE ipodhan_app; BEGIN; SET LOCAL ROLE ipodhan_gate; INSERT INTO ipos (company_name, slug, offering_type, status) VALUES ('x','x-lock-proof','IPO','UPCOMING'); DELETE FROM ipos WHERE slug='x-lock-proof'; COMMIT;\"" >/dev/null || { echo "FAIL: gate write"; exit 1; }; echo "ok: app -> SET LOCAL ROLE gate can write"
expect_fail "gate role cannot write a table that is not guarded" "SET ROLE ipodhan_app; SET ROLE ipodhan_gate; DELETE FROM audit_logs;"
echo "== status"; render status | su postgres -c "psql -X -q -d $DB -A"

echo "== rollback"
render rollback | su postgres -c "psql -X -q -d $DB"
render rollback | su postgres -c "psql -X -q -d $DB" || { echo "FAIL: second rollback"; exit 1; }; echo "ok: rollback twice is safe"
PSQL -d "$DB" -c "\"SET ROLE ipodhan_app; INSERT INTO ipos (company_name, slug, offering_type, status) VALUES ('x','x-lock-proof','IPO','UPCOMING'); DELETE FROM ipos WHERE slug='x-lock-proof';\"" >/dev/null || { echo "FAIL: app writes not restored"; exit 1; }; echo "ok: app writes restored"
[ "$(PSQL -d "$DB" -c "\"SELECT count(*) FROM pg_roles WHERE rolname='ipodhan_gate'\"")" = "0" ] || { echo "FAIL: gate role still exists"; exit 1; }; echo "ok: gate role removed"
echo "PROOF PASSED"
