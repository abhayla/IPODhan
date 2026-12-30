#!/bin/sh
#
# scraper-wake.sh - the wake wrapper (item 7 slice 1).
#
# WHAT INVOKES THIS: pm2 (and, once the pull-model job table of design section
# 2.1 lands, cron) starts THIS script instead of calling the scraper CLI
# directly. It then invokes the scraper. Two things it adds that calling the
# CLI directly cannot:
#
#   1. LOCK-SKIP. A wake never starts a walk while the job's own Redis lock is
#      held by a still-running cycle. Design section 2.1's rule for both locks
#      is "skip this occurrence and log the skip with the holder's start time;
#      it never kills, never queues, never waits". The skip line is the PROOF
#      ARTIFACT: a silent skip is indistinguishable from a wake that never
#      fired, which is a failure class this project has hit repeatedly
#      (signal-ownership.md R1 - a count is not a reading; the line carries the
#      lock key and the remaining TTL so the reading is an identity, not a bare
#      "skipped").
#
#   2. CEILING. The document job is wrapped in `timeout` at 2 hours, as an
#      EXTERNAL SUPERVISOR of the scraper process. Per OD-55 as corrected by
#      PR #644: a spawn timeout inside the extractor bounds only the CHILD
#      process - a hung parent wedges the extractor with nothing watching it.
#      The supervisor here is the parent's parent, so it bounds the thing the
#      spawn timeout cannot.
#
# WHY THE CEILING HAD TO ARRIVE IN THE SAME CHANGE AS --cron-restart GOING:
# until this script exists, pm2's --cron-restart="*/30 * * * *" is the ONLY
# thing bounding a hung scraper - it restarts the process every 30 minutes
# regardless of what it is doing. That flag is what made OD-55's "let the
# scraper take whatever time it needs" impossible, and it is removed in
# scripts/deploy-linux.sh in this same commit. Removing it without this
# wrapper would leave a runaway job with nothing stopping it at all.
#
# PORTABILITY: POSIX sh (dash), not bash - the deploy host runs this
# non-interactively and /bin/sh is dash on Debian/Ubuntu. No arrays, no
# [[ ]], no `local`, no bashisms.
# CWD-INDEPENDENT: every path is derived from this script's own location, so
# pm2 or cron may invoke it from anywhere.
#
# EXIT CODES - a clean finish, a ceiling trip and a crash are three distinct
# readings, never collapsed into one:
#   0   the job ran and finished cleanly, OR the wake skipped on a held lock
#       (a skip is a correct, expected outcome, not a failure - but it is
#       never silent: it always prints its reason line)
#   124 the 2-hour ceiling fired and the job was terminated (GNU coreutils
#       `timeout`'s own convention, preserved deliberately so an operator
#       reading a pm2 exit code sees the standard "timed out" value)
#   *   anything else is the job's own exit status - a crash, propagated
#
# Usage: scripts/scraper-wake.sh [data|live|closed|opening|price|listing] [<extra scraper args>]
#   The job name picks BOTH the lock this wake reads and the --job= flag the
#   scraper is started with (item 7 S1, spec section 2.1, OD-27) - together,
#   never apart. See the job section below.

set -u

log() {
  printf '%s scraper-wake: %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$1"
}


SCRIPT_PATH="$0"
# Resolve one level of symlink without readlink -f (not portable to every sh).
if [ -L "$SCRIPT_PATH" ]; then
  SCRIPT_PATH="$(readlink "$SCRIPT_PATH")"
fi
SCRIPT_DIR="$(cd "$(dirname "$SCRIPT_PATH")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
SCRAPER_DIR="${SCRAPER_DIR:-$REPO_ROOT/scraper}"
# #151: Redis slot prefix (twin of packages/shared/src/cache/redis-slot.ts).
# Guarded: a missing helper makes the lock read below "unknowable" (fail-open,
# logged), never a read of the unprefixed key.
if [ -f "$SCRIPT_DIR/lib/redis-slot-prefix.sh" ]; then
  . "$SCRIPT_DIR/lib/redis-slot-prefix.sh"
fi
# #719: redis-cli invocation without an empty AUTH username. Guarded the same
# way — a missing helper falls through to the "helper not loaded" branch
# below (fail-open, logged), never a `-u URL` call.
if [ -f "$SCRIPT_DIR/lib/redis-cli-auth.sh" ]; then
  . "$SCRIPT_DIR/lib/redis-cli-auth.sh"
fi
# Planted job faults, test site only. Guarded: a missing helper means no fault is ever read.
if [ -f "$SCRIPT_DIR/lib/test-fault.sh" ]; then
  . "$SCRIPT_DIR/lib/test-fault.sh"
fi
# Review round 5, item D: pm2 passes DEPLOY_SLOT; cron does not (#660 --
# cron-launched staging wakes had NO DEPLOY_SLOT at all, which
# feature-flags.ts's slotAwareFlagDefault() reads to pick a flag's per-slot
# default -- with it unset, every slotAwareFlagDefault flag
# (ENABLE_CHILD_TABLE_CONSOLIDATION among them) silently defaulted OFF on
# staging, which is why ipo_details writes came back
# CHILD_TABLE_CONSOLIDATION_DISABLED that night). Deriving it from
# REPO_ROOT's own basename -- `current-staging` -> staging, `current` -> prod
# -- means a cron-launched wake resolves the SAME slot a pm2-launched one
# would have been told, without cron ever needing to know about the env var.
# A path matching NEITHER shape is refused rather than guessed: this used to
# be "only used to guess a venv path" (line ~236 below), a low-stakes default
# any wrong value was survivable for; it is now ALSO the source of truth for
# every slot-aware feature flag, where a wrong guess is silent data loss.
case "$REPO_ROOT" in
  */current-staging) DEPLOY_SLOT_RESOLVED=staging ;;
  */current) DEPLOY_SLOT_RESOLVED=prod ;;
  *) DEPLOY_SLOT_RESOLVED='' ;;
esac
if [ -n "${DEPLOY_SLOT:-}" ]; then
  DEPLOY_SLOT_NAME="$DEPLOY_SLOT"
  log "DEPLOY_SLOT resolved: $DEPLOY_SLOT_NAME (from the DEPLOY_SLOT env var, e.g. pm2)"
elif [ -n "$DEPLOY_SLOT_RESOLVED" ]; then
  DEPLOY_SLOT_NAME="$DEPLOY_SLOT_RESOLVED"
  export DEPLOY_SLOT="$DEPLOY_SLOT_NAME"
  log "DEPLOY_SLOT resolved: $DEPLOY_SLOT_NAME (derived from REPO_ROOT path $REPO_ROOT -- likely a cron-launched wake with no DEPLOY_SLOT env var)"
else
  log "REFUSING: DEPLOY_SLOT is unset and REPO_ROOT ($REPO_ROOT) matches neither */current nor */current-staging -- cannot safely default a slot-aware flag set. Set DEPLOY_SLOT explicitly."
  exit 1
fi

# #698: what launched this wake. Cron lines installed by deploy-linux.sh pass
# `schedule`; the deploy's own `pm2 start` passes `deploy`. The scraper writes
# it onto every scraper_steps row, and scripts/assert-repair-held.mjs counts
# only `schedule` cycles, because a deploy restart is not the scheduled cycle a
# repair has to survive. Anything else (unset, or a typo) becomes `unknown`
# rather than refusing the wake: a wrong label must never stop the scraper, and
# `unknown` is never counted, so the error shows up as an uncounted cycle.
case "${SCRAPER_WAKE_TRIGGER:-}" in
  schedule|deploy|unknown) : ;;
  "") SCRAPER_WAKE_TRIGGER=unknown ;;
  *)
    log "WARN unknown-trigger: SCRAPER_WAKE_TRIGGER='$SCRAPER_WAKE_TRIGGER' is not one of schedule|deploy|unknown - recording it as unknown"
    SCRAPER_WAKE_TRIGGER=unknown
    ;;
