#!/usr/bin/env bash
# B16: dump-before-delete.sh must refuse (non-zero) whenever there is no usable dump, keep 5, and
# deploy-linux.sh must call it before the first row-deleting --apply. Uses fake pg_dump / pg_restore.
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
S="$HERE/../dump-before-delete.sh"; DEPLOY="$HERE/../../deploy-linux.sh"
D="$(mktemp -d)"; trap 'rm -rf "$D"' EXIT
mkdir "$D/bin"; FAILED=0
chk() { if [ "$2" = "$3" ]; then echo "PASS: $1"; else echo "FAIL: $1 (got $3, want $2)"; FAILED=1; fi; }
shim() { printf '#!/usr/bin/env bash\n%s\n' "$2" > "$D/bin/$1"; chmod +x "$D/bin/$1"; }
run() { PATH="$D/bin:$PATH" DATABASE_URL="postgres://x" bash "$S" "$D/out" lbl >"$D/o" 2>"$D/e"; }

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

dump_call="$(grep -n 'dump-before-delete.sh' "$DEPLOY" | head -1 | cut -d: -f1)"
stage1_call="$(grep -n 'Stage 1: drizzle-kit migrate' "$DEPLOY" | head -1 | cut -d: -f1)"
[ -n "$dump_call" ] && [ -n "$stage1_call" ] && [ "$dump_call" -lt "$stage1_call" ]; chk "deploy dumps before the stage-1 migrate" 0 $?
early=0
while IFS=: read -r n _; do [ "$n" -lt "$dump_call" ] && early=1; done < <(grep -nE 'scripts/(dedupe-[a-z-]+|repair-[a-z-]+)\.ts.*--(apply|dedupe)' "$DEPLOY" | grep -v -- '--backfill' | grep -E -- '--apply')
chk "no deleting --apply runs before the dump" 0 "$early"
exit "$FAILED"
