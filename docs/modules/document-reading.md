# Document reading (M-DOC)
Brief for threads. Anchors are start lines on main 008ecfeff (19 Dec 2026): re-grep the symbol before relying on a line. Decisions live in tracker `designlog/D<n>` (slug a9525931-8108-4ab2-adea-d312ef00780f); plan step P6. Read this first, then open only the ranges you need. The full spec (every field and IPO type) is [on its page](https://claude.ai/artifact/FdJYUHZmejDbuH1WeqwRYb) (the original; save it with read_file and search by field key).

## Purpose
Finds offer documents (RHP, DRHP, advert, prospectus, corrigendum), reads them (text, OCR, Python extractors) and persists stated values.

## Key files and entry points
- scraper/src/services/document-discovery-runner.ts:174 downloadHeadersFor, :233 sourceOfDocumentUrl, :417 resolveFinalOutcome (BSE first, then NSE, SEBI lists, issuer page; Chittorgarh only verifies links)
- document-cycle.ts:266 DocumentCycleSummary, :435 classifyBlockedReason, budgets :191-248
- filing-persister.ts:481 trusted(), :505 coverLeadManagers, :542 coverRegistrar (reading half); persist half is in write-path.md
- corrigendum-reader.ts:52, :82; pdf-cover-text.ts:50 judgeCoverText, :67 (min 200 chars, 30 s); ocr-value-mark.ts:189-280
- scrapers/bse-document-scraper.ts:27, chittorgarh-document-scraper.ts:101
- scraper/scripts/extract_filing.py:3516 main (--no-ocr, --ocr-dpi); ocr_pages.py:1095; cover_block.py; peer_*.py

## Decisions
D32 (accuracy test set, about 20 documents per type) and D61 (competitive strengths verbatim).

### Added 22-23 Dec (OD-270, OD-271)
- D70: no paid API or new paid service reads documents.
- D71: four PRs, test first: 1a stop wrong values (PR 2043, open), 1b refuse a field not the document (PR 2040, draft), 2 second-site cross-check (report-only, then hold), 3 simple new fields, 4 hard tables. Each field stays off until it meets its pass mark; Abhay hand-checks at least 5 values per PR.
- OD-293: the second-site check (`second-site-financials.ts`, switch `ENABLE_SECOND_SITE_HOLD`, off) covers upcoming, open, closed and listed for 30 days; their net worth row is ignored when it is below their own reserves.

## Gotchas
- ENABLE_OCR_LONE_LEG_HOLD (feature-flags.ts:146) is slot-aware: off in prod until set on the server.
- document-cycle.ts gates ENABLE_FILING_AUTO_PERSIST (:1873) and ENABLE_UPCOMING_DISCOVERY_RESERVATION (:2155, default off in prod); the first visit is a baseline.
- ocr_pages.py re-renders at a smaller DPI when inference fails.

## Tests
`cd scraper && npx vitest run --config vitest.config.ts tests/doc-readers tests/unit/services`; Python: `cd scraper/scripts && python3 -m pytest test_ocr_pages.py test_cover_block.py`