esac
export SCRAPER_WAKE_TRIGGER
log "SCRAPER_WAKE_TRIGGER resolved: $SCRAPER_WAKE_TRIGGER"

# --- The 2-hour hung-process ceiling (OD-55) -------------------------------
# 7200 seconds. Overridable ONLY for the test harness; production never sets
# it. This is a crash guard, not a budget: nothing about a slow-but-
# progressing OCR pass should ever reach it.
# Per job (item 7 S1 round 1, Tier A finding): this is the data/closed default;
# a live wake is lowered to 300 s AFTER the job is parsed below, unless the
# suite set SCRAPER_CEILING_SECONDS explicitly (that still wins for every job).
SCRAPER_CEILING_OVERRIDE="${SCRAPER_CEILING_SECONDS:-}"
SCRAPER_CEILING_SECONDS="${SCRAPER_CEILING_SECONDS:-7200}"

# --- Which lock this wake must read -----------------------------------------
# CRITICAL correction (Tier A review): this script must read the lock the job
# it is ABOUT TO START will actually take, not the lock of the phase we happen
# to care about. Getting that wrong is worse than having no check at all.
#
# What the wrapper starts is `src/index.ts --source=all`, and that acquires
# CYCLE_LOCK_RESOURCE = 'scraper:cycle' (scraper/src/index.ts:177, taken at
# :719) for the WHOLE cycle. The document/extraction lock
# 'filing-auto-persist:cycle' is an INNER lock held only during the extraction
# phase. Reading the inner lock to decide whether to start an outer cycle is a
# false-negative machine: during a running cycle's non-document phase the inner
# lock reads free, the wrapper starts a SECOND cycle, that cycle immediately
# exits 0 on the scraper:cycle lock it cannot get - and the wrapper then logs
# `wake-complete`, reporting SUCCESS for a wake that did nothing at all.
#
# So: one lock, the outer one, matching the one command this script runs.
#
# BUT THE DEPENDENCY IS FLAG-CONDITIONAL, and this comment previously stated it
# as an unconditional fact - which is how the next reader comes to trust a guard
# that is not there. `--source=all` acquires scraper:cycle ONLY when
# FEATURE_FLAGS.ENABLE_DUE_STEP_SCHEDULER is true (scraper/src/index.ts:751,
# and the flag is `process.env.ENABLE_DUE_STEP_SCHEDULER === 'true'`, so it is
# OFF unless explicitly set). With the flag OFF the cycle takes NO lock at all,
# this check reads free every time, and every wake starts a cycle.
#
# That is deliberately NOT treated as a failure here. It is the flag's own
# legacy behaviour, and it is a different thing from the bug this check exists
# to prevent: with the flag off there is no lock to contend for, so nothing is
# being misreported - unlike the old inner-lock read, which saw a FREE lock
# while a cycle WAS running and then logged success for a wake that did nothing.
# The honest summary: this skip is a real guard when the scheduler flag is on,
# and a no-op when it is off. The ceiling above is unconditional either way.
# `lock:resource:` is the prefix the distributed lock applies - the same
# fully-qualified spelling scripts/deploy-linux.sh's
# release_scraper_cycle_locks() uses, so the two cannot drift apart. Read
# only; never taken or released here - the cycle owns its own lock's lifetime.
#
# THE JOB PICKS THE LOCK (item 7 S1/S3, spec section 2.1 "The two locks", OD-27).
# Each job names the command it runs and the lock that command takes, in ONE
# place (the case below), so the two cannot drift apart:
#   data   -> --job=data, reads lock:resource:scraper:cycle (the heavy lock)
#   live   -> --job=live, reads lock:resource:scraper:live  (its own lock; the
#             live-figures job never reads or takes scraper:cycle, so a data job
#             holding the heavy lock for hours never skips a live wake)
#   closed -> --job=closed (item 7 S3: its own process, no longer a data-cycle
#             post-step), reads lock:resource:scraper:cycle -- the SAME heavy
#             lock the data job takes, because spec section 2.1's rule is that
#             the two never run concurrently, not that closed gets its own
#             lock the way live does.
#   opening -> --job=opening (item 7 S4, OD-31: the discovery-only opening-day
#             check), reads lock:resource:scraper:cycle -- same heavy lock as
#             data/closed, per spec section 2.1's lock table ("heavy: the data
#             job, the opening-day check, the closed-IPO job").
#   price   -> --job=price (item 7 S5, OD-29: the post-listing price job),
#             reads lock:resource:scraper:live -- spec section 2.1's lock table
#             puts "the post-listing price fetch" in the live class with the
#             live-figures job (TTL 4 min), never the heavy scraper:cycle.
#   listing -> --job=listing (requirement 1.11: the listing-day price reads),
#             its own lock lock:resource:scraper:listing-day.
# An explicit SCRAPER_LOCK_KEY in the environment still wins, for the suite.
# --check: run ONLY the resolution checks below and exit - never start a cycle.
# This is what the deploy calls, so the deploy's verdict and the wrapper's
# runtime refusal come from the SAME code and cannot drift apart.
SCRAPER_WAKE_CHECK_ONLY=0
if [ "${1:-}" = "--check" ]; then
  SCRAPER_WAKE_CHECK_ONLY=1
  shift
fi

SCRAPER_JOB="data"
case "${1:-}" in
  data|live|closed|opening|price|listing) SCRAPER_JOB="$1"; shift ;;
  "") : ;;
  --*) : ;;
  *) UNKNOWN_JOB="$1"; shift ;;
esac
if [ -n "${UNKNOWN_JOB:-}" ]; then
  log "WARN unknown-job: '$UNKNOWN_JOB' is not one of data|live|closed|opening|price|listing - proceeding with the default cycle"
fi

case "$SCRAPER_JOB" in
  live)
    SCRAPER_JOB_ARG="--job=live"
    SCRAPER_JOB_LOCK_KEY="lock:resource:scraper:live"
    ;;
  closed)
    SCRAPER_JOB_ARG="--job=closed"
    SCRAPER_JOB_LOCK_KEY="lock:resource:scraper:cycle"
    ;;
  opening)
    SCRAPER_JOB_ARG="--job=opening"
    SCRAPER_JOB_LOCK_KEY="lock:resource:scraper:cycle"
    ;;
  price)
    SCRAPER_JOB_ARG="--job=price"
    SCRAPER_JOB_LOCK_KEY="lock:resource:scraper:live"
    ;;
  listing)
    SCRAPER_JOB_ARG="--job=listing"
    SCRAPER_JOB_LOCK_KEY="lock:resource:scraper:listing-day"
    ;;
  *)
    SCRAPER_JOB_ARG="--job=data"
    SCRAPER_JOB_LOCK_KEY="lock:resource:scraper:cycle"
    ;;
esac
# #151: prod and staging share ONE Redis, and every scraper Redis client
# prefixes its keys with the slot derived from the database it connects to
# (`staging:lock:resource:scraper:cycle`). Read the SAME key: derive the
# prefix from the same DATABASE_* values the scraper sees (process env first,
# then scraper/.env - dotenv never overrides a set variable). No derivable
# prefix -> the lock state is unknowable (fail-open below), never a read of
# the unprefixed key, which is the other slot's lock or nobody's.
SCRAPER_LOCK_PREFIX_ERR=""
if [ -n "${SCRAPER_LOCK_KEY:-}" ]; then
  :
