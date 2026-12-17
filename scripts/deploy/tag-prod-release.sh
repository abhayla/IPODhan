#!/usr/bin/env bash
# Record a successful prod deploy as an annotated tag prod-<IST date>-<sha12> on the deployed sha, so every reader of
# "what does prod serve" (scripts/ops/merged-not-deployed.mjs, signal-ownership R5) finds the CURRENT release and not
# prod-2026-09-07 (tracker row E-prod-tags-stale: nothing created these tags after the Windows-era deploy was retired).
#   tag-prod-release.sh <full or short sha> [--push]
# Annotated, never lightweight: `git tag --sort=-creatordate` sorts a lightweight tag by its COMMIT date, so a
# rollback to an older commit would not read as the newest tag. Idempotent: an existing tag for the sha is kept (exit 0).
# Never moves or deletes a tag. Exit 0 = tag exists (created or already there); 1 = bad sha or tag/push failed.
set -uo pipefail
SHA_IN="${1:-}"; PUSH="${2:-}"
[ -n "$SHA_IN" ] || { echo "TAG_PROD_FAIL no sha argument" >&2; exit 1; }
SHA="$(git rev-parse --verify "${SHA_IN}^{commit}" 2>/dev/null)" || { echo "TAG_PROD_FAIL $SHA_IN is not a commit in this clone" >&2; exit 1; }
EXISTING="$(git tag --list 'prod-*' --points-at "$SHA" | head -n1)"
if [ -n "$EXISTING" ]; then echo "TAG_PROD_EXISTS $EXISTING already points at $SHA"; exit 0; fi
DAY="$(TZ=Asia/Kolkata date +%F)"
TAG="prod-${DAY}-${SHA:0:12}"
git -c user.name="deploy-linux" -c user.email="deploy-linux@users.noreply.github.com" \
  tag -a "$TAG" "$SHA" -m "prod deploy of $SHA, tagged $(TZ=Asia/Kolkata date '+%F %T IST')" \
  || { echo "TAG_PROD_FAIL could not create $TAG" >&2; exit 1; }
if [ "$PUSH" = "--push" ]; then
  git push origin "refs/tags/$TAG" || { echo "TAG_PROD_FAIL created $TAG locally but the push failed" >&2; exit 1; }
fi
echo "TAG_PROD_OK $TAG -> $SHA${PUSH:+ (pushed)}"
