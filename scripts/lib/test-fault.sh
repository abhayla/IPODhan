# shellcheck shell=sh
# One-shot job fault for the TEST site only (row E-full-day-test-tools, requirements 1.7, 1.14, 1.15). POSIX sh,
# sourced by scripts/scraper-wake.sh. Placed by scripts/ops/staging-test-tools.sh, never by hand.
#
# test_fault_take JOB REPO_ROOT DEPLOY_SLOT LOCK_KEY TRIGGER
# Prints "skip", "fail" or "replay" and removes the request, or prints nothing. It is honoured only when ALL of these hold, so
# the live site can never read one: the wake runs from */current-staging, the slot is staging, the lock key carries
# the prefix derived from the CONNECTED database (ipodhan_staging -> staging:), and cron started the wake (a deploy
# restart must not use the request up). A request is one line "<skip|fail|replay> <expiry epoch seconds>".
test_fault_take() {
  case "$2" in */current-staging) : ;; *) return 0 ;; esac
  [ "$3" = "staging" ] || return 0
  case "$4" in staging:*) : ;; *) return 0 ;; esac
  [ "$5" = "schedule" ] || return 0
  # current-staging is a symlink: "$2/.." would resolve inside its TARGET's parent, so the name is cut off instead.
  _tf_file="${2%/current-staging}/shared/test-faults/staging/$1"
  [ -f "$_tf_file" ] || return 0
  # Renamed first, so two wakes can never both use one request.
  mv "$_tf_file" "$_tf_file.taken.$$" 2>/dev/null || return 0
  _tf_mode=""; _tf_until=""
  read -r _tf_mode _tf_until < "$_tf_file.taken.$$" || true
  rm -f "$_tf_file.taken.$$"
  case "$_tf_until" in ''|*[!0-9]*) return 0 ;; esac
  [ "$_tf_until" -gt "$(date -u '+%s')" ] || return 0
  case "$_tf_mode" in skip|fail|replay) printf '%s' "$_tf_mode" ;; esac
}

# test_replay_dir REPO_ROOT DEPLOY_SLOT LOCK_KEY
# The folder that holds replay requests and the saved row, printed under the same test-site conditions as above
# (without the trigger: a saved row is put back by any wake). Prints nothing anywhere else.
test_replay_dir() {
  case "$1" in */current-staging) : ;; *) return 0 ;; esac
  [ "$2" = "staging" ] || return 0
  case "$3" in staging:*) : ;; *) return 0 ;; esac
  printf '%s' "${1%/current-staging}/shared/test-faults"
}
