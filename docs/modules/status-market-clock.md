# Status and market clock (M-STATUS)
Brief for threads. Anchors are start lines on main 008ecfeff (19 Dec 2026): re-grep the symbol before relying on a line. Decisions live in tracker `designlog/D<n>` (slug a9525931-8108-4ab2-adea-d312ef00780f); plan step P7. Read this first, then open only the ranges you need.

## Purpose
Computes upcoming/open/closed/listed from dates, the IST market clock and listing evidence. Today the ladder exists in several copies.

## Key files and entry points
- packages/shared/src/utils/ipo-status-ladder.ts:19 LADDER_RANK, :77 decideBackwardMove, :149 isAgedListingDate, :204 listingNotConfirmed
- bidding-cutoff.ts:25-60; ist-day.ts:27 istDayIso
- web/lib/services/status-updater-service.ts:236 computeTargetStatus, :296 updateIPOStatuses
- scraper/src/scrapers/nse-api-client.ts:430 determineStatus; chittorgarh-scraper.ts:361 determineStatus (a separate copy)
- scraper/src/scheduler/stage-reconciler.ts:286 deriveLifecycleStage, :381 planStageReconciliation
- scraper/src/services/market-holidays-reconcile.ts:103; listing-existence-verdict.ts:62

## Decisions
D60 (refund and credit dates are never derived).

### Added 22-23 Dec (OD-269)
- D60, amended by D63: refund and credit-of-shares dates are never derived; which source wins is in [module 1 spec, section 1](https://claude.ai/artifact/BS57Mb4zp1HNCXnT6W8ru1#1-source-order); with none, the page reads that the date is awaited.

## Gotchas
- The NSE and Chittorgarh determineStatus copies can diverge; neither reads the listing date (chittorgarh-scraper.ts:647).
- Backward status moves need evidence (decideBackwardMove).
- All human-facing times are IST, storage UTC (.claude/rules/ist-timezone.md).

## Tests
`cd packages/shared && npx vitest run src/utils/ist-day.test.ts src/utils/bidding-cutoff.test.ts src/utils/ipo-status-ladder-listing-evidence.test.ts`; `cd scraper && npx vitest run --config vitest.config.ts tests/unit/services/listing-existence-*.test.ts`
