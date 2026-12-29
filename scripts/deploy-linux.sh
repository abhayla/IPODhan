#!/usr/bin/env bash
# IPODhan Linux deploy — SHA release directories + atomic `current` symlink
# cutover, PM2-managed (T-242 M3, migration plan v4). Runs ON the self-hosted
# Linux runner/box itself (no SSH — unlike gorefer's deploy.sh, which pushes
# from a dev machine to a remote box over SSH; here the GH Actions job
# already IS the target box).
#
# WHY THIS SHAPE (reuses the gorefer release-dir pattern, T-162 lineage):
#   Untarring a new tree on top of a live directory serves a mix of two
#   commits for however long the copy takes, and a bad build leaves no way
#   back except redeploying the old SHA over it. Release directories make
#   the new tree invisible until it is complete and health-probed, then one
#   atomic symlink swap makes it live.
#
# LAYOUT ON THE BOX ($ROOT = /var/www/ipodhan by default):
#   prod slot:
#     $ROOT/releases/<UTCstamp>-<shortsha>/   one immutable checkout per deploy
#     $ROOT/current -> releases/<...>         served by nginx/PM2
#   staging (or any other) slot <SLOT>:
#     $ROOT/releases-<SLOT>/<UTCstamp>-<shortsha>/
#     $ROOT/current-<SLOT> -> releases-<SLOT>/<...>
#   shared, every slot:
#     $ROOT/shared/env/<SLOT>/web.env.local   linked into each release as
#     $ROOT/shared/env/<SLOT>/scraper.env     web/.env.local / scraper/.env
#     $ROOT/shared/certs/pg-server.crt        Windows PG's TLS cert (T-241)
#   Each release links web/.env.local and scraper/.env back to the shared
#   per-slot env files, so a release directory is a complete, runnable app
#   root and `npm run build` bakes that slot's NEXT_PUBLIC_* values.
#
#   shared/env/<SLOT>/*.env is HAND-PROVISIONED ONCE (T-241 M1) and
#   RELEASE-INDEPENDENT — this script and deploy-linux.yml only READ it
#   (via assert-env-keys.sh below), NEITHER EVER WRITES OR REGENERATES IT.
#   This is a deliberate difference from the old Windows deploy.yml, which
#   had an inline "Create ecosystem.config.js" here-string that rewrote the
#   whole env block on every deploy (self-hosted-windows-vps-deploy.md) — on
#   Linux there is no such regeneration step, so a key can only go missing
#   by direct hand-edit of the shared file, never by a deploy. T-251 (F9)
#   is the counter-example that motivated writing this down: four scraper
#   feature flags that lived only in the Windows ecosystem.config.js env{}
#   block were never migrated into shared/env/*/scraper.env at the T-249
#   cutover, and nothing caught it because assert-env-keys.sh's required-key
#   list didn't cover them either. Since there is no regeneration step to
#   "carry the flags forward" on every deploy, THE GUARD IS THE FIX: every
#   key that must exist in shared/env belongs in assert-env-keys.sh's
#   REQUIRED_KEYS list (presence-checked on every deploy), and scraper/
#   .env.example is the source-of-truth reference for what value each key
#   should hold in prod.
#
# PM2 apps (prod keeps the EXISTING Windows app names so monitoring/Notifier
# config that already refers to them by name keeps working after cutover):
#   prod:    ipodhan-web            ipodhan-scraper
#   <SLOT>:  ipodhan-web-<SLOT>     ipodhan-scraper-<SLOT>
#
# ORDER OF OPERATIONS:
#   1. Resolve the commit; refuse a dirty tree unless --force.
#   2. Required-keys assert (scripts/assert-env-keys.sh) against the slot's
#      env files — BEFORE any build work.
#   3. Build/scrape mutual exclusion: wait for the scraper to be idle
#      (not mid-cycle), then stop it for the build+flip window.
#   4. Create a NEW release dir; stream the exact committed tree into it.
#   5. Link the slot's env files in; `npm ci` + build with those env vars
#      SOURCED so NEXT_PUBLIC_* bake into the build.
#   6. Health-probe the new release on a throwaway localhost port (`/` and
#      `/api/health`) BEFORE the flip.
#   7. Apply database migrations (`npx drizzle-kit migrate`) against this
#      slot's DB, then assert the target DB is actually current
#      (scripts/assert-migrations-applied.sh) — BEFORE the flip. T-267: the
#      Linux pipeline never ran migrations at all until this step existed;
#      drizzle.__drizzle_migrations sat at 0 rows in prod for the app's
#      whole life and a NOT NULL schema drift silently failed 243/243
#      listing-performance upserts every cycle for seven weeks before
#      anyone noticed. See web/drizzle/migrations/_repair/ for the
#      one-time baseline this step depends on.
#   8. Atomically flip `current`/`current-<SLOT>`, write DEPLOYED_SHA.
#   9. `pm2 delete`+`start` BOTH the web app and the scraper app from the
#      release's realpath (cron_restart re-arms the scraper). T-262: NOT
#      `pm2 reload` for the web app — reload reuses the already-running
#      process's original script/cwd instead of repointing it, so it can
#      leave the live process pinned to a stale release even after the
#      flip (2026-08-22 staging 502 chain). See restart_pm2()'s comment.
#  10. Probe the public-facing health URL AND cross-check /api/version's
#      baked-in sha against the release just flipped to — a process still
#      pinned to a stale release fails this even if /api/health returns
#      200. On failure, AUTO-ROLLBACK to the previous release and restart
#      PM2 (delete+start, same as above) against it.
#  11. Resume the scraper against whichever release ended up live (new on
#      success, old on rollback) — it is never left stopped.
#  12. Prune to the last N releases (default 3 prod / 2 staging, W-134 disk
#      hygiene — DEPLOY_KEEP_RELEASES still overrides either slot). T-262: SLOT-AWARE — never
#      deletes a release still referenced by ANY slot's `current`/
#      `current-<slot>` link OR by a live `ipodhan-*` pm2 process's actual
#      cwd (see collect_live_release_dirs()), not just this slot's own
#      `current`.
#
# Usage:
#   scripts/deploy-linux.sh <staging|prod>              # deploy local HEAD
#   scripts/deploy-linux.sh <staging|prod> <commit-ish>  # deploy a specific commit
#   scripts/deploy-linux.sh <staging|prod> --force       # allow a dirty tree
#   scripts/deploy-linux.sh <staging|prod> --dry-run     # exercise the
#     release-dir/flip/prune/rollback bookkeeping locally against a temp
#     dir with FAKE build/pm2/probe steps — no real npm/next/pm2 calls, no
#     box needed. This is what scripts/tests/deploy-linux.test.sh drives.
#
# Env overrides: DEPLOY_ROOT, DEPLOY_KEEP_RELEASES, DEPLOY_PROBE_PORT,
# DEPLOY_TEST_NEXT_CACHE_DIR (test hook — override the Next build-cache
# target so next_cache_guard()'s out-of-root refusal can be exercised),
# DEPLOY_MUTEX_MAX_WAIT_SECONDS, DEPLOY_MUTEX_POLL_SECONDS,
# DEPLOY_HEALTH_TIMEOUT_SECONDS, DEPLOY_FAIL_BUILD (dry-run test hook — set
# to force the "build" step to fail so the abort/no-flip path is exercised),
# DEPLOY_FAIL_PREFLIGHT (dry-run test hook — set to force the T-406 runtime
# preflight to fail even in --dry-run, so the abort/no-flip/no-pm2-stop path
# is exercised without a real box), DEPLOY_DRYRUN_PM2_RELEASE_DIRS (dry-run
# test hook — colon-separated release dirs to simulate as "still referenced
# by a live pm2 process" during pruning), DEPLOY_DRYRUN_VERSION_MISMATCH
# (dry-run test hook — set to force the post-flip /api/version sha check to
# simulate a mismatch), ALLOW_UNMERGED_DEPLOY (escape hatch for the G-I #194
# deployed-sha lineage gate below — deploy a sha that is NOT an ancestor of
# origin/main; logs loudly and fires a Notifier P2), DEPLOY_TEST_LINEAGE_SHA
# (dry-run test hook — set to exercise the REAL lineage check in --dry-run
# against an explicit sha, since $SHA in dry-run is normally the test
# runner's own unmerged branch tip), DEPLOY_LINEAGE_REPO_ROOT (test hook —
# run the lineage check's git commands against a different repo, e.g. a
# shallow clone, instead of $REPO_ROOT).

set -Eeuo pipefail

# T-321: name-the-failure safety net. Before this trap existed, ANY command
# that failed under `set -euo pipefail` (a `grep`/pipeline with no match
# assigned to a variable, an unguarded arithmetic expansion, etc.) exited the
# whole deploy with NO error message at all — the log just stopped and the
# EXIT trap (resume_scraper) ran, so a real failure looked identical to a
# clean run that happened to end early. This is a backstop, not a substitute
# for fixing the specific gate (see report_wired_jobs() below for the actual
# T-321 root cause) — every future silent-exit-class bug now prints WHERE and
# WHAT failed before the script exits, instead of failing invisibly.
#
# T-321F (checker HARD finding): `set -euo pipefail` alone does NOT make bash
# inherit the ERR trap into shell functions, command substitutions, or
# subshells (bash's `set -e`/ERR-trap documentation calls this out — POSIX
# mode + missing `errtrace` is the historical default). The real T-321 bug
# lived inside report_wired_jobs(), a FUNCTION, so without `-E` (errtrace)
# this backstop would silently fail to fire for the very failure it was
# written to catch — proven on bash 5.2.37: an unguarded failing pipeline
# inside a function exits non-zero with NO "FATAL:" line under
# `set -euo pipefail`, and DOES print it under `set -Eeuo pipefail`. `-E` is
# what makes the trap apply inside functions/subshells/`$(...)` — see
# scripts/tests/deploy-linux.test.sh case 14 for the RED/GREEN proof.
on_deploy_error() {
  local ec=$?
  echo "FATAL: deploy-linux.sh:${BASH_LINENO[0]:-?} failed running: ${BASH_COMMAND} (exit ${ec})" >&2
  exit "$ec"
}
trap on_deploy_error ERR

DRY_RUN=0
FORCE=0
SLOT=""
COMMITISH="HEAD"

for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    --force) FORCE=1 ;;
    staging|prod) SLOT="$arg" ;;
    *) COMMITISH="$arg" ;;
  esac
done

if [ -z "$SLOT" ]; then
  echo "ERROR: deploy slot required — usage: $0 <staging|prod> [commit-ish] [--force] [--dry-run]" >&2
  exit 2
fi

# W-126: this script runs on a GitHub self-hosted runner. pm2 captures the
# INVOKING shell's env — including RUNNER_TRACKING_ID — and pins it on every
# process it starts; the runner's post-job "Cleaning up orphan processes"
# step SIGKILLs anything still carrying its own RUNNER_TRACKING_ID. If the
# pm2 daemon itself is not already running, the FIRST pm2 call below spawns
# it carrying that env too, so the cleanup step can kill the daemon — taking
# the web app and the scraper down together, not just the process this
# script most recently started. Unsetting it once, here, before the first
# pm2 command in the script, covers every pm2 invocation below (present and
# future) without prefixing each one individually. This does not affect the
# runner's own step shell/process, which is a separate process tree.
unset RUNNER_TRACKING_ID

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
# #151: the Redis slot prefix the scraper's own locks carry (twin of
# packages/shared/src/cache/redis-slot.ts). Guarded: a missing helper only
# disables the lock release below, which is already fail-safe.
if [ -f "$SCRIPT_DIR/lib/redis-slot-prefix.sh" ]; then
  # shellcheck source=lib/redis-slot-prefix.sh
  . "$SCRIPT_DIR/lib/redis-slot-prefix.sh"
fi
# #719: redis-cli invocation without an empty AUTH username. Guarded the
# same way — a missing helper only disables the redis-cli calls below, which
# are already fail-safe (`|| true`, never fails the deploy).
if [ -f "$SCRIPT_DIR/lib/redis-cli-auth.sh" ]; then
  # shellcheck source=lib/redis-cli-auth.sh
  . "$SCRIPT_DIR/lib/redis-cli-auth.sh"
fi

if (( DRY_RUN )); then
  ROOT="${DEPLOY_ROOT:-${TMPDIR:-/tmp}/ipodhan-deploy-dryrun}"
else
  ROOT="${DEPLOY_ROOT:-/var/www/ipodhan}"
fi

if [ "$SLOT" = "prod" ]; then
  RELEASES_DIR="$ROOT/releases"
  CURRENT_LINK="$ROOT/current"
  PM2_WEB_APP="ipodhan-web"
  PM2_SCRAPER_APP="ipodhan-scraper"
else
  RELEASES_DIR="$ROOT/releases-$SLOT"
  CURRENT_LINK="$ROOT/current-$SLOT"
  PM2_WEB_APP="ipodhan-web-$SLOT"
  PM2_SCRAPER_APP="ipodhan-scraper-$SLOT"
fi

ENV_DIR="$ROOT/shared/env/$SLOT"
WEB_ENV_FILE="$ENV_DIR/web.env.local"
SCRAPER_ENV_FILE="$ENV_DIR/scraper.env"
CERT_FILE="$ROOT/shared/certs/pg-server.crt"

# W-111/W-112: defined here (release-independent, alongside CERT_FILE above),
# NOT down near setup_python_venv()'s call site — resume_scraper()'s EXIT
# trap can fire on an EARLY failure (e.g. required-keys assert, runtime
# preflight) before setup_python_venv() ever runs, and it references
# PYTHON_BIN_PATH unconditionally. Defining it late would leave it unset
# (empty string, not the nullish-coalesced 'python' default filing-auto-
# persist.ts falls back to) on exactly that early-failure path.
# W-111 round 2: slotted per-$SLOT so prod and staging never share a venv —
# before this, a staging deploy's requirements/constraints change could
# silently change what prod's scraper runs (they both pointed at the same
# $ROOT/shared/venv).
PYTHON_VENV_DIR="$ROOT/shared/venv/$SLOT"
PYTHON_BIN_PATH="$PYTHON_VENV_DIR/bin/python"

# item 1 (s16): the Next.js build cache lives under $ROOT/shared, NOT inside
# the release — release-independent for exactly the reasons shared/env,
# shared/certs and shared/venv above are. Slotted per-$SLOT for the same
# reason the venv is (W-111 round 2): the web build bakes that slot's
# NEXT_PUBLIC_* values, so one cache serving both slots could carry
# staging's baked values into a prod build. See link_next_build_cache().
# DEPLOY_TEST_NEXT_CACHE_DIR is a TEST HOOK only (scripts/tests/deploy-linux
# .test.sh case 2.6f): it can only ever be refused by next_cache_guard() or
# land somewhere already inside $ROOT/shared/next-cache, so it cannot widen
# where the cache may be written.
NEXT_CACHE_DIR="${DEPLOY_TEST_NEXT_CACHE_DIR:-$ROOT/shared/next-cache/$SLOT}"

if [ "$SLOT" = "prod" ]; then
  KEEP_RELEASES="${DEPLOY_KEEP_RELEASES:-3}"
else
  KEEP_RELEASES="${DEPLOY_KEEP_RELEASES:-2}"
fi

# W-178: prod and staging both ran --cron-restart="*/30 * * * *" — both slots'
# extractors spawned in the same :00/:30 window on the same 2-vCPU box, and
# with two python processes at ~100% CPU each nginx/Next got starved long
# enough for Cloudflare to return 522s. Staging's cron is offset to :15/:45
# so at most one slot's extractor is ever running at a time.
#
# Item 7 S2 (spec section 2.1, OD-19): the 30-minute data wake STAYS. The data
# job itself (discovery, document download + extraction, the pull walk) runs
# only at 00:00, 08:00 and 14:00 IST - the due gate in the scraper decides that
# (packages/shared/src/scheduler/data-job-slots.ts), and a wake outside a slot
# logs "data job not due" and does none of it. The wake is kept because it
# also carries work that is not the data job: the 22:00 IST closed-IPO job, the
# status transitions, and the continuation of a slot whose document cycle ran
# out of its wake budget. Slot-aligned lines would silently drop all three.
# So prod's first wake at-or-after each slot is 00:00/08:00/14:00 IST and
# staging's (W-178 +15 min) is 00:15/08:15/14:15 IST.
if [ "$SLOT" = "prod" ]; then
  # IST crontab: every :00 and :30, any hour, any day.
  SCRAPER_CRON="${SCRAPER_CRON_OVERRIDE:-*/30 * * * *}"
else
  # IST crontab: every :15 and :45, any hour, any day (W-178 offset).
  SCRAPER_CRON="${SCRAPER_CRON_OVERRIDE:-15,45 * * * *}"
fi
PROBE_PORT="${DEPLOY_PROBE_PORT:-3999}"
HEALTH_TIMEOUT="${DEPLOY_HEALTH_TIMEOUT_SECONDS:-30}"
MUTEX_MAX_WAIT="${DEPLOY_MUTEX_MAX_WAIT_SECONDS:-600}"
MUTEX_POLL="${DEPLOY_MUTEX_POLL_SECONDS:-15}"

# T-243: npm workspaces HOISTS dependencies to the RELEASE ROOT, so the
# per-workspace paths this script used ("<rel>/web/node_modules/next/...",
# "<rel>/scraper/node_modules/tsx/...") do not exist on a real install.
# Resolve each binary wherever npm actually placed it, and die loudly if
# it is genuinely absent rather than pm2-starting a non-existent file.
resolve_bin() {
  local rel="$1" relpath="$2" base
  for base in "$rel/web/node_modules" "$rel/scraper/node_modules" "$rel/node_modules"; do
    if [ -f "$base/$relpath" ]; then printf '%s' "$base/$relpath"; return 0; fi
  done
  echo "FATAL: $relpath not found under $rel (web/, scraper/ or root node_modules)" >&2
  exit 1
}

log() { echo "==> $*"; }
warn() { echo "WARN: $*" >&2; }
fatal() { echo "FATAL: $*" >&2; exit 1; }

# #1308: the ONE place a slot env file (WEB_ENV_FILE / SCRAPER_ENV_FILE) is
# sourced. `run_with_env_file FILE CMD...` runs CMD in a subshell with every
# key of FILE exported, so the keys reach CMD (and its children) and die with
# the subshell. Before this, build_release and apply_migrations ran
# `set -a; . "$WEB_ENV_FILE"` in the MAIN deploy shell, so REDIS_URL (with its
# password), DATABASE_URL and every token in that file were exported into
# every later child of the deploy: npm ci, tsc, curl, redis-cli, and the
# scraper's pm2 start (whose process then read the WEB env's values ahead of
# its own .env, since dotenv never overrides a set variable). Callers pass the
# env file only to the process that consumes it: the web build, the migration
# tools, the web app's pm2 start. An unreadable FILE fails closed (returns 1,
# CMD not run) rather than running CMD without its configuration.
# scripts/tests/deploy-linux.test.sh case 42/42b pin this.
run_with_env_file() {
  local env_file="$1"; shift
  if [ ! -r "$env_file" ]; then
    echo "run_with_env_file: env file missing or unreadable: $env_file" >&2
    return 1
  fi
  (
    set -a
    # shellcheck disable=SC1090  # per-slot generated env file, path known at runtime
    . "$env_file" || exit 1
    set +a
    "$@"
  )
}

# W-178 round 2 Opus MINOR-4: SCRAPER_CRON_OVERRIDE is operator-typed input (an
# on-call engineer pastes it by hand during an incident) — validate its shape
# HERE, before any pm2 delete/stop below, so a typo aborts loudly with a clear
# message instead of either a cryptic pm2/cron parse failure deep into the
# deploy, or (worse) pm2 silently accepting a malformed cron string that never
# fires and leaves the scraper never restarting. Checked here (right after
# fatal() exists) rather than immediately after SCRAPER_CRON is computed a few
# lines above, because fatal() is not yet defined at that point in the script.
_scraper_cron_field_count=0
set -f # noglob: a cron field is "*/30" etc — unquoted word-splitting below must
       # NOT also filename-glob-expand against cwd contents (it did: "* * * * *"
       # silently expanded to real filenames without this).
for _scraper_cron_field in $SCRAPER_CRON; do
  _scraper_cron_field_count=$((_scraper_cron_field_count + 1))
  case "$_scraper_cron_field" in
    *[!0-9*,/-]*|'') set +f; fatal "SCRAPER_CRON_OVERRIDE is not a 5-field cron: $SCRAPER_CRON" ;;
  esac
done
set +f
if [ "$_scraper_cron_field_count" -ne 5 ]; then
  fatal "SCRAPER_CRON_OVERRIDE is not a 5-field cron: $SCRAPER_CRON"
fi
unset _scraper_cron_field_count _scraper_cron_field

# ---------------------------------------------------------------- resolve commit
if [[ "$COMMITISH" == "HEAD" && "$FORCE" -ne 1 ]]; then
  if [[ -n "$(cd "$REPO_ROOT" && git status --porcelain)" ]]; then
    fatal "working tree is dirty. Commit/stash first, or pass --force to deploy HEAD as-is."
  fi
fi

SHA="$(cd "$REPO_ROOT" && git rev-parse "$COMMITISH")"
SHORT_SHA="$(cd "$REPO_ROOT" && git rev-parse --short "$COMMITISH")"
STAMP="$(date -u +%Y%m%d-%H%M%S)"
RELEASE_NAME="$STAMP-$SHORT_SHA"
RELEASE_DIR="$RELEASES_DIR/$RELEASE_NAME"

# Item 01 (orphaned release dirs): bookkeeping for the failed-deploy cleanup
# below. RELEASE_DIR_CREATED flips to 1 ONLY when this invocation is the one
# that created $RELEASE_DIR (step 3), so a re-run against a pre-existing
# directory can never delete the previous attempt's artifacts out from under
# whoever is investigating them.
RELEASE_DIR_CREATED=0
RELEASE_DIR_CLEANUP_DONE=0
# Item 01: set to 1 by the auto-rollback branch so the cleanup KEEPS (and loudly
# names) the directory the operator has just been told to investigate.
DEPLOY_ROLLED_BACK=0

log "Deploying $SHORT_SHA to slot '$SLOT' as release $RELEASE_NAME under $ROOT (dry_run=$DRY_RUN)"

# --------------------------------- 0.5 deployed-sha lineage gate (G-I, #194)
# T-264 P2-4: prod once served 1a0b76f, a commit that existed only on an
# unmerged branch (origin/fleet/T-261-gmp-subscription-coverage), while
# simultaneously MISSING main's merged fix — prod carried unreviewed code
# AND lacked a merged fix at the same time. The served-SHA probe
# (scripts/deploy-status.mjs) only proves served==deployed; it never proves
# deployed IS on origin/main. This is the missing half.
#
# Round 2 (PR #353 review): the ORIGINAL placement was right before the flip
# (step 8.5) — too late. An unmerged sha would already have run the full
# build, swapped the scraper venv, and run `drizzle-kit migrate` against the
# LIVE DB before being refused, leaving prod migrated for a commit that was
# never deployed plus a ~3GB orphaned release dir. This early call runs
# immediately after $SHA is resolved, before any build/venv/migration work
# starts. The ORIGINAL call site (right before the flip, see step 8.5 below)
# stays as a second, idempotent guard — belt-and-braces against $SHA being
# mutated between here and the flip (it isn't, today, but the flip is the
# point of no return and deserves its own check regardless of what changed
# upstream of it).
#
# Escape hatch: a genuine hotfix committed only on a release branch (not yet
# merged to main) is a real scenario release/prod-<date> branches don't
# cover on their own — ALLOW_UNMERGED_DEPLOY=1 bypasses the refusal, but
# logs loudly and fires a Notifier P2 naming the sha, so the bypass is
# visible rather than silent.
notify_unmerged_deploy() {
  local bad_sha="$1" check_repo_root="$2"
  local branch_hint
  branch_hint="$(cd "$check_repo_root" && git branch -r --contains "$bad_sha" 2>/dev/null | tr -d ' ' | paste -sd, - || true)"
  [ -z "$branch_hint" ] && branch_hint="(no remote branch found containing it)"

  # Round 2 MEDIUM finding: `set -a; source $notifier_env` used to run in
  # the MAIN deploy shell, so every var in notifier/.env or GLOBAL.env
  # (Notifier key, any other secret sitting in that file) leaked into the
  # rest of the deploy — including the environment `pm2 start` inherits
  # when it spawns ipodhan-web/ipodhan-scraper. Running the source + POST
  # entirely inside a subshell means those vars die with the subshell;
  # nothing downstream in this script ever sees them.
  (
    local notifier_env="${NOTIFIER_ENV:-/root/notifier/.env}"
    local global_env="${DEPLOY_GLOBAL_ENV:-/root/Abhay/GLOBAL.env}"
    set -a
    if [ -f "$notifier_env" ]; then
      # shellcheck disable=SC1090
      source "$notifier_env"
    elif [ -f "$global_env" ]; then
      # shellcheck disable=SC1090
      source "$global_env"
    fi
    set +a

    if [ -z "${NOTIFIER_KEY_IPODHAN:-}" ]; then
      warn "NOTIFY-SKIP: NOTIFIER_KEY_IPODHAN not set — cannot POST the ALLOW_UNMERGED_DEPLOY P2 for $bad_sha"
      exit 0
    fi

    local body="$bad_sha ($branch_hint) deployed to slot $SLOT via ALLOW_UNMERGED_DEPLOY=1 — NOT an ancestor of origin/main."
    local payload
    payload="$(python3 -c "
import json, sys
print(json.dumps({
  'project': 'ipodhan',
  'severity': 'P2',
  'title': 'Unmerged-branch deploy (ALLOW_UNMERGED_DEPLOY)',
  'body': sys.argv[1],
  'type': 'deploy-lineage',
  'dedupeKey': 'deploy-lineage-' + sys.argv[2],
}))
" "$body" "$SLOT-$bad_sha" 2>/dev/null || true)"
    if [ -z "$payload" ]; then
      warn "could not build the Notifier payload for the ALLOW_UNMERGED_DEPLOY P2 (python3 unavailable?)"
      exit 0
    fi

    # Round 2 LOW finding: an `-H "X-Api-Key: $KEY"` argument is visible to
    # any other user on the box via `ps`/`/proc/<pid>/cmdline` for as long
    # as curl runs. Passing the header through a `-K` config file (mode 600,
    # deleted immediately after) keeps the key out of argv entirely — curl
    # reads it from the file descriptor, not a command-line token.
    local curl_cfg
    curl_cfg="$(mktemp)"
    chmod 600 "$curl_cfg"
    printf 'header = "X-Api-Key: %s"\n' "$NOTIFIER_KEY_IPODHAN" > "$curl_cfg"
    curl -s -m 15 -X POST "${DEPLOY_NOTIFIER_URL:-http://127.0.0.1:3300/notify}" \
      -K "$curl_cfg" -H "Content-Type: application/json" \
      -d "$payload" >/dev/null 2>&1 || warn "Notifier POST failed for the ALLOW_UNMERGED_DEPLOY P2 (non-fatal)"
    rm -f "$curl_cfg"
  )
}