elif command -v redis_slot_prefix >/dev/null 2>&1; then
  _slot_var() {
    eval "_slot_val=\${$1:-}"
    if [ -z "$_slot_val" ] && [ -f "$SCRAPER_DIR/.env" ]; then
      _slot_val="$(redis_slot_env_value "$SCRAPER_DIR/.env" "$1")"
    fi
    printf '%s' "$_slot_val"
  }
  _slot_url="$(_slot_var DATABASE_URL)"
  _slot_host="$(_slot_var DATABASE_HOST)"
  _slot_pw="$(_slot_var DATABASE_PASSWORD)"
  _slot_db="$(_slot_var DATABASE_NAME)"
  if _slot_prefix="$(redis_slot_prefix "$_slot_url" "$_slot_host" "$_slot_pw" "$_slot_db" "${DEPLOY_SLOT_NAME:-}" 2>&1)"; then
    SCRAPER_LOCK_KEY="$_slot_prefix$SCRAPER_JOB_LOCK_KEY"
  else
    SCRAPER_LOCK_PREFIX_ERR="$_slot_prefix"
  fi
else
  SCRAPER_LOCK_PREFIX_ERR="scripts/lib/redis-slot-prefix.sh not loaded"
fi
SCRAPER_LOCK_KEY="${SCRAPER_LOCK_KEY:-$SCRAPER_JOB_LOCK_KEY}"

# THE LIVE JOB'S OWN CEILING (round 1, Tier A finding). The live-figures job is a
# few HTTP reads under a 4-minute lock (spec section 2.1 "The two locks") and
# carries its own in-process deadline at 3.5 minutes. The 2-hour data ceiling
# would let a live process that ignores that deadline live for 2 hours, so a
# live wake is bounded at 300 s: 60 s past the lock's TTL, and still far inside
# the 30-minute live cadence. The post-listing price job (item 7 S5) shares the
# live lock class, carries a 3-minute in-process deadline, and gets the same
# 300 s ceiling, inside its 15-minute cadence.
if [ -z "$SCRAPER_CEILING_OVERRIDE" ] && { [ "$SCRAPER_JOB" = "live" ] || [ "$SCRAPER_JOB" = "price" ] || [ "$SCRAPER_JOB" = "listing" ]; }; then
  SCRAPER_CEILING_SECONDS=300
fi

SCRAPER_SOURCE="${SCRAPER_SOURCE:-all}"

# --- The cron environment is NOT the pm2 environment ------------------------
# CRITICAL (Tier A review): cron runs this with PATH=/usr/bin:/bin, no login
# shell, no nvm rc, no cwd, and none of the variables every `pm2 start` in
# deploy-linux.sh injects deliberately. A bare `npx tsx` under cron therefore
# most likely resolves to NOTHING - the line fires, npx is not found, the log
# grows, nobody notices, and we have shipped a scheduler that never runs. That
# failure is silent in exactly the way this whole slice exists to prevent, so
# every input the scraper needs is resolved explicitly here and its absence is
# LOUD.
#
# TZ=UTC (T-327 P2-7) and PYTHON_BIN (W-111/W-112) are not optional niceties:
# an unset TZ is what made NSE dates land a day early for months, and an unset
# PYTHON_BIN silently falls back to whatever `python` resolves to instead of
# the deploy-managed venv. pm2 passes both at every start; cron passes neither.
export TZ="${TZ:-UTC}"

# PATH: keep anything the caller set (pm2 passes a full PATH), then append the
# standard locations plus the node that is actually running this deploy, so a
# cron invocation with the minimal PATH can still find its tools.
PATH="${PATH:-/usr/bin:/bin}:/usr/local/bin:/usr/local/sbin:/snap/bin"
export PATH

# node: prefer an explicit override, then whatever is on PATH. Resolved to an
# ABSOLUTE path so the value we log is the value that runs.
# The node/tsx resolution below guards a REAL launch. When SCRAPER_WAKE_CMD is
# set the wrapper runs that command instead and never invokes node or tsx at
# all, so demanding them is checking a dependency this run does not have - and
# it made every behavioural case die at exit 78 on a CI runner that installs no
# npm dependencies, before reaching the behaviour under test.
#
# This is correctness, not a test accommodation: a guard should refuse what it
# is about to do, never what some other invocation would do. Note it is the SAME
# environment class the wrapper already handles for cron, one layer out - the
# bare CI environment rather than the bare cron one.
#
# The alternative considered and REJECTED: make CI provide a resolvable tsx.
# pr-gate's deploy-script-tests job is deliberately dependency-free (checkout
# only - no setup-node, no npm ci), because it exists to run bash suites on a
# real Linux host. Adding an npm install to it would make a shell-suite job
# depend on a build it does not need, and would hide this ordering bug rather
# than fix it - the wrapper would still be demanding interpreters it is not
# about to use.
#
# The CEILING check further down stays UNCONDITIONAL, because the ceiling
# supervises whatever command runs, substituted or not (case 16 pins that).
#
# COVERAGE, because skipping a guard is only safe if something still proves it:
# case 13 exercises this resolution with NO seam set - it asserts a REFUSAL, so
# it never needs a working tsx and can run the real path anywhere. Verified by
# deleting both guards outright: case 13 goes red. If you ever make case 13 use
# SCRAPER_WAKE_CMD, this resolution becomes untested - which is worse than the
# red CI this ordering fixed.
if [ -n "${SCRAPER_WAKE_CMD:-}" ]; then
  NODE_BIN="skipped-not-launching-node"
  TSX_BIN="skipped-not-launching-tsx"
else
NODE_BIN="${SCRAPER_NODE_BIN:-}"
if [ -z "$NODE_BIN" ]; then
  NODE_BIN="$(command -v node 2>/dev/null || true)"
fi

# tsx: the workspace copy, wherever npm's hoisting actually put it (the same
# three candidate roots deploy-linux.sh's resolve_bin() searches). Never `npx`,
# which under cron would try to fetch from the network on a miss.
TSX_BIN="${SCRAPER_TSX_BIN:-}"
if [ -z "$TSX_BIN" ]; then
  for _cand in \
    "$SCRAPER_DIR/node_modules/tsx/dist/cli.mjs" \
    "$REPO_ROOT/node_modules/tsx/dist/cli.mjs" \
    "$REPO_ROOT/web/node_modules/tsx/dist/cli.mjs"; do
    if [ -f "$_cand" ]; then TSX_BIN="$_cand"; break; fi
  done
fi
fi

# PYTHON_BIN is resolved for EVERY run, substituted job or not: the extractor
# it pins is spawned by the job itself, so a substituted command still wants it
# and the suite's env-readback cases depend on it.
# PYTHON_BIN: pins the PDF/OCR extractor to the deploy-managed venv. If the
# caller did not set it (cron does not), try the venv layout deploy-linux.sh
# creates, and say so plainly when it cannot be found - an ENOENT spawn is the
# visible signal, never a silent fallback to system python (W-111 round 2).
if [ -z "${PYTHON_BIN:-}" ]; then
  # SCRAPER_PYTHON_BIN_CANDIDATE is a TEST SEAM: it prepends one candidate so
  # the suite can exercise the resolve-THEN-EXPORT path without a real deploy
  # venv on disk. Production never sets it; the two real candidates are the
  # layout setup_python_venv() creates.
  for _cand in \
    "${SCRAPER_PYTHON_BIN_CANDIDATE:-/nonexistent/python}" \
    "$REPO_ROOT/../shared/venv/$DEPLOY_SLOT_NAME/bin/python" \
    "$REPO_ROOT/../../shared/venv/$DEPLOY_SLOT_NAME/bin/python"; do
    # No export here: the single `export PYTHON_BIN` below covers both this
    # resolved value and a caller-supplied one. Two exports meant a mutation
    # could delete one and survive, which reads as an untested guard when in
    # fact it was a redundant line.
    if [ -x "$_cand" ]; then
      # Hand Python the PHYSICAL directory, never a path that climbs out of a symlink.
      # REPO_ROOT is the `current` symlink under cron, and Python finds its venv by
      # collapsing `current/../..` as TEXT (to /var/www, not /var/www/ipodhan), so it
      # missed pyvenv.cfg and ran as system python with no rapidocr - while this -x
      # test, which the kernel resolves physically, passed (proven on the VPS
      # 2026-12-13, both slots). Only the directory is resolved: bin/python is itself
      # a symlink to the system interpreter and must stay unresolved. `cd -P` matters:
      # a plain `cd` collapses the same `..` as text and fails the same way.
      _cand_dir="$(cd -P "$(dirname "$_cand")" 2>/dev/null && pwd -P)" || _cand_dir=""
      if [ -n "$_cand_dir" ]; then PYTHON_BIN="$_cand_dir/$(basename "$_cand")"; else PYTHON_BIN="$_cand"; fi
      break
    fi
  done
