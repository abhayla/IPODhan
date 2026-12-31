---
paths:
  - ".github/workflows/deploy-linux.yml"
  - ".github/workflows/release-preflight.yml"
  - "scripts/deploy*"
  - "scripts/ops/**"
  - "scripts/deploy/staging-*.mjs"
  - ".github/workflows/staging-auto.yml"
---

# Staging deploy cadence — after each merge, held when a release needs the site

version: "3.0.0" (29 Dec 2026, rows E-test-site-self-update and E-test-site-update-without-server-timer: GitHub Actions
starts the update; no server timer, no `gh` login on the box). Recipe: `docs/ops/prod-ops-recipes.md` §14.

## R1 — GitHub starts it; `deploy-linux.yml` never triggers on push

`deploy-linux.yml` has only `workflow_dispatch`. `.github/workflows/staging-auto.yml` runs on a push to `main`, waits
10 quiet minutes and dispatches `slot=staging mode=window`. It looks again every 4 minutes while something is in the
way, for up to 2 hours; a `schedule` backstop covers the rest (GitHub starts schedules late or not at all).

## R2 — update only when `scripts/deploy/staging-due.mjs` says DUE

Main quiet 10 minutes (skipped once a merge is 15 minutes unserved, so steady merging cannot delay it); no hold (R3);
no release candidate (R4); no release check, data run, or queued or running workflow of the test-site deploy queue (a
new dispatch would cancel the waiting one); load below the CPU count; not the same head again within 10 minutes or a
third time. Anything unreadable deploys nothing. `deploy-linux.yml` repeats the hold, candidate and release-check tests
(`--guard-only`).

## R3 — holds are automatic

A manual test-site deploy that names a ref, or runs on a branch other than main, is a release version. It is refused
unless that exact commit has a stage 1 pass GitHub can read (a closed `release-stage1` issue, written by
`release-brief.mjs --stage 1` when it passes) or production already serves it (the way back). It opens a `staging-hold`
issue (24 h) before it lands; a redeploy restarts it and a newer release version replaces it. The hold stays, also
during a way back, until: the commit is live; the release review says GO and every check passed
(`release-brief.mjs` closes it); the release is given up (close the issue, or deploy main by hand); or 24 h have passed
(paged). A hand hold is never closed by a script: issue labelled `staging-hold` with a line
`until: <time, Z or +05:30>`, at most 24 h after it was opened. A hold does not stop a manual deploy.

## R4 — a candidate is kept even if its hold is missing

A served sha that is not in main and that production does not serve is not replaced for 24 h after its build, unless its
automatic hold was closed (review GO, or given up by hand).

## R5 — one missed update, one alert

A merge not served after 30 minutes with nothing holding it opens one `staging-missed-update` issue (and pages the
notifier); it closes when the site catches up. A scheduled `watch` job covers a dead box runner (60 minutes).

## R6 — manual button and prod

`scripts/ops/deploy-staging-now.sh --reason "<text>"` dispatches `mode=manual`, capped at 2 a day unless `--override`.
The only route to prod is a `slot=prod` dispatch from `release/prod-<date>` (`.claude/rules/branching-model.md`); the
`decide` job refuses `mode=window` against prod. Each deploy is a full build on the serving box (item 23).

## CRITICAL RULES

- MUST NOT add a `push` or `schedule` trigger to `deploy-linux.yml`.
- MUST NOT replace a held staging or an unreleased candidate by a window.
- MUST NOT dispatch into the test-site deploy queue while one of its runs waits or runs.
- MUST refuse a `mode=window` dispatch against `slot=prod`.
- MUST NOT change the only route to prod in a staging-cadence change.
