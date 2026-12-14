# Scope: global

# Independent review: every change is reviewed by a different model, from files, not from the author's summary

version: "1.6.0" (owner, 2026-12-14 15:28 IST: the coordinator (owner) decides rule approvals, waivers and second grants) (1.5.0 owner, 2026-12-14 15:08 IST: review budget, pre-dispatch self-check, append path for verdicts) (1.4.0 owner, 2026-12-14 12:12 IST: no Fable anywhere; every reviewer Opus, Fable only when Abhay asks for it or approves a recommendation) (1.3.0 12:10 IST: Fable only for S1) (1.2.0 owner, 2026-12-14 11:27 IST: Fable only for S1 and for D of data-writing tier 1; Opus for every other review) (1.1.0 owner, 2026-12-14 08:50 IST: independent reviewers at fixed stages, models different from the
author's, replacing the 3-hourly self-review; 09:00 IST: risk tiers; 09:30 IST: detection question, review log, three-day test. OD row for the S1 timing
is OD-200 in spec 0.0.1)

A review that sees only what the author chose to show it agrees with a wrong fix. So each stage has one brief in
`.claude/agents/`, the reviewer collects its own context, and the verdict is written on the tracker row by the
reviewer. The work streams run on Sonnet; reviewers run on other models on purpose: every reviewer (D, P, S1, S2, M, the workflows-page reviews) runs on Opus. No thread, session, brief or scheduled task runs on Fable unless Abhay asks for it or approves a recommendation to use it, and the row or PR then cites his words. Authors run on Sonnet, so a reviewer is never the author's model. Work authored on any other model is not reviewed until Abhay says which model reviews it.

## Stages and tiers (times IST)

| Stage | Brief | Model | When |
|---|---|---|---|
| D design | `review-design-agent` | Opus | tier 1 only: after the root cause, before any code; coding waits (~10 min) |
| P diff | `review-diff-agent` | Opus | every non-exempt PR, before it is marked ready (~5 min) |
| S1 release scope | `review-release-scope-agent` | Opus | every prod release, at least 2 h before the cut (~15 min) |
| S2 release final | `review-release-final-agent` | Opus | every prod release, after staging proofs, before the deploy dispatch (~5 min) |
| M morning red-team | `review-red-team-agent` | Opus | daily 07:30, report to Abhay by 08:00 (scheduled task, id on row B24) |

**Tier 1 (D and P):** `scraper/src/**`, `scraper/scripts/**`, `packages/shared/src/**`, `web/drizzle/**`,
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
non-test file under a `tests/` folder keeps the tier of its tree. **Tier 2 (P only):** everything else not exempt: UI
under `web/app/**` pages and `web/components/**`, read-only API routes, performance, tests, other `scripts/**`,
workflows that write no data (CI gates, read-only readings), `CLAUDE.md`, other `.claude/**`,
`docs/reviews/detection-checks/**`, `docs/reviews/failure-classes/**`, `docs/design/findings.json`, other spec
edits. A path in two lists takes the higher tier. **Exempt (no D, no P):** changes only to `docs/**/*.md` and root
`*.md`, except `CLAUDE.md`, `5W-*.md` and the spec file. The author never picks the tier: the PR body carries
`Review tier: 1 | 2 | exempt`; before coding, the design lists the files it will touch and any tier 1 path means D runs
first. P recomputes the tier from the real file list; tier 1 paths with no D PASS on the row means BLOCK and D runs on
the plan plus the diff; a missing `Review tier:` line is a FAIL. A change to `.claude/agents/review-*`, this rule or
`.claude/hooks/**` needs D, P and the coordinator's (owner's) approval on the PR.

## R1 - Dispatch with identifiers only
Start a reviewer with the tracker row id plus the PR number, candidate sha or release sha, and
`author-model: <model>` which the author thread writes on the row field `author_model` before dispatch (the reviewer
copies it from the row and BLOCKs if absent). A PR with no row: the author thread creates a group E row (`pr`, `author_model`) before dispatch. MUST NOT pass the
author's conclusion, a summary of the fix or an expected verdict. The reviewer reads code, `CLAUDE.md`, matching
rules, project memory (`memory_list` path `/channel_private/` with previews, then `memory_read`), comparisons and
staging evidence itself. Treat `root_cause` and `live_path` on a row as claims to disprove.

## R2 - A blank or bare answer voids the review
Every checklist line is `ok: <evidence: file:line, run id or row>` or `FAIL: <reason>`. A bare `ok` or a blank voids
the review. A line that does not apply is `ok: n/a, <reason from the file list>`. Always answered: "A new IPO opening next week gets the right value with no tool run: yes/no + the code
path.", "which field or invariant could get worse", "mobile-proven".