assert_deployed_sha_lineage() {
  local check_sha="$1"
  local check_repo_root="${DEPLOY_LINEAGE_REPO_ROOT:-$REPO_ROOT}"

  local fetch_err="/tmp/deploy-lineage-fetch-$$.err"
  if ! (cd "$check_repo_root" && git fetch origin main --quiet) 2>"$fetch_err"; then
    local msg; msg="$(cat "$fetch_err" 2>/dev/null)"; rm -f "$fetch_err"
    fatal "deployed-sha lineage check: 'git fetch origin main' failed ($msg) — cannot verify $check_sha is on origin/main"
  fi
  rm -f "$fetch_err"

  # Round 2 MEDIUM finding: `[ -f "$check_repo_root/.git/shallow" ]` is
  # false for a worktree checkout (whose `.git` is a *file* pointing at the
  # real gitdir elsewhere, per-worktree shallow state included) — the
  # plain-file test never even looks in the right place there. `git
  # rev-parse --is-shallow-repository` asks git itself and is correct for a
  # plain repo, a worktree, or a `.git`-file checkout alike.
  local is_shallow=0
  if [ "$(cd "$check_repo_root" && git rev-parse --is-shallow-repository 2>/dev/null)" = "true" ]; then
    is_shallow=1
  fi

  if ! (cd "$check_repo_root" && git merge-base --is-ancestor "$check_sha" origin/main) 2>/dev/null; then
    if [ "$is_shallow" -eq 1 ]; then
      log "shallow checkout detected (git rev-parse --is-shallow-repository) — deepening history before the lineage verdict"
      (cd "$check_repo_root" && git fetch origin main --quiet --deepen=1000000) 2>/dev/null \
        || (cd "$check_repo_root" && git fetch --unshallow origin main --quiet) 2>/dev/null || true
      if (cd "$check_repo_root" && git merge-base --is-ancestor "$check_sha" origin/main) 2>/dev/null; then
        log "lineage OK (after deepen): $check_sha is on origin/main"
        return 0
      fi
    fi

    if [ "${ALLOW_UNMERGED_DEPLOY:-0}" = "1" ]; then
      warn "ALLOW_UNMERGED_DEPLOY=1 — $check_sha is NOT an ancestor of origin/main; deploying anyway (escape hatch). Firing a Notifier P2."
      notify_unmerged_deploy "$check_sha" "$check_repo_root"
      return 0
    fi

    fatal "$check_sha is not an ancestor of origin/main - refusing to flip (set ALLOW_UNMERGED_DEPLOY=1 to override for a deliberate hotfix — this fires a Notifier P2 naming the sha)"
  fi

  log "lineage OK: $check_sha is on origin/main"
}

if (( DRY_RUN )); then
  if [ -n "${DEPLOY_TEST_LINEAGE_SHA:-}" ]; then
    # dry-run test hook (mirrors DEPLOY_FAIL_BUILD/DEPLOY_FAIL_PREFLIGHT):
    # $SHA in --dry-run defaults to the test runner's OWN branch tip
    # (COMMITISH defaults to HEAD), which is never an ancestor of
    # origin/main pre-merge — checking it for real would fail every OTHER
    # dry-run case in scripts/tests/deploy-linux.test.sh. Only run the real
    # check when a test explicitly opts in with a specific sha to verify.
    assert_deployed_sha_lineage "$DEPLOY_TEST_LINEAGE_SHA"
  else
    log "[dry-run] skipping deployed-sha lineage check (set DEPLOY_TEST_LINEAGE_SHA to exercise it)"
  fi
else
  assert_deployed_sha_lineage "$SHA"
fi

# ------------------------------------------------------- 1. required-keys assert
# H5/T-230: refuse to even START building on a bad env — never build-then-discover.
if (( DRY_RUN )); then
  log "[dry-run] skipping required-keys assert (no real env files under $ENV_DIR)"
else
  log "Required-keys assert against $WEB_ENV_FILE / $SCRAPER_ENV_FILE"
  bash "$SCRIPT_DIR/assert-env-keys.sh" "$WEB_ENV_FILE" "$SCRAPER_ENV_FILE" "$REPO_ROOT/scraper/src"
fi

# ------------------------------------------- 1.5 runtime preflight (T-406)
# Stage 9 of the test ladder: the box PM2 is about to be restarted on needs
# more than green migrations — python3+pdfplumber (DRHP PDF extraction),
# tesseract (WARN-only until E4), an ambient TZ sane per the T-327 decision,
# a writable prospectus store with headroom, node >= 20, and
# ADMIN_API_TOKEN for the scraper's --source=all cycle. Runs BEFORE `pm2
# stop`/the atomic flip (T-406 round-2 F1 fix) — a FAIL here leaves
# `current` untouched, PM2 untouched, and the scraper running exactly as it
# was; there is nothing to roll back. Running this AFTER the flip (the
# round-1 shape) was the bug: a FAIL there still exited through the
# `resume_scraper` EXIT trap with SCRAPER_RESUME_TARGET="new", which started
# the scraper on the NEW release directory — the box this preflight had just
# declared unfit — and cron would restart it every 30 min. No `|| true`
# here: a FAIL must abort the deploy loudly, same as assert-env-keys.sh /
# the migrations step above.
run_runtime_preflight() {
  if (( DRY_RUN )); then
    if [ "${DEPLOY_FAIL_PREFLIGHT:-0}" = "1" ]; then
      echo "[dry-run] simulated runtime preflight FAILURE (DEPLOY_FAIL_PREFLIGHT=1)" >&2
      return 1
    fi
    log "[dry-run] skipping runtime preflight (no real box/env to check)"
    return 0
  fi
  if [ ! -r "$SCRAPER_ENV_FILE" ]; then
    fatal "scraper env file missing/unreadable: $SCRAPER_ENV_FILE (cannot run runtime preflight)"
  fi
  log "Running VPS runtime preflight (T-406)"
  # T-406 round-2 F2 / #1308: the scraper env reaches the preflight check
  # only, through run_with_env_file (a subshell), never this shell.
  run_with_env_file "$SCRAPER_ENV_FILE" bash "$SCRIPT_DIR/preflight-runtime.sh"
}

if ! run_runtime_preflight; then
  fatal "runtime preflight failed for $RELEASE_NAME (T-406) — 'current' was NOT touched, still serving the previous release; PM2 was not stopped. Fix the box and redeploy."
fi

# --------------------------------------------- 2. build/scrape mutual exclusion
# Refuse to build while a scraper cycle is in flight (PM2 fork + autorestart:false
# + cron_restart means "online" == actively mid-cycle; "stopped" == idle between
# cycles, the expected steady state). Stop it for the whole build+flip window so
# cron_restart cannot fire a new cycle against a half-built release; resumed in
# step 6 against whichever release ends up live.
# #1241: scheduled scraper runs are NOT the pm2 app. install_scraper_cron puts
# every data/live/closed/opening/price wake in crontab as
# `$CURRENT_LINK/scripts/scraper-wake.sh <job>`, so neither pm2_app_status nor
# `pm2 stop` below ever sees one. Before #1241 the idle wait only asked pm2, and
# release_scraper_cycle_locks then deleted the cycle locks of a cron-launched run
# that was still working, letting a new-code cycle start beside it.
# The lock VALUE cannot name its owner: DistributedLock stores a random UUID
# (scraper/src/utils/distributed-lock.ts), no pid and no host. So the owner test
# is a process test on this host: is any cron-launched wake of THIS slot alive?
# The pattern is built here, at run time, and bracketed ([s]craper-wake) so it
# never matches the argv of the shell running this deploy or of pgrep itself
# (owner rule: a process match never matches its own command line). Prod's
# path (/current/scripts/...) and staging's (/current-staging/scripts/...) are
# distinct, so one slot's deploy never waits on, or trusts, the other slot's wake.
# #1259 item 2: the wake SHELL is not the only process of a run. It launches
# `timeout ... setsid sh -c ... <node> <tsx cli.mjs> src/index.ts` from
# $CURRENT_LINK/scraper, with the tsx path resolved under the LOGICAL
# $CURRENT_LINK (dash's `cd && pwd` keeps the link, scraper-wake.sh:68-70). If
# the wake shell is SIGKILLed, that timeout and the tsx/node child (the lock
# holder) live on with no scraper-wake.sh in any argv, so the pattern also
# matches "<CURRENT_LINK>/<any>node_modules/tsx/dist/" in an argv. Bracketed
# ([t]sx) for the same own-argv reason. pm2's scraper app runs the wrapper
# from the physical releases/<name>/ path, so it never matches here (pm2 is
# asked separately, above).
# #1259 round 2: this pgrep is now the SECONDARY signal. tsx re-execs its real
# node child from the PHYSICAL releases/<name>/ path, so the tsx branch of the
# pattern matches only while the tsx parent is alive; a run whose tsx parent
# died is invisible here. The PRIMARY guard is the slot's scraper locks the
# deploy itself takes with SET NX right after the step-2 check
# (acquire_deploy_scraper_locks): a wake that starts during the deploy
# lock-skips on its own, whatever its argv looks like. Matching on the wake's
# /proc/<pid>/environ was considered and not added: the lock already covers
# the case, and environ is unreadable for other users' processes.
cron_wake_pattern() {
  printf '%s/(scripts/[s]craper-wake[.]sh|[^ ]*node_modules/[t]sx/dist/)' "$CURRENT_LINK"
}

# Prints the pids (space-separated, possibly empty) of live cron-launched wakes
# of this slot. Returns 2 when pgrep is missing or errors: the state is then
# UNKNOWABLE and every caller treats it as "maybe alive" (keeping a lock costs
# at most its TTL of idle wakes; deleting a live run's lock runs two cycles).
# #1259: which re-check is asking (build | venv | migrations); set by
# wait_for_no_live_cron_wake. Only the dry-run seam below reads it.
LIVE_RUN_CHECKPOINT=""
live_cron_wake_pids() {
  if (( DRY_RUN )); then
    # Test seams (dry-run only): UNKNOWABLE simulates pgrep missing/failing;
    # DEPLOY_DRYRUN_CRON_WAKE_AT=<checkpoint> makes the wake visible only at
    # that one checkpoint (a wake that STARTS mid-build).
    if [ "${DEPLOY_DRYRUN_CRON_WAKE_PIDS:-}" = "UNKNOWABLE" ]; then
      return 2
    fi
    if [ -n "${DEPLOY_DRYRUN_CRON_WAKE_AT:-}" ] && [ "$DEPLOY_DRYRUN_CRON_WAKE_AT" != "$LIVE_RUN_CHECKPOINT" ]; then
      return 0
    fi
    printf '%s' "${DEPLOY_DRYRUN_CRON_WAKE_PIDS:-}"
    return 0
  fi
  # DEPLOY_PGREP_BIN: test seam only (deploy-linux.test.sh case 30p points it
  # at a missing path); the box always uses pgrep from PATH (procps).
  local pgrep_bin="${DEPLOY_PGREP_BIN:-pgrep}"
  if ! command -v "$pgrep_bin" >/dev/null 2>&1; then
    return 2
  fi
  local pattern raw rc=0 pid out=""
  pattern="$(cron_wake_pattern)"
  raw="$("$pgrep_bin" -f "$pattern" 2>/dev/null)" || rc=$?
  if [ "$rc" -gt 1 ]; then
    return 2
  fi
  for pid in $raw; do
    if [ "$pid" != "$$" ] && [ "$pid" != "${BASHPID:-$$}" ]; then
      out="${out:+$out }$pid"
    fi
  done
  printf '%s' "$out"
  return 0
}

wait_for_scraper_idle() {
  local waited=0 status
  while true; do
    status="$(pm2_app_status "$PM2_SCRAPER_APP")"
    if [ "$status" != "online" ]; then
      log "Scraper ($PM2_SCRAPER_APP) status='$status' — not mid-cycle, safe to build."
      break
    fi
    if [ "$waited" -ge "$MUTEX_MAX_WAIT" ]; then
      fatal "scraper ($PM2_SCRAPER_APP) still 'online' (mid-cycle) after ${MUTEX_MAX_WAIT}s — refusing to build."
    fi
    log "Scraper cycle in flight (status=online) — waiting ${MUTEX_POLL}s (${waited}/${MUTEX_MAX_WAIT}s elapsed)..."
    sleep "$MUTEX_POLL"
    waited=$((waited + MUTEX_POLL))
  done

  # #1241/#1259: then the cron-launched wakes of this slot, on the same bounded
  # budget, and at the bound the deploy REFUSES (see wait_for_no_live_cron_wake).
  wait_for_no_live_cron_wake build
}

# #1259: a deploy never mutates what a LIVE old run of the slot depends on.
# Before #1259 the wait above only WARNED at the bound and went on to swap the
# shared per-slot venv under the old run (6.5), run migrations under old code
# still writing (7 — a rename or drop breaks it), and a keep-N prune could
# delete the release dir it runs from (12). Failing closed is cheap: a staging
# window simply runs again at its next slot and a manual re-dispatch is one
# command; prod is owner-run and a corrupted live run is not cheap. It is
# called at step 2 (before pm2 stop and ANY mutation) and re-checked right
# before the venv swap and the migrations, because cron fires a new wake every
# 30 min and a build takes ~15. Unknowable liveness (pgrep missing/failing)
# refuses too. DEPLOY_ALLOW_LIVE_RUN=1 is the only way past, logged loudly.
refuse_or_override_live_run() {
  local step="$1" why="$2"
  if [ "${DEPLOY_ALLOW_LIVE_RUN:-0}" = "1" ]; then
    warn "DEPLOY_ALLOW_LIVE_RUN=1: PROCEEDING to step '$step' of slot $SLOT although a cron-launched scraper run may be live ($why). It may see the venv swapped, the schema migrated and its cycle locks kept; its release dir is still never pruned."
    return 0
  fi
  # Round 2 (MINOR): what has already been touched depends on the step. At
  # 'build' and 'cycle-lock' nothing shared has changed; at 'venv' the new
  # release is built but the shared venv is not yet swapped; at 'migrations'
  # the per-slot venv HAS already been swapped (step 6.5) under the live run.
  local done_so_far
  case "$step" in
    migrations)
      done_so_far="The shared per-slot venv $PYTHON_VENV_DIR HAS ALREADY been swapped for this release (step 6.5); no migration ran, no flip, no prune ('current' still serves the old release). The live run spawns python from the swapped venv until it exits."
      ;;
    venv)
      done_so_far="The new release was built but nothing shared was touched: no venv swap, no migration, no flip, no prune ('current' still serves the old release)."
      ;;
    *)
      done_so_far="Nothing shared was touched: no venv swap, no migration, no flip, no prune ('current' still serves the old release)."
      ;;
  esac
  fatal "refusing to deploy slot $SLOT: a cron-launched scraper run of this slot is live before step '$step' ($why; match: pgrep -af '$(cron_wake_pattern)'). $done_so_far Re-run the deploy once that run exits (a staging window retries at its next slot), or set DEPLOY_ALLOW_LIVE_RUN=1 to proceed anyway."
}

wait_for_no_live_cron_wake() {
  local step="$1" waited=0 pids
  LIVE_RUN_CHECKPOINT="$step"
  while true; do
    if ! pids="$(live_cron_wake_pids)"; then
      refuse_or_override_live_run "$step" "liveness unknowable: pgrep missing or failed"
      return 0
    fi
    if [ -z "$pids" ]; then
      log "No cron-launched scraper wake of slot $SLOT running ($(cron_wake_pattern)) — safe to proceed to: $step."
      return 0
    fi
    if [ "$waited" -ge "$MUTEX_MAX_WAIT" ]; then
      refuse_or_override_live_run "$step" "pids: $pids, still running after ${MUTEX_MAX_WAIT}s"
      return 0
    fi
    log "Cron-launched scraper wake of slot $SLOT in flight (pids: $pids) — waiting ${MUTEX_POLL}s before step '$step' (${waited}/${MUTEX_MAX_WAIT}s elapsed)..."
    sleep "$MUTEX_POLL"
    waited=$((waited + MUTEX_POLL))
  done
}

pm2_app_status() {
  local app="$1"
  if (( DRY_RUN )); then
    printf '%s' "${DEPLOY_DRYRUN_SCRAPER_STATUS:-stopped}"
    return 0
  fi
  pm2 jlist 2>/dev/null | node -e '
    const apps = JSON.parse(require("fs").readFileSync(0, "utf8"));
    const app = apps.find((a) => a.name === process.argv[1]);
    process.stdout.write(app ? app.pm2_env.status : "absent");
  ' "$app" 2>/dev/null || printf 'absent'
}

# wait_for_scraper_idle runs in both real and dry-run modes — pm2_app_status
# branches on DRY_RUN internally (returning $DEPLOY_DRYRUN_SCRAPER_STATUS, so
# scripts/tests/deploy-linux.test.sh can exercise the "cycle in flight ->
# wait -> timeout -> refuse to build" path without a real box). Only the
# actual `pm2 stop` call is skipped in dry-run.
wait_for_scraper_idle
if (( DRY_RUN )); then
  log "[dry-run] skipping real 'pm2 stop $PM2_SCRAPER_APP'"
else
  log "Stopping scraper ($PM2_SCRAPER_APP) for the build+flip window"
  pm2 stop "$PM2_SCRAPER_APP" >/dev/null 2>&1 || warn "pm2 stop $PM2_SCRAPER_APP: not running / not found (ok on first deploy)"
fi

# W-176 (staging 2026-09-05 21:25-22:39Z, four deploys that night): `pm2
# stop` above can stop the scraper MID-CYCLE, but the two Redis locks the
# scraper process holds survive the stop with their TTLs intact:
#   - `scraper:cycle`             (CYCLE_LOCK_RESOURCE, scraper/src/index.ts)
#   - `filing-auto-persist:cycle` (FILING_EXTRACTION_LOCK_KEY,
#     scraper/src/services/document-cycle.ts — 45-minute TTL)
# `DistributedLock` (scraper/src/utils/distributed-lock.ts) stores these
# under `lock:resource:<resourceId>`, and (#151) every Redis client carries
# the slot prefix derived from the scraper's database, so the real keys are
# `<slot>:lock:resource:scraper:cycle` and
# `<slot>:lock:resource:filing-auto-persist:cycle` (slot = prod | staging).
# Before #151 both slots shared the unprefixed keys on ONE Redis, so a staging
# deploy here could delete a lock a live PROD cycle held.
# The cross-slot extractor exclusion is NOT a Redis key and is not touched
# here: it is the fcntl file lock /var/www/ipodhan/shared/extractor.lock
# (scraper/scripts/box_lock.py, W-178c), which the kernel releases when the
# holding python process exits.
# The next 1-2 cycles then log "previous cycle still running" / "lock
# already held by another cycle" and exit without doing any work, losing up
# to 45 minutes of staging evidence per deploy.
#
# Safety: the web app never touches these keys; their holders are scraper
# runs of this slot. The pm2 app is one of them and is stopped immediately
# above (this is called AFTER the real `pm2 stop`). But #1241: scheduled runs
# are cron-launched wakes ($CURRENT_LINK/scripts/scraper-wake.sh), which pm2
# never sees, and the lock value is a UUID that cannot name its owner. So,
# right before touching any key, this asks live_cron_wake_pids: a live wake
# of this slot means its cycle may hold the lock -> release NOTHING (the run
# frees its own locks on exit; a crashed one's expire on TTL). Only with no
# live scraper process of this slot is a held lock stale, and then it is
# released with a line naming the stale owner token. An unknowable answer
# (no pgrep) keeps the locks too.
#
# Fail-safe throughout: this must never fail the deploy. Every redis-cli
# call is `|| true`, a missing redis-cli or REDIS_URL just warns and
# returns 0, and the function itself always returns 0.
release_scraper_cycle_locks() {
  if (( DRY_RUN )); then
    log "[dry-run] skipping scraper cycle-lock release (scraper:cycle, filing-auto-persist:cycle)"
    return 0
  fi

  if ! command -v redis-cli >/dev/null 2>&1; then
    warn "release_scraper_cycle_locks: redis-cli not found; cycle locks left to expire"
    return 0
  fi

  # Same env-file read pattern used elsewhere in this script (e.g. the
  # ENABLE_* flag summary below) — the scraper's own REDIS_URL, so staging
  # vs prod's different Redis DB index (the URL's /N path suffix) is
  # honoured automatically; scraper/src/config.ts passes REDIS_URL straight
  # through to ioredis the same way.
  local redis_url
  redis_url="$(grep -E '^REDIS_URL=' "$SCRAPER_ENV_FILE" 2>/dev/null | tail -n1 | cut -d= -f2- || true)"
  redis_url="${redis_url%\"}"; redis_url="${redis_url#\"}"
  redis_url="${redis_url%\'}"; redis_url="${redis_url#\'}"
  if [ -z "$redis_url" ]; then
    warn "release_scraper_cycle_locks: REDIS_URL not found in $SCRAPER_ENV_FILE; cycle locks left to expire"
    return 0
  fi

  # #151: the same slot prefix the scraper process derives from ITS database
  # (read from the same env file), cross-checked against the slot being
  # deployed. No derivable prefix -> release nothing (never an unprefixed
  # key, which would be the other slot's lock or nobody's).
  if ! command -v redis_slot_prefix >/dev/null 2>&1; then
    warn "release_scraper_cycle_locks: scripts/lib/redis-slot-prefix.sh not loaded; cycle locks left to expire"
    return 0
  fi
  if ! command -v redis_cli_run_env >/dev/null 2>&1; then
    warn "release_scraper_cycle_locks: scripts/lib/redis-cli-auth.sh not loaded; cycle locks left to expire"
    return 0
  fi
  # #1137: the scraper's REDIS_DB, applied as its ioredis client applies it
  # (redis_cli_run_env: the URL's /N wins, REDIS_DB only when it has none).
  local redis_db
  redis_db="$(redis_slot_env_value "$SCRAPER_ENV_FILE" REDIS_DB)"
  local key_prefix db_url db_host db_password db_name
  db_url="$(redis_slot_env_value "$SCRAPER_ENV_FILE" DATABASE_URL)"
  db_host="$(redis_slot_env_value "$SCRAPER_ENV_FILE" DATABASE_HOST)"
  db_password="$(redis_slot_env_value "$SCRAPER_ENV_FILE" DATABASE_PASSWORD)"
  db_name="$(redis_slot_env_value "$SCRAPER_ENV_FILE" DATABASE_NAME)"
  if ! key_prefix="$(redis_slot_prefix "$db_url" "$db_host" "$db_password" "$db_name" "${SLOT:-}" 2>&1)"; then
    warn "release_scraper_cycle_locks: cannot derive the Redis slot prefix from $SCRAPER_ENV_FILE (${key_prefix}); cycle locks left to expire"
    return 0
  fi

  # #1241: never release a lock a live cron-launched run of this slot holds.
  local live_pids
  if ! live_pids="$(live_cron_wake_pids)"; then
    warn "release_scraper_cycle_locks: cannot list cron-launched scraper wakes of slot ${SLOT:-?} (pgrep missing or failed); a live run may hold them, so cycle locks left to expire"
    return 0
  fi
  if [ -n "$live_pids" ]; then
    log "release_scraper_cycle_locks: cron-launched scraper wake of slot ${SLOT:-?} still running (pids: $live_pids; $(cron_wake_pattern)); its cycle may hold the locks, so none released (the run frees them on exit)"
    return 0
  fi

  local key value ttl released=0
  # The scraper runs under pm2 with --cron-restart=$SCRAPER_CRON -- a fresh cycle can
  # start (and take a NEW lock with a NEW token) in the window between our
  # GET and our DEL. A plain DEL after GET would then delete a lock we never
  # read, releasing a cycle that is actually still running. EVAL makes the
  # read-then-delete atomic and conditional: only delete if the value is
  # STILL the exact token we just read.
  # #719 (round 1): `redis-cli -t 3` is not a real redis-cli flag in ANY
  # version (no client-side connection timeout by that name exists) - on the
  # box's actual redis-cli (7.0.15) it is refused before a connection is even
  # attempted ("Unrecognized option ... '-t'"), so every GET here always
  # returned empty and this function has silently released 0 locks on
  # every deploy since it was written, regardless of whether a lock was
  # actually held. `timeout` bounds the same 3s window from the outside
  # instead (this script already requires GNU coreutils timeout elsewhere).
  # #719 (round 2): `-u "$redis_url"` handed redis-cli a URL whose userinfo
  # is `:<pw>` (password only, no username — every IPODhan REDIS_URL), which
  # redis-cli parses as an EMPTY username rather than "no username", so it
  # authenticated as ACL user "" and failed WRONGPASS/NOAUTH on every call.
  # redis_cli_run (scripts/lib/redis-cli-auth.sh) parses the URL itself and
  # never passes -u.
  for key in "${key_prefix}lock:resource:scraper:cycle" "${key_prefix}lock:resource:filing-auto-persist:cycle"; do
    value="$(redis_cli_run_env 3 "$redis_url" "$redis_db" GET "$key" 2>/dev/null || true)"
    if [ -z "$value" ]; then
      log "release_scraper_cycle_locks: $key not held"
      continue
    fi
    # #1259 round 2: never the deploy's own lock (acquire_deploy_scraper_locks).
    if [ -n "${DEPLOY_LOCK_TOKEN:-}" ] && [ "$value" = "$DEPLOY_LOCK_TOKEN" ]; then
      log "release_scraper_cycle_locks: $key is held by this deploy (token=$value); kept"
      continue
    fi
    ttl="$(redis_cli_run_env 3 "$redis_url" "$redis_db" TTL "$key" 2>/dev/null || true)"
    log "release_scraper_cycle_locks: $key stale: owner token=$value has no live scraper process in slot ${SLOT:-?} (pm2 app stopped, no cron-launched wake running)"
    log "release_scraper_cycle_locks: releasing $key (held: ${ttl}s remaining)"
    local eval_result
    eval_result="$(redis_cli_run_env 3 "$redis_url" "$redis_db" EVAL       "if redis.call('get',KEYS[1])==ARGV[1] then return redis.call('del',KEYS[1]) else return 0 end"       1 "$key" "$value" 2>/dev/null || true)"
    if [ "$eval_result" = "1" ]; then
      released=$((released + 1))
    else
      log "release_scraper_cycle_locks: $key token changed, not released"
    fi
  done
  log "release_scraper_cycle_locks: cycle locks released: $released"
  return 0
}
release_scraper_cycle_locks || true

