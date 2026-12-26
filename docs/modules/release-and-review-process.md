# Release and review process (M-PROC)
Brief for threads. Anchors are start lines on main 008ecfeff (19 Dec 2026): re-grep the symbol before relying on a line. Decisions live in tracker `designlog/D<n>` (slug a9525931-8108-4ab2-adea-d312ef00780f); plan step P12. Read this first, then open only the ranges you need.

## Purpose
Release trains, review gates, CI and working rules. No product code; changes here are rules, workflows and scripts.

## Key files and entry points
- .claude/rules/ (global digests) and skills release-and-review-gates, git-collaboration
- .github/workflows/pr-gate.yml, review-gate, deploy-linux.yml
- scripts/ci/review-mechanical.mjs; scripts/context/rule-audit.py (always-loaded size guard, 4 KB cap per rule)
- docs/ops/branching-model.md; rule staging-is-the-release-gate

## Decisions
D11 (every design discussion is logged in designlog/ with module and category).

### 26 Dec (D161, D163: no approved fix waits over 4 hours to be live)
- No train times: a release starts when reviewed fixes are merged and none is running.
- Staging deploys after 20 quiet minutes, never during a release proof (`staging-hold` issue or a running check) or a data run (`.claude/rules/staging-deploy-cadence.md`).
- Before production: one staging data run and one full test run on the exact sha (the release brief starts both), and a GO given after all proofs and audits with no open blocker (`review-mechanical.mjs timing`). The 2 h review gap and the window soak are gone.

### Added 22-23 Dec
- D65: fewest PRs per module, one Opus review per finished PR; re-check only for wrong data or security.
- D68: check every answer against current code, settings or site; tracker notes and memory are not proof.
- D69: test first for every task (`.claude/rules/tdd-rule.md`).
- D76: work autonomously with the full number of threads; Opus reviews only for changes to data, what readers are told, or security; small tasks get script checks; never-items and server pastes still need Abhay.
- D77: the daily morning check also lists decisions with no PR or reason, specs that are behind, and rows whose status is behind their PR (part of the red-team routine, no new schedule).
- D72: at night, hold questions for Abhay until morning and keep working.
- Time-bound: D67 use as many threads as coordination allows until the 25 Dec 13:30 IST reset; D73 no usage-screenshot requests this week, daily token report stays deleted.

## Gotchas
- A new file under scripts/tests/ runs in CI only if pr-gate.yml names it.
- CI skips a CONFLICTING PR entirely: no checks means rebase.
- Run `python3 scripts/context/rule-audit.py --check` after touching .claude/.

## Tests
`npm run gate:local`; `npm run docs:verify`; `python3 scripts/context/rule-audit.py --check`
