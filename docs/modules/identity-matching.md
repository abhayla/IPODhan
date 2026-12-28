# Identity and matching (M-ID)
Brief for threads. The module spec (rules, status, pending items) is [on its page](https://claude.ai/artifact/8dv4ateb1pXU7i9bq4Btxp). Anchors are start lines on main 008ecfeff (19 Dec 2026): re-grep the symbol before relying on a line. Decisions live in tracker `designlog/D<n>` (slug a9525931-8108-4ab2-adea-d312ef00780f); plan step P2. Read this first, then open only the ranges you need.

## Purpose
Decides which stored IPO a claim belongs to (CIN, symbol, name plus dates), merges twins and links Chittorgarh pages. Anything undecided counts as DIFFERENT.

## Key files and entry points
- scraper/src/utils/match-ipo.ts: matchIPO :236, matchIPOBySymbol :53, matchIPOByName :128, validateMatchByDate :298, detectConflict :365
- packages/shared/src/write-path/identity/ipo-match.ts (normaliseCin :51, :167 name rule) and venue
- scraper/src/services/ipo-deduplication.ts:71 class IPODeduplicationService; duplicate-detection-service.ts:57
- identity-twin-plan.ts:76 pickTwinSurvivor, :131 planIdentityTwins; identity-twin-apply.ts:77 applyTwinPairs; typo-twin-plan.ts:106 planTypoTwins (min similarity 0.9, :18)
- chittorgarh-page-link.ts:101 applyPageLink, :194 runPageLinkPass; unsafe-link-slugs.ts:14, :35 requireSkipSlugs; unsafe-link-slugs-loader.ts:20
- packages/shared/src/utils/slug.ts:42 generateIPOSlug (the only slug generator); company-name-normalizer.ts:76; company-name-similarity.ts:37

## Decisions
D12 D21 D38 D39 D40 D41 D42 D43 D44 D45 D46 D47. D42/D46: design approved only conditional on a staging replay on the next 10 new IPOs; D45 is a spec change to OD-233 needing its own OD row first.

### Added 22-23 Dec
- D66: build approved as PR 1 (P2.1-P2.5 and staging test tools, PR 2032, merged), PR 2 (P2.6, P2.7, PR 2049, merged), PR 3 (P2.8, P2.9, not started) only if both staging tests give zero wrong results; any wrong result goes back to Abhay.
- Spec rows OD-248 to OD-256 are on main (this replaces "needs its own OD row first" above).

## Gotchas
- requireSkipSlugs throws unless unsafe-link verdicts are loaded first; the guard is wired into only about 6 writer files, so a new fill job must add it.
- BSE is never a source on NSE SME (D22): rank-rules/rank-rule-lookup.ts:111.
- Never hand-build slugs; see .claude/rules/canonical-ipo-slug.md.

## Tests
`cd scraper && npx vitest run --config vitest.config.ts tests/unit/services/identity-twin-plan.test.ts tests/unit/services/data-persister-fuzzy-dedup.test.ts`; `cd packages/shared && npx vitest run src/write-path/identity src/utils/company-identity-fold.test.ts`
