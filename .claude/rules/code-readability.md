---
paths:
  - "web/lib/**"
  - "scraper/src/**"
  - "packages/shared/src/**"
---

# Code Readability & Maintainability

Short rule (must-do lines). Full text, examples and rationale: skill `code-readability-reference` (loads on demand).

## Top-Level MUST NOTs

- MUST NOT use names that require a mental decode step (single-letter variables outside tight scopes, abbreviations without domain precedent, misleading names like `data` / `info` / `manager`)
- MUST NOT mix levels of abstraction within a single function — callers of a high-level intent MUST NOT see low-level byte manipulation inline
- MUST NOT leave code in a worse state than you found it — the Boy Scout Rule applies to every touched file

## CRITICAL RULES

- MUST NOT ship names that require a comment to explain — rename instead of documenting
- MUST NOT mix abstraction levels in a single function — extract to named helpers
- MUST leave touched files slightly cleaner (Boy Scout Rule), without bundling unrelated refactors
- MUST prefer a good name over a comment
- MUST NOT re-implement formatting rules here — delegate to linters/formatters via hooks
