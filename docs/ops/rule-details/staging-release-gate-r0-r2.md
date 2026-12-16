# Staging is the release gate: R0, R1 and R2 (earlier release policy)

Moved verbatim from `.claude/rules/staging-is-the-release-gate.md` (E-rules-size, 16 Dec 2026) so the rule loads lighter on every turn. These three sections are the earlier "everything first, deploy once" policy; the live release rule is R0a (OD-186, OD-193), R0b and R3-R5 in the rule file, and R0, R1 and R2 stay valid where R0a does not amend them (R2 defines what "staging is final" means for the CRITICAL RULES). Read this file before applying any of those.

## R0 — Everything first: finish all the work, prove all of it on staging, deploy production once

Owner, verbatim (2026-09-30): "See, my idea is to complete all the work, all the implementation and coding related work, release everything in staging, test everything there, and then deploy everything all together in production ... do not give me any other ideas ... focus first on completing everything and making everything work on staging. Only then, after everything properly works, we will deploy to production. This rule and clarity should always be there."

- All implementation and coding work is completed before production is considered. Nothing is split into
  "release 1" and "next release"; nothing reviewed and green is held off `main` or off staging to protect a
  smaller release.
- Every change is merged, deployed to staging and tested there (its staging proof read and recorded).
- Production is deployed ONCE, with everything together, only after everything works on staging, and only on
  the owner's word on the pre-deploy brief.
- Do not offer alternatives to this order (partial releases, shipping a core early, deploying a subset for
  urgency). If something seems to argue for it, state the fact in the brief; the order does not change.
- Supersedes OD-133's narrowing (spec OD-146).

## R1 — Production is not a target until staging is final

No production deploy is planned, scheduled, prepared or recommended while staging is short of the bar in
R2. A production window is the owner's word on a bundle that staging has already proven; it is never the
next step after a green CI run.

This supersedes any reading of the one-deploy-window-per-day rule as "deploy little and often to prod".
That rule caps how often a prod deploy may happen. This rule states that the count is zero until R2 is
met.

## R2 — "Staging is final" means FEATURE-COMPLETE, not green

The owner's bar, chosen 2026-09-20 over three narrower options (green-plus-soak, every-issue-closed,
Swap-Test-passes): **every remaining pull-model build item implemented and proven on staging.**

The live inventory of those items — built / partial / not built, with the evidence for each verdict — is
`docs/design/pull-model-completion-state.md`. That document is the work list; this rule is the policy.
When an item lands, the document changes; this rule does not.

**WITHDRAWN by OD-146 (owner, 2026-09-30), kept as history:** ~~Narrowed by OD-133 (owner, 2026-09-28):~~ the first release after 2026-09-07 needs every fix on `main`,
the admin-route auth fix, and the admin fix-a-value core plus queue (OD-135, OD-136), built and proven on
staging. The remainders of items 6, 7 and 19 and every proof that waits on a real-world event do NOT block
it; their fields reach the admin through the queue. Plan: `docs/contracts/plans/2026-09-28-finish-line-plan.md`.
