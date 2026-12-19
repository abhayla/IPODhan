# Scope: global

# Root cause first: fix the framework, then repair the output

version: "1.0.0" (owner, 2026-12-13 15:15 IST, OD-187: "Make sure the root is fixed. Output will automatically get
fixed ... that is the rule of all the reviewers and fixes." And: "fixing the framework, not the output. If
frameworks is fixed, that issue as well as all future issues will get fixed.")

## Why this rule exists

On 2026-12-13 seven fixes were merged for data differences against the reference list. An independent review found
that six were hand-started tools that corrected stored rows, and one changed the live scraper. For a new IPO the same
defects would return after it closed: issue size, the page link, a late price band, the listing date. No check reran
the 400-day comparison, so a fix that made another field worse went unseen. That is the loop the owner described.

## The rule

1. **Root first.** Every data defect is fixed first in the live path: the scraper, the consolidator, the priority
   matrix, a scheduled job, or the rule in the spec. The fix must make the value right for an IPO that opens next
   week with no tool run and no person.
2. **Repair second.** A one-time repair of stored rows is allowed only as the follow-up of a merged root fix (or in
   the same PR), run across all IPOs in the class, with counts before and after. Stored rows of closed and listed
   IPOs do not heal on their own, so the follow-up is still required.
3. **One decision, two callers.** The repair and the live path call the same pure decision function, kept under
   `scraper/src/`. A rule that lives only under `scraper/scripts/` is output-only.
4. **Every PR states its kind.** The PR body carries a line `Fix kind: LIVE-PATH | REPAIR | BOTH`. A `REPAIR` PR
   names the merged PR or commit that holds its root fix.
5. **Reviewers reject output-only fixes.** A review answers, in these words: "A new IPO opening next week gets the
   right value with no tool run: yes/no + the code path". A "no" fails the review unless the PR is the named
   follow-up of a root fix.
6. **A guard proves nothing broke.** The automatic reference-diff guard keeps running after staging deploys and nightly (OD-187,
   no thread tokens). The 400-day comparison is READ against its stored baseline once per release train, on staging, in the
   release thread's checklist, never per PR (owner 2026-12-19); a train that makes any field worse does not go to prod; a field, a missing-IPO count or an invariant that got worse is a failure that
   is acted on before any other work (`signal-ownership.md` R4).

## Exceptions

- A defect with no live path left (a value written once by a retired source) needs only the repair. The PR says so
  and names the retired writer.
- An actively-losing defect (`staging-is-the-release-gate.md` R3) may be repaired first; the root fix follows the
  same day.

## CRITICAL RULES

- MUST fix the live path before, or together with, any repair of stored rows.
- MUST keep the decision function shared by the live path and the repair, under `scraper/src/`.
- MUST state `Fix kind:` in every data-fix PR, and name the root fix in a `REPAIR` PR.
- MUST answer the new-IPO question in every review of a data fix; MUST reject an output-only fix.
- MUST compare the 400-day comparison with its baseline once per release train on staging, never per PR; worse blocks the train.
