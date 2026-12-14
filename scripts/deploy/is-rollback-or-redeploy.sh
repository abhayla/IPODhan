#!/usr/bin/env bash
# Is <sha> the sha production serves, or an ancestor of it (a redeploy or a rollback)?
#   is-rollback-or-redeploy.sh <full sha>
# Exit 0 = yes (exempt from the final_review pointer); 1 = the served sha was read and <sha> is neither it nor an
# ancestor (a forward release); 2 = unknown: no argument, /api/version unreadable, or a sha that is not a commit in
# this clone. Every error path is NOT exempt (fail closed). There is deliberately no prod-* tag fallback: the tags
# stop at prod-2026-09-07 and nothing creates them (tracker row E-prod-tags-stale), and no env override of the served
# sha exists, because that would be a bypass on the runner. Prints one FINAL_REVIEW_EXEMPT / _FORWARD / _UNKNOWN line.
# The runner has no gh or jq: curl and node only.
set -uo pipefail
SHA="${1:-}"
[ -n "$SHA" ] || { echo "FINAL_REVIEW_UNKNOWN no sha argument"; exit 2; }
git cat-file -e "${SHA}^{commit}" 2>/dev/null || { echo "FINAL_REVIEW_UNKNOWN sha $SHA is not a commit in this clone"; exit 2; }
SHA="$(git rev-parse "${SHA}^{commit}")"
RAW="$(curl -fsS --max-time 10 -H 'Cache-Control: no-cache' "https://ipodhan.com/api/version?cb=${GITHUB_RUN_ID:-0}" 2>/dev/null)" \
  || { echo "FINAL_REVIEW_UNKNOWN /api/version unreadable (curl failed)"; exit 2; }
SERVED="$(printf '%s' "$RAW" | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{try{const j=JSON.parse(d);console.log(String((j.data&&j.data.sha)||j.sha||""))}catch{console.log("")}})' 2>/dev/null)"
[[ "$SERVED" =~ ^[0-9a-f]{7,40}$ ]] || { echo "FINAL_REVIEW_UNKNOWN /api/version carried no sha"; exit 2; }
SERVED_FULL="$(git rev-parse "${SERVED}^{commit}" 2>/dev/null)" \
  || { echo "FINAL_REVIEW_UNKNOWN served sha $SERVED is not a commit in this clone"; exit 2; }
if git merge-base --is-ancestor "$SHA" "$SERVED_FULL" 2>/dev/null; then
  echo "FINAL_REVIEW_EXEMPT sha=$SHA is the served sha or an ancestor of it (served=$SERVED_FULL): rollback or redeploy, final_review not required (value ignored)"
  exit 0
fi
echo "FINAL_REVIEW_FORWARD sha=$SHA is not the served sha or an ancestor of it (served=$SERVED_FULL): a final_review pointer is required"
exit 1