fi
if [ -z "${PYTHON_BIN:-}" ]; then
  log "WARN no-python-bin: PYTHON_BIN is unset and no deploy venv was found - the PDF/OCR extractor will fall back to whatever 'python' resolves to, or fail to spawn. Set PYTHON_BIN in the cron line."
else
  export PYTHON_BIN
fi

# Both interpreters are hard requirements. Missing either means the cycle
# cannot run at all, and under cron that would otherwise be a silent no-op
# repeated every 30 minutes - so refuse LOUDLY and with a non-zero exit that
# is distinguishable from both a clean finish and the ceiling.
if [ -z "${SCRAPER_WAKE_CMD:-}" ] && { [ -z "$NODE_BIN" ] || [ ! -x "$NODE_BIN" ]; }; then
  log "FATAL no-node: cannot find an executable node (PATH=$PATH). Under cron, PATH is minimal and nvm is not sourced - set SCRAPER_NODE_BIN to an absolute path in the cron line. Nothing was run."
  exit 78
fi
if [ -z "${SCRAPER_WAKE_CMD:-}" ] && { [ -z "$TSX_BIN" ] || [ ! -f "$TSX_BIN" ]; }; then
  log "FATAL no-tsx: cannot find tsx/dist/cli.mjs under $SCRAPER_DIR or $REPO_ROOT - set SCRAPER_TSX_BIN in the cron line. Nothing was run."
  exit 78
fi

# The ceiling's own dependency, checked HERE (not only at launch) so --check
# covers every condition that can make a real wake refuse.
if ! command -v timeout >/dev/null 2>&1; then
  log "FATAL no-ceiling: GNU coreutils 'timeout' is not on PATH, so the 2-hour hung-process ceiling cannot be enforced. REFUSING - pm2 no longer restarts the scraper, so nothing else would stop a hung cycle. Install coreutils. Nothing was run."
  exit 78
fi

if [ "$SCRAPER_WAKE_CHECK_ONLY" -eq 1 ]; then
  # Every refusal condition above has passed. Report WHAT was resolved, not a
  # bare OK: the deploy log is where an operator later reconstructs which node
  # and which tsx this box actually resolved.
  log "check-ok: node=$NODE_BIN tsx=$TSX_BIN timeout=$(command -v timeout) TZ=$TZ PYTHON_BIN=${PYTHON_BIN:-<unset>}"
  exit 0
fi


# --- Read the lock ---------------------------------------------------------
# Returns 0 (held) or 1 (free / unknowable). An UNKNOWABLE lock state is
# deliberately treated as FREE, not as held: redis-cli missing or Redis
# unreachable must not silently stop every wake forever (a fail-closed read
# here would be a self-inflicted outage whose only symptom is the scraper
# quietly never running - precisely the silent-skip class this wrapper exists
# to eliminate). It is logged loudly either way.
LOCK_TTL=""
# Set to 1 by lock_is_held() when the held lock has NO expiry (TTL -1): a
# leaked lock, manually or foreignly written, that will never self-clear -
# every wake from here on skips silently unless a human deletes it. See the
# WARN + Notifier alert right after the wake-skipped log line below.
LOCK_NO_EXPIRY=""
# The value stored under a no-expiry lock (the holder's token: a scraper run
# id, a deploy token, or whatever a manual/foreign write put there), read
# with GET only on the TTL -1 branch so the WARN and the alert name WHO is
# holding it. Sanitised to [A-Za-z0-9:._-] and capped at 80 chars before it
# reaches a log line (it is an opaque token, never a secret, but it is data
# from Redis and never goes into a log unfiltered).
LOCK_HOLDER=""
sanitize_lock_holder() {
  printf '%s' "$1" | tr -c 'A-Za-z0-9:._-' '_' | cut -c1-80
}
lock_is_held() {
  if [ -n "${SCRAPER_WAKE_FAKE_LOCK_TTL:-}" ]; then
    # Test seam ONLY. Production never sets this; it lets the shell suite
    # drive both branches without a Redis.
    if [ "$SCRAPER_WAKE_FAKE_LOCK_TTL" = "free" ]; then
      return 1
    fi
    if [ "$SCRAPER_WAKE_FAKE_LOCK_TTL" = "-1" ]; then
      LOCK_TTL="-1 (no expiry set - leaked lock, will not self-clear)"
      LOCK_NO_EXPIRY=1
      LOCK_HOLDER="$(sanitize_lock_holder "${SCRAPER_WAKE_FAKE_LOCK_HOLDER:-}")"
      LOCK_HOLDER="${LOCK_HOLDER:-unknown}"
      return 0
    fi
    LOCK_TTL="${SCRAPER_WAKE_FAKE_LOCK_TTL}s remaining"
    return 0
  fi

  if [ -n "$SCRAPER_LOCK_PREFIX_ERR" ]; then
    log "WARN lock-read-unavailable: cannot derive the Redis slot prefix for $SCRAPER_JOB_LOCK_KEY ($SCRAPER_LOCK_PREFIX_ERR) - proceeding (fail-open, see header)"
    return 1
  fi

  if ! command -v redis-cli >/dev/null 2>&1; then
    log "WARN lock-read-unavailable: redis-cli not on PATH; cannot read $SCRAPER_LOCK_KEY - proceeding (fail-open, see header)"
    return 1
  fi

  redis_url="${REDIS_URL:-}"
  if [ -z "$redis_url" ] && [ -f "$SCRAPER_DIR/.env" ]; then
    redis_url="$(grep -E '^REDIS_URL=' "$SCRAPER_DIR/.env" 2>/dev/null | tail -n1 | cut -d= -f2- || true)"
    redis_url="${redis_url%\"}"
    redis_url="${redis_url#\"}"
    redis_url="${redis_url%\'}"
    redis_url="${redis_url#\'}"
  fi
  if [ -z "$redis_url" ]; then
    log "WARN lock-read-unavailable: no REDIS_URL in env or $SCRAPER_DIR/.env - proceeding (fail-open, see header)"
    return 1
  fi

  # #1137: REDIS_DB comes from the same places as REDIS_URL, per key the way
  # dotenv fills the scraper's own env (a set variable wins, else the .env
  # line), and redis_cli_run_env applies it the way the scraper's ioredis
  # client does (the URL's /N wins; REDIS_DB only when the URL has none).
  redis_db="${REDIS_DB:-}"
  if [ -z "$redis_db" ] && [ -f "$SCRAPER_DIR/.env" ]; then
    redis_db="$(redis_slot_env_value "$SCRAPER_DIR/.env" REDIS_DB)"
  fi

  if ! command -v redis_cli_run_env >/dev/null 2>&1; then
    log "WARN lock-read-unavailable: scripts/lib/redis-cli-auth.sh not loaded; cannot read $SCRAPER_LOCK_KEY - proceeding (fail-open, see header)"
    return 1
  fi

  # #719 (round 1): `redis-cli -t 3` (the flag this line used to pass) is not
  # a real redis-cli option in ANY version - there is no client-side
  # connection timeout flag by that name. On the staging box's actual
  # redis-cli (7.0.15) it is refused outright ("Unrecognized option ... '-t'")
  # before a connection is even attempted, so the command's stdout is always
  # empty and every wake hit the catch-all "unreadable TTL" branch below,
  # unconditionally, on a Redis that was reachable the whole time. `timeout`
  # (already a hard dependency of this script - see the no-ceiling check
  # above) bounds the same 3s window from the OUTSIDE instead.
  # #719 (round 2): `-u "$redis_url"` handed redis-cli a URL whose userinfo
  # is `:<pw>` (every IPODhan REDIS_URL — password only, no username), which
  # redis-cli parses as an EMPTY username, not "no username" — so it
  # authenticated as ACL user "" and got WRONGPASS/NOAUTH on every call, on a
  # Redis that was reachable and correctly configured the whole time.
  # redis_cli_run (scripts/lib/redis-cli-auth.sh) parses the URL itself and
  # never passes -u, so this case can no longer recur here.
  ttl_err_file="/tmp/scraper-wake-ttl-err.$$"
  ttl="$(redis_cli_run_env 3 "$redis_url" "$redis_db" TTL "$SCRAPER_LOCK_KEY" 2>"$ttl_err_file")"
  ttl_rc=$?
  ttl_err="$(cat "$ttl_err_file" 2>/dev/null)"
  rm -f "$ttl_err_file"
  # TTL semantics: -2 = key does not exist, -1 = exists with no expiry,
  # >0 = seconds remaining. Only -2 (and 0) mean free. A -1 (a lock with no
  # TTL, i.e. a leaked lock that will never expire on its own) counts as HELD
  # and says so - treating it as free is how two cycles end up overlapping.
  case "$ttl" in
    -2) return 1 ;;
    -1)
      LOCK_TTL="-1 (no expiry set - leaked lock, will not self-clear)"
      LOCK_NO_EXPIRY=1
      # Name the holder. A failed GET never changes the held verdict; it only
      # makes the holder read "unknown (GET failed)".
      holder_raw="$(redis_cli_run_env 3 "$redis_url" "$redis_db" GET "$SCRAPER_LOCK_KEY" 2>/dev/null)" || holder_raw=""
      LOCK_HOLDER="$(sanitize_lock_holder "$holder_raw")"
      LOCK_HOLDER="${LOCK_HOLDER:-unknown (GET failed or empty)}"
      return 0
      ;;
    0) return 1 ;;
    ''|*[!0-9-]*)
      if [ "$ttl_rc" -ne 0 ] && [ -n "$ttl_err" ]; then
        # signal-ownership.md R6: a failure carries its cause. redis-cli ran
        # and returned an ERROR (a bad invocation, an ACL/auth denial, a
        # protocol mismatch) rather than a bare connection timeout - that is
        # a real defect in THIS wrapper, not evidence that Redis is down,
        # and reads differently from the "redis-cli missing"/"no REDIS_URL"
        # cases above.
        log "WARN lock-read-unavailable: TTL for $SCRAPER_LOCK_KEY returned no usable value (redis-cli exit $ttl_rc: $ttl_err) - proceeding (fail-open, see header)"
      else
        log "WARN lock-read-unavailable: unreadable TTL for $SCRAPER_LOCK_KEY (got '$ttl') - proceeding (fail-open, see header)"
      fi
      return 1
      ;;
    *) LOCK_TTL="${ttl}s remaining"; return 0 ;;
  esac
}

