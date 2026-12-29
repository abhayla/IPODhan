#!/usr/bin/env bash
#
# Regression guard for remove_staging_window_cron() in scripts/deploy-linux.sh: a staging deploy removes the old
# server timer (GitHub Actions starts updates now) and touches no other crontab entry; prod and dry-run touch nothing.
# The real function body is extracted and run against a fake `crontab` that reads and writes a plain file.
#
# Usage: bash scripts/tests/staging-window-cron.test.sh

set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SCRIPT="$REPO_ROOT/scripts/deploy-linux.sh"

if [ ! -f "$SCRIPT" ]; then
  echo "FAIL: deploy-linux.sh not found at $SCRIPT" >&2
  exit 1
fi

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# Extract everything from "remove_staging_window_cron() {" to its closing
# "}" at column 0, plus the two variable lines immediately above it
# (STAGING_WINDOW_CRON_MARKER / STAGING_WINDOW_CRON / STAGING_WINDOW_LOG) so
# the function has the globals it reads already in scope.
node -e '
  const fs = require("fs");
  const [src, out] = process.argv.slice(1);
  const lines = fs.readFileSync(src, "utf8").split(/\r?\n/);
  const varAt = lines.findIndex((l) => /^STAGING_WINDOW_CRON_MARKER=/.test(l));
  const fnStart = lines.findIndex((l) => /^remove_staging_window_cron\(\) \{/.test(l));
  if (varAt === -1 || fnStart === -1) {
    console.error("could not find STAGING_WINDOW_CRON_MARKER= or remove_staging_window_cron() in " + src);
    process.exit(1);
  }
  let fnEnd = -1;
  for (let i = fnStart + 1; i < lines.length; i++) {
    if (lines[i] === "}") { fnEnd = i; break; }
  }
  if (fnEnd === -1) {
    console.error("could not find the closing brace of remove_staging_window_cron()");
    process.exit(1);
  }
  const body = lines.slice(varAt, fnEnd + 1).join("\n") + "\n";
  fs.writeFileSync(out, body);
' "$SCRIPT" "$TMP/fn.sh" || { echo "FAIL: could not extract remove_staging_window_cron from $SCRIPT" >&2; exit 1; }

for marker in 'remove_staging_window_cron()' 'STAGING_WINDOW_CRON_MARKER' 'ipodhan-staging-window' 'SLOT' 'DRY_RUN'; do
  if ! grep -qF "$marker" "$TMP/fn.sh"; then
    echo "FAIL: extracted function body is missing '$marker' - the extraction is wrong, not the function" >&2
    exit 1
  fi
done

bash -n "$TMP/fn.sh" || { echo "FAIL: extracted function body is not valid bash" >&2; exit 1; }

# Minimal stand-ins for the helpers/vars the real script defines at top level
# that this function reads: log(), warn(), CURRENT_LINK.
cat > "$TMP/harness.sh" <<'HARNESS'
log() { echo "LOG: $*"; }
warn() { echo "WARN: $*" >&2; }
CURRENT_LINK="/var/www/ipodhan/current"
HARNESS

cat "$TMP/harness.sh" "$TMP/fn.sh" > "$TMP/lib.sh"

# Fake crontab: `crontab -l` prints $CRONTAB_FILE (or nothing/exit1 if
# missing, matching real crontab -l on an empty crontab); `crontab -`
# replaces $CRONTAB_FILE with stdin.
mkdir -p "$TMP/bin"
cat > "$TMP/bin/crontab" <<'STUB'
#!/usr/bin/env bash
FILE="${FAKE_CRONTAB_FILE:?FAKE_CRONTAB_FILE not set}"
if [ "$1" = "-l" ]; then
  if [ -f "$FILE" ]; then cat "$FILE"; else exit 1; fi
  exit 0
elif [ "$1" = "-" ]; then
  cat > "$FILE"
  exit 0
fi
echo "unsupported fake crontab invocation: $*" >&2
exit 2
STUB
chmod +x "$TMP/bin/crontab"

FAILED=0

run_remove() {
  local slot="$1" dry_run="$2" cronfile="$3"
  ( export PATH="$TMP/bin:$PATH"
    export FAKE_CRONTAB_FILE="$cronfile"
    export SLOT="$slot"
    export DRY_RUN="$dry_run"
    # shellcheck disable=SC1090
    source "$TMP/lib.sh"
    remove_staging_window_cron
  )
}

FAILED=0
pass() { echo "PASS: $1"; }
fail() { echo "FAIL: $1" >&2; FAILED=1; }

# The real scraper-wake line: the one entry a widened marker would also strip.
WAKE_LINE='15,45 * * * * /var/www/ipodhan/current-staging/scripts/scraper-wake.sh data >> /var/log/ipodhan-scraper-wake-staging.log 2>&1 # ipodhan-scraper-wake:staging'
# Removal matches the trailing marker; the command path in this fixture does not matter.
OLD_LINE='30 13,21 * * * /var/www/ipodhan/current-staging/scripts/ops/old-window-script.sh >> /var/log/ipodhan-staging-window.log 2>&1 # ipodhan-staging-window'

seed() { printf '%s\n%s\n' "$WAKE_LINE" "$OLD_LINE" > "$1"; }

seed "$TMP/prod"; run_remove prod 0 "$TMP/prod" > /dev/null 2>&1
grep -qF 'ipodhan-staging-window' "$TMP/prod" && pass "prod slot changes nothing" || fail "prod slot changed the crontab"

seed "$TMP/dry"; run_remove staging 1 "$TMP/dry" > "$TMP/dry.log" 2>&1
grep -qF 'ipodhan-staging-window' "$TMP/dry" && grep -q '\[dry-run\] would remove' "$TMP/dry.log" && pass "dry-run prints and changes nothing" || fail "dry-run changed the crontab or printed nothing"

seed "$TMP/live"; run_remove staging 0 "$TMP/live" > /dev/null 2>&1
grep -qF 'ipodhan-staging-window' "$TMP/live" && fail "the old timer line is still there" || pass "staging deploy removes the old timer line"
[ "$(cat "$TMP/live")" = "$WAKE_LINE" ] && pass "the scraper-wake line survives byte for byte" || fail "another crontab entry changed"

run_remove staging 0 "$TMP/live" > /dev/null 2>&1
[ "$(cat "$TMP/live")" = "$WAKE_LINE" ] && pass "a second run changes nothing" || fail "second run changed the crontab"

# The only line in the crontab is the old one.
printf '%s\n' "$OLD_LINE" > "$TMP/only"; run_remove staging 0 "$TMP/only" > /dev/null 2>&1
[ -s "$TMP/only" ] && fail "the only line was not removed" || pass "a crontab holding only the old line ends empty"

if [ "$FAILED" -eq 0 ]; then echo "staging-window-cron.test.sh: PASSED"; else echo "staging-window-cron.test.sh: FAILED"; fi
exit "$FAILED"
