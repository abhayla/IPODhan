---
paths:
  - ".github/workflows/deploy-linux.yml"
  - ".github/workflows/release-preflight.yml"
  - "scripts/deploy*"
  - "scripts/ops/**"
---

# Staging deploy cadence — every 10 minutes, held when a release needs the site

version: "2.0.0" (owner rule 2026-09-16; 29 Dec 2026, row E-test-site-self-update: a window updates staging only when
nothing holds it). Why, recipe and log: `docs/ops/prod-ops-recipes.md` §14.

## R1 — `main` never auto-deploys on push

`deploy-linux.yml` has only `workflow_dispatch`. The VPS crontab (never GitHub `schedule`, measured never to fire) runs
`scripts/ops/staging-window-deploy.sh` every 10 minutes (marker `# ipodhan-staging-window`).

## R2 — a window updates staging only when `scripts/deploy/staging-due.mjs` says DUE

Main quiet for 20 minutes; no hold (R3); staging serves no release candidate (R4); no release check, data run or deploy
running; load below the CPU count; not the same head again within an hour or a third time. Anything unreadable holds and
pages. `deploy-linux.yml` repeats the hold, candidate and release-check tests from main's copy (`--guard-only`), because
the VPS runs the script of whatever sha is deployed.

## R3 — holding staging

A release thread holds before it deploys a candidate and closes the issue when production is done:
`gh api repos/abhayla/IPODhan/issues -f title='staging hold: <row>' -f 'labels[]=staging-hold' -f body='until: <time, Z or +05:30>'`
It ends at that time, at most 24 h after the issue was opened. It does not stop a queued, running or manual deploy.

## R4 — a candidate is kept without a hold

A served sha that is not in main and that production does not serve is not replaced for 24 h after its build. A
candidate that is an ancestor of main is protected only by a hold.

## R5 — manual button and prod

`scripts/ops/deploy-staging-now.sh --reason "<text>"` dispatches `mode=manual`, capped at 2 a day unless `--override`.
The only route to prod is a `slot=prod` dispatch from `release/prod-<date>` (`.claude/rules/branching-model.md`); the
`decide` job refuses `mode=window` against prod. Each deploy is a full build on the serving box (item 23).

## CRITICAL RULES

- MUST NOT add a `push` or `schedule` trigger to `deploy-linux.yml`.
- MUST NOT replace a held staging or an unreleased candidate by a window.
- MUST refuse a `mode=window` dispatch against `slot=prod`.
- MUST keep the manual button's cap and reason.
- MUST NOT change the only route to prod in a staging-cadence change.