# Alerts once per IST calendar day that a lock has no expiry (TTL -1) and is
# therefore silently stopping EVERY wake for this job until a human deletes
# it (scraper cycles themselves always set an expiry - distributed-lock PX,
# job-lock EX - so -1 means a manual or foreign write). Reuses the exact
# mechanism deploy-linux.sh's notify_unmerged_deploy() already uses to page
# the owner from this repo's shell scripts: NOTIFIER_ENV (falling back to
# GLOBAL.env) sourced in a subshell so the key never leaks into this
# process's own env, NOTIFIER_KEY_IPODHAN, a python3-built JSON payload, and
# a curl -K config file so the API key never appears in argv/`ps`. Fail-open
# throughout (signal-ownership.md, decision-authority.md): a missing env, a
# missing python3 or a failed POST only logs and never blocks or fails the
# wake.
# resolve_shared_state_dir: prints the first EXISTING shared/ dir of the two
# candidates deploy-linux.sh's layout can put REPO_ROOT under - same two
# candidates, same order, as the PYTHON_BIN venv lookup above
# ($REPO_ROOT/../shared for a `current`/`current-staging` symlink target,
# $REPO_ROOT/../../shared for a bare releases/<release> checkout). Neither
# candidate is ever CREATED here - only used if it already exists - so this
# function can never itself invent a new `shared` directory (#1255 review:
# the prior version always built its path from $REPO_ROOT/../shared and, on
# the real prod/staging layout where REPO_ROOT is .../current-staging (a
# symlink into releases-staging/<release>), that physically resolved to
# releases-staging/shared, which does not exist and was never meant to).
# Returns 1 and prints nothing when neither candidate exists.
resolve_shared_state_dir() {
  for _cand in "$REPO_ROOT/../shared" "$REPO_ROOT/../../shared"; do
    if [ -d "$_cand" ]; then
      printf '%s\n' "$_cand"
      return 0
    fi
  done
  return 1
}