# #1259 round 2 (Tier A review): the deploy HOLDS the slot's scraper locks for
# its whole mutation window. The pgrep re-checks alone left a seconds-wide race
# (a wake that starts right after a check) and did not cover the venv install
# or the migrations while they ran. So, right after the step-2 "no live wake"
# check, pm2 stop and the stale-lock release above, the deploy takes the SAME
# Redis keys the wake reads and the scraper takes (DistributedLock's
# `lock:resource:<resource>`, slot-prefixed per #151; scraper-wake.sh reads
# scraper:cycle for data/closed/opening and scraper:live for live/price) with
# SET NX, a deploy-owned token and a TTL longer than a deploy. A wake that
# starts during the deploy then logs "wake-skipped" and exits on its own; a
# scraper that got past the wake's GET loses its own SET NX and exits.
# SET NX failing means a run of this slot holds the lock right now: that is
# the refuse path (DEPLOY_ALLOW_LIVE_RUN=1 proceeds without that key). Redis
# answering neither OK nor nil is unknowable and refuses too. Missing
# configuration (no redis-cli, no REDIS_URL, no slot prefix) takes no lock and
# says so; the pgrep re-checks are then the only guard, as before round 2.
# Released by compare-and-delete on the token: before restart_pm2 on the
# success path (so the post-deploy wake is not skipped) and first thing in the
# EXIT trap otherwise. A key whose value is no longer our token (expired and
# retaken) is left alone.
DEPLOY_SCRAPER_LOCK_RESOURCES=("scraper:cycle" "scraper:live")
DEPLOY_LOCK_TTL_SECONDS="${DEPLOY_SCRAPER_LOCK_TTL_SECONDS:-2700}"
DEPLOY_LOCK_TOKEN=""
DEPLOY_LOCK_REDIS_URL=""
DEPLOY_LOCK_REDIS_DB=""
DEPLOY_HELD_LOCK_KEYS=()

acquire_deploy_scraper_locks() {
  if (( DRY_RUN )); then
    # Test seam (dry-run only): DEPLOY_DRYRUN_SCRAPER_LOCK=held models a run
    # that took scraper:cycle after the step-2 check.
    if [ "${DEPLOY_DRYRUN_SCRAPER_LOCK:-}" = "held" ]; then
      refuse_or_override_live_run cycle-lock "lock ${SLOT}:lock:resource:scraper:cycle held by token=dryrun-run (dry-run seam)"
      return 0
    fi
    log "[dry-run] would take this slot's scraper locks (${DEPLOY_SCRAPER_LOCK_RESOURCES[*]}) with SET NX EX ${DEPLOY_LOCK_TTL_SECONDS} for the deploy"
    DEPLOY_HELD_LOCK_KEYS=("dry-run")
    return 0
  fi
  local no_lock="no deploy lock taken; the pgrep re-checks before the venv swap and the migrations are the only guard"
  if ! command -v redis-cli >/dev/null 2>&1; then
    warn "acquire_deploy_scraper_locks: redis-cli not found; $no_lock"
    return 0
  fi
  if ! command -v redis_slot_prefix >/dev/null 2>&1 || ! command -v redis_cli_run_env >/dev/null 2>&1; then
    warn "acquire_deploy_scraper_locks: redis helper libs not loaded; $no_lock"
    return 0
  fi
  local redis_url redis_db key_prefix
  redis_url="$(redis_slot_env_value "$SCRAPER_ENV_FILE" REDIS_URL)"
  # #1137: same db selection as the scraper's client (redis_cli_run_env).
  redis_db="$(redis_slot_env_value "$SCRAPER_ENV_FILE" REDIS_DB)"
  if [ -z "$redis_url" ]; then
    warn "acquire_deploy_scraper_locks: REDIS_URL not found in $SCRAPER_ENV_FILE; $no_lock"
    return 0
  fi
  if ! key_prefix="$(redis_slot_prefix "$(redis_slot_env_value "$SCRAPER_ENV_FILE" DATABASE_URL)" \
      "$(redis_slot_env_value "$SCRAPER_ENV_FILE" DATABASE_HOST)" \
      "$(redis_slot_env_value "$SCRAPER_ENV_FILE" DATABASE_PASSWORD)" \
      "$(redis_slot_env_value "$SCRAPER_ENV_FILE" DATABASE_NAME)" "${SLOT:-}" 2>&1)"; then
    warn "acquire_deploy_scraper_locks: cannot derive the Redis slot prefix ($key_prefix); $no_lock"
    return 0
  fi
  DEPLOY_LOCK_REDIS_URL="$redis_url"
  DEPLOY_LOCK_REDIS_DB="$redis_db"
  DEPLOY_LOCK_TOKEN="deploy:${SLOT:-?}:${RELEASE_NAME:-?}:$$"
  local res key out holder ttl
  for res in "${DEPLOY_SCRAPER_LOCK_RESOURCES[@]}"; do
    key="${key_prefix}lock:resource:$res"
    if ! out="$(redis_cli_run_env 5 "$redis_url" "$redis_db" SET "$key" "$DEPLOY_LOCK_TOKEN" NX EX "$DEPLOY_LOCK_TTL_SECONDS" 2>&1)"; then
      refuse_or_override_live_run cycle-lock "cannot take $key, lock state unknowable: redis-cli failed: ${out:-no output}"
      continue
    fi
    if [ "$out" = "OK" ]; then
      DEPLOY_HELD_LOCK_KEYS+=("$key")
      log "Took $key for this deploy (token=$DEPLOY_LOCK_TOKEN, TTL ${DEPLOY_LOCK_TTL_SECONDS}s): a wake of slot ${SLOT:-?} that starts now lock-skips until the deploy releases it."
    elif [ -z "$out" ]; then
      holder="$(redis_cli_run_env 3 "$redis_url" "$redis_db" GET "$key" 2>/dev/null || true)"
      ttl="$(redis_cli_run_env 3 "$redis_url" "$redis_db" TTL "$key" 2>/dev/null || true)"
      refuse_or_override_live_run cycle-lock "lock $key held by token=${holder:-?} (${ttl:-?}s left): a scraper run of this slot holds it"
    else
      refuse_or_override_live_run cycle-lock "cannot take $key, lock state unknowable: redis-cli said: $out"
    fi
  done
  return 0
}

release_deploy_scraper_locks() {
  [ "${#DEPLOY_HELD_LOCK_KEYS[@]}" -gt 0 ] || return 0
  if (( DRY_RUN )); then
    log "[dry-run] would release this deploy's scraper locks (compare-and-delete on the deploy token)"
    DEPLOY_HELD_LOCK_KEYS=()
    return 0
  fi
  local key result
  for key in "${DEPLOY_HELD_LOCK_KEYS[@]}"; do
    result="$(redis_cli_run_env 3 "$DEPLOY_LOCK_REDIS_URL" "$DEPLOY_LOCK_REDIS_DB" EVAL "if redis.call('get',KEYS[1])==ARGV[1] then return redis.call('del',KEYS[1]) else return 0 end" 1 "$key" "$DEPLOY_LOCK_TOKEN" 2>/dev/null || true)"
    if [ "$result" = "1" ]; then
      log "Released $key (deploy token $DEPLOY_LOCK_TOKEN)"
    else
      warn "release_deploy_scraper_locks: $key no longer holds this deploy's token (expired or retaken); left alone"
    fi
  done
  DEPLOY_HELD_LOCK_KEYS=()
  return 0
}

# #151 round 1 (finding 3): the slot namespace moved every cache key from
# `ipo:slug:x` to `prod:ipo:slug:x` / `staging:ipo:slug:x`. An AUTO-ROLLBACK
# restarts OLD code, which reads the old UNPREFIXED keys again - and those
# were frozen when the new code took over (no writer, no invalidation since),
# some up to 7 days from expiry and some with no TTL at all. Served as-is they
# would show readers data from before the flip. So the rollback deletes the
# unprefixed CACHE keys first; the old code then misses and reads the DB.
#
# Scope, deliberately narrow:
#   - only the top-level namespaces of web/lib/cache/cache-keys.ts and
#     packages/shared/src/cache/cache-keys.ts (pinned by deploy-linux.test.sh
#     case 30k parity, so a new namespace there fails CI until listed here);
#   - SCAN (`redis-cli --scan --pattern`), never KEYS, which blocks Redis;
#   - never a `lock:` key, never a slot-prefixed (`prod:`, `staging:`,
#     `db-*:`) key, and never a non-cache STATE key that
#     happens to share a cache namespace (LEGACY_NON_CACHE_KEY_PATTERNS).
# Deleting a cache key can only cause a cache miss (the reader falls back to
# the database), so this is safe even while the other slot is live.
# Fail-safe like release_scraper_cycle_locks: never fails the rollback.
LEGACY_CACHE_KEY_NAMESPACES="admin anchor calendar details documents financial financials gmp ipo ipos listing peers pipeline protection reference registrar registrars review reviews score subscription"
LEGACY_NON_CACHE_KEY_PATTERNS="subscription:suppressed-cycles:*"
clear_legacy_unprefixed_cache_keys() {
  if (( DRY_RUN )); then
    log "[dry-run] would clear legacy unprefixed cache keys (namespaces: $LEGACY_CACHE_KEY_NAMESPACES)"
    return 0
  fi
  if ! command -v redis-cli >/dev/null 2>&1; then
    warn "clear_legacy_unprefixed_cache_keys: redis-cli not found; the rolled-back release may serve pre-flip cache entries until they expire"
    return 0
  fi
  if ! command -v redis_cli_prepare_auth >/dev/null 2>&1; then
    warn "clear_legacy_unprefixed_cache_keys: scripts/lib/redis-cli-auth.sh not loaded; the rolled-back release may serve pre-flip cache entries until they expire"
    return 0
  fi
  # The web app is the cache's reader, so its REDIS_URL / REDIS_DB decide
  # which Redis db is cleaned; the scraper env is only a fallback.
  # Same env-file read pattern as release_scraper_cycle_locks (last value,
  # quotes stripped); self-contained so it works without the slot helper.
  _legacy_env_value() {
    local v
    v="$(grep -E "^$2=" "$1" 2>/dev/null | tail -n1 | cut -d= -f2- || true)"
    v="${v%\"}"; v="${v#\"}"
    v="${v%\'}"; v="${v#\'}"
    printf '%s' "$v"
  }
  local redis_url redis_db
  redis_url="$(_legacy_env_value "$WEB_ENV_FILE" REDIS_URL)"
  redis_db="$(_legacy_env_value "$WEB_ENV_FILE" REDIS_DB)"
  if [ -z "$redis_url" ]; then
    # #1137: URL and db come from the SAME file, as one process would see them.
    redis_url="$(_legacy_env_value "$SCRAPER_ENV_FILE" REDIS_URL)"
    redis_db="$(_legacy_env_value "$SCRAPER_ENV_FILE" REDIS_DB)"
  fi
  if [ -z "$redis_url" ]; then
    warn "clear_legacy_unprefixed_cache_keys: REDIS_URL not found in $WEB_ENV_FILE or $SCRAPER_ENV_FILE; pre-flip cache entries left to expire"
    return 0
  fi
  # #719: never `-u "$redis_url"` — see release_scraper_cycle_locks above for
  # the empty-username defect this replaces. redis_cli_prepare_auth parses
  # the URL into REDIS_CLI_HOST/PORT/USER/DB/PASSWORD.
  # #1137: REDIS_DB is applied the way the web app's ioredis client applies
  # it - only when the URL names no db (the URL's /N wins). It used to
  # OVERRIDE the URL's db here, the opposite of the app, so a URL /1 with
  # REDIS_DB=3 cleaned db 3 while the web app read db 1.
  if ! redis_cli_prepare_auth "$redis_url" "$redis_db"; then
    warn "clear_legacy_unprefixed_cache_keys: could not parse REDIS_URL / REDIS_DB; pre-flip cache entries left to expire"
    return 0
  fi
  local -a rc=(redis-cli -h "$REDIS_CLI_HOST" -p "$REDIS_CLI_PORT")
  [ -n "$REDIS_CLI_USER" ] && rc+=(--user "$REDIS_CLI_USER")
  [ -n "$REDIS_CLI_DB" ] && rc+=(-n "$REDIS_CLI_DB")
  # Round 1 review, MAJOR 2: REDIS_CLI_PASSWORD is NEVER exported (see
  # redis-cli-auth.sh) — this function runs on the AUTO-ROLLBACK path,
  # before rollback_start_web and the EXIT trap's resume_scraper start pm2
  # apps from this SAME shell, and an exported secret would ride into their
  # environment (`pm2 env <id>`). Pass it only to each redis-cli child via
  # `env`, never as a shell-wide export.
  local -a auth_env=()
  [ -n "$REDIS_CLI_PASSWORD" ] && auth_env=(REDISCLI_AUTH="$REDIS_CLI_PASSWORD")

  local ns key scanned=0 skipped=0 cleared=0 batch_out
  local found; found="$(mktemp)"
  for ns in $LEGACY_CACHE_KEY_NAMESPACES; do
    timeout 120 env "${auth_env[@]}" "${rc[@]}" --scan --pattern "${ns}:*" 2>/dev/null >> "$found" || true
  done
  local todelete; todelete="$(mktemp)"
  while IFS= read -r key; do
    [ -n "$key" ] || continue
    scanned=$((scanned + 1))
    case "$key" in
      lock:*|prod:*|staging:*|db-*) skipped=$((skipped + 1)); continue ;;
    esac
    # shellcheck disable=SC2254
    local state_pat is_state=0
    for state_pat in $LEGACY_NON_CACHE_KEY_PATTERNS; do
      case "$key" in $state_pat) is_state=1 ;; esac
    done
    if [ "$is_state" = 1 ]; then skipped=$((skipped + 1)); continue; fi
    printf '%s\n' "$key" >> "$todelete"
  done < <(sort -u "$found")
  # UNLINK in batches of 100 (non-blocking delete); each call prints how many
  # of its keys existed.
  local -a batch=()
  while IFS= read -r key; do
    batch+=("$key")
    if [ "${#batch[@]}" -ge 100 ]; then
      batch_out="$(timeout 10 env "${auth_env[@]}" "${rc[@]}" UNLINK "${batch[@]}" 2>/dev/null || true)"
      [[ "$batch_out" =~ ^[0-9]+$ ]] && cleared=$((cleared + batch_out))
      batch=()
    fi
  done < "$todelete"
  if [ "${#batch[@]}" -gt 0 ]; then
    batch_out="$(timeout 10 env "${auth_env[@]}" "${rc[@]}" UNLINK "${batch[@]}" 2>/dev/null || true)"
    [[ "$batch_out" =~ ^[0-9]+$ ]] && cleared=$((cleared + batch_out))
  fi
  rm -f "$found" "$todelete"
  log "clear_legacy_unprefixed_cache_keys: scanned $scanned, skipped $skipped (lock/slot/state), legacy unprefixed cache keys cleared: $cleared"
  return 0
}

# Defined ABOVE resume_scraper on purpose: the EXIT trap below is armed before the build and an early
# refusal (lock held, cycle in flight) runs it while every function defined further down is still
# unregistered (bash defines a function only when execution reaches it). resume_scraper needs these two to find
# the release to resume against; without them it logged 'read_current_link: command not found' and left the
# scraper stopped (staging run 49194625510, 14 Dec 2026).
# T-262: factored out of read_current_link() so collect_live_release_dirs()
# can resolve ANY slot's current-link, not just this invocation's own.
resolve_link_target() {
  local link="$1"
  if [ -L "$link" ]; then
    readlink "$link"
  elif [ -f "$link" ]; then
    cat "$link"
  fi
}

read_current_link() {
  resolve_link_target "$CURRENT_LINK"
}

# A single trap resumes the scraper on ANY exit path (success, rollback, or a
# hard failure before the flip) — it is never left stopped by this script.
SCRAPER_RESUME_TARGET="prev" # 'new' set once the flip to the new release lands
resume_scraper() {
  if (( DRY_RUN )); then
    log "[dry-run] would resume scraper ($PM2_SCRAPER_APP) against '$SCRAPER_RESUME_TARGET' release"
    return 0
  fi
  local target_dir
  if [ "$SCRAPER_RESUME_TARGET" = "new" ]; then
    target_dir="$RELEASE_DIR"
  else
    target_dir="$(read_current_link || true)"
  fi
  if [ -z "$target_dir" ] || [ ! -d "$target_dir" ]; then
    warn "resume_scraper: no valid release dir to resume against ($target_dir) — scraper stays stopped, investigate."
    return 0
  fi
  log "Resuming scraper ($PM2_SCRAPER_APP) from $target_dir"
  # W-111 round 2: an ENOENT spawn (PYTHON_BIN set but the file missing) is
  # a visible extraction failure in the scraper's own logs — but this loud
  # warn here, BEFORE the start, is what tells whoever is watching the
  # deploy log WHY, instead of them discovering it later from a wall of
  # per-document ENOENT errors.
  if [ ! -x "$PYTHON_BIN_PATH" ]; then
    warn "resume_scraper: PYTHON_BIN=$PYTHON_BIN_PATH — venv missing or not executable; starting the scraper anyway with PYTHON_BIN set to this nonexistent path (an ENOENT spawn is the visible signal — never silently falling back to system python)."
  fi
  # Preflight here too. I previously argued this path was exempt because it
  # resumes a PREVIOUSLY-BUILT release - but SCRAPER_RESUME_TARGET is set to
  # "new" at the atomic flip (line ~1724), BEFORE restart_pm2 runs, so a deploy
  # that aborts between the flip and the restart resumes against $RELEASE_DIR
  # with nothing having checked it. That is the green-deploy-dead-scraper case
  # by another route, and the exemption argument was simply too broad.
  #
  # It does NOT fatal() here: this runs from the EXIT trap, where the deploy is
  # already failing or finishing, and calling fatal() would replace the real
  # exit code with this one and mask why the deploy failed. A loud warn is the
  # right level - the deploy's own outcome is already non-zero on that path,
  # and restart_pm2's preflight is what gates the SUCCESS path.
  #
  # #1007/#804 fix: this trap can fire before the script has been read down to
  # preflight_scraper_wake()'s own definition (bash only registers a function
  # when execution reaches its `name() {` line — a build failure early in the
  # script fires this EXIT trap while that line, and install_scraper_cron's
  # and install_staging_window_cron's, are still below the point execution
  # ever reached). Calling an undefined function is "command not found", not a
  # false return, so the old `if ! preflight_scraper_wake ...; then warn` never
  # even reached the warn — it left the OS cron pointed at whichever release
  # was already current, silently. `declare -F` guards every call the same way
  # for all three functions, so a genuinely early failure degrades to an
  # accurate warn instead of a spurious shell error.
  #
  # It also runs the call in a subshell `( … )`: preflight_scraper_wake calls
  # fatal() internally (an `exit 1`), which — called directly, not in a
  # subshell — exits the WHOLE script from inside this EXIT trap and replaces
  # the deploy's real exit code with 1 (#804). The subshell contains that
  # exit to just the subshell; `if !` then sees its non-zero return and takes
  # the warn branch the comment above always intended.
  # A release built before the wake wrapper existed (prod ea16ccca, 2026-12-13, run 49115672039:
  # the failed deploy deleted the pm2 app, then "Script not found: .../scripts/scraper-wake.sh",
  # and production data stopped refreshing until the app was started again by hand). Such a
  # release registered its scraper in pm2 with its own schedule, and pm2 starts a stopped app
  # on that schedule. So the app is left exactly as it is: not deleted, not started here.
  if [ ! -f "$target_dir/scripts/scraper-wake.sh" ]; then
    if pm2 describe "$PM2_SCRAPER_APP" >/dev/null 2>&1; then
      log "Scraper ($PM2_SCRAPER_APP) left as registered: $target_dir has no scripts/scraper-wake.sh, so its own pm2 schedule starts the next cycle"
    else
      warn "resume_scraper: $target_dir has no scripts/scraper-wake.sh and $PM2_SCRAPER_APP is not registered in pm2 - the scraper is NOT scheduled. Register it the way that release's own scripts/deploy-linux.sh resume_scraper() does."
    fi
    return 0
  fi
  if declare -F preflight_scraper_wake >/dev/null; then
    if ! ( preflight_scraper_wake "$target_dir/scripts/scraper-wake.sh" ) 2>&1; then
      warn "resume_scraper: the wake wrapper cannot run from $target_dir — the scraper will NOT wake. See the FATAL line above; fix the box before relying on this release."
    fi
  else
    warn "resume_scraper: preflight_scraper_wake is not defined yet at this point in the script (the deploy failed before reaching its definition) — skipping the wake preflight; the OS cron still points at whichever release was already current."
  fi
  pm2 delete "$PM2_SCRAPER_APP" >/dev/null 2>&1 || true
  # T-327 P2-7: TZ=UTC is explicit at every pm2 start — pm2 captures the
  # invoking shell's env at start time and pins it for restarts/reload, so
  # this is the one place that actually reaches the running process (the
  # retired ecosystem.config.js TZ:'UTC' is never read on this Linux path).
  # W-111/W-112: PYTHON_BIN pins the auto-persist PDF/OCR extractor to the
  # deploy-managed venv (setup_python_venv() above) instead of whatever
  # `python`/`python3` happens to resolve on PATH.
  # W-178 round 2: default-expand SCRAPER_CRON here (not a bare "$SCRAPER_CRON")
  # — this function's own test isolation (case 9c, deploy-linux.test.sh) sed-
  # extracts JUST this function body and evals it under `set -u` without ever
  # running the top-level SLOT branch (~line 230) that assigns SCRAPER_CRON,
  # so a bare reference is an unbound-variable abort that kills the whole
  # `( cd ... && TZ=UTC ... pm2 start ... )` compound command before pm2 ever
  # runs — the TZ=UTC prefix was never the problem; the line never executed.
  # In production SCRAPER_CRON is always set well before this function is
  # ever called, so the fallback here is dead weight on the real deploy path.
  ( cd "$target_dir/scraper" && TZ=UTC PYTHON_BIN="$PYTHON_BIN_PATH" DEPLOY_SLOT="$SLOT" SCRAPER_WAKE_TRIGGER=deploy pm2 start "$target_dir/scripts/scraper-wake.sh" --name "$PM2_SCRAPER_APP" \
      --no-treekill --kill-timeout 75000 --no-autorestart ) \
    || warn "resume_scraper: pm2 start failed for $PM2_SCRAPER_APP — investigate manually, do not assume it is running."
  # CRITICAL (Tier A review): this path had NO cron install. resume_scraper
  # runs from the EXIT trap on every FAILED deploy and every rollback, so the
  # failure path - the one that matters most - started the wrapper once with
  # --no-autorestart and scheduled nothing: the same total outage as the
  # original defect, reached by a different route. The schedule is re-asserted
  # here against whichever release we actually resumed.
  #
  # #1007: same declare -F guard as preflight_scraper_wake above — a build
  # failure early enough in the script means these two are not defined yet
  # either, so calling them unguarded is "command not found", not a no-op.
  if declare -F install_scraper_cron >/dev/null; then
    install_scraper_cron
  else
    warn "resume_scraper: install_scraper_cron is not defined yet at this point in the script — cron left unchanged; the previous release's schedule remains in effect."
  fi
  if declare -F install_staging_window_cron >/dev/null; then
    install_staging_window_cron # no-op for prod; re-asserts the window line on a staging resume/rollback the same way the scraper wake line is re-asserted above
  else
    warn "resume_scraper: install_staging_window_cron is not defined yet at this point in the script — staging window cron left unchanged."
  fi
}
# Item 01: the EXIT trap now also removes the release directory this
# invocation created when the deploy failed (cleanup_failed_release_dir,
# defined below - bash resolves it at fire time, not at trap-registration
# time). EXIT, not ERR, is the right home: nearly every real abort path in
# this script goes through fatal() (an explicit `exit 1`) or an
# `if ! step; then fatal ...` shape, and NEITHER fires the ERR trap - an
# explicit exit is not an ERR event, and a command failing inside an `if`
# condition is explicitly exempt from ERR/`set -e`. EXIT is the only hook
# that sees every abort. The success path already disarms this trap
# (`trap - EXIT` after the post-flip verification), so a good deploy never
# reaches the cleanup at all. resume_scraper runs FIRST so the scraper is
# started against whatever release survives before anything is removed, and
# both calls are `|| true` so the original exit code is what leaves the
# script (T-321's named-failure line and its exit code are untouched).
on_deploy_exit() {
  local ec=$?
  # A second cancel signal (GitHub sends INT, then TERM, then KILL) must not abort the cleanup between
  # `pm2 delete` and `pm2 start`: the signals are ignored here, not re-trapped.
  trap '' TERM INT HUP
  # A signal can arrive mid-build: stop that build before its release dir is removed below, so it does
  # not keep writing into a deleted path (cleanup_orphan_release_dirs handles it after a hard kill).
  if [ -n "${RELEASE_DIR:-}" ] && [ -f "$RELEASE_DIR/.build.pid" ]; then
    local _bp; _bp="$(cat "$RELEASE_DIR/.build.pid" 2>/dev/null || true)"
    case "$_bp" in ''|*[!0-9]*) ;; *) kill "$_bp" 2>/dev/null || true; sleep 1 ;; esac
  fi
  release_deploy_scraper_locks || true
  resume_scraper || true
  # Defined far below: a refusal before the build reaches this trap without it. No release dir exists
  # yet on that path, so skipping the cleanup is accurate (same guard as preflight_scraper_wake below).
  if declare -F cleanup_failed_release_dir >/dev/null; then cleanup_failed_release_dir || true; fi
  exit "$ec"
}
trap on_deploy_exit EXIT
# A cancelled run (GitHub sends SIGTERM) or a closed terminal must run on_deploy_exit too: bash runs an
# EXIT trap on `exit` but not on a bare signal death, so a cancelled deploy kept the staging scraper
# live lock until its TTL and left the scraper stopped (run 49193764827). TERM is the load-bearing signal
# (a process started with INT ignored cannot trap it). SIGKILL cannot be trapped; the lock TTL covers it.
trap 'exit 143' TERM
trap 'exit 130' INT
trap 'exit 129' HUP
# #1259 round 2: taken here, right after the EXIT trap is armed (and after the
# step-2 check, pm2 stop and the stale-lock release above), so every exit path
# - a refusal below included - releases what was taken and resumes the scraper.
acquire_deploy_scraper_locks

# Atomically point $CURRENT_LINK at $1. `mv` over an existing symlink is a
# single rename(2), so no request ever sees a missing/half-written
# 'current'. Falls back to a plain marker file when the filesystem cannot
# create a symlink (only relevant to --dry-run testing on a non-symlink-
# capable filesystem, e.g. this repo's Windows dev box under MSYS bash —
# the real Linux target always supports native symlinks).
atomic_flip_current() {
  local target="$1"
  if ln -sfn "$target" "$CURRENT_LINK.tmp" 2>/dev/null && [ -L "$CURRENT_LINK.tmp" ]; then
    mv -Tf "$CURRENT_LINK.tmp" "$CURRENT_LINK"
  else
    rm -rf "$CURRENT_LINK.tmp"
    printf '%s\n' "$target" > "$CURRENT_LINK.tmp"
    rm -rf "$CURRENT_LINK"
    mv -f "$CURRENT_LINK.tmp" "$CURRENT_LINK"
    log "[emulated] current -> $target (no native symlink support here)"
  fi
}

