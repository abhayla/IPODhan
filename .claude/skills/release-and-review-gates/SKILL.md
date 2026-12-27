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

## Plain-document PRs (owner 2026-12-26, row E-docs-only-checks)

A PR whose every changed file is a plain document merges on "Review lines" alone, which runs the secret scan, decision-number
uniqueness and document consistency itself. No AI review, body lines, waiting for other workflows or group merge. Open it
ready, not as a draft. The map is `scripts/ci/checks-by-file.mjs`: an added or edited ordinary `.md`, `.txt` or `.html` file
under `docs/`, outside `fixtures/`, `docs/design/probes/`, `docs/reviews/failure-classes/`, `docs/reviews/detection-checks/`
and `docs/design/ipo-type-population.md`. A deletion, a rename or one other file runs every check.

## PR Gate by area (row E-checks-by-area)

The `changes` job of `pr-gate.yml` runs main's copy of the same map (`AREAS`) and skips what the changed files cannot
break: website files only skips the scraper suite, scraper integration, Python and deploy tests; scraper files only
skips website lint, type-check, unit tests, build and deploy tests. Unit tests that read the other tree or `docs/`
still run. Shared code, database, settings, workflows, scripts and release groups (`Group members:`) run everything.
A file the map does not claim runs everything and fails that job until it is added to the map.


## Live values before review (row E-live-values-before-review, D179)

A PR touching the read or save path (`scraper/src`, reader scripts, `persist-filing.ts`, shared write path and
repositories) carries `Live values: PASS @ <head>`; `review-mechanical.mjs dispatch` refuses without it. Run on this
machine, with a local PostgreSQL and `scraper/scripts/requirements.txt` plus the OCR packages installed:

1. `python3 scripts/ci/live-value-check.py snapshot --out <dir> --dispatch` (read-only Actions reads of production).
2. `python3 scripts/ci/live-value-check.py run --snapshot <dir> --read-documents --head <head>` and paste its last line.

`FAIL` is fixed in the PR. `CANNOT-JUDGE` needs the coordinator's line
`Live values: WAIVED @ <head> - <reason> coordinator (owner) <IST time>`. `--slugs` or `--base` give a try-out only.
