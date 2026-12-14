# Scope: global

# Independent review: every fix and every prod release is reviewed by a different model, from files, not from the author

version: "1.0.0" (owner, 2026-12-14 08:50 IST: independent reviewers at fixed stages, models different from the
author's, replacing the 3-hourly self-review)

A review that sees only what the author chose to show it agrees with a wrong fix. So each stage has one brief in
`.claude/agents/`, the reviewer collects its own context from the repo, the tracker and project memory, and the
verdict is written on the tracker row. The work streams run on Sonnet; the reviewers run on other models on purpose.

## Stages (all times IST)

| Stage | Brief | Model | When | Mandatory for |
|---|---|---|---|---|
| D design | `review-design-agent` | Fable | after the root cause is found, before any code; coding waits (~10 min) | every fix |
| P diff | `review-diff-agent` | Opus | PR code done, before it is marked ready (~5 min) | every fix PR |
| R1 release scope | `review-release-scope-agent` | Fable | when the release contents are decided, at least 2 h before the cut (~15 min) | every prod release |
| R2 release final | `review-release-final-agent` | Opus | after staging proofs, before the prod deploy dispatch (~5 min) | every prod release |
| M morning red-team | `review-red-team-agent` | Fable | daily 07:30, report to Abhay by 08:00 (scheduled task) | the plan and tracker |

## R1 — Dispatch with identifiers only
Start a reviewer with the tracker row id and the branch, PR number or release branch. MUST NOT pass the author's
conclusion, a summary of the fix or "expected verdict". The reviewer reads the code, `CLAUDE.md`, the matching rules,
project memory, the 400-day comparison and staging evidence itself.

## R2 — A blank checklist answer voids the review
Every checklist line is answered with evidence. The root-cause line is answered in these words: "A new IPO opening
next week gets the right value with no tool run: yes/no + the code path." "Which field or invariant could get worse"
and "mobile-proven" are always answered. A review with a blank answer counts as not done.

## R3 — The verdict lives on the tracker row
Append the verdict block to the row's `reviews` field (recipe `/mnt/project-files/tracker/how-to-update.md`). PASS or
BLOCK, with findings. A fix PR is not marked ready without a PASS design review and a PASS diff review on its row;
a release is not cut without R1 and not deployed without a GO from R2.

## R4 — Findings are fixed or waived, never ignored
Each BLOCKER is fixed in a new commit and the reviewer is re-run on the new head, or waived by writing
`WAIVED: <finding id> <reason> <who>` on the row. Only Abhay or the coordinator may waive a BLOCKER. A release item
that fails R1 leaves the release; the release does not wait for it.

## R5 — Spot checks keep the briefs honest
The morning red-team redoes one passed review a day. A defect the first reviewer missed means the brief line that
should have caught it is tightened in a draft PR the same day.

## R6 — Reuse, do not duplicate
The briefs call on `scraper-change-reviewer-agent` (scraper data-integrity contract) and the rules named in them.
New review rules go into the briefs or this file, not into a parallel reviewer.

## Exceptions
Docs-only, CI-comment-only and tracker-only changes skip stages D and P (R2/R1 do not apply to them). A hotfix for
an actively-losing defect (`staging-is-the-release-gate.md` R3) may skip D, never P; the design review follows within
the day and is logged.

## CRITICAL RULES
- MUST run D before code and P before ready for every fix; MUST run R1 and R2 for every prod release.
- MUST dispatch reviewers with identifiers only, never the author's conclusion.
- MUST NOT count a review with a blank checklist answer.
- MUST write each verdict on the tracker row; MUST fix or waive (with name) every finding.
- MUST NOT let the author, or a model of the author's own family acting as the author, be the sole reviewer.
