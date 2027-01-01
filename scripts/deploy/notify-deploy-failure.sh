#!/usr/bin/env bash
# Owner alert for a deploy that failed or was cancelled (row E-deploy-failure-not-sent).
# Usage: notify-deploy-failure.sh <title> <body> <dedupe-key>
#
# Same route as notify_unmerged_deploy in scripts/deploy-linux.sh: the key comes from the server's
# notifier env file and the POST goes to the Notifier on this box. The runner's own env has no
# notifier settings. Always exits 0: the job has already failed and its status says so.
set -uo pipefail

if [ "$#" -ne 3 ]; then
  echo "::warning::deploy alert NOT sent: notify-deploy-failure.sh needs <title> <body> <dedupe-key>"
  exit 0
fi

notifier_env="${NOTIFIER_ENV:-/root/notifier/.env}"
global_env="${DEPLOY_GLOBAL_ENV:-/root/Abhay/GLOBAL.env}"
# A line of that file that fails to load must not stop the alert (no -u), and bash's complaint about
# it would print part of a secret into the run log (output discarded).
set +u
set -a
if [ -f "$notifier_env" ]; then
  # shellcheck disable=SC1090
  . "$notifier_env" >/dev/null 2>&1
elif [ -f "$global_env" ]; then
  # shellcheck disable=SC1090
  . "$global_env" >/dev/null 2>&1
fi
set +a
set -u
NOTIFIER_KEY_IPODHAN="${NOTIFIER_KEY_IPODHAN:-}"
NOTIFIER_KEY_IPODHAN="${NOTIFIER_KEY_IPODHAN%$'\r'}"

if [ -z "${NOTIFIER_KEY_IPODHAN:-}" ]; then
  echo "::warning::deploy alert NOT sent: NOTIFIER_KEY_IPODHAN not found in $notifier_env or $global_env (user $(id -un))"
  exit 0
fi

# Its own type: the Notifier fixes a type's channels the first time it sees it.
payload="$(node -e '
  const [title, body, dedupeKey] = process.argv.slice(1);
  process.stdout.write(JSON.stringify({ project: "ipodhan", severity: "P1", type: "deploy-failure", title, body, dedupeKey }));
' "$1" "$2" "$3")" || { echo "::warning::deploy alert NOT sent: could not build the payload"; exit 0; }

# The key goes through a 0600 -K file so that it never appears in the process list.
curl_cfg="$(mktemp)" || { echo "::warning::deploy alert NOT sent: mktemp failed"; exit 0; }
trap 'rm -f "$curl_cfg"' EXIT
key_escaped="$(printf '%s' "$NOTIFIER_KEY_IPODHAN" | sed 's/\\/\\\\/g; s/"/\\"/g')"
printf 'header = "X-Api-Key: %s"\n' "$key_escaped" > "$curl_cfg"

status="$(curl -sS -m 15 -o /dev/null -w '%{http_code}' -X POST "${DEPLOY_NOTIFIER_URL:-http://127.0.0.1:3300/notify}" \
  -K "$curl_cfg" -H 'Content-Type: application/json' -d "$payload")" || status="${status:-000} (curl failed)"

if [ "$status" = "202" ]; then
  echo "Deploy alert accepted by the Notifier (HTTP 202)."
else
  echo "::warning::deploy alert may not have been delivered: Notifier answered HTTP $status"
fi
exit 0
