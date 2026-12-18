---
description: One Opus review per PR and per release: tiers, dispatch, verdict log, waivers, re-checks.
paths: [".claude/agents/review-*.md", ".claude/rules/independent-review.md", "scripts/ci/review-*", "scripts/ci/require-review-lines.mjs", "scripts/ci/tests/*review*", ".github/workflows/review-gate.yml", "scripts/deploy/final-review-gate.mjs"]
---

# Independent review: one review per PR, one per release, from files, by a different model

version: "2.0.1" (B33: R5 defines "coordinator (owner)", names the never-items, IST not UTC; 2.0.0 owner, 2026-12-16 17:25 IST: "do not waste tokens in so many reviews, consolidate reviews in one effective review cycle"; row B37. Replaces D+P with one review R and S1+S2 with one release review REL. 1.x history: 1.6.0 coordinator decides waivers; 1.5.0 budget and self-check; 1.4.0 no Fable; 1.1.0 stages, tiers, log, three-day test; OD-200 in spec 0.0.1)

Why: on 16 Dec about 15 Opus review rounds cost 110-135k tokens each, and the extra rounds were mostly mechanical (a stale
`planned_cut`, CI status, waiver wording, finding ids). A review that sees only what the author chose to show it agrees
with a wrong fix, so the reviewer still collects its own context and writes the verdict on the tracker row. What changes is
how many times Opus is called: once per PR, once per release. Authors run on Sonnet; every reviewer runs on Opus
(`model=opus`, medium effort, never max). No Fable unless Abhay asks for it by name; the row or PR then cites his words.
Work authored on any other model is not reviewed until Abhay says which model reviews it.

## Stages and tiers (times IST)

| Stage | Brief | Model | When |
|---|---|---|---|
| R review | `review-diff-agent` | Opus | every non-exempt PR, once, after the code exists, before it is marked ready; covers design AND diff (~10 min) |
| D design check | `review-design-agent` | Opus | only when the coordinator asks for it on a tier 1 row (writes `design_review: requested` on the row); otherwise not run |
| REL release review | `review-release-scope-agent` | Opus | every prod release, once, on the frozen candidate sha after the staging proofs land, at least 2 h before the cut; covers what S1 and S2 covered (~15 min) |
| M morning red-team | `review-red-team-agent` | Opus | daily 07:30, report to Abhay by 08:00 (scheduled task, id on row B24) |

Older records and text that say S1, S2, D or P mean REL, REL, D and R. The deploy input `final_review=<release row>@<sha12>`
points at the REL record of that sha.

**Tier 1 (R with the tier 1 checks):** `scraper/src/**`, `scraper/scripts/**`, `packages/shared/src/**`, `web/drizzle/**`,
`web/lib/repositories/**`, `web/lib/services/**`, `web/lib/db/**`, `web/lib/auth/**`, `web/lib/admin/**`,
`web/lib/admin-accounts/**`, `web/lib/middleware/**`, `web/lib/security/**`, `web/middleware.ts`,
`web/app/api/admin/**`, any `web/app/api/**` route file exporting POST, PUT, PATCH or DELETE, `web/app/admin/**`,
`scripts/deploy/**`, `scripts/deploy-linux.sh`, `scripts/assert-*`, `scripts/backup-database.sh`,
`scripts/scraper-wake.sh`, `scripts/vps-*.sh`, `scripts/fix-*`, workflows that deploy or write data
(`deploy-linux`, `release-preflight`, `schema-readings`, `repair-*`, `dedupe-*`, `reconcile-*`, `fill-*`, `link-*`,
`scraper-run-now`, `rating-repair`, `review-gate`), `scripts/ci/review-*`, `scripts/ci/require-review-lines.mjs`,
`scripts/ci/tests/require-review-lines.test.mjs`, `.claude/agents/review-*`, `.claude/rules/independent-review.md`,
`.claude/hooks/**`, `.claude/settings.json`, `docs/ops/*.json`, the spec file only when the diff changes a rule in
sections 2-7 or adds an OD row marked SPEC CHANGE, and anything that changes status or source-priority rules. Test
files (`*.test.*` and `*.spec.*`) never raise a PR to tier 1, except the gate's own test file named above; a
non-test file under a `tests/` folder keeps the tier of its tree. **Tier 2 (R):** everything else not exempt: UI
under `web/app/**` pages and `web/components/**`, read-only API routes, performance, tests, other `scripts/**`,
workflows that write no data (CI gates, read-only readings), `CLAUDE.md`, other `.claude/**`,
`docs/reviews/detection-checks/**`, `docs/reviews/failure-classes/**`, `docs/design/findings.json`, other spec
edits. A path in two lists takes the higher tier. **Exempt (no review):** changes only to `docs/**/*.md` and root
`*.md`, except `CLAUDE.md`, `5W-*.md` and the spec file. The author never picks the tier: the PR body carries
`Review tier: 1 | 2 | exempt`. R recomputes the tier from the real file list; a missing `Review tier:` line is a FAIL.
A change to `.claude/agents/review-*`, this rule or `.claude/hooks/**` needs R and the coordinator's (owner's) approval on the PR.

