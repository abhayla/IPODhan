#!/usr/bin/env bash
# B16: dump-before-delete.sh must refuse (non-zero) whenever there is no usable dump, keep 5, refuse on low or
# unreadable free space, and honour DUMP_TIMEOUT_S. Call order inside the deploy is asserted in
# scripts/tests/deploy-linux.test.sh case 44 on the real functions. Uses fake pg_dump / pg_restore / df.
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
S="$HERE/../dump-before-delete.sh"; DEPLOY="$HERE/../../deploy-linux.sh"
D="$(mktemp -d)"; trap 'rm -rf "$D"' EXIT
mkdir "$D/bin"; FAILED=0
chk() { if [ "$2" = "$3" ]; then echo "PASS: $1"; else echo "FAIL: $1 (got $3, want $2)"; FAILED=1; fi; }
shim() { printf '#!/usr/bin/env bash\n%s\n' "$2" > "$D/bin/$1"; chmod +x "$D/bin/$1"; }
run() { PATH="$D/bin:$PATH" DATABASE_URL="postgres://x" bash "$S" "$D/out" lbl >"$D/o" 2>"$D/e"; }

shim df 'printf "Filesystem 1024-blocks Used Available Capacity Mounted\nx 100000000 1000 99000000 1%% /\n"'
shim pg_dump 'f=; while [ $# -gt 0 ]; do [ "$1" = --file ] && f="$2"; shift; done; echo data > "$f"'
shim pg_restore 'echo "1; 1259 1 TABLE public ipos u"'
run; chk "usable dump passes" 0 $?
grep -q '^DUMP_OK' "$D/o"; chk "prints DUMP_OK" 0 $?

shim pg_dump 'exit 1'
run; chk "failed pg_dump refuses" 1 $?
shim pg_dump 'f=; while [ $# -gt 0 ]; do [ "$1" = --file ] && f="$2"; shift; done; echo data > "$f"'
shim pg_restore 'true'
run; chk "dump with no tables refuses" 1 $?
ls "$D/out"/*.part >/dev/null 2>&1; chk "no .part file left behind" 2 $?
PATH="$D/bin:$PATH" bash "$S" "$D/out" lbl >/dev/null 2>&1; chk "missing DATABASE_URL refuses" 1 $?

shim pg_restore 'echo "1; 1259 1 TABLE public ipos u"'
for i in 1 2 3 4 5 6 7; do touch -d "2020-01-0$i" "$D/out/pre-delete-old$i.dump"; done
sleep 1; run; n="$(ls "$D/out"/pre-delete-*.dump | wc -l | tr -d ' ')"
[ "$n" -le 5 ] && [ "$n" -ge 4 ]; chk "keeps at most 5 dumps (pruned before the new one)" 0 $?
chk "dump file is owner-only" 600 "$(stat -c %a "$(ls -1t "$D/out"/pre-delete-lbl-*.dump | head -1)")"


shim df 'printf "Filesystem 1024-blocks Used Available Capacity Mounted\nx 100000000 99000000 1000000 99%% /\n"'
run; chk "free space under 5 GB refuses" 1 $?
grep -q 'REFUSED: free space' "$D/e"; chk "low-space refusal names its reason" 0 $?
shim df 'echo garbage'
run; chk "unreadable df result refuses" 1 $?
shim df 'printf "Filesystem 1024-blocks Used Available Capacity Mounted\nx 100000000 1000 99000000 1%% /\n"'
shim pg_dump 'sleep 5'
DUMP_TIMEOUT_S=1 run; chk "DUMP_TIMEOUT_S trips a hung pg_dump (refuses)" 1 $?
DUMP_TIMEOUT_S=abc run; chk "non-numeric DUMP_TIMEOUT_S fails closed" 1 $?
exit "$FAILED"
