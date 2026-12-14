#!/usr/bin/env bash
# No deploy step may delete rows without a database dump first (owner tracker B16, red-team 13 Dec 2026).
# Writes a custom-format pg_dump of the whole database, proves it is readable (pg_restore --list names
# tables), keeps the newest 5 per directory (old ones are pruned BEFORE the new dump, to bound disk use), and prints the path. Non-zero exit = the caller must NOT delete.
# DATABASE_URL comes from the environment (the deploy sources the slot env file); it is never printed.
#
# Usage: DATABASE_URL=... scripts/deploy/dump-before-delete.sh <out dir> <label>
set -euo pipefail
umask 077 # a full production dump: owner-only
[ "$#" -eq 2 ] || { echo "usage: DATABASE_URL=... $0 <out dir> <label>" >&2; exit 2; }
OUT="$1"; LABEL="$2"
[ -n "${DATABASE_URL:-}" ] || { echo "REFUSED: DATABASE_URL not set; no dump, so no delete" >&2; exit 1; }
case "$LABEL" in *[!A-Za-z0-9_-]*|"") echo "REFUSED: label must match [A-Za-z0-9_-]+" >&2; exit 2 ;; esac
mkdir -p "$OUT"
FILE="$OUT/pre-delete-$LABEL-$(date -u +%Y%m%dT%H%M%SZ).dump"
trap 'rm -f "$FILE.part"' EXIT
# Make room first: peak use is 4 kept dumps plus the new one, never 6.
ls -1t "$OUT"/pre-delete-*.dump 2>/dev/null | tail -n +5 | xargs -r rm -f -- || echo "WARN: could not prune old dumps in $OUT" >&2
PGOPTIONS='-c statement_timeout=0 -c lock_timeout=30s' timeout 1800 pg_dump "$DATABASE_URL" --format=custom --no-owner --no-privileges --file "$FILE.part" \
  || { echo "REFUSED: pg_dump failed; no dump, so no delete" >&2; exit 1; }
TABLES="$(pg_restore --list "$FILE.part" | grep -c ' TABLE ' || true)"
[ "$TABLES" -gt 0 ] || { echo "REFUSED: the dump lists no tables; no usable dump, so no delete" >&2; exit 1; }
mv "$FILE.part" "$FILE"
echo "DUMP_OK $FILE tables=$TABLES bytes=$(wc -c < "$FILE")"
