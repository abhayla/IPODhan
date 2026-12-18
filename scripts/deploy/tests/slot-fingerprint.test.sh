#!/usr/bin/env bash
# slot-fingerprint.sh: stable across pg_dump's random \restrict token, changes with schema, ledger or flags, refuses without env.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"; SCRIPT="$HERE/../slot-fingerprint.sh"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin" "$T/root/shared/env/prod"
printf 'DATABASE_URL=postgres://x\n' > "$T/root/shared/env/prod/web.env.local"
printf 'ENABLE_B=true\nENABLE_A=false\nSECRET=zzz\n' > "$T/root/shared/env/prod/scraper.env"
cat > "$T/bin/pg_dump" <<'S'
#!/usr/bin/env bash
echo "\\restrict $RANDOM$RANDOM"; echo "${FAKE_SCHEMA:-create table a;}"; echo "\\unrestrict $RANDOM"
S
cat > "$T/bin/psql" <<'S'
#!/usr/bin/env bash
echo "${FAKE_LEDGER:-h1|1}"
S
chmod +x "$T/bin/"*; export PATH="$T/bin:$PATH"
fail=0; ok() { [ "$1" = "$2" ] && echo "ok $3" || { echo "FAIL $3"; fail=1; }; }
fp() { bash "$SCRIPT" prod "$T/root"; }
A="$(fp)"; B="$(fp)"
ok "${#A}" 64 "prints a sha256"; ok "$A" "$B" "stable across the random restrict token"
ok "$([ "$A" != "$(FAKE_SCHEMA='create table b;' fp)" ] && echo y)" y "schema change changes it"
ok "$([ "$A" != "$(FAKE_LEDGER='h2|2' fp)" ] && echo y)" y "ledger change changes it"
printf 'ENABLE_B=true\nENABLE_A=true\n' > "$T/root/shared/env/prod/scraper.env"
ok "$([ "$A" != "$(fp)" ] && echo y)" y "flag change changes it"
rm "$T/root/shared/env/prod/web.env.local"
bash "$SCRIPT" prod "$T/root" >/dev/null 2>&1; ok "$?" 1 "refuses without env files"
exit $fail