## R3 - The reviewer writes the verdict on the row and one log record
Rows live at `issues/<ID>` in the tracker (slug `a9525931-8108-4ab2-adea-d312ef00780f`, recipe
`/mnt/project-files/tracker/how-to-update.md`). Row field `reviews` is an ARRAY of verdict blocks, newest last:
`db_get`, copy the array (a missing or empty `reviews` is `[]`; an existing non-empty string becomes element 0), push
your block, `db_write` merge with `ifVersion` plus `updated` and `updated_ts`; on a version conflict re-read and
retry; never write an array shorter than the one you read. In the same step write ONE review-log record to
collection `reviews/<YYYYMMDD>-<stage>-<row or PR>-<n>` (`n` = 1 + the count of existing ids with that prefix, from `db_list`; `db_get` the id first and increment if it exists): `{id, date (IST), stage, model, author_model, row, pr, sha,
findings: [{id, severity, real: unknown, note}], verdict, minutes, escaped: unknown}` (a review with no finding logs
`findings: []`; `minutes` is your measured wall time). If you cannot write, return both blocks verbatim to the
coordinator, who pastes them unchanged with `written-by: coordinator`. Never retype a long array: when the `reviews` array is over 20 KB or the row has a string field `reviews_index`, add ONE line (record id, stage, verdict, sha, finding ids) to `reviews_index`, a short string that starts as `<<END>>` and always ends with that marker: `db_get` the row, put the line before the marker and `db_write` merge the whole string with `ifVersion` (a coordinator or author thread may use `db_str_replace` on the marker instead); the `reviews/` record stays the source of truth, and a reviewer that writes only `reviews_index` stores the full verdict text in field `block` of that record. A verdict written by the author thread is
void. Every verdict header carries the pinned sha (R4) and `author-model: <model of the author>`; if it equals the
reviewer's own model, the review is void and the work waits for Abhay to name the reviewer model. The review system's own row is `issues/B24`.

## R4 - A PASS covers one sha
The design lives only in row field `design` (the PR body links the row). D pins `design-sha256`: `db_get` with
`as_file: true`, then `jq -j .data.design <file> | sha256sum | cut -c1-12`. P recomputes it from the same field; a
different hash without a new D PASS is BLOCK. P pins the PR head sha; any later commit voids the PASS. S1 requires
the diff PASS sha to equal the PR's final head sha (`pulls/<n>` `.head.sha`, not the squash commit). S2 pins the
release sha; after a revert of an OUT item S1 is re-run on the new candidate sha, the 2 h wait does not restart, and
one staging cycle on the new sha is required.

## R5 - Findings are fixed or waived, never ignored
Each BLOCKER is fixed and the reviewer re-run on the new sha, or waived with
`WAIVED: <finding id> <reason> coordinator (owner) <IST time>`. Only the coordinator (owner) waives a BLOCKER or a WARN;
neither the author thread nor the coordinator waives a finding on work it wrote itself. A waiver without the reference is void. Abhay delegated
these decisions to the coordinator as technical product manager (his words 14 Dec 2026 09:57Z, decision card 09:58Z);
he keeps only the never-items of the project instructions. The
morning red-team lists every waiver of the last 24 h by id.

## R6 - Applies to PRs opened after this rule merges
PRs opened before it are listed by S1 as `UNREVIEWED: <PR> <reason>`, get S1's per-item lines 2-7 in full, and stay
IN only with the coordinator's (owner's) word on the row. S1 confirms an exempt PR's paths and lists it `EXEMPT: <PR>`.

## R7 - Three-day test with a daily scorecard (owner, 2026-12-14 09:30 IST; first report Thu 17 Dec)
The log records of R3 are the data. `real` per finding: the re-run on the new sha (R5) sets `yes` when the diff or
plan changed because of it and `no` when it was wrong; whoever writes a `WAIVED:` line sets `waived` (counted separately, not as a false alarm); an abandoned plan
sets `yes`; the red-team sets any `unknown` older than 48 h to `unresolved` and names it. `escaped` on a record is set
by the red-team to `yes` when a defect found later on staging or production traces to that reviewed change
(tracker rows citing the PR), else `no` after 3 days. Every morning the red-team posts a scorecard per review type for
the last 24 h and cumulative: reviews run, real findings, false alarms, escaped bugs, minutes spent. On 17 Dec it
recommends keep, trim or cut per type to Abhay, who decides; nothing is cut automatically.

## R8 - Spot checks keep the briefs honest
The red-team redoes one passed review a day and returns the exact replacement brief line when it finds a miss.

## R9 - Reuse, do not duplicate
The design and diff briefs call on `.claude/agents/scraper-change-reviewer-agent.md` for scraper contract checks. Where it disagrees with `CLAUDE.md`
(for example the retired GMP source, OD-172), `CLAUDE.md` wins.

