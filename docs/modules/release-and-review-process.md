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

## Gotchas
- A new file under scripts/tests/ runs in CI only if pr-gate.yml names it.
- CI skips a CONFLICTING PR entirely: no checks means rebase.
- Run `python3 scripts/context/rule-audit.py --check` after touching .claude/.

## Tests
`npm run gate:local`; `npm run docs:verify`; `python3 scripts/context/rule-audit.py --check`