# T-262: pruning must never delete a release that is still LIVE somewhere —
# not just "this slot's `current`". A release stays live if (a) ANY slot's
# `current`/`current-<slot>` link still points at it, or (b) a running
# `ipodhan-*` pm2 process's actual cwd is still inside it. (b) is what the
# 2026-08-22 staging 502 chain hit: `current-staging` had already flipped
# forward, but the live process — left pinned to the old release by
# `pm2 reload`'s stale-pin bug (see restart_pm2's comment) — was still
# serving out of a directory that no longer matched `current`, and prune
# deleted it out from under the live process because it only ever checked
# `current`. restart_pm2 is now delete+start (fixing (b) going forward),
# but this check stays as defense in depth against ANY other way a live
# process's cwd could drift from the current-link.
collect_live_release_dirs() {
  local link target
  for link in "$ROOT"/current "$ROOT"/current-*; do
    [ -L "$link" ] || [ -f "$link" ] || continue
    target="$(resolve_link_target "$link")"
    [ -n "$target" ] && printf '%s\n' "$target"
  done

  if (( DRY_RUN )); then
    if [ -n "${DEPLOY_DRYRUN_PM2_RELEASE_DIRS:-}" ]; then
      local d
      local IFS=':'
      for d in $DEPLOY_DRYRUN_PM2_RELEASE_DIRS; do
        printf '%s\n' "$d"
      done
    fi
    return 0
  fi

  pm2 jlist 2>/dev/null | node -e '
    const apps = JSON.parse(require("fs").readFileSync(0, "utf8"));
    for (const a of apps) {
      const name = a && a.name;
      const cwd = a && a.pm2_env && a.pm2_env.pm_cwd;
      if (name && cwd && name.indexOf("ipodhan-") === 0) {
        process.stdout.write(cwd + "\n");
      }
    }
  ' 2>/dev/null | while IFS= read -r cwd; do
    if [ -n "$cwd" ]; then
      dirname "$cwd"
    fi
  done || true
}

