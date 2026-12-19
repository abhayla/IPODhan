# Source scrapers (M-SRC)
Brief for threads. Anchors are start lines on main 008ecfeff (19 Dec 2026): re-grep the symbol before relying on a line. Decisions live in tracker `designlog/D<n>` (slug a9525931-8108-4ab2-adea-d312ef00780f); plan step P10. Read this first, then open only the ranges you need.

## Purpose
Readers for Chittorgarh, BSE and NSE pages and APIs, run through orchestrators that extend BaseScraperOrchestrator. GMP is retired.

## Key files and entry points
- scraper/src/base/BaseScraperOrchestrator.ts:127 (ScraperResult :69, ScrapedData :93)
- scrapers/chittorgarh-orchestrator-v2.ts:58; nse-scraper-orchestrator-v2.ts:72; bse-scraper-orchestrator-v2.ts:60
- scrapers/chittorgarh-scraper.ts:157 parseChittorgarhDate; bse-scraper.ts:85,101; nse-scraper.ts:31
- scraper/src/services/exchange-band-reader.ts:36; bse-ipo-board.ts:68-159 (match threshold 0.92 :112)
- scraper/src/config/runnable-sources.ts:40-58 (valid --source: nse, bse, chittorgarh, all)

## Decisions
None logged yet.

## Gotchas
- BSE's board carries SME issues too.
- Most reader faults are contract faults (see extraction-contract.md); fix them there.
- New source: use skill add-scraper-source (matrix registration, flag, CLI).

## Tests
`cd scraper && npx vitest run --config vitest.config.ts tests/unit`; integration: `cd scraper && npm run test:integration`