## R10 - Review budget: one round plus one re-check (owner, 2026-12-14 15:08 IST)
Each design (D) and each PR (P, counted per PR, not per row) gets one review round and one re-check: 2 content records
per stage. Only verdicts on the content count: `not required`, `not dispatchable`, `over budget` and `PASS: re-pin`
(a re-run only because a commit merged main or the head sha moved with no change to reviewed text) do not. Records
dated before 14 Dec 2026 15:08 IST do not count. The re-check verifies the blockers of the earlier round AND the text or
code changed since the pinned sha or head. A new finding in a re-check is a WARN with `Follow-up: <row id>` on the
record, unless it would write wrong data on production, lose data, open an auth or security hole, break a production
deploy, take a production service down or stop the scraper cycle, put GMP on a public surface (OD-172) or contradict the
spec: that stays a BLOCKER. A round beyond the budget needs a grant in the row's array field `budget_ok`, one element per
extra round: `BUDGET-OK: <D|P> <row or PR#> <reason> coordinator <IST time>`; the allowed content records for a stage
are 2 plus the grants naming that stage (and that PR for P). A grant beyond the first on the same row and stage must
also carry `coordinator (owner) approval <IST time>`. Without one the reviewer returns `VERDICT: BLOCK: over budget` and does not
review. Only the coordinator (owner) waives a BLOCKER (R5). The red-team lists in its daily scorecard (a) every `budget_ok` grant of the
last 24 h with its reason, (b) every row or PR whose content records of one stage exceed 2 plus its grants, and (c)
every demoted WARN whose follow-up row does not exist, per thread.

## R11 - Pre-dispatch self-check: the design states what a reviewer would otherwise find
A tier 1 design carries a section `Self-check` before D is dispatched, stating: the truth table (each input state and
the outcome), the clock (which time source, IST or UTC, and when it is read), the consumer of the check (who reads
its output, per signal-ownership R3), every field written and by which code, the notify path (who is told, how), and
the tests (named, failing first). An item that does not apply is `n/a: <reason>`, never blank. The design reviewer
refuses to dispatch (`VERDICT: BLOCK: not dispatchable: self-check missing <item>`) when any item is missing; that
refusal does not count against the budget.

## Exceptions
A hotfix for an actively-losing defect (`staging-is-the-release-gate.md` R3) may skip D and the 2 h wait of S1.
The claim `HOTFIX: <loss> <who>` is written on the row before coding; P checks it is a real R3 loss and BLOCKs if
not; S1 and S2 then run back to back and S2 is never skipped; the late D runs the same IST day and a BLOCK opens a P1 row.

## Enforcement
`.github/workflows/review-gate.yml` (row B26) runs on every non-draft PR with the `pull_request` trigger (row B27: `pull_request_target` runs never started in this repo): it checks out
main only (under `pull_request` the PR's code is never checked out) and runs its checker; the PR's own copy of the YAML runs, so a PR that edits or deletes it is tier 1; a conflicting PR gets no run. It recomputes the tier from the real file list (`scripts/ci/review-tiers.mjs`) and fails the check
unless the PR body carries `Review tier:` (at least as strict as the computed tier; order 1, 2, exempt), and for
tier 1 or 2 `Tracker row: <ID>` and `Diff review: PASS @ <sha>` (a prefix of the live head sha), and for tier 1
also `Design review: PASS reviews/<YYYYMMDD>-D-<ID>-<n> design-sha256 <12 hex>` with the same `<ID>`. An exempt PR
needs the tier line only. The gate checks the author's claim, not the verdict: it cannot read the tracker, so whether
the record exists and is a PASS stays with the morning red-team (line 5, which also lists the gate conclusion per
merged PR, failed or ABSENT). The gate does not compute "anything that changes status or source-priority rules" in an
unlisted file; the diff reviewer decides. It flags only until Abhay makes it a required check. A parity test
(`scripts/ci/tests/require-review-lines.test.mjs`, run by pr-gate and docs-gate) fails when the tier 1 list above and
the code disagree. `deploy-linux.yml` slot=prod takes input `final_review` = `<release row>@<first 12 hex of the sha>` (B24), checked by
`scripts/deploy/final-review-gate.mjs` before the pre-flight. It proves a pointer, not a verdict: the red-team checks the
row holds a GO S2 record for that sha. Exempt: a sha that is the served sha or an ancestor of it (read from /api/version;
`scripts/deploy/is-rollback-or-redeploy.sh`, exit 2 = unknown, which also covers a served sha or target not a commit in
the clone). Outage path: `final_review=ROLLBACK@<sha12>` plus a written `preflight_waiver` (20+ chars), accepted only when
the exemption state is unknown. The step exists only on release branches cut after this merge.

## CRITICAL RULES
- MUST run D (tier 1) and P (all non-exempt) before ready; MUST run S1 and S2 for every prod release.
- MUST dispatch reviewers with identifiers only, never the author's conclusion.
- MUST NOT count a review with a blank or bare answer, a missing sha, or a verdict written by the author.
- MUST write a log record for every review (R3); MUST fix or waive (by the coordinator (owner)) every finding.
- MUST NOT review with the model that authored the work.
- MUST keep to one round plus one re-check per design and diff (R10); MUST put a `Self-check` section in every tier 1 design (R11).