# #1259: the release dirs live cron-launched wakes of this slot run from.
# pm2 never sees a cron wake, so collect_live_release_dirs cannot either, and a
# cron wake's argv carries $CURRENT_LINK (a link), not the release. The kernel's
# /proc/<pid>/cwd does: the wake's timeout/tsx/node processes run in
# releases/<name>/scraper. Returns 2 (UNKNOWABLE: the caller must not prune)
# when pgrep fails or a live pid's cwd cannot be read. DEPLOY_PROC_ROOT is a
# test seam (default /proc); a plain file in place of the cwd link is read as
# its content, the same emulation atomic_flip_current uses where a filesystem
# has no symlinks.
live_wake_release_dirs() {
  local pids pid cwd_link cwd rel prefix
  local proc_root="${DEPLOY_PROC_ROOT:-/proc}"
  local physical
  # The kernel reports a PHYSICAL cwd; compare against both spellings.
  physical="$(cd "$RELEASES_DIR" 2>/dev/null && pwd -P)" || physical=""
  pids="$(live_cron_wake_pids)" || return 2
  for pid in $pids; do
    cwd_link="$proc_root/$pid/cwd"
    if [ -L "$cwd_link" ]; then
      cwd="$(readlink "$cwd_link" 2>/dev/null)" || return 2
    elif [ -f "$cwd_link" ]; then
      cwd="$(cat "$cwd_link")"
    elif [ -e "$proc_root/$pid" ]; then
      return 2
    else
      continue
    fi
    for prefix in "$RELEASES_DIR" "$physical"; do
      [ -n "$prefix" ] || continue
      case "$cwd" in
        "$prefix"/*)
          rel="${cwd#"$prefix"/}"
          printf '%s\n' "$RELEASES_DIR/${rel%%/*}"
          break
          ;;
      esac
    done
  done
  return 0
}

# --------------------------------------- 2.9 failed-deploy release-dir cleanup
# Item 01. Before this, ANY failure after the release directory was created
# left that directory behind - populated to ~3.1GB by `npm ci`/`next build` -
# and nothing ever removed it, because the prune in step 12 only runs on the
# success path. On 2026-09-10 twelve failed staging deploys left 15 release
# directories totalling 47GB and took the VPS root filesystem to 100% (787MB
# free of 96GB), which broke every later deploy. The class is every failed
# deploy of every slot: the T-406 runtime preflight runs 200+ lines BEFORE the
# mkdir so a preflight abort allocates nothing, but every gate after it (build,
# venv, migrations, the T-330 schema-drift assert, the pre-flip probe, the
# post-flip verify/rollback) failed with a fully-built directory on disk.
#
# Four guards, each for a specific way this can go wrong:
#   1. only a directory THIS invocation created (RELEASE_DIR_CREATED) - a retry
#      against a pre-existing dir must not delete the previous attempt.
#   2. never a directory that is still LIVE - which is NOT the same question as
#      "is it `current`". Two independent readings, both compared on CANONICAL
#      paths (`readlink -f` on both sides, the way vps-disk-hygiene.sh's
#      prune_slot() does it) so a trailing slash or a symlinked component
#      cannot desync the comparison:
#        2a. ANY slot's current link resolves to it.
#        2b. ANY running `ipodhan-*` pm2 process has its cwd inside it
#            (collect_live_release_dirs(), hoisted above this function for
#            exactly this reason - the EXIT trap fires long before step 12).
#      2b is not belt-and-braces. The rollback branch flips `current` BACK to
#      the previous release and only THEN moves pm2 off the new directory; a
#      failure in the two statements between those steps - a DEPLOYED_SHA write
#      failing on a full root filesystem, i.e. precisely the condition this
#      cleanup exists for - leaves `current` pointing at the previous release
#      while pm2 web is still serving out of THIS one. Checking `current` alone
#      would delete a live release dir and 502 the site. Step 12's prune learned
#      the same lesson from the 2026-08-22 staging 502; this is the same guard
#      on the error path.
#      Divergence from the sibling, deliberate: when `current` cannot be resolved
#      at all (missing / dangling / empty marker), vps-disk-hygiene.sh's
#      prune_slot() SKIPS the whole slot "to avoid pruning blind", whereas this
#      cleanup still deletes. That is safe here and not an oversight: guard 1 has
#      already confined the target to the single directory THIS invocation
#      created moments ago, so there is no blind set to prune - prune_slot has to
#      choose among N directories it did not create, this has exactly one it did.
#   3. refuse any path that is not a <stamp>-<sha> release dir directly under
#      $RELEASES_DIR - same shape as vps-disk-hygiene.sh's
#      safe_rm_release_dir(). That function is NOT reused here, and the reason is
#      NOT its /var/lock single-flight lock or its main() - `HYGIENE_SOURCED=1`
#      skips both (vps-disk-hygiene.sh:98, :424). The real blocker is that
#      sourcing it unconditionally assigns ROOT, KEEP_PROD and MODE and defines
#      log(), report() and may_delete() at top level, every one of which this
#      deploy already owns with different meanings - sourcing would clobber the
#      deploy's own state from inside its error path. The check is replicated
#      instead, and both copies are covered by their own suites.
#   4. run at most once (RELEASE_DIR_CLEANUP_DONE).
# One deliberate NON-removal: on the auto-rollback path the directory is KEPT,
# because the deploy tells the operator to "Investigate before re-deploying" and
# guard 1's own rationale is that a failed attempt's artifacts may be under
# investigation. It is kept LOUDLY - the path and its size are logged - because a
# silent 3.1GB keep is how the disk filled in the first place.
# Every removal is logged with the path and the space it freed, so the next
# disk investigation has a trail; every skip is logged with its reason.
cleanup_failed_release_dir() {
  if [ "$RELEASE_DIR_CLEANUP_DONE" -eq 1 ]; then
    return 0
  fi
  RELEASE_DIR_CLEANUP_DONE=1
  if [ "$RELEASE_DIR_CREATED" -ne 1 ]; then
    return 0
  fi

  local dir="$RELEASE_DIR" base canon_dir link target canon_target live canon_live kb mb
  case "$dir" in
    "") warn "cleanup: refusing to remove an empty release-dir path"; return 0 ;;
    */) warn "cleanup: refusing to remove '$dir' - trailing slash not allowed"; return 0 ;;
    *..*) warn "cleanup: refusing to remove '$dir' - contains '..'"; return 0 ;;
    "$RELEASES_DIR"/*) ;;
    *) warn "cleanup: refusing to remove '$dir' - not directly under $RELEASES_DIR"; return 0 ;;
  esac
  base="$(basename "$dir")"
  if ! [[ "$base" =~ ^[0-9]{8}-[0-9]{6}-[0-9a-fA-F]{7,40}$ ]]; then
    warn "cleanup: refusing to remove '$dir' - name '$base' is not a <stamp>-<sha> release name"
    return 0
  fi
  [ -d "$dir" ] || return 0

  canon_dir="$(readlink -f "$dir" 2>/dev/null || printf '%s' "$dir")"

  # Guard 2a: any slot's current link.
  for link in "$ROOT"/current "$ROOT"/current-*; do
    [ -L "$link" ] || [ -f "$link" ] || continue
    target="$(resolve_link_target "$link")"
    [ -n "$target" ] || continue
    canon_target="$(readlink -f "$target" 2>/dev/null || printf '%s' "$target")"
    if [ "$canon_target" = "$canon_dir" ]; then
      log "cleanup: keeping $base - $link still resolves to it; a failed deploy never removes the release being served"
      return 0
    fi
  done

  # Guard 2b: any running pm2 process's cwd, whatever `current` says. This is
  # the rollback window - `current` already flipped back, pm2 not yet moved off.
  while IFS= read -r live; do
    [ -n "$live" ] || continue
    canon_live="$(readlink -f "$live" 2>/dev/null || printf '%s' "$live")"
    if [ "$canon_live" = "$canon_dir" ]; then
      log "cleanup: keeping $base - a live pm2 process is still running out of it; a failed deploy never removes the release being served"
      return 0
    fi
  done < <(collect_live_release_dirs)

  kb="$(du -sk "$dir" 2>/dev/null | cut -f1 || true)"
  case "$kb" in
    ''|*[!0-9]*) kb=0 ;;
  esac
  mb=$(( kb / 1024 ))

  # The deliberate non-removal: this deploy rolled back and told the operator to
  # investigate, so the build it rolled back FROM is evidence, not garbage.
  if [ "${DEPLOY_ROLLED_BACK:-0}" -eq 1 ]; then
    log "cleanup: KEEPING $dir (${mb} MB) for investigation - this deploy rolled back; remove it when you are done"
    return 0
  fi

  # Round 2 MINOR-2: remove the path the guards above actually validated. It used
  # to remove a RECONSTRUCTED "$RELEASES_DIR/$base", which agreed with $dir only
  # because RELEASE_DIR is never reassigned - and which silently redirected the
  # containment guard's own test inputs back inside $RELEASES_DIR, hiding whether
  # that guard worked at all.
  rm -rf "${dir:?}"
  log "cleanup: removed the release dir this failed deploy created: $dir (freed ${mb} MB / ${kb} KB) - nothing served it"
}

# --------------------------- 2.10 orphan release-dir + orphan build cleanup (#630)
# A deploy killed mid-build (unattended-upgrades restarting the Actions runner
# mid-job — #630 — or any other hard kill of this script) skips the EXIT trap
# entirely: SIGKILL cannot be caught, so cleanup_failed_release_dir() above
# never runs for that invocation. Measured on the box 2026-09-26: staging run
# a854ca7a was SIGKILLed at 06:45:46 IST and left BOTH (a) its half-built
# release dir `releases-staging/20260911-011204-a854ca7a` and (b) its `npm run
# build` process, still running as an orphan (not in the runner's process
# group, so it survives the parent's SIGKILL). Neither is cleaned by anything
# until a human notices. This runs at the START of every deploy, before this
# invocation creates its own $RELEASE_DIR, so a genuinely still-running build
# is discovered (and this deploy refuses to proceed) before any new work is
# wasted, and disk filled with old debris is cleared before this deploy needs
# the space.
#
# Completion is marked by a `.deploy-complete` file the success path writes
# into $RELEASE_DIR right after `trap - EXIT` disarms cleanup_failed_release_dir
# (below, ~"12. prune") — the same point that already means "this release is
# done, never touch it." A release kept deliberately for investigation after
# an auto-rollback carries `.deploy-rolled-back` instead (written where
# DEPLOY_ROLLED_BACK=1 is set) — orphan cleanup must never sweep evidence an
# operator was just told to go look at.
#
# Guards (same discipline as cleanup_failed_release_dir() above):
#   1. only a <stamp>-<sha> dir directly under $RELEASES_DIR is ever touched.
#   2. never a dir any slot's `current`/`current-*` resolves to, or a live
#      ipodhan-* pm2 process's cwd (collect_live_release_dirs()) — same
#      canonical-path comparison as guard 2 above.
#   3. never a dir carrying `.deploy-complete` (a completed release — of ANY
#      slot, current or retained by KEEP_RELEASES) or `.deploy-rolled-back`
#      (kept for investigation) — both are permanent holds, never orphans.
#   4. a dir with a LIVE `.build.pid` (the recorded PID is actually running)
#      is a build IN PROGRESS — this cleanup NEVER signals it (killing a bare
#      PID that may have been reused by an unrelated process is exactly what
#      owner rule 5 forbids); it refuses to proceed instead, the same way the
#      deploy mutex refuses two overlapping deploys of one slot.
#   5. a dir with a STALE `.build.pid` (the PID is not running) had its build
#      killed with nothing left alive — remove the pidfile and the dir.
#   6. a dir with NEITHER marker NOR pidfile predates this mechanism. It is
#      removed ONLY when it is older (by its <stamp>-<sha> name, sorting
#      lexicographically by build time, same assumption step 12's prune
#      relies on) than the newest dir that DOES carry `.deploy-complete` — a
#      later deploy has since succeeded, so this one cannot be anything but
#      debris from a killed run. A marker-less dir that is NOT older than the
#      newest completed release (including "no completed release exists
#      yet") is left alone: on the very first deploy after this ships,
#      nothing has a marker yet, and this is the one case that must not
#      delete a legitimately retained older release out from under retention.
cleanup_orphan_release_dirs() {
  [ -d "$RELEASES_DIR" ] || return 0

  local -a protected=()
  local link target canon entry base canon_entry newest_complete="" p is_protected pid kb mb any_marker=0

  # Review round 1 MAJOR (#630): a release dir created before this mechanism
  # shipped carries NO `.deploy-*` marker at all. The "no later completed
  # release to compare against" guard below protects it only while NOTHING
  # in this slot has a marker yet - the very NEXT deploy after this ships
  # marks ITS OWN new release complete, and from that point on every
  # pre-existing marker-less release reads as "unmarked and older than the
  # newest completed release", i.e. exactly this function's own definition
  # of orphan debris. Simulated: prod releases 0905/0906/0907-f0c66b6b
  # (current at f0c66b6b) all pre-date this PR. Deploy D1 (this mechanism's
  # first run) marks its own new release complete. Without this backfill,
  # deploy D2's cleanup would delete 0906 and f0c66b6b as "killed-deploy
  # debris" - breaking KEEP_RELEASES retention and destroying the rollback
  # target that predates this PR; staging does the same to its own current.
  # Fix: the FIRST time cleanup ever runs against a slot with NO marker
  # anywhere, that is not "one orphan among markered releases" - it is
  # "this mechanism has never run here before", and every correctly-named
  # release dir that is not currently mid-build (no `.build.pid`) is
  # grandfathered in as complete, once, logging each one. From the next
  # deploy on, every dir carries a marker and normal orphan detection
  # applies. This never runs a second time for the same slot: once ANY dir
  # has a marker (including one this loop itself just wrote), any_marker=1
  # and the ordinary per-dir logic below is what evaluates every dir.
  for entry in "$RELEASES_DIR"/*/; do
    [ -d "$entry" ] || continue
    entry="${entry%/}"
    base="$(basename "$entry")"
    [[ "$base" =~ ^[0-9]{8}-[0-9]{6}-[0-9a-fA-F]{7,40}$ ]] || continue
    if [ -f "$entry/.deploy-complete" ] || [ -f "$entry/.deploy-rolled-back" ]; then
      any_marker=1
      break
    fi
  done
  if [ "$any_marker" -eq 0 ]; then
    for entry in "$RELEASES_DIR"/*/; do
      [ -d "$entry" ] || continue
      entry="${entry%/}"
      base="$(basename "$entry")"
      [[ "$base" =~ ^[0-9]{8}-[0-9]{6}-[0-9a-fA-F]{7,40}$ ]] || continue
      [ -f "$entry/.build.pid" ] && continue
      if : > "$entry/.deploy-complete" 2>/dev/null; then
        log "orphan-cleanup: backfilled completion marker: $entry"
      else
        warn "orphan-cleanup: could not write the backfill completion marker into $entry - it may be wrongly treated as orphan debris on a future deploy"
      fi
    done
  fi

  for link in "$ROOT"/current "$ROOT"/current-*; do
    [ -L "$link" ] || [ -f "$link" ] || continue
    target="$(resolve_link_target "$link")"
    [ -n "$target" ] || continue
    protected+=("$(readlink -f "$target" 2>/dev/null || printf '%s' "$target")")
  done
  while IFS= read -r target; do
    [ -n "$target" ] || continue
    protected+=("$(readlink -f "$target" 2>/dev/null || printf '%s' "$target")")
  done < <(collect_live_release_dirs)
  # This invocation's own release dir (a same-second retry) is never orphan debris.
  protected+=("$(readlink -f "$RELEASE_DIR" 2>/dev/null || printf '%s' "$RELEASE_DIR")")

  # Pass 1: the newest completed release name, across ALL entries (not just
  # unprotected ones) — a retention-kept old release still counts.
  for entry in "$RELEASES_DIR"/*/; do
    [ -d "$entry" ] || continue
    entry="${entry%/}"
    base="$(basename "$entry")"
    [[ "$base" =~ ^[0-9]{8}-[0-9]{6}-[0-9a-fA-F]{7,40}$ ]] || continue
    if [ -f "$entry/.deploy-complete" ]; then
      if [ -z "$newest_complete" ] || [[ "$base" > "$newest_complete" ]]; then
        newest_complete="$base"
      fi
    fi
  done

  for entry in "$RELEASES_DIR"/*/; do
    [ -d "$entry" ] || continue
    entry="${entry%/}"
    base="$(basename "$entry")"
    [[ "$base" =~ ^[0-9]{8}-[0-9]{6}-[0-9a-fA-F]{7,40}$ ]] || continue

    canon_entry="$(readlink -f "$entry" 2>/dev/null || printf '%s' "$entry")"
    is_protected=0
    for p in "${protected[@]}"; do
      if [ "$p" = "$canon_entry" ]; then
        is_protected=1
        break
      fi
    done
    [ "$is_protected" -eq 1 ] && continue

    [ -f "$entry/.deploy-complete" ] && continue
    if [ -f "$entry/.deploy-rolled-back" ]; then
      log "orphan-cleanup: keeping $base - kept for investigation after an earlier auto-rollback"
      continue
    fi

    if [ -f "$entry/.build.pid" ]; then
      pid="$(cat "$entry/.build.pid" 2>/dev/null || true)"
      if [[ "$pid" =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null; then
        fatal "orphan-cleanup: $base has a LIVE build process (pid $pid) — a concurrent deploy of this slot appears to be running. Refusing to proceed; nothing is touched until that build finishes or is confirmed dead."
      fi
      log "orphan-cleanup: removing stale build pidfile for $base (pid $pid is not running)"
      rm -f "$entry/.build.pid"
    else
      if [ -z "$newest_complete" ] || ! [[ "$base" < "$newest_complete" ]]; then
        log "orphan-cleanup: leaving $base alone - no completion marker and no later completed release to compare against yet"
        continue
      fi
    fi

    kb="$(du -sk "$entry" 2>/dev/null | cut -f1 || true)"
    case "$kb" in ''|*[!0-9]*) kb=0 ;; esac
    mb=$(( kb / 1024 ))
    rm -rf "${entry:?}"
    log "orphan-cleanup: removed orphan release dir left by a killed deploy: $entry (freed ${mb} MB / ${kb} KB)"
  done
}

# ------------------------------------------------- 3. prepare layout + release dir
log "Checking for orphan release debris from a previous killed deploy (#630)"
cleanup_orphan_release_dirs
log "Preparing layout and release directory $RELEASE_NAME"
if [ -d "$RELEASE_DIR" ]; then
  # Item 01 guard 1: a pre-existing directory was NOT created by this
  # invocation (a same-second retry of the same sha), so the cleanup above
  # must leave it alone - the previous attempt's artifacts may be under
  # investigation.
  warn "release directory $RELEASE_DIR already exists - reusing it; the failed-deploy cleanup will NOT remove it"
else
  RELEASE_DIR_CREATED=1
fi
mkdir -p "$RELEASES_DIR" "$ENV_DIR" "$RELEASE_DIR"

# ------------------------------------------------------- 4. stream committed tree
if (( DRY_RUN )); then
  # Real `git archive | tar -x` of the whole repo is exercised by the actual
  # runner deploy — skipped here so the dry-run bookkeeping self-test
  # (scripts/tests/deploy-linux.test.sh) stays fast and box-independent.
  log "[dry-run] skipping real 'git archive | tar -x' — writing a stub marker instead"
  printf '%s\n' "$SHA" > "$RELEASE_DIR/.dry-run-tree-marker"
else
  log "Streaming committed tree ($SHA) into $RELEASE_DIR"
  ( cd "$REPO_ROOT" && git -c core.autocrlf=false archive "$SHA" ) | ( cd "$RELEASE_DIR" && tar -x )
fi

# ------------------------------------------------------- 5. link shared env + certs
log "Linking shared env files into the release"
mkdir -p "$RELEASE_DIR/web" "$RELEASE_DIR/scraper"
if (( DRY_RUN )); then
  log "[dry-run] would symlink $WEB_ENV_FILE -> $RELEASE_DIR/web/.env.local"
  log "[dry-run] would symlink $SCRAPER_ENV_FILE -> $RELEASE_DIR/scraper/.env"
else
  ln -sfn "$WEB_ENV_FILE" "$RELEASE_DIR/web/.env.local"
  ln -sfn "$SCRAPER_ENV_FILE" "$RELEASE_DIR/scraper/.env"
  if [ -f "$CERT_FILE" ]; then
    mkdir -p "$RELEASE_DIR/certs"
    ln -sfn "$CERT_FILE" "$RELEASE_DIR/certs/pg-server.crt"
  fi
fi

# ---------------------------------------- 5.1 link shared config (item 3 S5)
# scraper/config/field-manifest.json becomes one more shared,
# release-independent file (build card
# docs/design/build-cards/item-03-s5-config-only-deploy.md), the same
# pattern as shared/env above: scripts/ops/deploy-config.sh is the ONLY
# thing that ever writes $ROOT/shared/config/$SLOT/field-manifest.json
# after this seed step. Seed ONCE from the release's own committed file
# when the shared file is absent, a dangling symlink, or empty (Opus review
# MINOR-3: `-e` alone is true for a 0-byte file and false only for a
# dangling link, so either case would otherwise be treated as already
# seeded and left unusable) — day-one behaviour is identical to today, per
# the card's "Feature flag: none — inert until a config deploy is run"; an
# EXISTING non-empty shared file is never overwritten by a release deploy
# — only deploy-config.sh mutates it.
#
# Unlike the env/cert symlinks and the Next build cache above, this step
# runs FOR REAL even under --dry-run: it is a cheap file copy + symlink
# (no build, no PM2, no real box needed), and the dry-run self-test
# (scripts/tests/deploy-linux-config-link.test.sh) asserts the real
# symlink shape the card's DoD row S5-2 requires — a simulated log line
# would prove nothing about the actual mechanism.
CONFIG_DIR="$ROOT/shared/config/$SLOT"
RELEASE_MANIFEST="$RELEASE_DIR/scraper/config/field-manifest.json"
mkdir -p "$CONFIG_DIR" "$RELEASE_DIR/scraper/config"
if [ ! -s "$CONFIG_DIR/field-manifest.json" ]; then
  rm -f "$CONFIG_DIR/field-manifest.json"
  if [ -f "$RELEASE_MANIFEST" ]; then
    cp "$RELEASE_MANIFEST" "$CONFIG_DIR/field-manifest.json"
    printf '%s' "release" > "$CONFIG_DIR/CONFIG_SHA"
    log "seeded $CONFIG_DIR/field-manifest.json from this release (CONFIG_SHA=release)"
  elif (( DRY_RUN )); then
    # The dry-run tree is a stub marker, not a real checkout (step 4 above)
    # — there is no real committed manifest to seed from. Seed from a
    # trivial placeholder so the link step still has something real to
    # point at; a real (non-dry-run) deploy always has the release's own
    # committed file here.
    printf '{"version":0,"fields":{}}\n' > "$CONFIG_DIR/field-manifest.json"
    printf '%s' "release" > "$CONFIG_DIR/CONFIG_SHA"
    log "[dry-run] seeded $CONFIG_DIR/field-manifest.json from a placeholder (no real committed tree in dry-run)"
  else
    warn "release has no scraper/config/field-manifest.json — leaving $CONFIG_DIR unseeded"
  fi
fi
if [ -f "$CONFIG_DIR/field-manifest.json" ]; then
  ln -sfn "$CONFIG_DIR/field-manifest.json" "$RELEASE_MANIFEST"
  log "linked $RELEASE_MANIFEST -> $CONFIG_DIR/field-manifest.json"
fi

# ------------------- 5.5 persistent Next build cache, OUTSIDE the release ---
# web/.next/cache is a webpack/Next build cache: measured 2026-09-10 on the
# live prod release, it is 1.5 GB of that release's 3.1 GB, it is never read
# at runtime, and because every deploy creates a fresh release directory it
# is rebuilt from cold every time. Pointing it at ONE per-slot directory
# under $ROOT/shared buys two things: a release directory stops carrying it
# (~1.6 GB instead of ~3.1 GB — twelve failed deploys at 3.1 GB apiece took
# the VPS root filesystem to 100% on 2026-09-10), and consecutive builds on
# a slot reuse a warm cache instead of starting cold.
#
# INTERIM, deliberately: the owner has approved building in CI and shipping
# an artifact, after which the box never runs `npm ci`/`next build` at all
# and the incremental-build half of this is moot. The release-size half
# survives that change; this is the cheap measure that helps until then.
#
# WHY PRUNING CANNOT REACH IT (the reason this is safe, not just tidy):
#   - step 12 below and vps-disk-hygiene.sh's prune_slot() both `rm -rf` a
#     RELEASE DIRECTORY. `rm -r` descends with FTS_PHYSICAL — it unlinks a
#     symlink it meets, it never follows one — so the shared target is not
#     reachable from inside a release being pruned.
#   - neither pruner can see the target as a release either: both only ever
#     consider entries under $ROOT/releases (or $ROOT/releases-<slot>), and
#     vps-disk-hygiene.sh additionally requires each candidate's basename to
#     match RELEASE_NAME_RE (vps-disk-hygiene.sh:382-387). $ROOT/shared/
#     next-cache/<slot> is under neither directory and matches neither name.
#   Both are covered by cases 2.6a-2.6f in scripts/tests/deploy-linux.test.sh.
next_cache_guard() {
  local target="$1"
  case "$target" in
    "") echo "FATAL: next build cache: refusing an empty target path" >&2; return 1 ;;
    *..*) echo "FATAL: next build cache: refusing '$target' — contains '..'" >&2; return 1 ;;
  esac
  # Must resolve INSIDE the deploy root, same shape as safe_rm_venv_dir's
  # prefix guard: anything else is refused rather than created.
  case "$target" in
    "$ROOT"/shared/next-cache/?*) return 0 ;;
    *) echo "FATAL: next build cache: refusing '$target' — not under $ROOT/shared/next-cache/" >&2; return 1 ;;
  esac
}

# Every rm below goes through this: only ever the one path built from
# $RELEASE_DIR, so a collapsed variable can never widen it.
safe_rm_next_cache_link() {
  local link="$1"
  case "$link" in
    "$RELEASE_DIR"/web/.next/cache) rm -rf "$link" ;;
    *) echo "FATAL: next build cache: refusing to remove '$link'" >&2; return 1 ;;
  esac
}

link_next_build_cache() {
  local target="$NEXT_CACHE_DIR"
  local link="$RELEASE_DIR/web/.next/cache"
  next_cache_guard "$target" || return 1
  mkdir -p "$target"
  mkdir -p "$RELEASE_DIR/web/.next"
  # A REAL directory sitting at $link would make `ln -sfn` drop the link
  # inside it instead of at it. It cannot exist today (the release is a
  # `git archive` export and .next is gitignored) but a future reordering
  # that builds first would create one.
  if [ -e "$link" ] && [ ! -L "$link" ]; then
    safe_rm_next_cache_link "$link" || return 1
  fi
  if ln -sfn "$target" "$link" 2>/dev/null && [ -L "$link" ]; then
    log "Next build cache: $link -> $target (shared per slot, survives release pruning)"
    return 0
  fi
  # No native symlink support (the Windows dev box under MSYS: `ln -s`
  # silently COPIES the target directory). Leave the release building its
  # own cache rather than a copy of the shared one masquerading as a link.
  safe_rm_next_cache_link "$link" || return 1
  log "[emulated] Next build cache NOT linked (no native symlink support here); target would be $target"
  return 0
}

link_next_build_cache || fatal "could not prepare the Next build cache for $RELEASE_NAME — 'current' was NOT touched."

# --------------------------------- 6. build (env sourced BEFORE build, per-release)
build_release() {
  if (( DRY_RUN )); then
    if [ "${DEPLOY_FAIL_BUILD:-0}" = "1" ]; then
      echo "[dry-run] simulated build FAILURE (DEPLOY_FAIL_BUILD=1)" >&2
      return 1
    fi
    log "[dry-run] skipping real npm ci / next build"
    : > "$RELEASE_DIR/.dry-run-build-marker"
    return 0
  fi

  # #1308: the web env file goes to `npm run build` ONLY (via
  # run_with_env_file below), never into this shell - npm ci and tsc need
  # none of its keys, and anything exported here would reach every later
  # child of the deploy.
  # NEXT_PUBLIC_BUILD_SHA / NEXT_PUBLIC_BUILT_AT: baked at build time so
  # /api/version reflects THIS release regardless of runtime env (T-242,
  # supersedes T-229). Passed to the build command only.
  local built_at
  built_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

  # T-243: install WITH dev deps explicitly (husky / vitest / typescript are
  # needed by the build); NODE_ENV=development is set for this one command.
  # The BUILD still runs under the env file's NODE_ENV=production.
  # HUSKY=0: release dirs are `git archive` exports, not git repos.
  ( cd "$RELEASE_DIR" && NODE_ENV=development HUSKY=0 npm ci --include=dev --no-audit --no-fund )
  ( cd "$RELEASE_DIR/packages/shared" && npx tsc )
  # #630: backgrounded + pidfile so a hard kill of THIS script (SIGKILL, which
  # cannot be trapped — e.g. unattended-upgrades restarting the Actions
  # runner mid-job) leaves a trail: cleanup_orphan_release_dirs() on the NEXT
  # deploy reads this pidfile to tell "build still running" (refuse to
  # proceed) from "build died with the parent" (stale pidfile, safe to
  # remove) from "build never started" (no pidfile at all). Removed on every
  # exit path (success or failure) via the trap below — a pidfile left
  # behind after this function returns would misread a FINISHED build as
  # still running.
  ( cd "$RELEASE_DIR/web" && run_with_env_file "$WEB_ENV_FILE" \
      env NEXT_PUBLIC_BUILD_SHA="$SHORT_SHA" NEXT_PUBLIC_BUILT_AT="$built_at" npm run build ) &
  local build_pid=$!
  echo "$build_pid" > "$RELEASE_DIR/.build.pid"
  local build_rc=0
  wait "$build_pid" || build_rc=$?
  rm -f "$RELEASE_DIR/.build.pid"
  if [ "$build_rc" -ne 0 ]; then
    return "$build_rc"
  fi
  # T-243: NO second `npm ci` inside scraper/. npm ci run from a workspace
  # MEMBER installs only that member's deps and PRUNES everything else - it
  # deleted next/ and husky/ from the tree the web build had just produced.
  # The root workspace install above already covers every workspace.
}

log "Building release (npm ci + next build, env sourced from $WEB_ENV_FILE)"
if ! build_release; then
  fatal "build failed for $RELEASE_NAME — 'current' was NOT touched; $CURRENT_LINK still serves the old release."
fi

# ------------------------- 6.2 release + shared-cache size (item 23 slice S1)
# s16 moved the Next build cache out of the release directory on the claim
# that a release drops from ~3.1GB to ~1.6GB; nothing in the deploy ever
# measured it, so the central number of that slice was owed and could only
# be collected by someone visiting the box by hand. Item 23's definition of
# done needs the release size "measured by du -sh" on every deploy — both to
# set the artifact-size threshold S1 reports and to give 23-S3 a run of real
# build-mode before-numbers to compare its artifact-mode releases against.
# Two labelled lines (release + shared cache), never one aggregate, so the
# split s16 created is visible.
#
# This measurement MUST NOT be able to fail the deploy: a `du` that errors,
# is missing, or hangs prints an honest "size unavailable: <reason>" and the
# deploy continues. A deploy must not die measuring itself.
measure_dir_size() {
  local dir="$1" out rc timeout_s="${DEPLOY_SIZE_TIMEOUT_SECONDS:-60}"
  if [ -z "$dir" ]; then
    printf 'size unavailable: no path given'
    return 0
  fi
  if [ ! -d "$dir" ]; then
    printf 'size unavailable: not a directory'
    return 0
  fi
  if ! command -v du >/dev/null 2>&1; then
    printf 'size unavailable: du not found on PATH'
    return 0
  fi
  if command -v timeout >/dev/null 2>&1; then
    out="$(timeout "$timeout_s" du -sh "$dir" 2>/dev/null | cut -f1)"; rc=$?
  else
    out="$(du -sh "$dir" 2>/dev/null | cut -f1)"; rc=$?
  fi
  if [ "$rc" -ne 0 ] || [ -z "$out" ]; then
    printf 'size unavailable: du exited %s (timeout %ss)' "$rc" "$timeout_s"
    return 0
  fi
  printf '%s' "$out"
}

report_build_sizes() {
  log "Release size: $(measure_dir_size "$RELEASE_DIR") — $RELEASE_DIR"
  log "Next build cache size: $(measure_dir_size "$NEXT_CACHE_DIR") — $NEXT_CACHE_DIR (shared per slot, outside the releases tree since s16)"
}
report_build_sizes || warn "could not report build sizes — continuing (a deploy never fails on its own measurement)"

# ------------------------- 6.5 scraper Python deps in a deploy-managed venv (W-111/W-112)
# The scraper's auto-persist path spawns `python`/`python3` (PYTHON_BIN) for
# DRHP/RHP PDF extraction — pdfplumber, plus the pypdfium2/rapidocr OCR route
# (scraper/scripts/requirements.txt). Before this step, those deps were
# installed by hand on the box with `pip3 install --break-system-packages`
# (Ubuntu 24.04 / PEP 668) — never by the deploy itself — so a fresh box or a
# hand-reinstall could silently drift from the pinned versions (W-112: a
# fresh install pulled rapidocr-onnxruntime 1.4.4, whose renamed private
# attributes crashed every OCR extraction on the VPS). A venv OWNED by this
# script, rebuilt from the RELEASE's own requirements.txt on every deploy,
# makes the installed versions match what's pinned in git — not whatever a
# past hand-install left behind.
#
# The venv lives under $ROOT/shared (release-independent, like shared/env
# and shared/certs above) so it persists across releases instead of being
# rebuilt from scratch on every deploy, and so resume_scraper()'s EXIT trap
# (which may resume the PREVIOUS release on an early failure) can still find
# it. `python3 -m venv` is idempotent — reused if already present, created
# once on the first deploy after this script lands. PYTHON_VENV_DIR /
# PYTHON_BIN_PATH are defined once, near CERT_FILE above — see the comment
# there for why this section only USES them rather than defining them here.

# W-111 round 2: every rm -rf below goes through this guard — never delete a
# path that isn't (non-empty AND) under $ROOT/shared/venv/, so a collapsed/
# empty variable can never turn a venv rebuild into an accidental wipe of
# something else.
safe_rm_venv_dir() {
  local dir="$1"
  case "$dir" in
    *..*) echo "FATAL: safe_rm_venv_dir: refusing to delete '$dir' — contains '..'" >&2; return 1 ;;
    "$ROOT"/shared/venv/*) rm -rf "$dir" ;;
    *) echo "FATAL: safe_rm_venv_dir: refusing to delete '$dir' — not under $ROOT/shared/venv/" >&2; return 1 ;;
  esac
}

setup_python_venv() {
  local req_file="$RELEASE_DIR/scraper/scripts/requirements.txt"
  local constraints_file="$RELEASE_DIR/scraper/scripts/requirements-constraints.txt"
  local new_dir="$PYTHON_VENV_DIR.new"
  local old_dir="$PYTHON_VENV_DIR.old"

  if (( DRY_RUN )); then
    log "[dry-run] would build venv at $new_dir, 'pip install -r $req_file -c $constraints_file', smoke-test imports, then swap into $PYTHON_VENV_DIR"
    return 0
  fi

  safe_rm_venv_dir "$new_dir" || return 1

  # Reuse-for-speed: seed the new build from the existing venv (already-
  # downloaded wheels, warm site-packages) when one exists. The existing
  # venv is untouched either way — this only ever writes into $new_dir — so
  # a failure below still leaves $PYTHON_VENV_DIR serving the scraper.
  if [ -x "$PYTHON_VENV_DIR/bin/python" ]; then
    log "Seeding new venv from existing $PYTHON_VENV_DIR"
    if ! cp -a "$PYTHON_VENV_DIR" "$new_dir"; then
      echo "FATAL: 'cp -a $PYTHON_VENV_DIR $new_dir' failed." >&2
      safe_rm_venv_dir "$new_dir"
      return 1
    fi
  fi

  if [ ! -x "$new_dir/bin/python" ]; then
    log "Creating scraper Python venv at $new_dir"
    if ! python3 -m venv "$new_dir"; then
      echo "FATAL: 'python3 -m venv $new_dir' failed." >&2
      safe_rm_venv_dir "$new_dir"
      return 1
    fi
  fi

  # Shebangs inside a venv point at its OWN path — once this venv gets moved
  # (the swap below), "$dir/bin/pip" would still shebang-resolve to the OLD
  # path and break. Invoking pip as "python -m pip" instead has no such
  # dependency on where the venv currently lives.
  log "Installing scraper Python deps from $req_file (constraints: $constraints_file) into $new_dir"
  if ! "$new_dir/bin/python" -m pip install --quiet -r "$req_file" -c "$constraints_file"; then
    echo "FATAL: 'pip install -r $req_file -c $constraints_file' into $new_dir failed." >&2
    safe_rm_venv_dir "$new_dir"
    return 1
  fi

  # W-111 round 2/3: import smoke check BEFORE the swap — every third-party
  # module the extractor scripts actually import (scraper/scripts/*.py),
  # so a build that "pip installed clean" but can't actually import (ABI
  # mismatch, a missing transitive) never reaches the live venv.
  #
  # Round 3 MAJOR-2: rapidocr_onnxruntime has NO __version__ attribute
  # (verified on the VPS + dev laptop 2026-09-04) — the round-2
  # `getattr(..., "__version__", "")` check always read "" and the mismatch
  # branch never ran. Use importlib.metadata.version() (the real installed
  # version) instead, and FAIL if the pin itself is empty (parsing broke).
  #
  # Round 3 MAJOR-3: a bare `import rapidocr_onnxruntime` succeeded on the
  # broken 1.4.4 build too (the W-112 outage) — it only breaks when
  # ocr_pages.py actually USES the engine. So this constructs RapidOCR()
  # (verified working on the VPS system python) and asserts every private
  # attribute ocr_pages.py touches: engine.text_recognizer(.rec_batch_num),
  # engine.text_detector, engine.load_img, engine.sorted_boxes,
  # engine.get_crop_img_list, engine.use_angle_cls (scraper/scripts/ocr_pages.py).
  log "Smoke-testing venv imports before the flip"
  local pinned_rapidocr_version
  # requirements.txt is CRLF in this repo, so the bash value cut here carries
  # a trailing \r. Python's `.strip()` below is what makes the comparison
  # against importlib.metadata.version() work — any future bash-side
  # comparison of this value must strip \r first (e.g. `${var%$'\r'}`).
  pinned_rapidocr_version="$(grep -E '^rapidocr-onnxruntime==' "$req_file" | head -1 | cut -d= -f3)"
  if ! PINNED_RAPIDOCR_VERSION="$pinned_rapidocr_version" "$new_dir/bin/python" -c '
import importlib.metadata
import sys

import pdfplumber
import pypdfium2
import rapidocr_onnxruntime
from rapidocr_onnxruntime import RapidOCR
import onnxruntime
import cv2
import numpy
import PIL

expected = (__import__("os").environ.get("PINNED_RAPIDOCR_VERSION") or "").strip()
if not expected:
    print(
        "rapidocr-onnxruntime pin not found in requirements.txt — "
        "version parsing broke, refusing to trust an unpinned build",
        file=sys.stderr,
    )
    sys.exit(1)

actual = importlib.metadata.version("rapidocr-onnxruntime")
if actual != expected:
    print(
        f"rapidocr-onnxruntime version mismatch: installed {actual!r}, "
        f"pinned {expected!r} (requirements.txt drifted from the venv)",
        file=sys.stderr,
    )
    sys.exit(1)

# MAJOR-3: construct the engine and assert the private attributes
# ocr_pages.py actually touches — a bare import is not enough (it also
# succeeded on the broken 1.4.4 build).
engine = RapidOCR()
for attr in (
    "text_recognizer",
    "text_detector",
    "load_img",
    "sorted_boxes",
    "get_crop_img_list",
    "use_angle_cls",
):
    if not hasattr(engine, attr):
        print(
            f"RapidOCR() engine is missing attribute {attr!r} that "
            "scraper/scripts/ocr_pages.py relies on",
            file=sys.stderr,
        )
        sys.exit(1)
'; then
    echo "FATAL: import smoke check failed for venv build at $new_dir — not swapped into $PYTHON_VENV_DIR; the previous venv (if any) keeps serving the scraper." >&2
    safe_rm_venv_dir "$new_dir"
    return 1
  fi

  log "Scraper Python venv smoke check passed — installed versions:"
  "$new_dir/bin/python" -m pip freeze | grep -Ei '^(pdfplumber|pypdfium2|rapidocr-onnxruntime|numpy|onnxruntime|opencv-python|pillow|pyclipper|shapely|six|PyYAML|pdfminer\.six)==' || \
    warn "setup_python_venv: expected pinned packages not found in pip freeze output"

  # Swap: the OLD venv is only ever replaced after the NEW one built AND
  # smoke-tested clean above — a failed build never reaches this point, so
  # the last-good venv is never destroyed by a bad one. W-111 round 3
  # CRITICAL-1: BOTH mv calls are checked. If the second mv (new -> live)
  # fails (ENOSPC, permissions), the old venv is moved back so the scraper
  # keeps serving the last-good build instead of being left with none.
  safe_rm_venv_dir "$old_dir" || return 1
  local had_old=0
  if [ -d "$PYTHON_VENV_DIR" ]; then
    if ! mv "$PYTHON_VENV_DIR" "$old_dir"; then
      echo "FATAL: 'mv $PYTHON_VENV_DIR $old_dir' failed — venv swap aborted; $PYTHON_VENV_DIR left untouched." >&2
      safe_rm_venv_dir "$new_dir"
      return 1
    fi
    had_old=1
  fi

  if ! mv "$new_dir" "$PYTHON_VENV_DIR"; then
    echo "FATAL: 'mv $new_dir $PYTHON_VENV_DIR' failed after the old venv was moved aside — restoring the last-good venv." >&2
    if [ "$had_old" -eq 1 ]; then
      if ! mv "$old_dir" "$PYTHON_VENV_DIR"; then
        echo "FATAL: restore of $old_dir to $PYTHON_VENV_DIR ALSO failed — $PYTHON_VENV_DIR has NO working venv. Manual recovery required." >&2
        return 1
      fi
      echo "Restored the last-good venv to $PYTHON_VENV_DIR." >&2
    fi
    safe_rm_venv_dir "$new_dir"
    return 1
  fi
  safe_rm_venv_dir "$old_dir" || warn "setup_python_venv: could not remove $old_dir after a successful swap; the next deploy will fail at its stale-.old cleanup unless it is removed by hand"

  if ! [ -x "$PYTHON_VENV_DIR/bin/python" ]; then
    echo "FATAL: venv swap completed but $PYTHON_VENV_DIR/bin/python is not executable — refusing to report success." >&2
    return 1
  fi
  return 0
}

# #1259: re-check right before swapping the shared per-slot venv a live wake
# spawns python from (refuses unless DEPLOY_ALLOW_LIVE_RUN=1).
wait_for_no_live_cron_wake venv
log "Setting up scraper Python venv (W-111/W-112) at $PYTHON_VENV_DIR"
if ! setup_python_venv; then
  fatal "python venv setup failed for $RELEASE_NAME — 'current' was NOT touched; $CURRENT_LINK still serves the old release."
fi

# OD-174 / prod-upgrade-path: a database that predates the row-key promotion
# migration (20261206190738) cannot take it in the same `drizzle-kit migrate`
# transaction as the migration that adds normalized_name / heading_hash, because
# every existing child row is '' at that point and the promotion's precheck
# refuses the first IPO with two of them. When the promotion is still pending
# for THIS database, migrate to the step before it, backfill the keys with the
# repair tools (docs/ops/prod-ops-recipes.md 8c/8d), collapse surplus duplicate
# rows (OD-192; refuse on a group whose rows differ in content), and let the
# normal migrate below apply the promotion.
# A database that already has the promotion (every staging window) takes the
# "applied" branch and this function does nothing.
PROMOTION_TAG="20261206190738_promote_gated_c3_e1_e2"
stage_promotion_prereqs() {
  local database_url="$1" journal_path="$2"
  # Run from the release dir, not the runner checkout: only the release has node_modules (pg).
  local helper="$RELEASE_DIR/scripts/deploy/staged-promotion-prereqs.mjs"
  local state
  if ! state="$(node "$helper" status "$database_url" "$journal_path" "$PROMOTION_TAG")"; then
    echo "FATAL: could not read whether the row-key promotion is pending (see the line above)." >&2
    return 1
  fi
  if [ "$state" != "pending" ]; then
    log "Row-key promotion $PROMOTION_TAG already applied on slot '$SLOT' - no staged upgrade needed"
    return 0
  fi
  log "Row-key promotion $PROMOTION_TAG is pending on slot '$SLOT' - staged upgrade (migrate to the step before it, backfill keys, then the real migrate)"
  # B16 guard 2: the dump was decided and taken in apply_migrations (decide_and_take_dump) before this function,
  # before stage 1 (which can drop columns, e.g. 20260918201752) and before every dedupe delete below. A pending
  # promotion is an unrecorded journal entry, so the decision is always "taken"; anything else is a defect here.
  if [ "${DUMP_STATE:-}" != "taken" ]; then
    echo "FATAL: the row-key promotion is pending but no database dump was taken this run (DUMP_STATE='${DUMP_STATE:-}'); refusing to stage-migrate or delete; the database is unchanged." >&2
    return 1
  fi
  local staged_dir kept
  staged_dir="$(mktemp -d "${TMPDIR:-/tmp}/ipodhan-staged-migrations.XXXXXX")" || return 1
  rmdir "$staged_dir"
  if ! kept="$(node "$helper" stage "$RELEASE_DIR/web/drizzle/migrations" "$PROMOTION_TAG" "$staged_dir")"; then
    echo "FATAL: could not stage the migrations before $PROMOTION_TAG." >&2
    return 1
  fi
  local cfg="$staged_dir.drizzle.config.mjs"
  cat > "$cfg" <<CFG
export default {
  dialect: 'postgresql',
  schema: '$RELEASE_DIR/packages/shared/src/db/schema.ts',
  out: '$staged_dir',
  dbCredentials: { url: process.env.DATABASE_URL },
};
CFG
  log "Stage 1: drizzle-kit migrate through the first $kept journal entries"
  if ! ( cd "$RELEASE_DIR/web" && run_with_env_file "$WEB_ENV_FILE" npx drizzle-kit migrate --config "$cfg" ); then
    echo "FATAL: stage-1 migrate failed; the database is unchanged by this step." >&2
    rm -rf "$staged_dir" "$cfg"
    return 1
  fi
  rm -rf "$staged_dir" "$cfg"
  local allow_prod=""
  [ "$SLOT" = "prod" ] && allow_prod="--allow-prod"
  log "Stage 2: backfill normalized_name (idempotent, additive)"
  # shellcheck disable=SC2086  # $allow_prod is empty or one flag
  if ! ( cd "$RELEASE_DIR/scraper" && run_with_env_file "$SCRAPER_ENV_FILE" npx tsx scripts/backfill-normalized-name.ts --apply $allow_prod ); then
    echo "FATAL: backfill-normalized-name failed." >&2
    return 1
  fi
  log "Stage 2: backfill risk-factor heading_hash (idempotent, additive)"
  # shellcheck disable=SC2086
  if ! ( cd "$RELEASE_DIR/scraper" && run_with_env_file "$SCRAPER_ENV_FILE" npx tsx scripts/repair-risk-factor-heading-hash.ts --backfill --apply $allow_prod ); then
    echo "FATAL: heading_hash backfill failed." >&2
    return 1
  fi
  # Owner, 2026-12-13 (OD-192): the deploy removes surplus duplicate rows itself. A dry run that
  # only reports them let the real migrate reach the promotion's precheck and stop there, with
  # stage 1 already committed (measured on prod 2026-12-13: 1 intermediary group, 26 risk-factor
  # groups). Each tool keeps the fullest row, writes every deleted row to its ledger, and exits
  # non-zero on a group it will not collapse (rows that differ in content, or an admin-owned list).
  # Order: BOTH dry runs first, so a group neither tool will collapse stops the deploy before
  # anything is deleted; then both applies. The ledgers are copied out of the release dir after
  # every step, because a failed deploy removes the release dir.
  local ledger_dir="$ROOT/shared/repair-ledgers/$SLOT/$RELEASE_NAME"
  keep_repair_ledgers() {
    mkdir -p "$ledger_dir" 2>/dev/null || { log "WARN: could not create $ledger_dir; repair ledgers stay in the release dir only"; return 0; }
    cp -f "$RELEASE_DIR"/scraper/logs/*.json "$RELEASE_DIR"/scraper/scripts/state/*.json "$ledger_dir"/ 2>/dev/null || true
  }
  stage2_state() {
    echo "       STATE: the database is at the step before the promotion (stage-1 migrations are committed), keys are backfilled," >&2
    echo "       'current' still serves the old release. Surplus rows deleted so far are in the ledgers under $ledger_dir." >&2
    echo "       A redeploy is safe: the staged migrate, the backfills and the dedupes are all re-runnable." >&2
  }
  keep_repair_ledgers
  log "Stage 2: dry run of both dedupes (nothing is deleted unless both can collapse every group)"
  # shellcheck disable=SC2086
  if ! ( cd "$RELEASE_DIR/scraper" && run_with_env_file "$SCRAPER_ENV_FILE" npx tsx scripts/dedupe-ipo-intermediaries.ts $allow_prod ); then
    keep_repair_ledgers
    echo "FATAL: ipo_intermediaries has a duplicate group the tool will not collapse (rows differ in a contact field, or an admin-owned list), or the tool failed (see above). Nothing was deleted." >&2
    echo "       Resolve the named groups with scraper/scripts/dedupe-ipo-intermediaries.ts (docs/ops/prod-ops-recipes.md 8c), then redeploy." >&2
    stage2_state
    return 1
  fi
  # shellcheck disable=SC2086
  if ! ( cd "$RELEASE_DIR/scraper" && run_with_env_file "$SCRAPER_ENV_FILE" npx tsx scripts/repair-risk-factor-heading-hash.ts --dedupe $allow_prod ); then
    keep_repair_ledgers
    echo "FATAL: ipo_risk_factors has a duplicate group the tool will not collapse (rows differ in content), or the tool failed (see above). Nothing was deleted." >&2
    echo "       Resolve the named groups (docs/ops/prod-ops-recipes.md 8d), then redeploy." >&2
    stage2_state
    return 1
  fi
  log "Stage 2: collapse duplicate ipo_intermediaries rows sharing (ipo_id, role, normalized_name)"
  # shellcheck disable=SC2086
  if ! ( cd "$RELEASE_DIR/scraper" && run_with_env_file "$SCRAPER_ENV_FILE" npx tsx scripts/dedupe-ipo-intermediaries.ts --apply $allow_prod ); then
    keep_repair_ledgers
    echo "FATAL: dedupe-ipo-intermediaries --apply failed after a clean dry run (see above)." >&2
    stage2_state
    return 1
  fi
  keep_repair_ledgers
  log "Stage 2: collapse duplicate risk-factor rows sharing (ipo_id, heading_hash)"
  # shellcheck disable=SC2086
  if ! ( cd "$RELEASE_DIR/scraper" && run_with_env_file "$SCRAPER_ENV_FILE" npx tsx scripts/repair-risk-factor-heading-hash.ts --dedupe --apply $allow_prod ); then
    keep_repair_ledgers
    echo "FATAL: repair-risk-factor-heading-hash --dedupe --apply failed after a clean dry run (see above)." >&2
    stage2_state
    return 1
  fi
  keep_repair_ledgers
  log "Stage 2: repair ledgers kept in $ledger_dir"
  return 0
}

# drizzle-kit migrate applies an entry only when its journal date is above the newest record in
# the database, so an entry dated below a wrongly dated record is skipped for good (prod,
# 2026-12-13, run 49115672039: normalized_name and row_key never arrived, and the next entry
# failed on row_key). Entries in that state are applied in one transaction before any migrate,
# and after the migrate every journal entry must be recorded, not only the newest date.
# Run from the release dir: only the release has node_modules (pg).
apply_skipped_journal_entries() {
  log "Applying journal entries drizzle-kit migrate would skip on slot '$SLOT' (none on a database with an honest ledger)"
  node "$RELEASE_DIR/scripts/deploy/skipped-migrations.mjs" apply "$1" "$RELEASE_DIR/web/drizzle/migrations"
}
assert_journal_recorded() {
  log "Asserting every journal entry is recorded in the target DB (not only the newest date)"
  node "$RELEASE_DIR/scripts/deploy/skipped-migrations.mjs" verify "$1" "$RELEASE_DIR/web/drizzle/migrations"
}

# B16 (OD-186 step 2): a deploy that has any journal entry to apply (skipped, pending, or the row-key promotion)
# takes a database dump first and refuses to go on without a usable one. A deploy with nothing to apply (a code-only
# hotfix, a rollback) is never blocked by a dump failure. Sets DUMP_STATE (declared local by apply_migrations) to
# taken|skipped. Every error of the read-only verify counts as "something to apply": it dumps.
decide_and_take_dump() {
  local database_url="$1" out rc skipped pending cause
  out="$(node "$RELEASE_DIR/scripts/deploy/skipped-migrations.mjs" verify "$database_url" "$RELEASE_DIR/web/drizzle/migrations" 2>&1)" && rc=0 || rc=$?
  if [ "$rc" -eq 0 ]; then
    log "DUMP_SKIPPED SKIPPED=0 PENDING=0 (no migration pending) slot '$SLOT'"
    DUMP_STATE="skipped"
    return 0
  fi
  skipped="$(printf '%s\n' "$out" | sed -n 's/^FATAL: \([0-9][0-9]*\) skipped and \([0-9][0-9]*\) pending.*/\1/p' | head -1)"
  pending="$(printf '%s\n' "$out" | sed -n 's/^FATAL: \([0-9][0-9]*\) skipped and \([0-9][0-9]*\) pending.*/\2/p' | head -1)"
  if [ -n "$skipped" ] && [ -n "$pending" ]; then
    log "DUMP_NEEDED SKIPPED=$skipped PENDING=$pending slot '$SLOT'"
  else
    cause="$(printf '%s' "$out" | head -c 300 | tr '\n' ' ' | sed -E 's#[a-z]+://[^ ]*#<url>#g')"
    log "DUMP_NEEDED verify error: ${cause:-no output, exit $rc} slot '$SLOT'"
  fi
  if ! run_with_env_file "$WEB_ENV_FILE" bash "$RELEASE_DIR/scripts/deploy/dump-before-delete.sh" "$ROOT/shared/db-dumps/$SLOT" "$RELEASE_NAME"; then
    echo "FATAL: no usable database dump, so nothing was migrated or deleted; the database is unchanged (see the REFUSED line above)." >&2
    return 1
  fi
  DUMP_STATE="taken"
  return 0
}

