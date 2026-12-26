# Branching model (owner decision 2026-09-05 16:05 IST)

One frozen line per production release; main stays open. Owner: "keep the code that is ready for
deployment on one branch and keep coding on the others."

| Branch | Role | Who moves it |
|---|---|---|
| `main` | integration. Every fix lands here by PR (squash or merge commit per `git-collaboration.md`). Staging deploys itself after 20 quiet minutes (the VPS's own crontab asks every 10), never on push and never during a release proof or a data run; the manual button has no cap (D163, `.claude/rules/staging-deploy-cadence.md`). | PRs only |
| `release/prod-<date>` | the frozen production line, cut from `main` at the proven sha. **Prod deploys only from this branch**: `gh workflow run deploy-linux.yml --ref release/prod-<date> -f slot=prod -f ref=<sha> -f final_review=<release row>@<sha12>` (pointer printed by the S2 final check). Tagged `prod-<date>` after the served sha is verified. | cut once; hotfixes only |
| `fix/*`, `chore/*`, `feat/*` | short-lived work branches in worktrees (`wt-new.ps1`), PR into `main`. | workers |
| `hotfix/*` | an outage-class fix for the CURRENT production line: branch from `release/prod-<date>`, PR into that release branch, deploy from it, then cherry-pick into `main` (never the other way round). | workers, with the independent review stages and models in `.claude/rules/independent-review.md` |

Rules
1. Nothing reaches production except a commit on a `release/prod-*` branch; the deploy `ref` input must
   be a commit reachable from that branch.
2. A release branch is cut only from a sha that staging serves, with one completed staging data run and one full
   test run (all areas) green on that exact sha (D163; the release brief starts and checks both). A skipped run does
   not count. A release starts when reviewed fixes are merged and none is running; there are no train times.
3. `main` is never frozen. Merging a fix to `main` before a prod deploy is allowed; it only moves staging.
   Merge to `main` AFTER the last staging read the brief depends on, so the evidence stays on one sha.
4. Old `release/prod-*` branches are deleted after the next release is verified in production (keep one
   back for rollback; the tag keeps the history).
5. PR-bundle branches (`release/<date>[a-e]`, used 2026-09-03..05) are retired; a bundle is just a work
   branch PR'd into `main`.
6. `main` is re-verified (detection registry, lint, unit tests) after every merge by
   `.github/workflows/main-gate.yml` (T-491) — `workflow_dispatch` only for now, on `push` to `main`
   once the owner approves the added Actions spend.

Current lines
- `release/prod-2026-09-06` = f9b67d0a, **IN PRODUCTION** since 2026-09-06 21:02 IST (run 34042205589, tag `prod-2026-09-06`); rollback = `-f ref=d38b72aa` from the same branch (an ancestor).
- `release/prod-2026-09-05` = d38b72aa (in production 2026-09-05 21:10 to 2026-09-06 21:02; kept one back for rollback, tag `prod-2026-09-05`).
- production before that: 8cd287d5 (no branch; rollback = `-f ref=8cd287d5` from the same release branch, since 8cd287d5 is an ancestor).

## Oversight (owner 2026-09-05 16:45 IST: "keep overseeing that everything is followed, and self-improve")

The architect session runs a supervision tick every 30 minutes (in-session cron `supervision-tick`,
owner rule R7) that checks, read-only: worktrees have a purpose and are within TTL (`wt-sweep.ps1`);
no commit on `release/prod-*` outside `hotfix/*`; no push to `main` outside a PR; every work branch is
based on `main`; no `git stash` anywhere (T-438); every running worker against its Budget line;
ledger facts vs reality (served sha, prod flags). A finding = a ledger line + a lesson when it is a
class; a repeated class = a mechanism (hook/test), per Learn-or-block. Mechanical gates already in
place: `deploy-branch-guard.py` (wrong deploy command), the workflow step (wrong branch/sha), the
pre-commit YAML/ASCII check, `wt-new.ps1`/`wt-rm.ps1` (worktree lifecycle), and (2026-09-06)
`detection-change-gate` in `.github/workflows/pr-gate.yml` — a scraper/persister fix PR must add or
change a detection check or declare why not (`.claude/rules/recurrence-detection-gate.md`,
`docs/reviews/failure-classes.md`).
