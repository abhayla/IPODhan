# Scope: global

# IST is the project's timezone. Every time a human reads is IST.

version: "1.1.1" (1.1.1: #954 mechanism corrected; 1.1.0 owner approved 2026-09-25, Q4) (owner directive 2026-09-19: "All time zones should be in IST hours... We are in IST
time zone, Indian standard time. So everything should by default be in IST time zone.")

## Why, and the mechanics that bite (on demand)

The incident history behind this rule and the measured mechanics (naive `timestamp` vs `timestamptz`, the
SPLIT bind rule between raw node-postgres parameters and drizzle-mapped columns, pool options) are in
`.claude/rules/ist-timezone-mechanics.md`; it loads when you open files under `web/`, `scraper/`,
`packages/shared/`, `scripts/`, `docs/design/probes/` or `.github/workflows/`. The CRITICAL RULES below state
the bind and pool requirements. Two facts that matter even when you open no code file, repeated here word for
word:

- **A raw `sql<Date>\`...\`` fragment returns TEXT, not a `Date`** — raw sql results are never mapped
  by drizzle, so typing it `Date` is a lie the compiler cannot catch. Type it `sql<string>` and parse
  with `parseNaiveTimestampAsUtc` before reusing the value (e.g. in a later `eq()`).
- **The VPS journal is IST while runner logs are UTC.** A UTC timestamp queried against the journal
  returns a clean, empty, wrong answer.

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