# ------------------------------- 7. apply + assert DB migrations BEFORE the flip
apply_migrations() {
  local DUMP_STATE=""
  if (( DRY_RUN )); then
    log "[dry-run] skipping real 'drizzle-kit migrate' + migrations-applied assert"
    return 0
  fi
  # #1308: the web env file reaches the migration tools only, never this
  # shell. DATABASE_URL is read out of it in a subshell (the file is sourced
  # there, so a value built from other keys resolves exactly as before).
  local database_url
  # shellcheck disable=SC2016  # expanded by the inner shell, after the env file is sourced
  database_url="$(run_with_env_file "$WEB_ENV_FILE" sh -c 'printf "%s" "${DATABASE_URL:-}"')" || database_url=""
  if [ -z "$database_url" ]; then
    echo "FATAL: DATABASE_URL not readable from $WEB_ENV_FILE - cannot migrate or assert." >&2
    return 1
  fi
  local journal_path="$RELEASE_DIR/web/drizzle/migrations/meta/_journal.json"

  if ! decide_and_take_dump "$database_url"; then
    return 1
  fi
  if [ "$DUMP_STATE" != "taken" ] && [ "$DUMP_STATE" != "skipped" ]; then
    echo "FATAL: no dump decision was made before the migrations (DUMP_STATE='$DUMP_STATE'); refusing to migrate." >&2
    return 1
  fi

  if ! apply_skipped_journal_entries "$database_url"; then
    echo "FATAL: could not apply the skipped journal entries for $RELEASE_NAME; the database is unchanged by this step." >&2
    return 1
  fi

  if ! stage_promotion_prereqs "$database_url" "$journal_path"; then
    echo "FATAL: staged upgrade before the row-key promotion migration failed for $RELEASE_NAME; 'current' was not flipped (the lines above say what the database holds now)." >&2
    return 1
  fi

  log "Applying database migrations (npx drizzle-kit migrate) for slot '$SLOT'"
  if ! ( cd "$RELEASE_DIR/web" && run_with_env_file "$WEB_ENV_FILE" npx drizzle-kit migrate ); then
    echo "FATAL: 'drizzle-kit migrate' failed for $RELEASE_NAME." >&2
    return 1
  fi

  log "Asserting the target DB is current with the journaled migration chain"
  if ! bash "$SCRIPT_DIR/assert-migrations-applied.sh" "$database_url" "$journal_path"; then
    echo "FATAL: migrations-applied assert failed for $RELEASE_NAME (T-267)." >&2
    return 1
  fi

  if ! assert_journal_recorded "$database_url"; then
    echo "FATAL: a journaled migration is not recorded in the database for $RELEASE_NAME (see SKIPPED_ENTRY lines above)." >&2
    return 1
  fi

  log "Asserting the target DB's live columns/matviews match packages/shared/src/db/schema.ts (T-330)"
  # SCHEMA_DRIFT_IGNORE_GATED=1 (item 1 slice s10, #464): honour the SAME
  # known-gated registry pr-gate.yml already trusts (assert-schema-drift.ts,
  # KNOWN_GATED_*). Without it, a slot that legitimately has not yet had the
  # hand-applied E1 row-key unique constraints (web/drizzle/migrations/_gated/
  # E1_row_key_unique_constraints.sql) can never deploy — the assert reports
  # those three EXPECTED gaps as fatal drift on every run. This env prefix is
  # scoped to this one command only (never exported), so it does not weaken
  # any other check in this function or file.
  # 2026-12-06: E1/E2/C3 are now journaled (20261206190738_promote_gated_c3_e1_e2),
  # so every KNOWN_GATED_* registry is empty and this prefix currently filters
  # nothing; it stays so a future, deliberately registered gated gap behaves the
  # same here as in its own PR.
  if ! ( cd "$RELEASE_DIR" && run_with_env_file "$WEB_ENV_FILE" env SCHEMA_DRIFT_IGNORE_GATED=1 npx tsx scripts/assert-schema-drift.ts "$database_url" ); then
    echo "FATAL: schema-drift assert failed for $RELEASE_NAME (T-330) — the journal says migrations applied," >&2
    echo "       but a live column/matview disagrees with schema.ts. See the named drift above." >&2
    return 1
  fi
}

# #1259: re-check right before migrating the schema old code may still write.
wait_for_no_live_cron_wake migrations
if ! apply_migrations; then
  fatal "migration step failed for $RELEASE_NAME — 'current' was NOT touched; $CURRENT_LINK still serves the old release."
fi

# ---------------------------------------------- 8. health-probe BEFORE the flip
probe_release() {
  if (( DRY_RUN )); then
    log "[dry-run] skipping pre-flip probe on 127.0.0.1:$PROBE_PORT"
    return 0
  fi
  log "Health-probing the NEW release on 127.0.0.1:$PROBE_PORT (before the flip)"

  # MINOR(c) round 2: PROBE_PORT must differ from the web app's own live
  # PORT (read from WEB_ENV_FILE, default 3000 — same fallback
  # verify_public_health() uses) — otherwise the "already in use" check
  # below would just be detecting/racing the live pm2-managed web app.
  local web_port_raw; web_port_raw="$(grep -E '^PORT=' "$WEB_ENV_FILE" 2>/dev/null | tail -n1 | cut -d= -f2- || true)"
  if [ -z "$web_port_raw" ]; then
    log "PROBE_PORT-vs-web-PORT guard skipped: no PORT= found in $WEB_ENV_FILE (fail-open)"
  else
    # W-136 review MINOR-4: strip surrounding single/double quotes
    # (PORT="3000" / PORT='3000') before comparing — an unstripped quote made
    # ["3000"] != [3000] so the guard silently never fired.
    local web_port; web_port="$(printf '%s' "$web_port_raw" | sed -E 's/^["'"'"']|["'"'"']$//g')"
    if [ "$PROBE_PORT" = "${web_port:-3000}" ]; then
      echo "FATAL: PROBE_PORT ($PROBE_PORT) is the same as the web app's own PORT (${web_port:-3000}) — refusing to start the pre-flip probe on the live app's port. Set DEPLOY_PROBE_PORT to a distinct value." >&2
      return 1
    fi
  fi

  # W-136: refuse to start the probe if something is already holding the
  # port — a stale orphan from an earlier aborted deploy must be surfaced
  # (with its pid) rather than silently reused/raced.
  # MINOR(a) round 2: `fuser -n tcp` also matches OUTBOUND connections to a
  # remote :$PROBE_PORT, not just LISTENING sockets — a box with an
  # unrelated outbound connection to some remote :3999 would false-fatal
  # here. `ss -ltnp` reports LISTENING sockets only; prefer it, fall back
  # to fuser (kill tool, not a listener check) only when ss is unavailable.
  if command -v ss >/dev/null 2>&1; then
    local holder_line; holder_line="$(ss -ltnp "( sport = :$PROBE_PORT )" 2>/dev/null | grep LISTEN || true)"
    if [ -n "$holder_line" ]; then
      echo "FATAL: PROBE_PORT $PROBE_PORT is already in use (listener: $holder_line) — refusing to start the pre-flip probe. This is likely a stale orphan from an earlier aborted deploy; investigate and kill it manually before retrying." >&2
      return 1
    fi
  elif command -v fuser >/dev/null 2>&1; then
    local holder_pid; holder_pid="$(fuser -n tcp "$PROBE_PORT" 2>/dev/null | tr -d ' ')"
    if [ -n "$holder_pid" ]; then
      echo "FATAL: PROBE_PORT $PROBE_PORT is already in use (held by pid $holder_pid) — refusing to start the pre-flip probe. This is likely a stale orphan from an earlier aborted deploy; investigate and kill it manually before retrying." >&2
      return 1
    fi
  fi

  local pidfile="/tmp/ipodhan-preflip-probe-$SLOT.pid"
  rm -f "$pidfile"
  # W-169: recorded so cleanup_probe()'s port-listener escalation can refuse
  # to kill a pre-existing process that merely happens to be listening on
  # PROBE_PORT (see the start-time guard below) � only a listener that
  # started at/after this probe is ever a direct-kill target.
  local probe_start_ts; probe_start_ts="$(date +%s)"
  if command -v setsid >/dev/null 2>&1; then
    ( cd "$RELEASE_DIR/web" && PORT="$PROBE_PORT" setsid nohup npm run start >/tmp/ipodhan-preflip-probe-"$SLOT".log 2>&1 & echo $! > "$pidfile" )
  else
    log "WARN: setsid not found — the probe's child processes (sh -c next start / next-server) will NOT be in the same process group and may survive cleanup_probe()'s kill. Install setsid (util-linux) on this host."
    ( cd "$RELEASE_DIR/web" && PORT="$PROBE_PORT" nohup npm run start >/tmp/ipodhan-preflip-probe-"$SLOT".log 2>&1 & echo $! > "$pidfile" )
  fi
  local pid; pid="$(cat "$pidfile")"
  # With setsid, the child's PID equals its PGID (setsid makes it the group
  # leader of a new session) — so -$pid targets the whole process group,
  # not just the npm parent. Without setsid this degrades to a plain kill.
  cleanup_probe() {
    local pgid="$pid"
    kill -TERM -- -"$pgid" 2>/dev/null || kill "$pid" 2>/dev/null || true

    # W-136b: waiting on the LEADER pid alone is wrong — the next-server
    # CHILD process routinely outlives the `sh -c`/setsid leader by a few
    # seconds after TERM, so the old "wait up to 5s for $pid, then check
    # the port once" sequence found the port still held on every real
    # deploy and fell through to the direct-listener-kill / fuser -k backstop
    # every time ("WARN: PROBE_PORT ... still has a listener ... trying a
    # direct listener kill first (fuser -k only if that fails)").
    # Poll for the PORT itself to free up (leader dead AND no listener),
    # not just the leader — that is the actual condition we need.
    local wait_secs="${PROBE_CLEANUP_WAIT_SECS:-10}"
    if ! printf '%s' "$wait_secs" | grep -qE '^[0-9]+$'; then
      log "WARN: PROBE_CLEANUP_WAIT_SECS='$wait_secs' is not a non-negative integer — using the default of 10s."
      wait_secs=10
    fi
    local have_ss=0
    if command -v ss >/dev/null 2>&1; then
      have_ss=1
    fi
    # round 2 MINOR(3): `ss` exiting non-zero (a real error — permission,
    # netns, transient failure) must NOT be read as "no listener" — piping
    # its (empty) output through `grep -c LISTEN || true` silently turned
    # an ss ERROR into a false "port is free". Check ss's own exit status
    # first; only trust its output when it actually succeeded.
    _probe_port_state() {
      local out status
      out="$(ss -ltn "( sport = :$PROBE_PORT )" 2>/dev/null)"
      status=$?
      if [ "$status" -ne 0 ]; then
        echo "unknown"
        return
      fi
      if printf '%s\n' "$out" | grep -q LISTEN; then
        echo "listening"
      else
        echo "free"
      fi
    }
    local waited=0 port_free=0
    if [ "$have_ss" -eq 1 ]; then
      while [ "$waited" -lt "$wait_secs" ]; do
        local leader_gone=0
        kill -0 "$pid" 2>/dev/null || leader_gone=1
        local port_state; port_state="$(_probe_port_state)"
        if [ "$leader_gone" -eq 1 ] && [ "$port_state" = "free" ]; then
          port_free=1
          break
        fi
        sleep 1
        waited=$((waited + 1))
      done
      if [ "$port_free" -eq 1 ]; then
        log "probe port $PROBE_PORT free after ${waited}s"
      fi
    else
      log "WARN: ss not found — cleanup_probe() can only wait on the leader pid, not confirm PROBE_PORT $PROBE_PORT actually freed up. Install ss (iproute2) on this host for a reliable probe-port wait; falling back to a leader-only wait."
      while [ "$waited" -lt "$wait_secs" ]; do
        kill -0 "$pid" 2>/dev/null || break
        sleep 1
        waited=$((waited + 1))
      done
    fi

    if [ "$have_ss" -eq 1 ] && [ "$port_free" -ne 1 ]; then
      kill -KILL -- -"$pgid" 2>/dev/null || kill -KILL "$pid" 2>/dev/null || true
      local kwaited=0
      while [ "$kwaited" -lt 3 ]; do
        local port_state; port_state="$(_probe_port_state)"
        if [ "$port_state" = "free" ]; then
          port_free=1
          log "probe port $PROBE_PORT free after $((waited + kwaited))s"
          break
        fi
        sleep 1
        kwaited=$((kwaited + 1))
      done
    elif [ "$have_ss" -ne 1 ] && kill -0 "$pid" 2>/dev/null; then
      kill -KILL -- -"$pgid" 2>/dev/null || kill -KILL "$pid" 2>/dev/null || true
    fi
    # Verify the probe port is actually free -- a survivor here means a
    # stray production-bound server could still be listening.
    if command -v ss >/dev/null 2>&1; then
      local still_listening; still_listening="$(ss -ltn "( sport = :$PROBE_PORT )" 2>/dev/null | grep -c LISTEN || true)"
      if [ "${still_listening:-0}" -gt 0 ]; then
        echo "WARN: PROBE_PORT $PROBE_PORT still has a listener after cleanup_probe() killed pid $pid (pgid $pgid) — trying a direct listener kill first (fuser -k only if that fails)." >&2

        # W-169: root cause is that the group TERM/KILL above only ever
        # reaches processes in $pgid -- the next-server CHILD frequently
        # lands OUTSIDE that group (npm/next spawn their own session on
        # some npm/Next versions), so a blind fuser -k was the only thing
        # that ever freed the port, with no pm2/age guard on what it
        # kills. Target the ACTUAL listener pid(s) directly instead: find
        # them by port (ss preferred -- reports pid=NNN per listener;
        # fuser query as fallback), skip a pm2-managed one (never kill a
        # pm2 God Daemon / pm2-managed app), skip one that predates this
        # probe (a pre-existing, unrelated listener), then TERM -> wait ->
        # KILL -> wait each surviving target directly.
        local listener_pids=""
        if command -v ss >/dev/null 2>&1; then
          listener_pids="$(ss -ltnp "( sport = :$PROBE_PORT )" 2>/dev/null             | grep -oE 'pid=[0-9]+' | cut -d= -f2 | sort -u | tr '
' ' ')"
        fi
        if [ -z "$listener_pids" ] && command -v fuser >/dev/null 2>&1; then
          listener_pids="$(fuser -n tcp "$PROBE_PORT" 2>/dev/null | tr -s ' 	' '
' | grep -E '^[0-9]+$' | sort -u | tr '
' ' ')"
        fi

        local any_direct_target=0 direct_kill_waited=0
        for lpid in $listener_pids; do
          [ -n "$lpid" ] || continue

          # pm2 guard (reused from vps-disk-hygiene.sh's orphan-sweep W-136
          # guard): never signal a pid whose group leader or direct parent
          # cmdline names pm2 -- the PM2 God Daemon and every app it
          # manages share process groups/lineage; killing one can take the
          # others down with it. Left to pm2 untouched, WARN only.
          local lpgid lppid leader_cmd parent_cmd
          lpgid="$(ps -o pgid= -p "$lpid" 2>/dev/null | tr -d ' ' || true)"
          lppid="$(ps -o ppid= -p "$lpid" 2>/dev/null | tr -d ' ' || true)"
          leader_cmd=""
          case "$lpgid" in
            ''|*[!0-9]*|1) : ;;
            *) leader_cmd="$(ps -o cmd= -p "$lpgid" 2>/dev/null || true)" ;;
          esac
          parent_cmd=""
          case "$lppid" in
            ''|*[!0-9]*|1) : ;;
            *) parent_cmd="$(ps -o cmd= -p "$lppid" 2>/dev/null || true)" ;;
          esac
          if printf '%s
%s' "$leader_cmd" "$parent_cmd" | grep -qiE 'pm2'; then
            echo "WARN: PROBE_PORT $PROBE_PORT listener pid=$lpid is pm2-managed (leader/parent cmdline matches pm2) -- left to pm2, NOT killed." >&2
            continue
          fi

          # Start-time guard: never kill a listener that predates THIS
          # probe -- it is an unrelated process that merely happens to be
          # bound to PROBE_PORT (e.g. a stale orphan a human is already
          # investigating), not the probe's own escaped child.
          #
          # W-169 round 3: this must FAIL SAFE. An empty/unparseable
          # lstart_ts (ps lookup failed, or `date -d` could not parse the
          # lstart format on this host) previously fell through the
          # `[ -n "$lstart_ts" ]` guard and got killed anyway -- an
          # unknown age must be treated the same as "too old to touch",
          # not "young enough to kill".
          local lstart lstart_ts
          lstart="$(ps -o lstart= -p "$lpid" 2>/dev/null || true)"
          lstart_ts="$( [ -n "$lstart" ] && date -d "$lstart" +%s 2>/dev/null || true)"
          if [ -z "$lstart_ts" ]; then
            echo "WARN: PROBE_PORT $PROBE_PORT listener pid=$lpid has an unparseable/unknown start time (lstart='$lstart') -- left alone, NOT killed (fail-safe)." >&2
            continue
          fi
          if [ "$lstart_ts" -lt "$probe_start_ts" ]; then
            echo "WARN: PROBE_PORT $PROBE_PORT listener pid=$lpid started before this probe (lstart=$lstart) -- left alone, NOT killed." >&2
            continue
          fi

          any_direct_target=1
          kill -TERM "$lpid" 2>/dev/null || true
          local lwaited=0
          while [ "$lwaited" -lt "$wait_secs" ] && kill -0 "$lpid" 2>/dev/null; do
            sleep 1
            lwaited=$((lwaited + 1))
          done
          [ "$lwaited" -gt "$direct_kill_waited" ] && direct_kill_waited="$lwaited"
          if kill -0 "$lpid" 2>/dev/null; then
            kill -KILL "$lpid" 2>/dev/null || true
            sleep 3
            direct_kill_waited=$((direct_kill_waited + 3))
          fi
        done

        if [ "$any_direct_target" -eq 1 ]; then
          local direct_check; direct_check="$(ss -ltn "( sport = :$PROBE_PORT )" 2>/dev/null | grep -c LISTEN || true)"
          if [ "${direct_check:-0}" -eq 0 ]; then
            log "probe port $PROBE_PORT free after ${direct_kill_waited}s (direct listener kill)"
            still_listening=0
          fi
        fi

        if [ "${still_listening:-0}" -gt 0 ]; then
          if command -v fuser >/dev/null 2>&1; then
            local survivors; survivors="$(fuser -n tcp "$PROBE_PORT" 2>/dev/null | tr -d ' ')"
            echo "WARN: surviving pid(s) on PROBE_PORT $PROBE_PORT: ${survivors:-unknown}" >&2
            fuser -k -n tcp "$PROBE_PORT" 2>/dev/null || true
            sleep 1
            local final_check; final_check="$(ss -ltn "( sport = :$PROBE_PORT )" 2>/dev/null | grep -c LISTEN || true)"
            if [ "${final_check:-0}" -gt 0 ]; then
              echo "FATAL: PROBE_PORT $PROBE_PORT still has a listener after fuser -k -- a stray process may still be bound to it. Refusing to proceed with the flip." >&2
              PROBE_CLEANUP_FAILED=1
            fi
          fi
        fi
      fi
    fi
  }
  trap cleanup_probe RETURN

  local waited=0 root_code=000 health_code=000
  while [ "$waited" -lt "$HEALTH_TIMEOUT" ]; do
    root_code="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PROBE_PORT/" || true)"
    health_code="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PROBE_PORT/api/health" || true)"
    if [ "$root_code" = "200" ] && [ "$health_code" = "200" ]; then
      log "Pre-flip probe: / = $root_code, /api/health = $health_code"
      return 0
    fi
    sleep 1
    waited=$((waited + 1))
  done
  echo "ERROR: pre-flip probe failed (/ = $root_code, /api/health = $health_code) after ${HEALTH_TIMEOUT}s." >&2
  tail -40 /tmp/ipodhan-preflip-probe-"$SLOT".log >&2 || true
  return 1
}

PROBE_CLEANUP_FAILED=0
if ! probe_release; then
  fatal "pre-flip health probe failed for $RELEASE_NAME — 'current' was NOT touched; $CURRENT_LINK still serves the old release."
fi
if [ "$PROBE_CLEANUP_FAILED" -ne 0 ]; then
  fatal "pre-flip probe cleanup failed for $RELEASE_NAME — a stray process may still be listening on PROBE_PORT $PROBE_PORT; refusing to flip $CURRENT_LINK. Investigate and kill it manually before retrying."
fi

# --------------------------------- 8.5 deployed-sha lineage gate (2nd guard)
# Second, idempotent call to the same assert_deployed_sha_lineage() defined
# above (step 0.5, right after $SHA was resolved — see that comment for the
# full RCA/round-2 rationale). $SHA itself is never mutated between there
# and here, but the flip is the point of no return, so it gets its own
# check regardless of what changes upstream of it in the future.
if (( DRY_RUN )); then
  if [ -n "${DEPLOY_TEST_LINEAGE_SHA:-}" ]; then
    assert_deployed_sha_lineage "$DEPLOY_TEST_LINEAGE_SHA"
  else
    log "[dry-run] skipping deployed-sha lineage 2nd guard (set DEPLOY_TEST_LINEAGE_SHA to exercise it)"
  fi
else
  assert_deployed_sha_lineage "$SHA"
fi