## R1 - Dispatch with identifiers only
Start a reviewer with the tracker row id plus the PR number or candidate sha, and `author-model: <model>` which the author
thread writes on the row field `author_model` before dispatch (the reviewer copies it from the row and BLOCKs if absent). A PR
with no row: the author thread creates a group E row (`pr`, `author_model`) first. MUST NOT pass the author's conclusion,
a summary of the fix or an expected verdict. The reviewer reads code, `CLAUDE.md`, matching rules, project memory
(`memory_list` path `/channel_private/` with previews, then `memory_read`), comparisons and staging evidence itself. Treat
`root_cause` and `live_path` on a row as claims to disprove. Tier 1 PRs state their design in the PR body or the row
(`Self-check`, R9) so R can judge it against the code in one pass.

## R2 - A blank or bare answer voids the review
Every checklist line is `ok: <evidence: file:line, run id or row>` or `FAIL: <reason>`. A bare `ok` or a blank voids the review.
A line that does not apply is `ok: n/a, <reason from the file list>`. Always answered: "A new IPO opening next week gets the
right value with no tool run: yes/no + the code path.", "which field or invariant could get worse", "mobile-proven".

## R3 - Mechanical items are read by a script, never reviewed by Opus
`node scripts/ci/review-mechanical.mjs pr <n>` prints the head sha and names every red or missing CI check; `timing
--started=<iso+zone> --cut=<iso+zone> [--branch=<iso+zone>] [--hotfix=true]` applies the 2 h rule (a time without Z or an offset is rejected as unmeasured); `waiver "<line>"` checks the R5 wording.
The review gate checks the PR body lines (tier, row, sha prefix). A Haiku subagent may run these and paste the output; the
reviewer cites the output and does not re-derive it. A mechanical FAIL (red CI, stale sha, wrong wording, a `planned_cut`
less than 2 h after the review start) is fixed by the author and NEVER costs a review round; the reviewer is dispatched
only once the mechanical readings are clean. A review that returns only mechanical findings is a defect of the dispatch.

## R4 - The reviewer returns one line; the tracker holds the rest
The subagent's reply to the dispatcher is only `VERDICT: <PASS|BLOCK|GO|NO-GO> <sha12> record <reviews/...id>`. The full block
goes on the row, and one log record to collection `reviews/<YYYYMMDD>-<stage>-<row or PR>-<n>` (`n` = 1 + the count of
existing ids with that prefix, from `db_list`): `{id, date (IST), stage, model, author_model, row, pr, sha, findings: [{id,
severity, real: unknown, note}], verdict, minutes, escaped: unknown}`. The row field `reviews` is an ARRAY of verdict blocks,
newest last (`db_get`, copy the array, push, `db_write` merge with `ifVersion` plus `updated` and `updated_ts`; retry on
conflict; never write a shorter array; over 20 KB or a `reviews_index` string field: add ONE line to `reviews_index` before its
`<<END>>` marker instead). Tracker slug `a9525931-8108-4ab2-adea-d312ef00780f`, recipe `/mnt/project-files/tracker/how-to-update.md`.
If you cannot write, return both blocks to the coordinator, who pastes them with `written-by: coordinator`. A verdict
written by the author thread is void. Every header carries the pinned sha and `author-model: <x>`; if it equals the
reviewer's model the review is void.

## R5 - A PASS covers one sha; findings are fixed or waived
R pins the PR head sha; any later commit voids the PASS unless the later commits are only mechanical (a merge of main with
no change to reviewed files = `PASS: re-pin` by script, no review). REL pins the release sha; after a revert of an OUT item,
REL re-runs on the new sha (the 2 h wait does not restart; one staging cycle on the new sha is required). Each BLOCKER is
fixed and re-checked (R6) or waived with `WAIVED: <finding id> <reason> coordinator (owner) <IST time>`. Only the coordinator
(owner) waives a BLOCKER or a WARN, never on work it wrote itself. "Coordinator (owner)" means the project's coordinator session acting in OWNER MODE. Abhay may act in its place at any time
and his word overrides a coordinator decision; the coordinator need not ask him except for the never-items. The delegation is Abhay's
waiver words (14 Dec 2026 15:27 IST, message cmsg_01CYghrDrn4xJyM1i1BJNyBpVATBafdwiTWKEhZdyBmHc1) and OWNER MODE in the project
instructions (14 Dec 2026 15:20 IST). Abhay alone keeps the never-items of those instructions: `--no-verify`, `[skip ci]`,
`ALLOW_UNMERGED_DEPLOY`, force-push or history rewrite, bypassing a deploy gate (`DEPLOY_ALLOW_LIVE_RUN`, `preflight_waiver`),
committing a secret, GMP on a public surface, and any use of Fable. A coordinator WAIVED line never covers one of these.

