# Scope: global

# Independent review: every change is reviewed by a different model, from files, not from the author's summary

version: "1.1.0" (owner, 2026-12-14 08:50 IST: independent reviewers at fixed stages, models different from the
author's, replacing the 3-hourly self-review; 09:00 IST: risk tiers and a one-week test. OD row for the S1 timing
is OD-200 in spec 0.0.1)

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

**Tier 1 (D and P):** `scraper/src/**`, `scraper/scripts/**`, `packages/shared/src/**`, `web/drizzle/**`,
`web/lib/repositories/**`, `web/lib/db/**`, `web/lib/auth/**`, `web/lib/admin/**`, `web/middleware.ts`,
`web/app/api/**`, `web/app/admin/**`, `scripts/deploy/**`, `scripts/deploy-linux.sh`, `scripts/assert-*`,
`.github/workflows/{deploy-linux,release-preflight,schema-readings}.yml`, `.claude/agents/review-*`,
`.claude/rules/**`, `.claude/hooks/**`, `.claude/settings.json`, `CLAUDE.md`, `docs/ops/*.json`,
`docs/reviews/detection-checks/**`, `docs/reviews/failure-classes/**`, `docs/design/findings.json`, the spec
`docs/design/data-sourcing-pull-model.md`, and anything that changes status or source-priority rules. Test files
(`**/*.test.*`, `**/tests/**`) never raise a PR to tier 1. **Tier 2 (P only):** everything else not exempt: UI under
`web/app/**` pages and `web/components/**`, performance, tests, other `scripts/**`, other workflows (CI), other
`.claude/**`. A path in two lists takes the higher tier. **Exempt (no D, no P):** changes only to `docs/**/*.md` and
root `*.md`, except `CLAUDE.md`, `5W-*.md` and the spec file. The author never picks the tier: the PR body carries
`Review tier: 1 | 2 | exempt`; before coding, the design lists the files it will touch and any tier 1 path means D runs
first. P recomputes the tier from the real file list; tier 1 paths with no D PASS on the row means BLOCK and D runs on
the plan plus the diff; a missing `Review tier:` line is a FAIL. A change to `.claude/agents/review-*`, this rule or
`.claude/hooks/**` needs D, P and Abhay's approval on the PR.

## R1 - Dispatch with identifiers only
Start a reviewer with the tracker row id plus the PR number, candidate sha or release sha, and
`author-model: <model>` which the author thread writes on the row field `author_model` before dispatch (the reviewer
copies it from the row and BLOCKs if absent). MUST NOT pass the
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
the array (a missing or empty `reviews` or `catches` is `[]`; an existing non-empty string becomes element 0), push your block, `db_write` merge with `ifVersion` plus `updated` and `updated_ts`; on a version conflict
re-read and retry; never write an array shorter than the one you read. If you cannot write, return the block verbatim
to the coordinator, who pastes it unchanged with `written-by: coordinator`. A verdict written by the author thread
is void. Every verdict header carries the pinned sha (R4) and `author-model: <model of the author>`; if it equals the
reviewer's own model, the review is void and the other reviewer model is dispatched. The review system's own row is
`issues/B24`; the red-team appends there and the catch log lives there (R7).

## R4 - A PASS covers one sha
D pins `design-sha256: <first 12 hex of sha256sum of the design text>` (PR body via `gh api repos/abhayla/IPODhan/pulls/<n>
--jq .body | sha256sum`, or the row field `design`); P recomputes it, and a different hash without a new D PASS means
BLOCK unless the changed lines are outside the design sections. P pins the PR head sha; any later commit voids the
PASS. S1 requires the diff PASS sha to equal the PR's final head sha (`pulls/<n>` `.head.sha`, not the squash
commit). S2 pins the release sha; after a revert of an OUT item S1 is re-run on the new candidate sha.

## R5 - Findings are fixed or waived, never ignored
Each BLOCKER is fixed and the reviewer re-run on the new sha, or waived with
`WAIVED: <finding id> <reason> Abhay <message id or IST time of his words>`. Only Abhay waives a BLOCKER. The
coordinator may waive a WARN, never on work it authored or dispatched. A waiver without the reference is void. The
morning red-team lists every waiver of the last 24 h by id.

## R6 - Applies to PRs opened after this rule merges
PRs opened before it are listed by S1 as `UNREVIEWED: <PR> <reason>`, get S1's per-item lines 2-7 in full, and stay
IN only with Abhay's word on the row. S1 confirms an exempt PR's paths and lists it `EXEMPT: <PR>`.

## R7 - One-week test (owner, 2026-12-14; 7 days from the merge, first report Mon 21 Dec)
Every review appends one entry per finding to `issues/B24` field `catches`: `{when, stage, target, finding, severity,
real: unknown}`; a review with no finding logs one entry `finding: none, real: no`. The re-run on the new sha (R5)
sets `real: yes` when the diff or plan changed because of the finding, `no` when waived or wrong. The red-team lists
`unknown` entries older than 24 h. The 21 Dec report gives per stage: reviews run, findings, real catches, still
unknown. A stage with no real catch is proposed for cut back to Abhay; nothing is cut automatically.

## R8 - Spot checks keep the briefs honest
The red-team redoes one passed review a day and returns the exact replacement brief line when it finds a miss.

## R9 - Reuse, do not duplicate
The design and diff briefs call on `.claude/agents/scraper-change-reviewer-agent.md` for scraper contract checks. Where it disagrees with `CLAUDE.md`
(for example the retired GMP source, OD-172), `CLAUDE.md` wins.

## Exceptions
A hotfix for an actively-losing defect (`staging-is-the-release-gate.md` R3) may skip D and the 2 h wait of S1.
The claim `HOTFIX: <loss> <who>` is written on the row before coding; P checks it is a real R3 loss and BLOCKs if
not; S1 and S2 then run back to back and S2 is never skipped; the late D runs the same IST day and a BLOCK opens a P1 row.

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