# --- Deployed-config preflight: a config the deployed schema refuses must not
# --- ship as a GREEN deploy (#793) --------------------------------------------
# Several files under <release>/scraper/config/ are SYMLINKS into
# $ROOT/shared/config/$SLOT/ (step 5.1 above), and this script deliberately
# NEVER overwrites an existing shared file - only scripts/ops/deploy-config.sh
# does, as a separate manual step. So a single commit can ship a TIGHTER
# validator on the code path while the VALUE it validates stays at an older
# config-deploy sha, and the loader then refuses at process start.
#
# That is exactly the 2026-09-19 staging outage: b5614cc7 made
# `comparisonFamily` a required enum in field-manifest-schema.ts AND added it to
# the repo manifest in one commit; staging deployed the code, the shared
# manifest stayed a day old, all 190 fields failed validation, and the scraper
# died in 4-6 seconds every 30 minutes for six hours while the deploy reported
# SUCCESS - because the deploy's gate checks served sha, migrations and row
# counts, none of which require the scraper process to start.
#
# Same shape and same reason as preflight_scraper_wake() below: the failure
# happens at RUN time, long after pm2 has forked and returned 0, so it is
# checked HERE at DEPLOY time while someone is watching. It runs the scraper's
# OWN loaders against the DEPLOYED files (resolved through the symlink), so this
# verdict and the process-start verdict come from the same code and cannot drift.
#
# FAIL CLOSED: a missing node, a missing tsx, a missing script or a crash is a
# FAILED GATE, not a skip. A gate that silently skips is the bug being fixed.
#
# WHAT IT CANNOT CATCH: a shared config edited AFTER this moment, and any
# failure inside a cycle once it starts.
preflight_deployed_config() {
  local release_dir="$1"
  local script="$release_dir/scraper/src/scripts/validate-deployed-config.ts"

  if (( DRY_RUN )); then
    log "[dry-run] would run deployed-config preflight: $script"
    return 0
  fi

  if [ ! -f "$script" ]; then
    fatal "deployed-config preflight: $script is missing from the release — the gate that proves the scraper can load its config cannot run. Refusing to finish the deploy."
  fi

  local node_bin tsx_bin
  node_bin="${SCRAPER_NODE_BIN:-$(command -v node 2>/dev/null || true)}"
  if [ -z "$node_bin" ] || [ ! -x "$node_bin" ]; then
    fatal "deployed-config preflight: cannot find an executable node (PATH=$PATH). Refusing to finish the deploy rather than skipping the gate."
  fi
  # resolve_bin() already knows where npm workspace hoisting puts a binary, and
  # exits 1 with its own FATAL line when it is genuinely absent.
  tsx_bin="$(resolve_bin "$release_dir" tsx/dist/cli.mjs)"
  # resolve_bin exits 1 on absence, which `set -e` turns into an abort at THIS
  # call shape. Belt and braces anyway: if this function is ever moved into an
  # `if ! ...; then` condition (the shape preflight_scraper_wake is called with
  # at line ~701), set -e is suppressed, tsx_bin becomes empty, and `node ""`
  # enters the Node REPL and BLOCKS FOREVER. A deploy that hangs is worse than
  # one that fails, and it costs one line to make that impossible.
  if [ -z "$tsx_bin" ] || [ ! -f "$tsx_bin" ]; then
    fatal "deployed-config preflight: could not resolve tsx under $release_dir — refusing to finish the deploy rather than skipping the gate or hanging on a REPL."
  fi

  local out
  if out="$( cd "$release_dir/scraper" && TZ=UTC DEPLOY_SLOT="$SLOT" "$node_bin" "$tsx_bin" "$script" --release-dir "$release_dir" 2>&1 )"; then
    log "deployed-config preflight OK: $(printf '%s' "$out" | tail -n1)"
    return 0
  fi

  # Print the loader's OWN error text before failing (signal-ownership R6) - a
  # bare "config preflight failed" would send the operator to a log on a box
  # they may not have open, to read the line that is already right here.
  printf '%s\n' "$out" >&2
  fatal "deployed-config preflight FAILED: the DEPLOYED config does not satisfy the DEPLOYED schema (see the loader's own error above). The scraper would crash at process start, every cycle, while this deploy reported success. Run 'scripts/ops/deploy-config.sh --slot $SLOT --sha $SHA' to ship the config this code expects. Refusing to finish the deploy."
}

# ------------------- 8.7 deployed-config preflight, BEFORE the flip (#793) ---
# Deliberately the LAST gate before the point of no return, and deliberately
# not after it. Everything this needs exists by now: the shared-config symlinks
# were created at step 5.1 and the release's node_modules at step 6, so there is
# no technical reason to wait for the flip -- and two reasons not to.
#
# If this fatals here: `current` still points at the last good release, nothing
# is serving the new one, SCRAPER_RESUME_TARGET is still "prev" so the EXIT trap
# restores the PREVIOUS release, and cleanup_failed_release_dir removes the bad
# build. The deploy is a genuine no-op that exits red.
#
# If it ran after the flip (where it was first written), a refusal would leave
# `current` flipped, web already serving the new release, and the EXIT trap
# starting the scraper against the very release whose config it just proved
# unloadable -- i.e. the 2026-09-19 incident state, with a red exit code as the
# only difference. That is the alert without the safety.
preflight_deployed_config "$RELEASE_DIR"

# ------------------------------------------------------- 9. atomic pointer flip
PREVIOUS_RELEASE="$(read_current_link || true)"
log "Previous release: ${PREVIOUS_RELEASE:-<none - first release-dir deploy>}"

log "Flipping $CURRENT_LINK -> $RELEASE_DIR (atomic)"
atomic_flip_current "$RELEASE_DIR"
printf '%s\n' "$SHORT_SHA" > "$ROOT/DEPLOYED_SHA-$SLOT"
SCRAPER_RESUME_TARGET="new"

# -------------------------------------------------------- 10. restart + verify
restart_pm2() {
  local instances="${DEPLOY_WEB_INSTANCES:-2}"
  if (( DRY_RUN )); then
    # T-262F: emit the EXACT command sequence this function would run against
    # a real box, so scripts/tests/deploy-linux.test.sh can assert on it —
    # the checker that failed T-262 (#149) found that the old one-line
    # "[dry-run] would: ..." summary gave the regression suite nothing to
    # grep for, so reverting delete+start back to `pm2 reload` still passed
    # all 16 assertions. These lines are the actual command shape, not a
    # paraphrase: `pm2 delete <app>` followed by `pm2 start ... <realpath>`,
    # and they MUST NOT contain `pm2 reload` for the web app (see the
    # comment on the real branch below for why reload is wrong here).
    local release_realpath
    release_realpath="$(cd "$RELEASE_DIR" && pwd)"
    log "[dry-run] pm2 delete $PM2_WEB_APP"
    log "[dry-run] TZ=UTC pm2 start next/dist/bin/next --name $PM2_WEB_APP -i $instances -- start (cwd=$release_realpath/web, release=$release_realpath)"
    log "[dry-run] pm2 delete $PM2_SCRAPER_APP"
    log "[dry-run] TZ=UTC PYTHON_BIN=$PYTHON_BIN_PATH pm2 start scripts/scraper-wake.sh --name $PM2_SCRAPER_APP --no-treekill --kill-timeout 75000 --no-autorestart (cwd=$release_realpath/scraper, release=$release_realpath)"
    # The scheduled invoker is emitted on the dry-run path too. Without this
    # line a dry-run test can prove the pm2 start's shape but says NOTHING
    # about whether anything ever wakes the wrapper - which is exactly the
    # hole that let the scheduler go missing in the first place.
    install_scraper_cron
    install_staging_window_cron # no-op for prod; dry-run path mirrors the real one, same reasoning as above
    return 0
  fi
  # T-262: delete+start, NOT `pm2 reload`, for the web app. `pm2 reload`
  # reuses the ALREADY-RUNNING process's original launch script/cwd — it
  # does not repoint a pinned script path to the NEW release directory.
  # That is exactly what produced the 2026-08-22 staging 502 chain:
  # `current-staging` flipped forward, `pm2 reload` reported success, but
  # the live process kept serving out of the OLD release directory — which
  # the next prune then deleted out from under it (the pruning-side half of
  # this fix is collect_live_release_dirs() below). Delete+start guarantees
  # the running process's script/cwd point at the release we just flipped
  # `current` to, mirroring the scraper's existing delete+start semantics.
  # T-327 P2-7: TZ=UTC explicit on every pm2 start — this is the live path;
  # ecosystem.config.js's TZ:'UTC' is dead config here (deploy-linux.sh never
  # reads it) and is retired/documented as historical, not wired.
  pm2 delete "$PM2_WEB_APP" >/dev/null 2>&1 || true
  # #1308: the web env file reaches the web app's pm2 start ONLY (its PORT
  # among its keys: `next start` binds before it reads .env.local), never the
  # scraper's start below, which reads its own .env.
  ( cd "$RELEASE_DIR/web" && run_with_env_file "$WEB_ENV_FILE" env TZ=UTC DEPLOY_SLOT="$SLOT" pm2 start "$(resolve_bin "$RELEASE_DIR" next/dist/bin/next)" --name "$PM2_WEB_APP" \
      -i "$instances" -- start )
  # Scraper is delete+start (not reload) on every deploy — it is a one-shot
  # fork process, not a long-lived server (pm2-scheduled-one-shot-scraper.md).
  # Exact script/args mirror the existing ecosystem.config.js entry so the
  # Linux PM2 process list looks like the Windows one it is replacing.
  # W-111/W-112: PYTHON_BIN pins the auto-persist PDF/OCR extractor to the
  # deploy-managed venv (setup_python_venv() above) instead of whatever
  # `python`/`python3` happens to resolve on PATH.
  preflight_scraper_wake "$RELEASE_DIR/scripts/scraper-wake.sh"
  pm2 delete "$PM2_SCRAPER_APP" >/dev/null 2>&1 || true
  # W-178 round 2: see resume_scraper()'s comment above — default-expand
  # SCRAPER_CRON so this function's own test isolation (case 9b) doesn't
  # abort on an unbound variable under `set -u` before pm2 ever runs.
  # #624: --no-treekill makes pm2 signal the wrapper pid ONLY; the wrapper
  # passes one SIGTERM on to the job so it releases its locks, then SIGKILLs
  # whatever the job left running in its session (python extractors), since
  # with --no-treekill nothing else would. pm2's default
  # treekill signals every pid in the tree (node gets duplicate copies, and a
  # second copy aborts the release) and SIGKILLs the whole tree after 1600 ms.
  # --kill-timeout 75000 outlasts the wrapper's 60 s --kill-after backstop, so
  # pm2 never SIGKILLs a wrapper that is still waiting for a lock release.
  # Both are stored in pm2's app record, so a later `pm2 stop`/`delete` of this
  # app uses them too. scripts/tests/scraper-wake.test.sh case 22f pins them.
  ( cd "$RELEASE_DIR/scraper" && TZ=UTC PYTHON_BIN="$PYTHON_BIN_PATH" DEPLOY_SLOT="$SLOT" SCRAPER_WAKE_TRIGGER=deploy pm2 start "$RELEASE_DIR/scripts/scraper-wake.sh" --name "$PM2_SCRAPER_APP" \
      --no-treekill --kill-timeout 75000 --no-autorestart )
  # The alarm clock. Without this the wrapper above runs once and never again.
  install_scraper_cron
  install_staging_window_cron # no-op for prod; installs/refreshes the staging window line on every successful staging deploy
  SCRAPER_RESUME_TARGET="new" # scraper is already up against the new release; resume_scraper's EXIT trap becomes a no-op re-affirmation
}

# --- Wake preflight: a refusal at RUN time must not ship as a GREEN deploy ---
# Every scraper start site is `pm2 start --no-autorestart`, and pm2 returns 0 as
# soon as it has forked. So by the time the wrapper discovers it cannot resolve
# node, tsx or coreutils `timeout` and refuses with exit 78, the deploy step has
# ALREADY succeeded. Without this preflight the worst outcome this slice can
# produce is a GREEN DEPLOY WITH A SCRAPER THAT NEVER RUNS - worse than the
# defect it replaces, because the new machinery claims to work. signal-
# ownership.md R6: a gate prints its reason before a non-zero exit.
#
# Two different moments, two different mechanisms, deliberately: the wrapper
# refusing at RUN time is correct (better than running unbounded), and this
# refuses at DEPLOY time so the failure is visible while someone is watching.
# It calls the wrapper's OWN `--check`, so the two verdicts come from the same
# code and cannot drift apart.
#
# WHAT IT CATCHES: an unresolvable node, an unresolvable workspace tsx, and a
# missing `timeout` - i.e. every condition that makes the wrapper exit 78 today.
# WHAT IT CANNOT CATCH: anything that changes between this check and a wake two
# hours later (a PATH edit, an uninstalled coreutils, a pruned release dir), and
# any failure INSIDE the cycle once it starts - this proves the wrapper can
# start, never that a cycle will succeed.

preflight_scraper_wake() {
  local wake_script="$1"

  if (( DRY_RUN )); then
    log "[dry-run] would run wake preflight: $wake_script --check"
    return 0
  fi

  if [ ! -x "$wake_script" ]; then
    fatal "wake preflight: $wake_script is missing or not executable — the scheduled wake could never run. Nothing was started."
  fi

  local check_out
  if check_out="$( cd "$(dirname "$wake_script")/.." && TZ=UTC PYTHON_BIN="$PYTHON_BIN_PATH" DEPLOY_SLOT="$SLOT" "$wake_script" --check data 2>&1 )"; then
    log "wake preflight OK: $(printf '%s' "$check_out" | tail -n1)"
    return 0
  fi

  # Print the wrapper's OWN reason before failing - never a bare "preflight
  # failed", which would send the operator to read a log that says why on a box
  # they may not have open.
  printf '%s
' "$check_out" >&2
  fatal "wake preflight FAILED: the wake wrapper cannot run on this box (see its FATAL line above). pm2 would report success and the scraper would never wake. Refusing to finish the deploy."
}

# --- The scheduled invoker (item 7 slice 1) ---------------------------------
# WHY THIS EXISTS: pm2's --cron-restart was not only the kill switch, it was
# also the ALARM CLOCK. It is what woke the scraper every 30 minutes. Removing
# it (so a document read is no longer force-killed mid-flight, OD-55) takes the
# scheduler away with it: `pm2 start ... --no-autorestart` runs the wrapper
# ONCE at deploy and then the app sits exited. Worse, that state looks healthy
# - an exited app is exactly what pm2 is supposed to show for --no-autorestart
# - so a scraper that had silently stopped running would raise no alarm at all.
# The removal and its replacement therefore land together, never apart.
#
# OS-level cron, not a systemd timer: the design card deliberately does not
# choose between them, and this repo already schedules its VPS work through the
# deploying user's crontab (scripts/vps-prod-verify-cron.sh, vps-data-audit-
# cron.sh, vps-disk-hygiene.sh). Following the convention that is already on
# the box beats introducing a second scheduling mechanism for one job.
#
# CADENCE IS PRESERVED, NOT CHANGED: the line carries $SCRAPER_CRON, the same
# per-slot value that fed --cron-restart (*/30 for prod, 15,45 for staging so
# the two slots' extractors never land in the same minute on a 2-vCPU box -
# W-178). What changes is the MEANING of the wake: cron now STARTS a cycle and
# the wrapper skips if one is still running, where before pm2 KILLED whatever
# was running and started another.
#
# IDEMPOTENT AND SLOT-SCOPED: each line carries a unique marker comment
# (# ipodhan-scraper-wake:<SLOT>), and installing rewrites only lines bearing
# THIS slot's marker. A prod deploy never disturbs staging's line, and two
# deploys in a row leave exactly one line, not two.
#
# THE LIVE-FIGURES WAKE (item 7 S1, spec section 2.1 job table, OD-27/OD-28):
# a SECOND line, `scraper-wake.sh live`, every 30 minutes. It runs the
# live-figures job (subscription + demand graph in bidding hours, the
# grey-market premium whenever any IPO is UPCOMING or OPEN) under its own
# `scraper:live` lock, so a data job holding `scraper:cycle` never stands it
# still. The live job decides for itself whether anything is due; the cron line
# only has to wake it on every half hour, any day - GMP runs evenings, weekends
# and holidays too (OD-28, F-41), so the line carries no hour or weekday filter.
# OFFSET MINUTES (round 1, Tier A finding): prod live at 5,35 and staging live
# at 20,50 - never the same minute as ANY data wake (prod data */30 = :00/:30,
# staging data 15,45). Two node processes starting in one minute on the
# 2-vCPU box is the W-178 starvation shape, and the live job's own 300 s wake
# ceiling means a live run started at :05 is gone before :10, well clear of the
# next data wake. The minutes live in install_scraper_cron (one place, so the
# suite that evals that function alone sees the same values). The data line's
# cadence is unchanged in this slice.
# DISABLE / ROLLBACK: DEPLOY_SCRAPER_LIVE_JOB=0 makes the install write only the
# data line and REMOVE this slot's live line. Rolling back to a release built
# before this change does NOT remove it (that installer knows no live marker),
# and the old wrapper would run `scraper-wake.sh live` as a SECOND data wake, so
# a rollback past this change must also run, on the box, as the deploy user:
#   crontab -l | grep -vF '# ipodhan-scraper-live:<slot>' | crontab -
# TIMEZONE: the box's crontab runs in IST (see install_staging_window_cron
# below); an every-30-minutes line fires at the same instants in any zone, so
# this line needs no TZ prefix and no IST translation.
# THE CLOSED-IPO WAKE (item 7 S3, spec section 2.1 job table row "Closed-IPO
# job", section 6.1, OD-19/OD-22): a THIRD line, `scraper-wake.sh closed`,
# due at 22:00 IST -- prod `10,40 0-7,14-23 * * *`; staging
# `25,55 0-7,14-23 * * *`. A missed 22:00 run is made up at the next of these
# wakes. None from 08:00 to 14:00, so this job never holds the lock near the
# 09:45 opening-day check.
# ROUND 1 FIX (Tier A finding 1): the ORIGINAL lines here were `0 22 * * *`
# (prod) and `15 22 * * *` (staging) -- exactly the prod DATA wake's :00
# minute and the staging DATA wake's :15 minute (SCRAPER_CRON = `*/30` / `15,45`
# above). A data wake and the closed wake starting in the SAME crontab minute
# race for `scraper:cycle`; whichever process loses `lock.acquire` skips its
# turn with no retry, so the night's closed-IPO run was silently lost every
# time the two collided -- exactly the class this rule exists to close, self
# -inflicted by the cron table rather than a real overrun.
# The new minutes sit clear of EVERY existing wake on the box: prod data is
# :00/:30, prod live (item 7 S1) is :05/:35 -- closed uses :10/:40. Staging
# data is :15/:45, staging live is :20/:50 -- closed uses :25/:55.
# LATER WAKES: the line fires well beyond 22:xx. This is safe
# because `isClosedIpoJobDue` (scheduler/closed-ipo-job.ts) is a boundary
# check, not a per-wake trigger -- once `markCatchUpCadenceRan` stamps the
# 22:00-IST boundary as served, every later wake that same night (including
# the 23:xx retry) logs "22:00 IST boundary already served" and exits 0
# without touching `scraper:cycle`; the ten-a-night limit is read from the
# database, so a run that died half way is not given a fresh ten. See
# scraper/tests/unit/index-closed-job-wiring.test.ts and
# scripts/tests/scraper-wake.test.sh for the once-per-night proof. A later
# wake only helps the night whose run was lost to a lock race, a deploy or a
# box that was down -- it never runs the job twice.
# The box's crontab runs in IST (see the TIMEZONE note on
# install_staging_window_cron below), so these lines carry no TZ prefix or
# translation, same as the data and live lines. `scripts/scraper-wake.sh
# closed` itself passes `--job=closed` (item 7 S3) and reads the SAME
# `scraper:cycle` heavy lock the data job takes -- never `scraper:live` --
# because spec section 2.1's rule is that the two never run concurrently, not
# that closed gets its own lock.
# DISABLE / ROLLBACK: DEPLOY_SCRAPER_CLOSED_JOB=0 makes the install write only
# the data (and live) lines and REMOVE this slot's closed line -- the mirror of
# DEPLOY_SCRAPER_LIVE_JOB=0 below. A rollback past this change to a release
# built before it must also remove the line by hand on the box, as the deploy
# user:
#   crontab -l | grep -vF '# ipodhan-scraper-closed:<slot>' | crontab -
#
# Own marker (# ipodhan-scraper-live:<SLOT> / # ipodhan-scraper-closed:<SLOT>)
# so an install rewrites exactly this slot's lines and nothing else. Same log
# file as the data wake: the wake-starting and wake-skipped lines carry
# job=live, job=data or job=closed, and scripts/ops/wake-delta.mjs reads this
# one file.
SCRAPER_CRON_MARKER="# ipodhan-scraper-wake:$SLOT"
SCRAPER_LIVE_CRON_MARKER="# ipodhan-scraper-live:$SLOT"
SCRAPER_CLOSED_CRON_MARKER="# ipodhan-scraper-closed:$SLOT"
SCRAPER_OPENING_CRON_MARKER="# ipodhan-scraper-opening:$SLOT"
SCRAPER_PRICE_CRON_MARKER="# ipodhan-scraper-price:$SLOT"
SCRAPER_WAKE_LOG="${DEPLOY_SCRAPER_WAKE_LOG:-/var/log/ipodhan-scraper-wake-$SLOT.log}"
install_scraper_cron() {
  # MAJOR (Tier A review): the scheduled line pins $CURRENT_LINK, never a
  # release directory. A release dir is deleted by retention pruning after a
  # rollback or a few deploys, which would leave cron invoking a path that no
  # longer exists - failing every 30 minutes into a log nobody reads. `current`
  # is the pointer the deploy flips atomically and never prunes, so the
  # schedule survives rollbacks and pruning alike. This also makes the code
  # agree with docs/ops/prod-ops-recipes.md section 12, which already documents
  # the `current/...` form.
  local wake_script="${1:-$CURRENT_LINK/scripts/scraper-wake.sh}"
  # #698: every line cron runs is labelled as a scheduled wake. The wrapper
  # exports it and the scraper writes it onto each scraper_steps row, which is
  # how scripts/assert-repair-held.mjs tells a scheduled cycle from a deploy
  # restart (the pm2 start lines below pass SCRAPER_WAKE_TRIGGER=deploy). The
  # assignment sits inside the command, after the five time fields, so the
  # #663 crontab check (cadence prefix + current-symlink fragment) and the
  # marker filter below are unchanged, and an old unlabelled line is replaced
  # by marker like any other.
  local wake_cmd="SCRAPER_WAKE_TRIGGER=schedule $wake_script"
  # The wrapper is cwd-independent by design, so cron needs no `cd`. Output is
  # appended to a slot-scoped log because a cron job's stdout otherwise goes to
  # local mail nobody reads - and the skip/ceiling lines ARE the proof artifact
  # this slice exists to produce, so they must land somewhere greppable.
  local cron_line="$SCRAPER_CRON $wake_cmd data >> $SCRAPER_WAKE_LOG 2>&1 $SCRAPER_CRON_MARKER"
  # Defaults here too (not only at the top level) so this function stays
  # self-contained when the suite extracts and evals it on its own.
  local live_marker="${SCRAPER_LIVE_CRON_MARKER:-# ipodhan-scraper-live:$SLOT}"
  # Live minutes, offset from every data wake (see the section comment above):
  # prod 5,35 / staging 20,50. Every 30 min, any hour, any day (IST crontab).
  local live_cron="${SCRAPER_LIVE_CRON:-}"
  if [ -z "$live_cron" ]; then
    if [ "$SLOT" = "prod" ]; then live_cron='5,35 * * * *'; else live_cron='20,50 * * * *'; fi
  fi
  local live_line="$live_cron $wake_cmd live >> $SCRAPER_WAKE_LOG 2>&1 $live_marker"
  local live_enabled=1
  [ "${DEPLOY_SCRAPER_LIVE_JOB:-1}" = "0" ] && live_enabled=0

  local closed_marker="${SCRAPER_CLOSED_CRON_MARKER:-# ipodhan-scraper-closed:$SLOT}"
  # Closed-IPO minutes (round 1 fix, Tier A finding 1): offset clear of every
  # data/live minute on this slot
  # (prod data :00/:30, live :05/:35 -> closed :10/:40; staging data :15/:45,
  # live :20/:50 -> closed :25/:55). See the section comment above for why the
  # later wakes never double-run the job. No hour from 8 to 13 (09:45 check).
  local closed_cron="${SCRAPER_CLOSED_CRON:-}"
  if [ -z "$closed_cron" ]; then
    if [ "$SLOT" = "prod" ]; then closed_cron='10,40 0-7,14-23 * * *'; else closed_cron='25,55 0-7,14-23 * * *'; fi
  fi
  local closed_line="$closed_cron $wake_cmd closed >> $SCRAPER_WAKE_LOG 2>&1 $closed_marker"
  local closed_enabled=1
  [ "${DEPLOY_SCRAPER_CLOSED_JOB:-1}" = "0" ] && closed_enabled=0

  local opening_marker="${SCRAPER_OPENING_CRON_MARKER:-# ipodhan-scraper-opening:$SLOT}"
  # Item 7 S4 (OD-31): the opening-day check, about 09:45 IST (PROVISIONAL,
  # see scraper/src/scheduler/opening-day-check.ts and
  # docs/design/probes/exchange-list-change-time.out.json). Prod uses 09:45
  # itself -- clear of prod's data (:00/:30), live (:05/:35) and closed
  # (:10/:40) minutes. Staging cannot share 09:45 with its OWN data wake
  # (data 08:15/etc -> :15/:45 every hour, so 09:45 collides with staging's
  # data minute) -- staging is offset to 09:40 (review finding 4: 09:47 was
  # never actually free either -- staging's own hourly minutes are :15/:45
  # data, :20/:50 live, :25/:55 closed (closed only in hours 22-23), so :40
  # is the nearest minute clear of ALL of them), carrying the same IST
  # intent as prod's 09:45.
  local opening_cron="${SCRAPER_OPENING_CRON:-}"
  if [ -z "$opening_cron" ]; then
    if [ "$SLOT" = "prod" ]; then opening_cron='45 9 * * *'; else opening_cron='40 9 * * *'; fi
  fi
  local opening_line="$opening_cron $wake_cmd opening >> $SCRAPER_WAKE_LOG 2>&1 $opening_marker"
  local opening_enabled=1
  [ "${DEPLOY_SCRAPER_OPENING_JOB:-1}" = "0" ] && opening_enabled=0

  local price_marker="${SCRAPER_PRICE_CRON_MARKER:-# ipodhan-scraper-price:$SLOT}"
  # Item 7 S5 (OD-29): the post-listing price job, every 15 minutes in market
  # hours (09:15-15:30 IST, Mon-Fri; the job itself gates the window and NSE
  # holidays, so an edge wake outside it makes zero calls). This box's cron runs
  # in IST. Prod reads at :14/:29/:44/:59 (09:29 to 15:14) plus the close read
  # at 15:30 -- clear of prod's live (:05/:35) minutes, which share the live
  # lock (spec 2.1), and of its data, closed (:10/:40) and opening (09:45)
  # minutes. Staging reads at :12/:27/:42/:57 (to 15:12) plus 15:30, clear of
  # its live (:20/:50), data (:15/:45), closed (:25/:55) and opening (09:40).
  # 25 reads a trading day on each slot. The 15:30 read is the session's last
  # trade (both lines carry the same marker, so the filter below replaces or
  # removes them together).
  local price_cron="${SCRAPER_PRICE_CRON:-}"
  local price_close_cron="${SCRAPER_PRICE_CLOSE_CRON:-}"
  if [ -z "$price_cron" ]; then
    if [ "$SLOT" = "prod" ]; then price_cron='14,29,44,59 9-14 * * 1-5'; else price_cron='12,27,42,57 9-14 * * 1-5'; fi
  fi
  if [ -z "$price_close_cron" ]; then
    if [ "$SLOT" = "prod" ]; then price_close_cron='14,30 15 * * 1-5'; else price_close_cron='12,30 15 * * 1-5'; fi
  fi
  local price_line="$price_cron $wake_cmd price >> $SCRAPER_WAKE_LOG 2>&1 $price_marker
$price_close_cron $wake_cmd price >> $SCRAPER_WAKE_LOG 2>&1 $price_marker"
  local price_enabled=1
  [ "${DEPLOY_SCRAPER_PRICE_JOB:-1}" = "0" ] && price_enabled=0

  # Requirement 1.11 (D216): the listing-day price reads, from 10:15 IST every 15
  # minutes until the daily file has arrived (the job makes no exchange call
  # before 10:15 or with nothing listing today). Its own lock, so the price
  # job's 10:14 run never delays the 10:16 read.
  local listing_marker="${SCRAPER_LISTING_CRON_MARKER:-# ipodhan-scraper-listing:$SLOT}"
  local listing_cron="${SCRAPER_LISTING_CRON:-}"
  if [ -z "$listing_cron" ]; then
    if [ "$SLOT" = "prod" ]; then listing_cron='1,16,31,46 10-23 * * 1-5'; else listing_cron='3,18,33,48 10-23 * * 1-5'; fi
  fi
  local listing_line="$listing_cron $wake_cmd listing >> $SCRAPER_WAKE_LOG 2>&1 $listing_marker"
  local listing_enabled=1
  [ "${DEPLOY_SCRAPER_LISTING_JOB:-1}" = "0" ] && listing_enabled=0

  # With a job disabled its line is not written, and the marker filter below
  # still removes any previous one - so disabling is idempotent.
  local new_lines="$cron_line"
  if (( live_enabled )); then
    new_lines="$new_lines
$live_line"
  fi
  if (( closed_enabled )); then
    new_lines="$new_lines
$closed_line"
  fi
  if (( opening_enabled )); then
    new_lines="$new_lines
$opening_line"
  fi
  if (( price_enabled )); then
    new_lines="$new_lines
$price_line"
  fi
  if (( listing_enabled )); then
    new_lines="$new_lines
$listing_line"
  fi

  if (( DRY_RUN )); then
    log "[dry-run] would install crontab line: $cron_line"
    if (( live_enabled )); then
      log "[dry-run] would install crontab line: $live_line"
    else
      log "[dry-run] DEPLOY_SCRAPER_LIVE_JOB=0: would REMOVE any '$live_marker' line"
    fi
    if (( closed_enabled )); then
      log "[dry-run] would install crontab line: $closed_line"
    else
      log "[dry-run] DEPLOY_SCRAPER_CLOSED_JOB=0: would REMOVE any '$closed_marker' line"
    fi
    if (( opening_enabled )); then
      log "[dry-run] would install crontab line: $opening_line"
    else
      log "[dry-run] DEPLOY_SCRAPER_OPENING_JOB=0: would REMOVE any '$opening_marker' line"
    fi
    if (( price_enabled )); then
      log "[dry-run] would install crontab line: $price_line"
    else
      log "[dry-run] DEPLOY_SCRAPER_PRICE_JOB=0: would REMOVE any '$price_marker' line"
    fi
    if (( listing_enabled )); then
      log "[dry-run] would install crontab line: $listing_line"
    else
      log "[dry-run] DEPLOY_SCRAPER_LISTING_JOB=0: would REMOVE any '$listing_marker' line"
    fi
    return 0
  fi

  if ! command -v crontab >/dev/null 2>&1; then
    warn "install_scraper_cron: crontab not found on PATH - THE SCRAPER WILL NOT BE WOKEN. pm2 no longer carries --cron-restart, so without this line nothing schedules a cycle. Install cron or add the lines by hand: $new_lines"
    return 0
  fi

  local existing
  existing="$(crontab -l 2>/dev/null || true)"
  # Drop only this slot's previous data, live, closed, opening and price lines,
  # keep every other entry.
  local kept
  kept="$(printf '%s\n' "$existing" | grep -vF "$SCRAPER_CRON_MARKER" | grep -vF "$live_marker" | grep -vF "$closed_marker" | grep -vF "$opening_marker" | grep -vF "$price_marker" | grep -vF "$listing_marker" || true)"

  if printf '%s\n%s\n' "$kept" "$new_lines" | grep -v '^$' | crontab -; then
    log "install_scraper_cron: scheduled the data wake for slot '$SLOT' at '$SCRAPER_CRON' -> $wake_script"
    if (( live_enabled )); then
      log "install_scraper_cron: scheduled the live wake at '$live_cron' -> $wake_script"
    else
      log "install_scraper_cron: DEPLOY_SCRAPER_LIVE_JOB=0, so this slot's live line was removed"
    fi
    if (( closed_enabled )); then
      log "install_scraper_cron: scheduled the closed-IPO wake at '$closed_cron' -> $wake_script"
    else
      log "install_scraper_cron: DEPLOY_SCRAPER_CLOSED_JOB=0, so this slot's closed-IPO line was removed"
    fi
    if (( opening_enabled )); then
      log "install_scraper_cron: scheduled the opening-day check at '$opening_cron' -> $wake_script"
    else
      log "install_scraper_cron: DEPLOY_SCRAPER_OPENING_JOB=0, so this slot's opening-day line was removed"
    fi
    if (( price_enabled )); then
      log "install_scraper_cron: scheduled the post-listing price job at '$price_cron' and '$price_close_cron' -> $wake_script"
    else
      log "install_scraper_cron: DEPLOY_SCRAPER_PRICE_JOB=0, so this slot's price line was removed"
    fi
    if (( listing_enabled )); then
      log "install_scraper_cron: scheduled the listing-day price reads at '$listing_cron' -> $wake_script"
    else
      log "install_scraper_cron: DEPLOY_SCRAPER_LISTING_JOB=0, so this slot's listing-day line was removed"
    fi
  else
    warn "install_scraper_cron: crontab write FAILED - THE SCRAPER WILL NOT BE WOKEN on this box. Add by hand: $new_lines"
  fi
}

