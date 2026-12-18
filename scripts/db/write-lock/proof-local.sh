#!/usr/bin/env bash
# Proves the W12 DB lock on DISPOSABLE local Postgres databases (never prod or staging).
# Needs a local Postgres reachable over the unix socket as OS user `postgres`, and a database with the IPODhan
# schema to copy (default ipodhan_test). Creates ipodhan_locktest and ipodhan_locktest2 (one cluster, as on the
# VPS), runs apply -> checks -> rollback, and drops both.
set -euo pipefail
SRC_DB="${SRC_DB:-ipodhan_test}"
DB=ipodhan_locktest; DB2=ipodhan_locktest2
GATE="${DB}_gate"; GATE2="${DB2}_gate"
cd "$(dirname "$0")/../../.."
# Never inherit a remote target: force the local unix socket.
unset PGHOST PGPORT PGPASSWORD PGSERVICE PGDATABASE PGUSER DATABASE_URL
PSQL() { su postgres -c "env -u PGHOST -u PGPORT -u PGPASSWORD psql -v ON_ERROR_STOP=1 -X -q -t -A $*"; }
run_in() { su postgres -c "env -u PGHOST -u PGPORT -u PGPASSWORD psql -X -q -d $1"; }
fail() { echo "FAIL: $*"; exit 1; }
[ "$(PSQL -d postgres -c "\"SELECT coalesce(inet_server_addr()::text,'socket')\"")" = "socket" ] || fail "not a local socket connection"
render() { npx tsx scripts/db/write-lock/render.ts "$1" --db "$2"; }
expect_denied() { # <db> <label> <sql>
  if out=$(su postgres -c "env -u PGHOST -u PGPORT -u PGPASSWORD psql -X -q -d $1 -c \"$3\"" 2>&1); then fail "$2 succeeded"; fi
  echo "$out" | grep -q "permission denied" || fail "$2 failed for another reason: $out"
  echo "ok: $2 refused"
}
cleanup() { for d in $DB $DB2; do PSQL -d postgres -c "\"DROP DATABASE IF EXISTS $d\"" >/dev/null 2>&1 || true; done
  PSQL -d postgres -c "\"DROP ROLE IF EXISTS $GATE\"" >/dev/null 2>&1 || true; PSQL -d postgres -c "\"DROP ROLE IF EXISTS $GATE2\"" >/dev/null 2>&1 || true; }
trap cleanup EXIT
cleanup
for d in $DB $DB2; do PSQL -d postgres -c "\"CREATE DATABASE $d TEMPLATE $SRC_DB\""; done
PSQL -d postgres -c "\"DO \\\$\\\$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='ipodhan_app') THEN CREATE ROLE ipodhan_app LOGIN; END IF; END \\\$\\\$;\""
for d in $DB $DB2; do PSQL -d $d -c "\"GRANT ALL ON ALL TABLES IN SCHEMA public TO ipodhan_app; GRANT USAGE ON SCHEMA public TO ipodhan_app;\""; done
INS="INSERT INTO ipos (company_name, slug, offering_type, status) VALUES ('x','x-lock-proof','IPO','UPCOMING')"

echo "== wrong database is refused with the guard message"
out=$(render apply $DB | sed "s/'$DB'/'ipodhan_other'/" | run_in $DB 2>&1 || true)
echo "$out" | grep -q "wrong database: expected" || fail "guard did not fire: $out"; echo "ok"

echo "== apply on both databases (shared cluster, as prod and staging are)"
render apply $DB | run_in $DB; render apply $DB2 | run_in $DB2
echo "== apply twice is refused"
if render apply $DB | run_in $DB >/dev/null 2>&1; then fail "second apply ran"; fi; echo "ok"

expect_denied $DB "app INSERT ipos"        "SET ROLE ipodhan_app; $INS;"
expect_denied $DB "app UPDATE ipo_details" "SET ROLE ipodhan_app; UPDATE ipo_details SET id = id;"
expect_denied $DB "app DELETE ipos"        "SET ROLE ipodhan_app; DELETE FROM ipos;"
expect_denied $DB "app TRUNCATE ipos"      "SET ROLE ipodhan_app; TRUNCATE ipos;"
PSQL -d $DB -c "\"SET ROLE ipodhan_app; SELECT count(*) FROM ipos;\"" >/dev/null || fail "app SELECT"; echo "ok: app SELECT ipos still works"
PSQL -d $DB -c "\"SET ROLE ipodhan_app; BEGIN; SET LOCAL ROLE $GATE; $INS; DELETE FROM ipos WHERE slug='x-lock-proof'; COMMIT;\"" >/dev/null || fail "gate write"; echo "ok: app -> SET LOCAL ROLE gate can write"
expect_denied $DB "gate cannot write an unguarded table" "SET ROLE ipodhan_app; SET ROLE $GATE; DELETE FROM audit_logs;"
echo "== status"; render status $DB | run_in $DB -A

echo "== rollback of ONE database while the other stays locked (B1)"
render rollback $DB | run_in $DB
render rollback $DB | run_in $DB || fail "second rollback"; echo "ok: rollback twice is safe"
PSQL -d $DB -c "\"SET ROLE ipodhan_app; $INS; DELETE FROM ipos WHERE slug='x-lock-proof';\"" >/dev/null || fail "app writes not restored"; echo "ok: app writes restored"
[ "$(PSQL -d $DB -c "\"SELECT count(*) FROM pg_roles WHERE rolname='$GATE'\"")" = "0" ] || fail "gate role still exists"; echo "ok: gate role removed"
expect_denied $DB2 "other database is still locked" "SET ROLE ipodhan_app; $INS;"
render rollback $DB2 | run_in $DB2; echo "ok: second database rolled back"

echo "== post-check: a PUBLIC grant defeats the revoke, so apply must abort and change nothing"
PSQL -d $DB -c "\"GRANT INSERT ON ipos TO PUBLIC\""
if render apply $DB | run_in $DB >/dev/null 2>&1; then fail "apply committed despite a PUBLIC grant"; fi
[ "$(PSQL -d $DB -c "\"SELECT count(*) FROM pg_roles WHERE rolname='$GATE'\"")" = "0" ] || fail "aborted apply left the gate role"; echo "ok: aborted and left nothing behind"
echo "PROOF PASSED"
