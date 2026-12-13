#!/usr/bin/env bash
# Guards of replay-on-prod-structure.sh that need no database: it must refuse a non-scratch
# database name and an empty dump before it touches anything.
set -uo pipefail
S="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/replay-on-prod-structure.sh"
D="$(mktemp -d)"; trap 'rm -rf "$D"' EXIT
FAILED=0
chk() { if [ "$2" = "$3" ]; then echo "PASS: $1"; else echo "FAIL: $1 (got $3, want $2)"; FAILED=1; fi; }

bash "$S" postgres://u:p@localhost:5432/ipodhan "$D" >/dev/null 2>"$D/err"; chk "refuses a database not ending _rehearse" 1 $?
grep -q "does not end in _rehearse" "$D/err"; chk "says why" 0 $?
bash "$S" postgres://u:p@localhost:5432/x_rehearse "$D" >/dev/null 2>"$D/err"; chk "refuses a missing dump" 1 $?
grep -q "structure.sql missing or empty" "$D/err"; chk "names the missing file" 0 $?
bash "$S" >/dev/null 2>&1; chk "usage exit code" 2 $?
exit "$FAILED"
