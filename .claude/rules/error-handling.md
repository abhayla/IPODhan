---
paths:
  - "web/lib/**"
  - "web/app/api/**"
  - "web/middleware.ts"
  - "web/instrumentation*.ts"
  - "web/sentry.*.config.ts"
  - "scraper/src/**"
  - "packages/shared/src/**"
---

# Error Handling & Defensive Coding

Short rule (must-do lines). Full text, examples and rationale: skill `error-handling-reference` (loads on demand).

## Top-Level MUST NOTs

- MUST NOT swallow exceptions silently — every caught error MUST be logged, re-raised, or transformed into an explicit result value
- MUST NOT continue execution on unrecoverable invalid state — fail at the earliest detection point
- MUST NOT use exceptions for normal control flow — reserve exceptions for exceptional conditions

## CRITICAL RULES

- MUST NOT write empty `catch` / `except` blocks
- MUST NOT use `null` / `None` as a generic failure signal — return typed results instead
- MUST guard derived numbers against `NaN` / `Infinity` / division-by-zero before returning or rendering them
- MUST attach a logged error handler to every fire-and-forget side effect; MUST NOT silence it with a bare discard
- MUST validate all data crossing a trust boundary before it reaches business logic
- MUST release resources on every exit path — success and failure alike
- MUST include actionable context in every error message — subsystem, operation, input, expected vs. observed
- MUST NOT catch `CancellationException` (Kotlin), `BaseException` (Python), `KeyboardInterrupt` — always rethrow