notify_no_expiry_lock() {
  # ONE alert per IST day per lock key: a local marker file, checked BEFORE
  # touching the Notifier env at all, so a lock that stays leaked for days
  # (the whole point of the class - nothing self-clears it) does not page
  # every 30 minutes. Notifier's own dedupeKey (same value below) is a
  # second, independent backstop, not a substitute for this - the marker is
  # what makes "no second POST today" true from THIS script's side.
  alert_ist_day="$(date -u -d '+330 minutes' '+%Y-%m-%d' 2>/dev/null)"
  if [ -z "$alert_ist_day" ]; then
    log "WARN lock-leaked-no-expiry-alert-skipped: could not compute the IST calendar day for the dedupe marker"
    return 0
  fi
  # Not /tmp: world-writable, shared by every user on the box, and a local
  # user could pre-plant a symlink at the marker's predictable path (marker
  # name is derived from public values - slot, lock key, calendar day - so it
  # is guessable). $REPO_ROOT/../shared is the SAME release-independent state
  # dir deploy-linux.sh already owns (shared/env, shared/venv, shared/certs,
  # shared/next-cache - see that script's header); scraper-wake-state/<slot>
  # is created here, mode 700, owned by whichever user runs the wake (root's
  # cron per the deploy runbook).
  if [ -n "${SCRAPER_WAKE_ALERT_STATE_DIR:-}" ]; then
    alert_marker_dir="$SCRAPER_WAKE_ALERT_STATE_DIR"
  else
    _shared_dir="$(resolve_shared_state_dir)" || {
      log "WARN lock-leaked-no-expiry-alert-skipped: no shared/ dir exists under $REPO_ROOT/.. or $REPO_ROOT/../.. - refusing to invent a new one; the leaked lock itself is still logged above"
      return 0
    }
    alert_marker_dir="$_shared_dir/scraper-wake-state/${DEPLOY_SLOT_NAME:-unknown-slot}"
  fi
  if [ -L "$alert_marker_dir" ]; then
    log "WARN lock-leaked-no-expiry-alert-skipped: $alert_marker_dir is a symlink, refusing to follow it for the dedupe marker"
    return 0
  fi
  if ! mkdir -p "$alert_marker_dir" 2>/dev/null; then
    log "WARN lock-leaked-no-expiry-alert-skipped: could not create $alert_marker_dir for the dedupe marker"
    return 0
  fi
  chmod 700 "$alert_marker_dir" 2>/dev/null || true
  # Scoped per slot AND lock key, never per job: data, closed and opening all
  # read the same scraper:cycle lock, so a per-job marker would page three
  # times a day for one leaked lock; the marker dir is already slot-scoped
  # above, so prod and staging can never mute each other's alert.
  alert_slot="${DEPLOY_SLOT_NAME:-unknown-slot}"
  alert_lock_id="$(printf '%s' "$SCRAPER_LOCK_KEY" | tr -c 'A-Za-z0-9._-' '_')"
  alert_marker="$alert_marker_dir/.scraper-wake-no-expiry-alerted.$alert_slot.$alert_lock_id.$alert_ist_day"
  if [ -L "$alert_marker" ]; then
    log "WARN lock-leaked-no-expiry-alert-skipped: $alert_marker is a symlink, refusing to follow it for the dedupe marker"
    return 0
  fi
  if [ -f "$alert_marker" ]; then
    # INFO-prefixed (not "lock-leaked-...:") so it does NOT match wake-delta.mjs's
    # LINE_RE kind group ([a-z-]+:) the way every other WARN/FATAL line here
    # already avoids it. A leaked lock repeats this line every wake alongside
    # wake-skipped, and checkScraperWakeSkippedRun's tail-of-N check requires the
    # newest N lines to ALL parse as kind==="wake-skipped" - an unprefixed line
    # here would parse as its own kind, break the run, and make the check return
    # null (no detection) on exactly the day it exists to catch (#1255 review).
    log "INFO lock-leaked-no-expiry-alert-already-sent: slot=$alert_slot lock=$SCRAPER_LOCK_KEY already alerted today ($alert_ist_day, marker=$alert_marker) - not sending a second Notifier POST"
    return 0
  fi

  (
    notifier_env="${NOTIFIER_ENV:-/root/notifier/.env}"
    global_env="${DEPLOY_GLOBAL_ENV:-/root/Abhay/GLOBAL.env}"
    set -a
    if [ -f "$notifier_env" ]; then
      # shellcheck disable=SC1090
      . "$notifier_env"
    elif [ -f "$global_env" ]; then
      # shellcheck disable=SC1090
      . "$global_env"
    fi
    set +a

    if [ -z "${NOTIFIER_KEY_IPODHAN:-}" ]; then
      log "WARN lock-leaked-no-expiry-alert-skipped: NOTIFIER_KEY_IPODHAN not set - cannot page the owner about $SCRAPER_LOCK_KEY (see runner .env setup in GLOBAL.md section 2)"
      exit 0
    fi

    if ! command -v python3 >/dev/null 2>&1; then
      log "WARN lock-leaked-no-expiry-alert-skipped: python3 not on PATH - cannot build the Notifier payload for $SCRAPER_LOCK_KEY"
      exit 0
    fi

    body="[$alert_slot] $SCRAPER_LOCK_KEY has no TTL (leaked lock, holder=$LOCK_HOLDER) - every wake that reads this lock (job=$SCRAPER_JOB and any job sharing it) will skip until it is deleted (redis-cli via scripts/lib/redis-cli-auth.sh: DEL $SCRAPER_LOCK_KEY)."
    payload="$(python3 -c "
import json, sys
print(json.dumps({
  'project': 'ipodhan',
  'severity': 'warning',
  'title': 'Scraper lock leaked (no expiry)',
  'body': sys.argv[1],
  'type': 'scraper-lock',
  'dedupeKey': 'scraper-wake-no-expiry-lock-' + sys.argv[4] + '-' + sys.argv[2] + '-' + sys.argv[3],
}))
" "$body" "$SCRAPER_LOCK_KEY" "$alert_ist_day" "$alert_slot" 2>/dev/null || true)"
    if [ -z "$payload" ]; then
      log "WARN lock-leaked-no-expiry-alert-skipped: could not build the Notifier payload for $SCRAPER_LOCK_KEY (python3 failed)"
      exit 0
    fi

    # Marked as sent BEFORE the POST: the daily cap (rather than delivery
    # confirmation) is the contract here (spec: "ONE owner alert per IST
    # day"), and a marker written only on success would retry every 30 min
    # against a Notifier that is reachably down all day.
    : > "$alert_marker" 2>/dev/null || true

    curl_cfg="$(mktemp)"
    # This file holds the Notifier API key (chmod 600 below, root-only) for
    # the life of this subshell. It is removed when the subshell exits
    # normally (EXIT trap) AND when it is terminated by TERM, INT or HUP
    # (the wake-signalled handler above forwards TERM; an operator may send
    # any of the three) - each of those traps runs the same cleanup, then
    # exits with the signal's conventional code so the subshell's exit
    # status still reflects the kill. A `kill -9` (SIGKILL) CANNOT be
    # trapped by any shell - nothing here or anywhere else in POSIX sh can
    # remove the file in that case; the file is 0600 root-only for the
    # short window it can be left behind.
    trap 'rm -f "$curl_cfg"' EXIT
    trap 'rm -f "$curl_cfg"; exit 143' TERM
    trap 'rm -f "$curl_cfg"; exit 130' INT
    trap 'rm -f "$curl_cfg"; exit 129' HUP
    chmod 600 "$curl_cfg"
    # Escape backslash then double-quote (order matters) so a key containing
    # either cannot break out of the `-K` config file's quoted value.
    notifier_key_escaped="$(printf '%s' "$NOTIFIER_KEY_IPODHAN" | sed 's/\\/\\\\/g; s/"/\\"/g')"
    printf 'header = "X-Api-Key: %s"\n' "$notifier_key_escaped" > "$curl_cfg"
    curl -s -m 15 -X POST "${SCRAPER_WAKE_NOTIFIER_URL:-http://127.0.0.1:3300/notify}" \
      -K "$curl_cfg" -H "Content-Type: application/json" \
      -d "$payload" >/dev/null 2>&1 \
      || log "WARN lock-leaked-no-expiry-alert-failed: Notifier POST failed for $SCRAPER_LOCK_KEY (non-fatal)"
  )
}

# Replay of an exchange answer (row E-replay-exchange-answers), test site only: a row an earlier replay changed is put
# back when its time has come. Before the lock check, so a skipped wake still puts it back.
replay_row() {
  PG_FROM="$SCRAPER_DIR/package.json" ROOT_DIR="$REPO_ROOT" "${SCRAPER_NODE_BIN:-node}" "$SCRIPT_DIR/ops/replay-row.mjs" "$@" 2>&1
}
log_replay() {
  printf '%s\n' "$1" | while IFS= read -r _line; do [ -z "$_line" ] || log "wake-replay: $_line"; done
}
REPLAY_DIR=""
REPLAY_SAVED=""
if command -v test_replay_dir >/dev/null 2>&1; then
  REPLAY_DIR="$(test_replay_dir "$REPO_ROOT" "${DEPLOY_SLOT_NAME:-}" "$SCRAPER_LOCK_KEY")"
fi
if [ -n "$REPLAY_DIR" ] && [ -f "$REPLAY_DIR/replay-saved.json" ]; then
  _out="$(replay_row restore "$REPLAY_DIR/replay-saved.json" --due)"
  log_replay "$_out"
  [ -z "$_out" ] || printf '%s\n' "$_out" >> "$REPLAY_DIR/replay-result"
fi

if lock_is_held; then
  # THE SKIP LINE. Greppable on a stable token ("wake-skipped"), and carrying
  # the identity (the lock key) and the number (remaining TTL) rather than a
  # bare "skipped" - signal-ownership.md R1.
  log "wake-skipped: job=$SCRAPER_JOB - a cycle is already running and holds the lock; this occurrence is skipped, not queued and not killed. lock_key=$SCRAPER_LOCK_KEY lock_ttl=$LOCK_TTL"
  if [ "$LOCK_NO_EXPIRY" = "1" ]; then
    log "WARN lock-leaked-no-expiry: slot=${DEPLOY_SLOT_NAME:-unknown-slot} lock=$SCRAPER_LOCK_KEY holder=$LOCK_HOLDER has no TTL; every wake will skip until it is deleted (redis-cli via scripts/lib/redis-cli-auth.sh: DEL $SCRAPER_LOCK_KEY)"
    notify_no_expiry_lock
  fi
  exit 0
fi

