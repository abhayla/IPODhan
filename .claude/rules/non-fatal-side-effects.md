---
name: non-fatal-side-effects
description: >
  Every auxiliary operation that runs AFTER the primary scraped-data write
  (status update, log pruning, alert email, cache invalidation, calendar
  refresh) MUST be isolated in its own try/catch, logged as "(non-fatal)", and
  MUST NEVER throw into or fail the core scrape result.
paths: ["scraper/src/**/*.ts"]
version: "1.0.0"
synthesized: true
private: false
---

# Non-Fatal Side Effects (best-effort post-write operations)

Short rule (must-do lines). Full text, examples and rationale: skill `non-fatal-side-effects-reference` (loads on demand).

## CRITICAL RULES

- MUST wrap every post-write auxiliary operation (status update, log prune, alert
  email, cache invalidation, calendar refresh, blocked-update logging) in its own
  try/catch.
- MUST log such failures with the literal `(non-fatal)` tag and then continue —
  MUST NOT rethrow, set the run to failed, or call `process.exit` from an aux op.
- MUST NOT let an aux op's failure mutate `combinedResult.success` or abort the
  scrape; only the primary `upsertIPO()` write determines success.
- If an operation MUST succeed for data correctness, fold it into the primary
  write path instead of treating it as a non-fatal side effect.
