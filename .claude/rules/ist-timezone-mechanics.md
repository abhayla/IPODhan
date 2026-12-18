---
name: ist-timezone-mechanics
description: >
  Holds the measured incident history behind the IST rule and the timestamp mechanics that bite (timestamp vs timestamptz, raw-pg vs drizzle binding, UTC pool options) for any code that reads, writes or compares times.
paths:
  - "web/lib/**"
  - "web/app/api/**"
  - "scraper/src/**"
  - "packages/shared/src/**"
  - "scripts/**"
version: "1.0.0"
---

# IST timezone: why, and the mechanics that bite

<!-- Moved verbatim from ist-timezone.md (E-rules-size, 16 Dec 2026) so the always-loaded rule is shorter; this file loads when you open web, scraper, shared or scripts files. The CRITICAL RULES stay in ist-timezone.md; the rule and the storage exception are in skill `ist-timezone-reference`. -->

## Why this rule exists

This project is an Indian IPO platform. Every date it publishes — open, close, listing, allotment —
is an Indian market date. Every schedule it runs on is an Indian market schedule. Every reader is in
India. Yet the codebase has been bitten by timezone drift repeatedly, and the same 5h30m keeps
appearing:

- Production scraper timestamps stored 5h30m behind UTC, which read as "the cron is down".
- An ad-hoc `pg.Pool` reading `timestamp` columns as IST, 5h30m early.
- A date filter returning rows whose minimum value was EARLIER than the `>` cutoff that selected
  them — an impossible result, caught only because it was impossible.
- 2026-09-19: an integration fixture wrote `05:00Z` and Postgres stored `10:30:00`, because
  node-postgres serialises a bound `Date` in the process's LOCAL zone. A UTC parser then read that
  wall-clock back AS UTC, making the shift permanent. Two rounds of a worker's time were spent on it.

The drift is never a hard failure. It is always a number that looks plausible and is wrong by
exactly 5h30m.

## The mechanics that actually bite (measured, not theoretical)

- **`timestamp` versus `timestamptz`.** Several columns are naive `timestamp`. A `Z`-suffixed literal
  compared against one is silently out by 5h30m.
- **The bind rule is SPLIT by which layer is doing the binding — and the two halves are opposite.**
  - **Raw node-postgres parameters** (a hand-written `sql\`\`` template, or a bare `pool.query(...)`)
    take a **string**. node-postgres serialises a bound `Date` OBJECT in the process's local zone, so
    binding the object shifts a naive `timestamp` column. Bind `date.toISOString()` here.
    Measured 2026-09-19 on `ipodhan_test`: binding the object stored `10:30:00` for a `05:00Z` input;
    binding the ISO string stored `05:00:00`, drift 0.
  - **Drizzle-mapped `timestamp()` columns through the query builder** (`eq`/`gt`/`gte`/`lt`/`lte`/
    `between`/`inArray`, `.set(...)`, `.values(...)`, `onConflictDoUpdate(...)`) take a **`Date`
    object**. Drizzle's own `PgTimestamp.mapToDriverValue` calls `.toISOString()` on whatever value it
    is handed, so passing an already-stringified `.toISOString()` result throws
    `TypeError: value.toISOString is not a function` at query time — a string has no `.toISOString()`
    method. **Never pass a string to a drizzle timestamp operator or write field**; pass the `Date`.
  - **Measured 2026-09-25 (#954):** `/api/ipos/[slug]/demand-graph` returned HTTP 500 for every IPO
    with demand data across 4 prod nights (09-16 through 09-23). Mechanism (read from the fix,
    e555855b): a raw `sql<Date>`MAX(timestamp)`` returned naive-timestamp TEXT, and that string was
    reused in a drizzle `eq()` on a `timestamp()` column, where drizzle called `.toISOString()` on it.
    Fixed in PR #1069. The `.toISOString()`-into-the-query-builder shape then recurred in the #1033
    builder's first fix attempt on a `.set()` call (PR #1067, caught before merge). Both are the
    same class: a string reaching a drizzle timestamp mapper (`iso-string-bound-to-drizzle-timestamp`,
    `docs/reviews/failure-classes/iso-string-bound-to-drizzle-timestamp.json`).
  - A drizzle column declared `timestamp(..., { mode: 'string' })` or `date(...)` is unaffected by
    either rule — its driver value already IS a string, so `.toISOString()` is correct there too.
  - **A raw `sql<Date>\`...\`` fragment returns TEXT, not a `Date`** — raw sql results are never mapped
    by drizzle, so typing it `Date` is a lie the compiler cannot catch. Type it `sql<string>` and parse
    with `parseNaiveTimestampAsUtc` before reusing the value (e.g. in a later `eq()`); reusing the
    untyped-as-string result crashed `ipo-repository.ts`'s `sql<Date>\`MAX(...)\`` line (#954, fixed
    e555855b). CI check: `scripts/ci/check-drizzle-iso-string.mjs`.
  - The two rules never overlap in one call: a `sql\`\`` template's interpolated value is a raw pg
    parameter (bind the string) even when the template's RESULT is later handed to a drizzle
    comparison; the split is by binding layer, not by which function call it sits inside.
- **A UTC read-parser does not fix a local-time write.** Both halves must agree, or the parser makes
  the drift permanent instead of visible.
- **Every pool needs `options: '-c timezone=UTC'`** AND `configureUtcTimestampParsing()` before the
  first query — web, scraper and every script. One without the other is worse than neither.
- **The VPS journal is IST while runner logs are UTC.** A UTC timestamp queried against the journal
  returns a clean, empty, wrong answer.