## R6 - One review plus at most one re-check (replaces the old R10 budget)
Each PR gets one R and each release one REL. A re-check happens only when a BLOCKER changes what readers see or touches
security or data correctness (wrong prod data, data loss, auth or security hole, failed prod deploy, production service or
scraper cycle down, GMP on a public surface (OD-172), spec contradiction). The re-check reads only the diff since the pinned
sha and the earlier blocker list. A finding that is not in that class is a WARN with `Follow-up: <row id>` (a reader-visible,
security or data-correctness WARN gets its own row and is fixed before the thread stops, per the WARNINGS RULE) and never
triggers another Opus round. A round beyond that needs a grant in row array field `budget_ok`: `BUDGET-OK: <R|REL> <row or PR#>
<reason> coordinator <IST time>`; without one the reviewer returns `VERDICT: BLOCK: over budget` and reviews nothing.

## R7 - Applies to PRs opened after this rule merges
Earlier PRs keep the rule they were opened under. REL lists a PR with no R as `UNREVIEWED: <PR> <reason>`, gives it the per-item
checks in full, and it stays IN only with the coordinator's (owner's) word on the row. REL confirms an exempt PR's paths and
lists it `EXEMPT: <PR>`.

## R8 - Daily scorecard and spot check
The `reviews/` log is the data. `real` per finding: the re-check or the author's fix sets `yes` when the code changed because of
it and `no` when it was wrong; a `WAIVED:` writer sets `waived`; the red-team sets `unknown` older than 48 h to `unresolved`.
`escaped` is set by the red-team to `yes` when a later defect traces to that reviewed change, else `no` after 3 days. Each
morning the red-team posts a scorecard per type (R, D, REL; older S1/S2/P/D records are grouped under their successor) for
24 h and cumulative: reviews run, real findings, false alarms, waived, escaped, minutes, and (new) Opus rounds per PR. It redoes
one passed review a day and returns the exact replacement brief line when it finds a miss. Cumulative cost check: the
coordinator compares Opus rounds per merged PR before and after 16 Dec 17:25 IST; target at most 1.2.

## R9 - Tier 1 self-check inside the PR body or row
For tier 1, before R is dispatched, the row or PR body carries a section `Self-check`: truth table (each input state and
outcome), the clock (IST or UTC and when read), the consumer of the check (signal-ownership R3), every field written and by
which code, the notify path, and the named failing-first tests. Any item that does not apply is `n/a: <reason>`, never blank.
R returns `VERDICT: BLOCK: not dispatchable: self-check missing <item>` without reviewing (no round used). R also answers:
"If this breaks on production next month, which check fails and tells us?" (check id or script and its consumer).

## R10 - Reuse, do not duplicate
R calls on `.claude/agents/scraper-change-reviewer-agent.md` for scraper contract checks. Where it disagrees with `CLAUDE.md`
(for example the retired GMP source, OD-172), `CLAUDE.md` wins.

## Exceptions
A hotfix for an actively-losing defect (`staging-is-the-release-gate.md` R3) may skip the 2 h wait of REL. The claim
`HOTFIX: <loss> <who>` is written on the row before coding; R checks it is a real R3 loss and BLOCKs if not. REL then runs back to
back with the deploy and is never skipped; R runs the same IST day and a BLOCK opens a P1 row.

## Enforcement
`.github/workflows/review-gate.yml` runs on every non-draft PR (`pull_request` trigger, row B27): it checks out main only and
runs its checker, recomputes the tier from the real file list (`scripts/ci/review-tiers.mjs`) and fails the check unless the PR
body carries `Review tier:` (at least as strict as computed) and, for tier 1 or 2, `Tracker row: <ID>` and
`Review: PASS @ <sha>` (the older `Diff review: PASS @ <sha>` is accepted; the sha is a prefix of the live head sha). A tier 1 PR
no longer needs a `Design review:` line; if one is present it must match the row. A `HOTFIX:` line (20+ characters) is
checked on the row by the red-team. The gate checks the author's claim, not the verdict; whether the record exists and is a
PASS stays with the morning red-team. A parity test (`scripts/ci/tests/require-review-lines.test.mjs`) fails when the tier 1 list
above and the code disagree; `scripts/ci/tests/review-mechanical.test.mjs` covers the mechanical script.
`deploy-linux.yml` slot=prod takes `final_review` = `<release row>@<first 12 hex of the sha>`, checked by
`scripts/deploy/final-review-gate.mjs`; it proves a pointer, not a verdict: the red-team checks the row holds a GO REL record for
that sha. Exempt: a sha that is the served sha or an ancestor of it (`scripts/deploy/is-rollback-or-redeploy.sh`). Outage path:
`final_review=ROLLBACK@<sha12>` plus a written `preflight_waiver` (20+ chars).

## CRITICAL RULES
- MUST run R on every non-exempt PR exactly once, and REL on every prod release exactly once.
- MUST NOT spend an Opus round on a mechanical item (R3); MUST fix CI, sha, timing and wording problems before dispatch.
- MUST dispatch reviewers with identifiers only, never the author's conclusion.
- MUST have reviewers return one verdict line plus a record id; full text lives on the tracker.
- MUST NOT count a review with a blank or bare answer, a missing sha, or a verdict written by the author.
- MUST write a log record for every review; MUST fix or waive (by the coordinator (owner)) every finding.
- MUST NOT review with the model that authored the work.
- MUST limit re-checks to one, only for reader-visible, security or data-correctness BLOCKERs (R6).
