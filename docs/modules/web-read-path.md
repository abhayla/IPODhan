# Web read path (M-WEB)
Brief for threads. Anchors are start lines on main 008ecfeff (19 Dec 2026): re-grep the symbol before relying on a line. Decisions live in tracker `designlog/D<n>` (slug a9525931-8108-4ab2-adea-d312ef00780f); plan step P11. Read this first, then open only the ranges you need.

## Purpose
Pages and read-only APIs that show stored values. It must never compute or invent data; it reads repositories directly, not over HTTP.

## Key files and entry points
- web/app/api/ipos/**, calendar/[category], search, health, registrars, sectors (read-only routes)
- web/lib/services/ipo-listings-service.ts, status-updater-service.ts, ipo-live-status.ts, mainboard-calendar-service.ts
- web/lib/repositories/base-repository.ts:32 (cache-aside); ipo-repository.ts
- web/lib/cache/cache-keys.ts:14 CacheTTL, :56 getIPOBySlugKey; packages/shared/src/cache/cache-keys.ts
- packages/shared/src/seo/metadata.ts, structured-data.ts; web/middleware.ts:92; web/lib/middleware/rate-limiter.ts:51

## Decisions
None logged yet.

### Added 22-23 Dec
- D61 (OD-270): strengths and RHP About are verbatim with the label "As stated by the company in the offer document". Label not built.
- D74: Abhay approved (23 Dec 10:43 IST) the remaining PRs of `document-reading/mockup-rest-plan-2026-12-23.md`: subscription detail (row E-sub-detail), market cap and P/E (E-mockup-mcap-pe), share price after listing (E-mockup-after-listing), recently listed in the same industry (E-mockup-peers). Its first part, the listing price, is PR 2068.
- E-mockup-peers (D74): the IPO page block "Recently listed in <industry>" (`IndustryPeersSection`) is built from our own rows: same `ipos.sector`, offering type IPO, listed in the past 12 months, visible, listing confirmed. Hidden under 3 peers; a median needs 3 figures; listing-day gain only from an exchange opening price; P/E is the read-time issue P/E. Separate from the prospectus "Listed peers" table.
- D75 (OD-273): SME IPO pages show the offer for sale line when the split adds up.

## Gotchas
- Never GMP on any public page or API (OD-172).
- web/lib/db/schema.ts is a stale copy; schema lives in packages/shared/src/db/schema.ts.
- UI changes need 360x800, 768 and desktop proof (mobile-first rule); cache keys only from generators.

## Tests
`cd web && npm run test:unit`; single: `cd web && npx vitest run tests/unit/<path>`; e2e `cd web && npm run test:e2e`
