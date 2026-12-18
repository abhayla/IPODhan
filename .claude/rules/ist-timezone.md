---
description: IST is the project timezone for every human-facing time; storage stays UTC.
paths: ["web/**", "scraper/**", "packages/shared/**", "scripts/**", "docs/design/probes/**", ".github/workflows/**"]
---

# IST is the project's timezone. Every time a human reads is IST.

Short rule (must-do lines). Full text, examples and rationale: skill `ist-timezone-reference` (loads on demand).

## CRITICAL RULES

- MUST show IST to every human surface — reader page, admin screen, log, ledger, board, report.
- MUST state every schedule, window and cadence in IST, and comment the IST intent on any UTC cron.
- MUST store timestamps in UTC and convert at the edge; MUST NOT store local time in a naive column.
- MUST bind `date.toISOString()` (never a `Date` object) to a naive `timestamp` column reached via
  raw node-postgres parameters (`sql\`\`` templates, `pool.query`).
- MUST bind a `Date` object (never a `.toISOString()` string) to a drizzle-mapped default-mode
  `timestamp()` column through the query builder (`eq`/`gt`/`gte`/`lt`/`lte`/`between`/`inArray`,
  `.set()`, `.values()`) — drizzle calls `.toISOString()` itself, so a string throws `TypeError` at
  query time (class `iso-string-bound-to-drizzle-timestamp`, #954). CI check:
  `scripts/ci/check-drizzle-iso-string.mjs`.
- MUST configure every pool with `options: '-c timezone=UTC'` and call
  `configureUtcTimestampParsing()` before its first query.
- MUST verify a timezone claim by round-tripping a known instant and reading back the stored text —
  a value that looks plausible is the failure mode here, so plausibility is not evidence.
- MUST NOT "fix" a drift on one side only. Writer and reader must agree, and the proof is a
  round-trip with drift 0.
- MUST NOT let a timezone conversion shift a date on its way to a page.