# A planted one-shot fault (scripts/lib/test-fault.sh, which refuses everywhere but the test site). Taken only here,
# after the lock check, so a skipped-on-lock wake does not use it up.
if command -v test_fault_take >/dev/null 2>&1; then
  case "$(test_fault_take "$SCRAPER_JOB" "$REPO_ROOT" "${DEPLOY_SLOT_NAME:-}" "$SCRAPER_LOCK_KEY" "$SCRAPER_WAKE_TRIGGER")" in
    skip)
      log "wake-test-fault: job=$SCRAPER_JOB mode=skip - a planted request: the job is NOT started and writes no run record"
      exit 0
      ;;
    fail)
      log "wake-test-fault: job=$SCRAPER_JOB mode=fail - a planted request: this one run is refused every outside connection"
      export NODE_OPTIONS="${NODE_OPTIONS:-} --import=$SCRIPT_DIR/ops/job-fault-block-network.mjs"
      ;;
    replay)
      _plan="$REPLAY_DIR/replay-plan.json"
      if mv "$REPLAY_DIR/staging/$SCRAPER_JOB.replay.json" "$_plan" 2>/dev/null; then
        # No saved row, no replay: the run goes to the real site as usual.
        if _out="$(replay_row save "$_plan" "$REPLAY_DIR/replay-saved.json")"; then
          REPLAY_SAVED="$REPLAY_DIR/replay-saved.json"
          export REPLAY_PLAN="$_plan" REPLAY_RESULT="$REPLAY_DIR/replay-result"
          export NODE_OPTIONS="${NODE_OPTIONS:-} --import=$SCRIPT_DIR/ops/job-replay-exchange.mjs"
          log "wake-test-fault: job=$SCRAPER_JOB mode=replay - a planted request: this one run reads a saved exchange answer"
        else
          rm -f "$_plan"
        fi
        log_replay "$_out"
        printf '%s\n' "$_out" >> "$REPLAY_DIR/replay-result"
      fi
      ;;
  esac
fi

log "wake-starting: job=$SCRAPER_JOB, lock $SCRAPER_LOCK_KEY is free; starting a cycle under a ${SCRAPER_CEILING_SECONDS}s hung-process ceiling (OD-55)"

# --- Run the job under the external ceiling --------------------------------
# `timeout` is the external supervisor: it is the PARENT of the scraper, so it
# bounds the parent process that an in-extractor spawn timeout cannot see.
#   --signal=TERM gives the cycle its own shutdown path first (scraper/src/
#     index.ts's signal handler releases the held lock - W-140), so a ceiling
#     trip does not leak the lock and wedge every subsequent wake.
#   --kill-after=60 is the backstop for a process too wedged to honour TERM.
STARTED_AT="$(date -u '+%s')"

# The job flag goes FIRST in the job's own arguments, ahead of any extra
# operator args, so the substituted command in the suite sees exactly what the
# real scraper would.
if [ -n "$SCRAPER_JOB_ARG" ]; then
  set -- "$SCRAPER_JOB_ARG" "$@"
fi

if [ -z "${SCRAPER_WAKE_CMD:-}" ]; then
  # Production shape: the same tsx entrypoint pm2 used to start directly.
  set -- "$NODE_BIN" "$TSX_BIN" src/index.ts --source="$SCRAPER_SOURCE" "$@"
else
  # Test seam ONLY: a path to an executable the suite substitutes for the
  # scraper (a sleeper, a fast exiter, a crasher). Deliberately a single
  # PATH and not a command line: a word-split command line cannot carry a
  # quoted argument, and silently mangling the job command is precisely the
  # class of bug this seam exists to let the suite catch in the real script.
  set -- "$SCRAPER_WAKE_CMD" "$@"
fi

if command -v timeout >/dev/null 2>&1; then
  # GRANDCHILDREN (#624 round 2, Tier A finding). setsid gives the job its own
  # session and process group so a deploy/terminal signal to the wrapper's
  # group never lands on it directly. The consequence the first version of
  # this comment got wrong: setsid moves the job OUT of timeout's group, so
  # timeout's TERM and its --kill-after SIGKILL reach only its direct child
  # (tsx), never node or the python extractors node runs via spawnSync. What
  # actually guarantees that nothing outlives the wake is sweep_job_group:
  # after the job exits on ANY path (deploy stop, ceiling, own exit) it
  # SIGKILLs every pid still in the job's recorded group/session and logs a
  # wake-swept line naming them. scripts/tests/scraper-wake.test.sh case 22g
  # proves it with a TERM-deaf grandchild; the no-setsid fallback runs on the
  # Windows laptop, the setsid branch runs in CI on Ubuntu.
  #
  # A DEPLOY'S SIGNAL IS PASSED ON (#624). pm2 stops this wrapper with SIGINT
  # (pm2 5.x KILL_SIGNAL) and SIGKILL after its kill_timeout. The job used to
  # run as a FOREGROUND child here, and a shell defers a trapped-or-default
  # SIGINT until its foreground child exits and forwards nothing; `setsid` has
  # also moved the job out of this wrapper's process group, so no group signal
  # reaches it either. The job's lock-release handler (scraper/src/index.ts
  # onSignal) therefore never ran on a deploy, and its lock stayed held for
  # the full TTL, so the next wakes logged wake-skipped.
  #
  # So the job runs in the BACKGROUND and the wrapper waits on it with traps
  # set: on INT/TERM/HUP it sends ONE SIGTERM to `timeout` (the job's direct
  # parent), which forwards it to the job and arms its own --kill-after
  # backstop. Exactly one signal: a second copy would find the job's
  # process.once listener already spent, and tsx's preflight handler exits the
  # process when a signal arrives with no listener left - mid-release.
  # The deploy starts this wrapper with pm2 --no-treekill, so pm2 signals this
  # pid alone and this wrapper is the one place a stop is turned into a signal;
  # it is therefore also the one place that must clean up the job's session.
  SCRAPER_KILL_AFTER_SECONDS="${SCRAPER_KILL_AFTER_SECONDS:-60}"

  # --- The session sweep (#624 round 2) -------------------------------------
  # Once the job has exited - on a deploy stop, the ceiling, or on its own -
  # anything it started that is STILL running is killed. Why this is needed:
  # node runs the python extractors through spawnSync, which blocks node's
  # event loop, so a forwarded SIGTERM never reaches node's handler; tsx then
  # SIGKILLs node and python is orphaned. setsid also moves the whole job out
  # of timeout's process group, so timeout's --kill-after SIGKILL reaches only
  # its direct child. Nothing else would ever stop the orphan.
  # Targets are built from PIDS only - the job's recorded group/session id -
  # never from a command-line pattern (owner rule: a pattern can match this
  # wrapper's own argv). The wrapper's own pid is refused as a target.
  # list_group_members <id>: pids whose process group or session is <id>.
  list_group_members() {
    if ps -e -o pid=,pgid=,sid= >/dev/null 2>&1; then
      ps -e -o pid=,pgid=,sid= | awk -v g="$1" '$2 == g || $3 == g { print $1 }'
    else
      # Cygwin/MSYS ps (the laptop test bench): PID PPID PGID ..., with an
      # optional one-character status column in front.
      ps 2>/dev/null | awk -v g="$1" 'NR > 1 { i = 1; if ($1 !~ /^[0-9]+$/) i = 2; if ($(i + 2) == g) print $(i) }'
    fi
  }
  sweep_job_group() {
    _grp="$(cat "$JOB_GROUP_FILE" 2>/dev/null)"
    rm -f "$JOB_GROUP_FILE"
    case "$_grp" in ''|*[!0-9]*) return 0 ;; esac
    if [ "$_grp" -le 1 ] || [ "$_grp" = "$$" ]; then
      return 0
    fi
    _members="$(list_group_members "$_grp" | tr '
