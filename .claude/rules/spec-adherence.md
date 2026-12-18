---
paths:
  - "scraper/**"
  - "packages/shared/**"
  - "docs/design/**"
  - "docs/reviews/**"
  - "web/app/admin/**"
  - "web/app/api/admin/**"
  - "scripts/**"
---

# Scope: path (paths above)

Short rule (must-do lines). Full text, examples and rationale: skill `spec-adherence-reference` (loads on demand). Classify every departure with its class table and class-3 trigger list before writing code.

## CRITICAL RULES

- MUST treat `docs/design/data-sourcing-pull-model.md` as the SSOT, and MUST change it first or in
  the same PR as the code that departs from it.
- MUST classify every departure as 1, 2 or 3 before writing code, and MUST state the class in the
  PR's Spec-deviation block — `none` is a valid answer, silence is not.
- MUST build to the spec's stated INTENT when a card's factual claim about the code is false, and
  MUST correct the card in the same PR (class 1).
- MUST NOT ship a class-2 deviation without two differing IPOs per touched type, an explicit
  `unproven for type X` where the population is thin, an independent reviewer on a different model,
  and the exception written into §1.11 or §7.6 with IPO names and date.
- MUST escalate every class-3 trigger to the owner BEFORE code, and MUST NOT use OD-24 to continue
  on anything §7.2 does not list as reversible behind a flag.
- MUST treat a second deviation on the same requirement as class 3, always.
- MUST carry `spec_ref` on every registered failure class, and MUST resolve a spec-versus-registry
  contradiction in the same PR.
- MUST NOT narrow a card's scope, relax a Definition of Done, or repair production data as a
  "minor" deviation — each is class 3 on its own.
