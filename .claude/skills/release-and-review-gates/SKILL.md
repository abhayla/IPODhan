---
name: release-and-review-gates
description: Entry point for the release gate, independent review, owner status board and recurrence-gate rules. Use when cutting or proving a release, dispatching or answering a PR or release review, writing PR review lines, or updating the owner board.
---

# Release and review gates

These four rules stay in `.claude/rules/` because CI scripts and tests read or name them. They load by path; read the one you need directly:

- `.claude/rules/independent-review.md`: one Opus review per PR group (none for test-only or script-only PRs) and per release, tiers, PR-body lines, verdict log, waivers. Loads when you touch review scripts, review agents or `review-gate.yml`.
- `.claude/rules/staging-is-the-release-gate.md`: measured staging gate, pre-flight before a release branch, dependency order. Loads when you touch deploy workflows, `scripts/deploy/**` or `docs/ops/**`.
- `.claude/rules/owner-status-artifact.md`: the board is rendered from data, never hand-edited. Loads under `docs/design/board/**`.
- `.claude/rules/recurrence-detection-gate.md`: scraper write-path PRs change a detection check or declare `No detection change: <reason>`. Loads under scraper write paths.