# Staging window deploy cron (owner standing rule 2026-09-16, "staging
# deploys in windows, not per merge"). Mirrors install_scraper_cron's
# idempotent, marker-scoped pattern exactly, for the same reason: this
# function runs on EVERY staging deploy (including the failure/resume path),
# so "install once by hand" would silently stop being true the first time
# someone reprovisions the box.
#
# STAGING SLOT ONLY. A prod deploy must never install this line - prod is
# reached only by an explicit human workflow_dispatch, never a cron window
# (the workflow's own `decide` job also refuses mode=window against
# slot=prod, in .github/workflows/deploy-linux.yml - this is defense in
# depth, not the only guard).
#
# TIMEZONE: the box's system/crontab timezone is Asia/Calcutta (IST) - see
# docs/ops/prod-ops-recipes.md and .claude/rules/utc-naive-timestamp-
# normalization.md, and the existing scraper-wake cron line above, which
# also carries no TZ prefix and is documented in IST. The window times are
# therefore written directly as 13:30 and 21:30 IST with no CRON_TZ= prefix,
# matching that convention. If the box's crontab timezone is ever changed to
# UTC, this line (and the scraper-wake line) both need updating together.
STAGING_WINDOW_CRON_MARKER="# ipodhan-staging-window"
STAGING_WINDOW_CRON="${STAGING_WINDOW_CRON_OVERRIDE:-30 13,21 * * *}" # 13:30 and 21:30 IST
STAGING_WINDOW_LOG="${DEPLOY_STAGING_WINDOW_LOG:-/var/log/ipodhan-staging-window.log}"
install_staging_window_cron() {
  if [ "$SLOT" != "staging" ]; then
    return 0
  fi

  local window_script="${1:-$CURRENT_LINK/scripts/ops/staging-window-deploy.sh}"
  local cron_line="$STAGING_WINDOW_CRON $window_script >> $STAGING_WINDOW_LOG 2>&1 $STAGING_WINDOW_CRON_MARKER"

  if (( DRY_RUN )); then
    log "[dry-run] would install crontab line: $cron_line"
    return 0
  fi

  if ! command -v crontab >/dev/null 2>&1; then
    warn "install_staging_window_cron: crontab not found on PATH - STAGING WILL NOT AUTO-DEPLOY ON A WINDOW. Install cron or add the line by hand: $cron_line"
    return 0
  fi

  local existing
  existing="$(crontab -l 2>/dev/null || true)"
  # Drop only the previous staging-window line, keep every other entry
  # (including the scraper-wake line and any other slot's crontab entries).
  local kept
  kept="$(printf '%s\n' "$existing" | grep -vF "$STAGING_WINDOW_CRON_MARKER" || true)"

  if printf '%s\n%s\n' "$kept" "$cron_line" | grep -v '^$' | crontab -; then
    log "install_staging_window_cron: scheduled the staging window deploy at '$STAGING_WINDOW_CRON' -> $window_script"
  else
    warn "install_staging_window_cron: crontab write FAILED - STAGING WILL NOT AUTO-DEPLOY ON A WINDOW. Add by hand: $cron_line"
  fi
}

# T-327F: extracted out of the inline AUTO-ROLLBACK block below so
# scripts/tests/deploy-linux.test.sh can exercise the REAL (non-dry-run)
# rollback pm2-start command in isolation, the same way restart_pm2 and
# resume_scraper already are (case 8b/11 pattern) — a dry-run-only test
# only ever proves the "[dry-run] ..." echo string, which is a separate
# literal from the real invocation and can silently drift from it.
rollback_start_web() {
  if (( DRY_RUN )); then
    # T-262F: same reasoning as restart_pm2's dry-run branch — emit the
    # exact rollback command sequence (delete+start, never reload) so the
    # regression suite can assert on it. Without this, the rollback path
    # had ZERO command-shape coverage in --dry-run: it was previously
    # gated entirely behind `if (( ! DRY_RUN ))`, so a revert of THIS
    # branch to `pm2 reload` was invisible to every dry-run test.
    local prev_realpath
    prev_realpath="$(cd "$PREVIOUS_RELEASE" && pwd)"
    log "[dry-run] pm2 delete $PM2_WEB_APP"
    log "[dry-run] TZ=UTC pm2 start next/dist/bin/next --name $PM2_WEB_APP -i ${DEPLOY_WEB_INSTANCES:-2} -- start (cwd=$prev_realpath/web, release=$prev_realpath)"
    return 0
  fi
  # T-262: delete+start here too — same reasoning as restart_pm2's
  # primary flip path. A rollback that used `pm2 reload` would leave
  # the live process wherever it already was instead of actually
  # repointing it at PREVIOUS_RELEASE, defeating the rollback.
  # T-327 P2-7: TZ=UTC explicit here too, so a rollback never leaves the
  # web app running without an explicit process TZ.
  pm2 delete "$PM2_WEB_APP" >/dev/null 2>&1 || true
  ( cd "$PREVIOUS_RELEASE/web" && run_with_env_file "$WEB_ENV_FILE" env TZ=UTC DEPLOY_SLOT="$SLOT" pm2 start "$(resolve_bin "$PREVIOUS_RELEASE" next/dist/bin/next)" --name "$PM2_WEB_APP" \
      -i "${DEPLOY_WEB_INSTANCES:-2}" -- start ) \
    || warn "rollback: pm2 start failed for $PM2_WEB_APP against $PREVIOUS_RELEASE — investigate manually, do not assume it is running."
  pm2 save >/dev/null 2>&1 || warn "rollback: pm2 save failed — a reboot may not restore the rolled-back release."
}

verify_public_health() {
  if (( DRY_RUN )); then
    if [ "${DEPLOY_DRYRUN_VERSION_MISMATCH:-0}" = "1" ]; then
      echo "ERROR: [dry-run] simulated post-flip /api/version SHA mismatch (DEPLOY_DRYRUN_VERSION_MISMATCH=1)" >&2
      return 1
    fi
    log "[dry-run] skipping post-flip public health/version probe"
    return 0
  fi
  # T-321F (checker sibling finding): `|| true` guards this the same way
  # line ~641's flag lookup does — under `set -euo pipefail`, `grep` finding
  # no `PORT=` line (its normal state when the deploy env omits an explicit
  # port) makes the whole pipeline non-zero, which used to abort the deploy
  # here even though the next line's `${port:-3000}` proves absence was
  # always meant to fall through to the 3000 default, not crash.
  local port; port="$(grep -E '^PORT=' "$WEB_ENV_FILE" | tail -n1 | cut -d= -f2- || true)"
  local waited=0 code=000
  while [ "$waited" -lt "$HEALTH_TIMEOUT" ]; do
    code="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:${port:-3000}/api/health" || true)"
    [ "$code" = "200" ] && break
    sleep 1
    waited=$((waited + 1))
  done
  if [ "$code" != "200" ]; then
    echo "ERROR: post-flip health probe failed (HTTP $code) after ${HEALTH_TIMEOUT}s." >&2
    return 1
  fi
  log "Post-flip health probe: HTTP $code"

  # T-262: HONEST PROBE. A 200 from /api/health only proves *some* process
  # is listening on the port — it does NOT prove that process is running
  # THIS release. `pm2 reload`'s stale-pin bug (see restart_pm2's comment)
  # used to let a probe like the one above pass every time even while the
  # slot silently served a stale or dead build. Cross-check /api/version's
  # build-time-baked sha (route.ts: NEXT_PUBLIC_BUILD_SHA, inlined at
  # `next build` — see web/app/api/version/route.ts) against the release we
  # just flipped to, so a stale-pin can never pass this gate again.
  local version_json served_sha
  version_json="$(curl -s "http://127.0.0.1:${port:-3000}/api/version" || true)"
  served_sha="$(node -e '
    try {
      const j = JSON.parse(process.argv[1] || "{}");
      process.stdout.write((j && j.data && j.data.sha) || "");
    } catch {
      process.stdout.write("");
    }
  ' "$version_json" 2>/dev/null || true)"
  if [ "$served_sha" != "$SHORT_SHA" ]; then
    echo "ERROR: post-flip /api/version SHA mismatch — served='$served_sha' expected='$SHORT_SHA' (stale pin, see restart_pm2's comment)." >&2
    return 1
  fi
  log "Post-flip /api/version confirmed: served sha=$served_sha matches $SHORT_SHA"
  return 0
}

assert_pm2_logrotate_installed() {
  # T-311 (#8 P3 / the 2026-06-13 disk-full-incident class): pm2-logrotate is
  # ABSENT on the Linux box today — ipodhan-scraper-out.log alone grows
  # ~1.47MB per 30-min cycle (~70MB/day; ~140MB/day across prod+staging),
  # the same unbounded-log-growth shape that took the prod DB, SSH, and the
  # runner down on 2026-06-13. This is a LOUD, NON-BLOCKING check (WARN, not
  # a deploy failure): the module must be installed once, by hand, on the
  # box (see scripts/ops/install-pm2-logrotate.sh) — T-311 does not install
  # it, and a deploy MUST NOT start hard-failing before the owner has had a
  # chance to run that one-time command. Once installed, a future task can
  # promote this to a hard gate (mirroring assert-env-keys.sh's severity).
  #
  # T-311F (checker HARD finding): `pm2 conf <module>` exits 0 REGARDLESS of
  # whether the module is installed — verified read-only on the real box
  # with the module genuinely absent: `pm2 conf pm2-logrotate >/dev/null
  # 2>&1; echo $?` printed `0` with no output, so the warn branch below could
  # never fire and the deploy log lied ("installed and configured" on a box
  # where it was not). `pm2 jlist` is pm2's own process/module inventory (the
  # same introspection `pm2_app_status()` above already uses) — an installed
  # module registers itself there by name, so grepping it actually
  # distinguishes installed vs absent.
  if (( DRY_RUN )); then
    log "[dry-run] skipping pm2-logrotate presence assert"
    return 0
  fi
  if pm2 jlist 2>/dev/null | grep -Eq '"name"[[:space:]]*:[[:space:]]*"pm2-logrotate"'; then
    log "pm2-logrotate: installed (see scripts/ops/install-pm2-logrotate.sh for the config values it applies)"
  else
    warn "pm2-logrotate module NOT installed — scraper/web logs will grow unbounded (2026-06-13 disk-full-incident class). One-time fix on the box: bash scripts/ops/install-pm2-logrotate.sh"
  fi
}

# T-311F MEDIUM: a deploy-time report line per job T-311 wired into the
# one-shot `--source=all` cycle (duplicateSweep, stageReconciler,
# primarySourceDiscovery), so the deploy log shows what is actually wired
# instead of that being a claim only checkable by reading source. Reads the
# committed tree via `git show $SHA:...` (works in both --dry-run and a real
# deploy — unlike $RELEASE_DIR, which is only a stub marker in --dry-run; see
# step 4 above) rather than a hardcoded static claim, so a future revert of
# the wiring in scraper/src/index.ts is caught here too.
report_wired_jobs() {
  local idx_content
  idx_content="$(cd "$REPO_ROOT" && git show "$SHA:scraper/src/index.ts" 2>/dev/null || true)"
  if [ -z "$idx_content" ]; then
    warn "report_wired_jobs: could not read scraper/src/index.ts at $SHORT_SHA — cannot verify job wiring"
    return 0
  fi
  # T-340 moved wiring from bare `await triggerX()` calls to
  # `runStep(cycleId, 'stepName', triggerX)` (the step-ledger wrapper) —
  # #259: this grep still looked for the old bare-call form only, so every
  # T-340-wired job reported "NOT wired" here even though it demonstrably
  # ran. Match EITHER form so the next wiring refactor doesn't silently make
  # this report lie again, and require a real call (not a comment) so a job
  # name merely mentioned in a comment/string never counts as wired.
  #
  # #264 round 2: a `runStep(...)` sitting inside a `/* */` block comment or
  # after a trailing `// ...` was still reported WIRED, because the old
  # filter only dropped lines that were ENTIRELY a `//` comment. Strip block
  # comments (delete the `/* ... */` line range) and trailing `//` comments
  # before matching. A naive `s://.*$::` would also truncate a real call
  # whose argument contains `https://` — protect any `<alnum>://` sequence
  # (http://, https://, ws://, ...) behind a placeholder first, strip the
  # real `//` comment marker, then restore the placeholder.
  #
  # #264 round 2 (LOW): T-340-wired calls are sometimes wrapped across
  # lines (`runStep(cycleId,'x',\n triggerX)`) or via an inline arrow
  # (`runStep(cycleId,'x', async () => triggerX())` — real form used by the
  # `heartbeat` step at index.ts:434). Collapse newlines to spaces so a
  # wrapped call reads as one statement, and match the call name anywhere
  # up to the statement's closing `;` (`[^;]*?`, non-greedy) instead of
  # requiring it immediately after the job name — this also tolerates the
  # nested `()` an arrow wrapper introduces.
  local non_comment_content
  non_comment_content="$(printf '%s\n' "$idx_content" \
    | sed -E '/\/\*/,/\*\//d' \
    | sed -E '/^[[:space:]]*\/\//d' \
    | sed -E 's#([[:alnum:]_])://#\1@@CS@@#g; s#//.*$##; s#@@CS@@#://#g' \
    | tr '\n' ' ')"
  local entry job rest call flag flag_val
  for entry in "duplicateSweep:triggerDuplicateSweep:" "stageReconciler:triggerStageReconciler:ENABLE_STAGE_RECONCILER" "primarySourceDiscovery:triggerPrimarySourceDiscovery:ENABLE_PRIMARY_SOURCE_DISCOVERY"; do
    job="${entry%%:*}"
    rest="${entry#*:}"
    call="${rest%%:*}"
    flag="${rest#*:}"
    if printf '%s' "$non_comment_content" | grep -Pq "runStep\\([^;]*?,[[:space:]]*'${job}'[[:space:]]*,[^;]*?${call}[^;]*?\\)[^;]*?;|await[[:space:]]+${call}\\(\\)"; then
      if [ -n "$flag" ]; then
        flag_val="unset"
        if (( ! DRY_RUN )); then
          # T-321: a §GATE'd flag (e.g. ENABLE_STAGE_RECONCILER) is routinely
          # ABSENT from both env files entirely — that is its normal "off"
          # state (owner-gated-feature-flags.md), not an error. Under
          # `set -euo pipefail`, `grep` finding zero matches exits 1, and
          # pipefail propagates that through `tail`/`cut` to the whole
          # pipeline; assigning a failing command substitution to a variable
          # is checked by `set -e`, so the ENTIRE DEPLOY exited immediately
          # here with NO error message the moment a flag was legitimately
          # unset — the exact silent-exit-1 this informational report line
          # must never cause. `|| true` makes "flag not found" the expected,
          # non-fatal outcome this report already handles via the blank-value
          # fallback on the next line.
          flag_val="$(grep "^${flag}=" "$SCRAPER_ENV_FILE" "$WEB_ENV_FILE" 2>/dev/null | tail -1 | cut -d= -f2- || true)"
          [ -n "$flag_val" ] || flag_val="unset"
        fi
        log "job wired: $job (${call}(), flag ${flag}=${flag_val})"
      else
        log "job wired: $job (${call}(), always-on/cadence-gated)"
      fi
    else
      warn "job NOT wired: $job — expected \"runStep(cycleId, '${job}', ${call})\" or 'await ${call}()' in scraper/src/index.ts at $SHORT_SHA"
    fi
  done
}

# #1259 round 2: the deploy's scraper locks go BEFORE restart_pm2 starts the
# post-deploy wake, which would otherwise lock-skip on them.
release_deploy_scraper_locks || true
log "Restarting PM2 apps"
restart_pm2
assert_pm2_logrotate_installed
report_wired_jobs

if ! verify_public_health; then
  echo "ERROR: post-flip verification failed for $RELEASE_NAME." >&2
  if [ -n "$PREVIOUS_RELEASE" ]; then
    log "AUTO-ROLLBACK to $PREVIOUS_RELEASE"
    # Set BEFORE the flip: everything from here on can die on a full disk, and
    # the EXIT cleanup must know this was a rollback however far it got.
    DEPLOY_ROLLED_BACK=1
    # #630: mark this release as "kept for investigation", not orphan debris —
    # cleanup_orphan_release_dirs() on the NEXT deploy must never sweep it.
    # Review round 1: a silent `|| true` here would hide the one failure mode
    # that actually matters (a full disk, permissions) at the exact moment
    # this release needs its protection recorded loudly, not quietly dropped.
    if ! : > "$RELEASE_DIR/.deploy-rolled-back" 2>/dev/null; then
      warn "could not write the .deploy-rolled-back marker for $RELEASE_DIR - the NEXT deploy's orphan-cleanup may wrongly treat this investigation-kept release as debris"
    fi
    atomic_flip_current "$PREVIOUS_RELEASE"
    basename "$PREVIOUS_RELEASE" | sed 's/^[0-9]*-[0-9]*-//' > "$ROOT/DEPLOYED_SHA-$SLOT"
    SCRAPER_RESUME_TARGET="prev"
    # #151: the old code reads the old unprefixed cache keys; drop them first.
    clear_legacy_unprefixed_cache_keys || true
    rollback_start_web
    echo "Rolled back to the previous release. Investigate before re-deploying." >&2
    exit 1
  else
    echo "No previous release to roll back to — fix forward." >&2
    exit 1
  fi
fi

# restart_pm2 already delete+started the scraper against the NEW release on
# the success path — disarm the EXIT trap so it does not redundantly
# delete+start it a second time. (The rollback branch above intentionally
# leaves the trap armed so it performs the scraper's actual restart.)
trap - EXIT TERM INT HUP

# #630: mark this release complete — cleanup_orphan_release_dirs() on the NEXT
# deploy (of any slot; the marker's meaning does not depend on which slot's
# release it is) treats a `.deploy-complete` dir as permanently protected,
# whether it is `current` or a retention-kept older release.
# Review round 1 (`:2777` in that round's line numbering): a silent `|| true`
# here would hide a write failure at the one moment it matters most - the
# NEXT deploy's orphan-cleanup has no other way to know this release
# finished, and would eventually treat it as unmarked debris.
if ! : > "$RELEASE_DIR/.deploy-complete" 2>/dev/null; then
  warn "could not write the .deploy-complete marker for $RELEASE_DIR - a FUTURE deploy's orphan-cleanup may wrongly treat this successful release as debris"
fi

# ------------------------------------------------------------------- 12. prune
# T-243: persist the process list so a reboot resurrects THIS release. Without
# it, `pm2 resurrect` restores whatever list was last saved - on a fresh box
# that meant the IPODhan apps were absent entirely, and after any deploy it
# would mean pm2 restarting an older, possibly pruned, release directory.
if (( DRY_RUN )); then
  log "[dry-run] would run pm2 save"
else
  pm2 save >/dev/null 2>&1 || warn "pm2 save failed - a reboot may not restore this release."
  log "pm2 process list saved (boot-restore points at $RELEASE_NAME)"
fi

# T-262 / item 01: collect_live_release_dirs() is defined up at section 2.9,
# above cleanup_failed_release_dir(), because the EXIT trap can fire long
# before this point and that cleanup needs the same live-process reading.

log "Pruning old releases (keeping the newest $KEEP_RELEASES)"
CUR="$(read_current_link || true)"
mapfile -t LIVE_REFS < <(collect_live_release_dirs)
# #1259: plus every release a live cron-launched wake of this slot runs from
# (reachable only under DEPLOY_ALLOW_LIVE_RUN=1 or a wake that started after the
# last re-check). Unknowable -> skip the prune: a missed prune costs disk until
# the next deploy, a blind one deletes a running release.
PRUNE_BLIND=0
if WAKE_REFS="$(live_wake_release_dirs)"; then
  mapfile -t WAKE_LIVE_REFS <<< "$WAKE_REFS"
else
  PRUNE_BLIND=1
  WAKE_LIVE_REFS=()
  warn "prune skipped: cannot tell which release dirs live cron-launched scraper wakes of slot $SLOT run from (pgrep failed or a /proc/<pid>/cwd was unreadable); no release deleted this deploy, the next one prunes."
fi
if (( ! PRUNE_BLIND )) && [ -d "$RELEASES_DIR" ]; then
  # shellcheck disable=SC2012  # release dir names are timestamp_sha, plain alphanumeric — ls is safe
  TOTAL="$(cd "$RELEASES_DIR" && ls -1 | LC_ALL=C sort | wc -l)"
  if [ "$TOTAL" -gt "$KEEP_RELEASES" ]; then
    cd "$RELEASES_DIR"
    # shellcheck disable=SC2012  # release dir names are timestamp_sha, plain alphanumeric — ls is safe
    ls -1 | LC_ALL=C sort | head -n "$((TOTAL - KEEP_RELEASES))" | while IFS= read -r old; do
      old_path="$RELEASES_DIR/$old"
      if [ "$old_path" = "$CUR" ]; then
        log "keeping $old (it is 'current')"
        continue
      fi
      referenced=0
      for ref in "${LIVE_REFS[@]}"; do
        [ -n "$ref" ] || continue
        if [ "$ref" = "$old_path" ]; then
          referenced=1
          break
        fi
      done
      if [ "$referenced" -eq 1 ]; then
        log "keeping $old (still referenced by a live current-link or pm2 process — T-262 slot-safe prune)"
        continue
      fi
      for ref in "${WAKE_LIVE_REFS[@]}"; do
        [ -n "$ref" ] || continue
        if [ "$ref" = "$old_path" ]; then
          referenced=1
          break
        fi
      done
      if [ "$referenced" -eq 1 ]; then
        log "keeping $old (a live cron-launched scraper wake of slot $SLOT runs from it — #1259)"
        continue
      fi
      log "removing $old"
      rm -rf "${RELEASES_DIR:?}/${old:?}"
    done
    cd "$REPO_ROOT"
  fi
fi

log "Deploy complete: $SHORT_SHA is live via $CURRENT_LINK -> $RELEASE_DIR"
