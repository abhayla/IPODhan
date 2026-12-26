# Scope: global

# Git and PR gates (digest; full text: skill `git-collaboration`)

- Never push to `main`; all changes go through a PR. One approved task = ONE PR (about 1,000 changed lines); findings go in it before review, not a follow-up PR; split up front only if over ~1,000 lines or multi-module. Branch from main as `claude/<topic>`; open PRs as drafts.
- Conventional Commits: `type(scope): imperative lowercase description` (feat, fix, docs, refactor, test, chore, perf, build, ci, style, revert); `!` plus a `BREAKING CHANGE:` footer for breaking changes.
- Run `npm run gate:local` before pushing. Never `--no-verify`, `[skip ci]`, force-push or history rewrite without Abhay's word.
- PR body lines the CI gates read: `Review tier: 1 | 2 | exempt`, `Tracker row: <ID>`, `Review: PASS @ <sha>` (tier 1 and 2), `Fix kind: LIVE-PATH | REPAIR | BOTH` (data fixes), `Self-check` section (tier 1). Details: rule `independent-review.md` (loads when you touch review files) and skill `git-collaboration`.
- Group merge (D83): heavy tests only on ready PRs; generated files never committed; 3 or more reviewed PRs waiting merge as one group of 3 to 6 (merge commits of each member, body line `Group members: #a, #b, #c`); a single merge needs `Single merge: <reason>, approved by coordinator` in the body, except that from 28 Dec 2026 a ready, reviewed PR unchanged for 1 hour merges alone without it; a PR held for a release stays draft or carries a `Hold: <reason>` line; from 28 Dec a tier 1 group PR needs its own `Self-check`; the group PR goes into main as a merge commit (not squash), so members close; conflicting PRs do not count as waiting; no check is ever skipped; re-run "Review lines" after the queue changes. Enforced by `scripts/ci/check-group-merge.mjs`.
- One Opus review (`model=opus`, medium effort) per PR and per release, never by the author's model; mechanical items go through `node scripts/ci/review-mechanical.mjs`, never an Opus round.
- Merge: squash for feature branches; every CI check green; reviewer approval; no author self-approval on substantive changes.
- Never commit a secret; never put GMP on any public surface (OD-172).
