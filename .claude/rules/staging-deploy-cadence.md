---
paths:
  - ".github/workflows/deploy-linux.yml"
  - ".github/workflows/release-preflight.yml"
  - "scripts/deploy*"
  - "scripts/ops/**"
---

# Staging deploy cadence — after 20 quiet minutes, never per merge

version: "2.0.0" (coordinator decision D163, 26 Dec 2026, on Abhay's 4 hour limit, D161. Replaces 1.0.0, two daily
windows and a manual button capped at 2 a day, owner 2026-09-16)

Why not on push: `push` on every merge cost 34 staging deploys on 2026-09-10 and 44 on 09-07, each a full `npm ci` +
`next build` on the 2-vCPU box that serves production. GitHub's `schedule` trigger was measured never to fire here.
Why not fixed windows: a fix waited a median 12 h on staging for a cut (26 Dec, 92 changes).

## R1 — `main` never auto-deploys on push

`deploy-linux.yml` has NO automatic trigger (no `on.push`, no `on.schedule`), only `workflow_dispatch`.

## R2 — the VPS asks every 10 minutes and deploys only when nothing is in the way

The VPS's root crontab runs `scripts/ops/staging-window-deploy.sh` every 10 minutes. It dispatches
`deploy-linux.yml -f slot=staging -f mode=window` only when `scripts/deploy/staging-due.mjs` says DUE:

1. main's head has not moved for 20 minutes, and staging does not already serve it (documents-only changes skipped);
2. no release proof: none of release-brief, release-preflight, reference-diff-guard, audit-readings or scraper-run-now is
   queued or running, and no open issue labelled `staging-hold` is in force;
3. no live data run of the staging slot, no deploy queued or running, 5 minute load below the number of CPUs;
4. no deploy of the same head ran in the last hour, and fewer than two ran at all, whatever they concluded.

Anything it cannot read holds the deploy and pages (once an hour), except the served sha: a staging that cannot answer
may need the code. Every decision is logged with its reason in `/var/log/ipodhan-staging-window.log`.

## R3 — holding staging by hand

A thread proving something on staging between those runs opens an issue labelled `staging-hold` with a line
`until: <time with Z or +05:30>`, and closes it when done. It expires by itself at that time; a line that cannot be read
holds until the issue is fixed or closed.
The automatic hold ends when the release brief ends, so the release thread opens a hold that lasts until the production
deploy is done.

## R4 — the manual button has no cap, always a reason

`scripts/ops/deploy-staging-now.sh --reason "<text>"` dispatches `mode=manual`. It refuses while a `staging-hold` issue is
in force unless `--override` (recorded as such). A `gh workflow run ... mode=manual` by hand skips these checks: look for
a hold and a running proof first.

## R5 — prod is untouched

The only route to prod remains an explicit `workflow_dispatch` with `slot=prod` from a `release/prod-<date>` branch
(W-141, `.claude/rules/branching-model.md`). A `mode=window` dispatch against `slot=prod` is refused by the `decide` job.

## R6 — keep deploys cheap (item 23)

Each deploy is still a full `npm ci` + `next build` on the serving box. Item 23 (build in CI, ship an artifact) is the
real fix. The deploy's own refusal of a live scraper run is unchanged.

## CRITICAL RULES

- MUST NOT add an automatic `push` or `schedule` trigger to `deploy-linux.yml`.
- MUST keep the timer on VPS cron and the decision in `staging-due.mjs`, so every hold reason has a test.
- MUST NOT deploy staging while a release proof or a live data run is going.
- MUST refuse a `mode=window` dispatch against `slot=prod`.
- MUST NOT change the only route to prod as part of any staging-cadence change.