' ' ')"
    for _m in $_members; do
      if [ "$_m" = "$$" ]; then
        log "WARN wake-sweep-refused: job=$SCRAPER_JOB group=$_grp contains this wrapper (pid $$); nothing was killed"
        return 0
      fi
    done
    [ -n "${_members% }" ] || return 0
    for _m in $_members; do
      kill -KILL "$_m" 2>/dev/null || true
    done
    kill -KILL "-$_grp" 2>/dev/null || true
    log "wake-swept: job=$SCRAPER_JOB left processes running after it exited (exit=$STATUS); sent SIGKILL to group/session $_grp killed=${_members% } lock_key=$SCRAPER_LOCK_KEY"
  }
  WAKE_SIGNAL=""
  JOB_PID=""
  WAIT_INTERRUPTED=""
  on_wake_signal() {
    WAIT_INTERRUPTED=1
    if [ -n "$WAKE_SIGNAL" ]; then
      return 0
    fi
    WAKE_SIGNAL="$1"
    log "wake-signalled: job=$SCRAPER_JOB received SIG$1 (a pm2 stop/delete or restart) - forwarding ONE SIGTERM to the job so it releases lock_key=$SCRAPER_LOCK_KEY before exit; SIGKILL backstop in ${SCRAPER_KILL_AFTER_SECONDS}s. job_pid=${JOB_PID:-not-started}"
    if [ -n "$JOB_PID" ]; then
      kill -TERM "$JOB_PID" 2>/dev/null || true
    fi
  }
  trap 'on_wake_signal INT' INT
  trap 'on_wake_signal TERM' TERM
  trap 'on_wake_signal HUP' HUP
  # The job's process GROUP, recorded so that everything the job started can be
  # killed once it has exited (see sweep_job_group below). With setsid the job
  # leads a new session whose id is its own pid: `sh -c` writes $$ (that pid)
  # and then execs the real command in place, so the pid does not change.
  JOB_GROUP_FILE="$(mktemp 2>/dev/null || echo "/tmp/scraper-wake-group.$$")"
  : > "$JOB_GROUP_FILE"
  if command -v setsid >/dev/null 2>&1; then
    ( cd "$SCRAPER_DIR" && exec timeout --signal=TERM --kill-after="$SCRAPER_KILL_AFTER_SECONDS" "$SCRAPER_CEILING_SECONDS" setsid sh -c 'echo $$ > "$0"; exec "$@"' "$JOB_GROUP_FILE" "$@" ) &
  else
    log "WARN no-setsid: setsid not on PATH - the job stays in timeout's process group instead of its own session; the post-exit sweep targets that group."
    ( cd "$SCRAPER_DIR" && exec timeout --signal=TERM --kill-after="$SCRAPER_KILL_AFTER_SECONDS" "$SCRAPER_CEILING_SECONDS" "$@" ) &
  fi
  JOB_PID=$!
  if ! command -v setsid >/dev/null 2>&1; then
    # No setsid: GNU timeout makes itself a process-group leader (setpgid(0,0),
    # since --foreground is not passed), so the job and its children sit in
    # the group whose id is timeout's pid.
    echo "$JOB_PID" > "$JOB_GROUP_FILE"
  fi
  # A signal that landed between the traps and the fork has nothing to forward
  # to yet; forward it now.
  if [ -n "$WAKE_SIGNAL" ]; then
    kill -TERM "$JOB_PID" 2>/dev/null || true
  fi
  # `wait` returns early (status > 128) when a trapped signal arrives; keep
  # waiting until the job has really exited, so its true status is read and
  # no child is left behind. Bounded: once a signal is forwarded, timeout's
  # --kill-after ends the job within SCRAPER_KILL_AFTER_SECONDS.
  # The trap sets WAIT_INTERRUPTED, so an interrupted `wait` is told apart
  # from the job's own exit by the flag, not by `kill -0`: the old
  # `kill -0` probe raced - a job that exited between `wait` returning 128+n
  # and the probe left STATUS at the trap's 128+n instead of the job's exit.
  # If the signal lands just AFTER a completed wait, the re-wait finds the job
  # already reaped (dash then returns 127), so the earlier status is kept.
  _wait_candidate=""
  while :; do
    WAIT_INTERRUPTED=""
    wait "$JOB_PID"
    _wait_rc=$?
    if [ -n "$WAIT_INTERRUPTED" ] && [ "$_wait_rc" -gt 128 ]; then
      _wait_candidate="$_wait_rc"
      continue
    fi
    if [ "$_wait_rc" -eq 127 ] && [ -n "$_wait_candidate" ] && ! kill -0 "$JOB_PID" 2>/dev/null; then
      _wait_rc="$_wait_candidate"
    fi
    STATUS="$_wait_rc"
    break
  done
  sweep_job_group
  trap - INT TERM HUP
else
  # REFUSE, do not run unbounded. An earlier version ran the cycle anyway with
  # a warning, which quietly reintroduced exactly what this slice removes: a
  # scraper with nothing bounding it. Since pm2 no longer force-restarts at 30
  # minutes, an unbounded run here could hang indefinitely on a 2-vCPU box that
  # also serves the site. A missing coreutils on a deploy host is a defect to
  # fix, never a mode to degrade into - and refusing is loud, where a hang is
  # silent. Exit 78 (config error), distinct from clean 0 and the ceiling 124.
  log "FATAL no-ceiling: GNU coreutils 'timeout' is not on PATH, so the 2-hour hung-process ceiling cannot be enforced. REFUSING to start an unbounded cycle - pm2 no longer restarts the scraper, so nothing else would stop it. Install coreutils. Nothing was run."
  exit 78
fi

ELAPSED=$(( $(date -u '+%s') - STARTED_AT ))

# The replayed run is over. A failed, stopped or timed-out run is put back at once; a finished one stays visible for a
# while and a later wake puts it back.
if [ -n "$REPLAY_SAVED" ]; then
  # The preload was for the job only: the row tool below is node too.
  rm -f "$REPLAY_PLAN"
  unset NODE_OPTIONS REPLAY_PLAN
  if [ "$STATUS" -eq 0 ] && [ -z "$WAKE_SIGNAL" ]; then
    log_replay "$(replay_row mark "$REPLAY_SAVED" ran)"
  else
    log_replay "$(replay_row mark "$REPLAY_SAVED" failed)"
    _out="$(replay_row restore "$REPLAY_SAVED")"
    log_replay "$_out"
    printf '%s\n' "$_out" >> "$REPLAY_DIR/replay-result"
  fi
fi

if [ -n "$WAKE_SIGNAL" ]; then
  # A stop from outside, not the ceiling and not a crash: its own token, so
  # scripts/ops/wake-delta.mjs never counts a deploy as a failed wake. Checked
  # BEFORE the 124 branch: if the job ignored the forwarded SIGTERM, timeout's
  # --kill-after SIGKILL makes timeout itself exit 124, which is not a ceiling.
  log "wake-interrupted: job=$SCRAPER_JOB was stopped by SIG$WAKE_SIGNAL, forwarded as SIGTERM. elapsed=${ELAPSED}s lock_key=$SCRAPER_LOCK_KEY exit=$STATUS"
  exit "$STATUS"
fi

if [ "$STATUS" -eq 124 ]; then
  # THE CEILING LINE. Distinguishable from both a clean finish and a crash, by
  # its own greppable token and by exit code 124.
  log "ceiling-tripped: the ${SCRAPER_CEILING_SECONDS}s hung-process ceiling (job=$SCRAPER_JOB) fired and the cycle was terminated. elapsed=${ELAPSED}s ceiling=${SCRAPER_CEILING_SECONDS}s lock_key=$SCRAPER_LOCK_KEY exit=124"
  exit 124
fi

if [ "$STATUS" -ne 0 ]; then
  log "wake-failed: the cycle exited non-zero on its own (NOT the ceiling - the ceiling exits 124). elapsed=${ELAPSED}s exit=$STATUS"
  exit "$STATUS"
fi

log "wake-complete: the cycle finished cleanly well inside the ceiling. elapsed=${ELAPSED}s ceiling=${SCRAPER_CEILING_SECONDS}s"
exit 0
