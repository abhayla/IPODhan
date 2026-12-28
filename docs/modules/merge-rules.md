# Merge rules (M-MERGE)
Brief for threads. The module spec (rules, status, pending items) is [on its page](https://claude.ai/artifact/BS57Mb4zp1HNCXnT6W8ru1). Anchors are start lines on main 008ecfeff (19 Dec 2026): re-grep the symbol before relying on a line. Decisions live in tracker `designlog/D<n>` (slug a9525931-8108-4ab2-adea-d312ef00780f); plan step P4. Read this first, then open only the ranges you need.

## Purpose
Chooses which source's value wins per field: rank tables per rule set (NSE/BSE x mainboard/SME), linked-field groups, admin overrides and holds.

## Key files and entry points
- scraper/src/services/data-consolidation-service.ts:1332 class DataConsolidationService; runPreRankChecks :1043; normalizeChosen :765; data-consolidation-orchestrator.ts:163
- scraper/src/config/field-priority-matrix.ts:156 FIELD_PRIORITY_MATRIX, :714 isDocumentRefreshGranted, :789 incomingDocumentOutranksStored, :816 getFieldRules
- writer-source-ranking.ts:84; source-confidence.ts:76; field-source-policy.ts:75; data-merger.ts:10 (legacy)
- exchange-override-hook.ts:45, :142 composeHeldFieldHooks; packages/shared/src/services/exchange-override.ts:126, field-hold.ts:73 (shared, not scraper), utils/settled-field-override-reopen.ts:78
- packages/shared/src/write-path/rank-rules/rank-rule-lookup.ts:46 chooseRuleSet, :92 compareSources, :114 adminBeats; winner/resolve-winners.ts:13

## Decisions
D2 D3 D6 D9 D13 D15 D16 D17 D18 D19 D22 D26 D27 D28 D29 D30 D31 D52 D59. Production is the one writable home of the rank table (D31-prod-home).

### Added 22-23 Dec
- D59 (OD-268): subscription by category takes own exchange, other exchange (mainboard), Chittorgarh; freezes on the final table; never falls back to Chittorgarh after an exchange reading. Not built in full.
- Source order: [module 1 spec, section 1](https://claude.ai/artifact/BS57Mb4zp1HNCXnT6W8ru1#1-source-order). The rank tables (D63, OD-263) are built in PR 2041 behind `ENABLE_RANK_TABLE_ORDER`, off by default.

## Gotchas
- In composeHeldFieldHooks the exchange hook must run first; the newer-document suggestion runs only while the hold stands (ordering was untested).
- Rule set is chosen per IPO type and venue (chooseRuleSet); WRITER_SOURCES and SETTLED_IPO_FIELDS are in writer-source-ranking.ts:24-33.
- Equal rank: the later filing or published date wins, never fetch time (D19).

## Tests
`cd packages/shared && npx vitest run src/write-path src/services`; `cd scraper && npx vitest run --config vitest.config.ts tests/unit/services` (field-priority-matrix and consolidation tests)
