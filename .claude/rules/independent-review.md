# Scope: global

# Independent review: every change is reviewed by a different model, from files, not from the author's summary

version: "1.1.0" (owner, 2026-12-14 08:50 IST: independent reviewers at fixed stages, models different from the
author's, replacing the 3-hourly self-review; 09:00 IST: risk tiers and a one-week test. OD row for the S1 timing
is owed in spec 0.0.1, tracked on row B24)

A review that sees only what the author chose to show it agrees with a wrong fix. So each stage has one brief in
`.claude/agents/`, the reviewer collects its own context, and the verdict is written on the tracker row by the
reviewer. The work streams run on Sonnet; reviewers run on other models on purpose.

## Stages and tiers (times IST)

| Stage | Brief | Model | When |
|---|---|---|---|
| D design | `review-design-agent` | Fable | tier 1 only: after the root cause, before any code; coding waits (~10 min) |
| P diff | `review-diff-agent` | Opus | every non-exempt PR, before it is marked ready (~5 min) |
| S1 release scope | `review-release-scope-agent` | Fable | every prod release, at least 2 h before the cut (~15 min) |
| S2 release final | `review-release-final-agent` | Opus | every prod release, after staging proofs, before the deploy dispatch (~5 min) |
| M morning red-team | `review-red-team-agent` | Fable | daily 07:30, report to Abhay by 08:00 (scheduled task) |

**Tier 1 (D and P):** the PR touches any of: `scraper/src/**`, `scraper/scripts/**`, `packages/shared/**`,
`web/drizzle/**`, `web/lib/repositories/**`, `web/app/api/**`, `web/app/admin/**`, `.github/workflows/**`,
`scripts/deploy*`, `scripts/**`, deploy or DB or auth or secrets code, status or source-priority rules, the spec
`docs/design/data-sourcing-pull-model.md`, `.claude/**`. **Tier 2 (P only):** everything else outside the exempt list
(UI under `web/app/**` pages and `web/components/**`, performance, tests, CI comments). **Exempt (no D, no P):**
changes only to `docs/**` (except the spec file) and root `*.md`. The author never picks the tier: the diff reviewer
checks it from the file list and BLOCKs a PR whose declared tier is lower than its paths require. A change to
`.claude/agents/review-*`, this rule or `.claude/hooks/**` needs stage P and Abhay's approval on the PR.

## R1 - Dispatch with identifiers only
Start a reviewer with the tracker row id plus the PR number, candidate sha or release sha. MUST NOT pass the
author's conclusion, a summary of the fix or an expected verdict. The reviewer reads code, `CLAUDE.md`, matching
rules, project memory (`memory_list` path `/channel_private/` with previews, then `memory_read`), comparisons and
staging evidence itself. Treat `root_cause` and `live_path` on a row as claims to disprove.

## R2 - A blank or bare answer voids the review
Every checklist line is `ok: <evidence: file:line, run id or row>` or `FAIL: <reason>`. A bare `ok` or a blank voids
the review. Always answered: "A new IPO opening next week gets the right value with no tool run: yes/no + the code
path.", "which field or invariant could get worse", "mobile-proven".

## R3 - The reviewer writes the verdict on the row
Rows live at `issues/<ID>` in the tracker (slug `a9525931-8108-4ab2-adea-d312ef00780f`, recipe
`/mnt/project-files/tracker/how-to-update.md`). `reviews` is an ARRAY of verdict blocks, newest last: `db_get`, copy
the array, push your block, `db_write` merge with `ifVersion` plus `updated` and `updated_ts`; on a version conflict
re-read and retry; never write an array shorter than the one you read. If you cannot write, return the block verbatim
to the coordinator, who pastes it unchanged with `written-by: coordinator`. A verdict written by the author thread
is void. Every verdict header carries the pinned sha (R4) and `author-model: <model of the author>`; if it equals the
reviewer's own model, the review is void and the other reviewer model is dispatched. The review system's own row is
`issues/B24`; the red-team appends there and the catch log lives there (R7).

## R4 - A PASS covers one sha
D pins the PR body sha or row version it read; P pins the PR head sha; any later commit voids the PASS. S1 requires
the diff PASS sha to equal the PR's merge head. S2 pins the release sha.

## R5 - Findings are fixed or waived, never ignored
Each BLOCKER is fixed and the reviewer re-run on the new sha, or waived with
`WAIVED: <finding id> <reason> Abhay <message id or IST time of his words>`. Only Abhay waives a BLOCKER. The
coordinator may waive a WARN, never on work it authored or dispatched. A waiver without the reference is void. The
morning red-team lists every waiver of the last 24 h by id.

## R6 - Applies to PRs opened after this rule merges
PRs opened before it, and exempt PRs inside a release, are listed by S1 as `UNREVIEWED: <PR> <reason>`, get
S1's per-item lines 2-7 in full, and stay IN only with Abhay's word on the row.

## R7 - One-week test (owner, 2026-12-14)
Every review appends a catch entry to `issues/B24` field `catches`: `{when, stage, target, finding, severity,
real: yes|no|unknown}`; `real: yes` means the finding changed code or the plan. On Mon 21 Dec the red-team reports
catches per stage. A stage with no real catch in the 7 days is proposed for cut back to Abhay; nothing is cut
automatically.

## R8 - Spot checks keep the briefs honest
The red-team redoes one passed review a day and returns the exact replacement brief line when it finds a miss.

## R9 - Reuse, do not duplicate
Briefs call on `scraper-change-reviewer-agent` for scraper contract checks. Where it disagrees with `CLAUDE.md`
(for example the retired GMP source, OD-172), `CLAUDE.md` wins.

## Exceptions
A hotfix for an actively-losing defect (`staging-is-the-release-gate.md` R3) may skip D and the 2 h wait of S1.
The claim `HOTFIX: <loss> <who>` is written on the row before coding; P checks it is a real R3 loss and BLOCKs if
not; S1 and S2 then run back to back and S2 is never skipped; a late D that BLOCKs opens a P1 row.

## Enforcement
None mechanical yet. Detector: the morning red-team line 5. Follow-up PR (row B24): a `pr-gate.yml` step requiring
`Design review: PASS` and `Diff review: PASS @ <head sha>` in a non-exempt PR body, and a `deploy-linux.yml`
slot=prod input `final_review` holding the row id.

## CRITICAL RULES
- MUST run D (tier 1) and P (all non-exempt) before ready; MUST run S1 and S2 for every prod release.
- MUST dispatch reviewers with identifiers only, never the author's conclusion.
- MUST NOT count a review with a blank or bare answer, a missing sha, or a verdict written by the author.
- MUST log every review's catches on B24; MUST fix or waive (by Abhay, for BLOCKERs) every finding.
- MUST NOT review with the model that authored the work.
