#!/usr/bin/env bash
# Prints one sha256 line that names the state release-preflight judged: the slot's schema, its migration
# ledger and the switch lines of its two env files. release-preflight.yml stamps it on the run; deploy-linux.yml recomputes it
# and refuses a pass whose fingerprint differs (E-wf-preflight-24h: a pass must not outlive the state it checked).
#   slot-fingerprint.sh <slot> [root=/var/www/ipodhan]
# Reads only. pg_dump's `\restrict <random>` lines change on every run, so they are dropped before hashing.
set -uo pipefail
SLOT="${1:?usage: slot-fingerprint.sh <slot> [root]}"
ROOT="${2:-/var/www/ipodhan}"
ENV_DIR="$ROOT/shared/env/$SLOT"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
[ -r "$ENV_DIR/web.env.local" ] && [ -r "$ENV_DIR/scraper.env" ] || { echo "REFUSED: env files under $ENV_DIR missing or unreadable" >&2; exit 1; }
{
  set -a; . "$ENV_DIR/web.env.local" || exit 1; set +a
  [ -n "${DATABASE_URL:-}" ] || { echo "REFUSED: DATABASE_URL not set" >&2; exit 1; }
  export PGOPTIONS='-c statement_timeout=120s -c lock_timeout=10s'
  echo '## structure'
  pg_dump "$DATABASE_URL" --schema-only --no-owner --no-privileges --no-publications --no-subscriptions \
    | grep -Ev '^\\(un)?restrict ' || exit 1
  echo '## ledger'
  psql "$DATABASE_URL" -Atc 'select hash, created_at from drizzle.__drizzle_migrations order by created_at, hash' || exit 1
  echo '## flags'
  # The switch lines of both files the sites read, as effective-flags.mjs defines a switch. Hashed, never printed.
  node "$HERE/effective-flags.mjs" --switch-hash "$HERE/../.." "$ENV_DIR" || exit 1
} | sha256sum | cut -d' ' -f1
exit "${PIPESTATUS[0]}"
