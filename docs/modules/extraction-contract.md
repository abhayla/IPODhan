# Extraction contract (M-CONTRACT)
Brief for threads. Anchors are start lines on main 008ecfeff (19 Dec 2026): re-grep the symbol before relying on a line. Decisions live in tracker `designlog/D<n>` (slug a9525931-8108-4ab2-adea-d312ef00780f); plan step P3. Read this first, then open only the ranges you need.

## Purpose
What a reader may hand to the write door: every answer is Stated, Not printed, Not found or Failed, and only Stated may set a value. Also number, date and range parsing.

## Key files and entry points
- scraper/src/services/healthy-empty-read.ts:22 isHealthyEmptyRead; field-extraction-validation.ts:57 validateFieldValue
- extraction-state-patch.ts:48 buildExtractionAttemptRow, :83 buildExtractionStatePatch; printed-number.ts:34 parsePrintedNumber; identifier-refusal.ts:7
- scraper/src/config/stated-absence-reasons.ts:21; scraper/src/utils/lot-size-validator.ts:50 (ranges :28); rupee-amount.ts:12; date-string-parsing.ts:31-116; normalization-engine.ts:27 normalize
- scraper/scripts/answer_states.py (script, no exports)
- packages/shared/src/write-path/field-rules.ts:44 validateFieldRules; regulatory-limits.ts:26 activeLimit; boolean-quote.ts

## Decisions
D4 D25 D33 D35 D36 D37 D53 D55 D62. D48 (quote+page only for document reads) amends D36.

## Gotchas
- Readers must not return 0, 100 or a default when the source is silent (E-bse-detail-lot-default).
- A yes/no value needs its quote (boolean-quote.ts, D36 rule 3).
- data-persister.ts:490: WARNING-severity validation hits log only and do not block.
- Identifiers held by another row of the same offering are refused (OD-68).

## Tests
`cd scraper && npx vitest run --config vitest.config.ts tests/unit/utils tests/unit/services`; tz case: `cd scraper && npm run test:tzcase`; `cd packages/shared && npx vitest run src/write-path/field-rules.test.ts`
