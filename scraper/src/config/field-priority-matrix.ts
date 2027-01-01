/**
 * Field Priority Matrix
 * Defines which scraper source has priority for each field
 * Used by data consolidation service to resolve conflicts intelligently
 */

import { FINANCIAL_FIELD_BOUNDS } from '../scrapers/chittorgarh-detail-fields.js';
import { isFlipped } from './switchover.js';
import { fieldNameToColumn } from './field-name-case.js';
import { resolveFieldSourcePolicy } from './field-source-policy.js';
import { loadFieldManifest } from './field-manifest-loader.js';
import { mapManifestSourceToScraperSource } from './field-source-codes.js';
import type { IpoTypeKey } from '../services/field-plan-generator.js';
import { FEATURE_FLAGS } from './feature-flags.js';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { compareDocumentsForField, type DocumentFieldOrder, type FieldDocumentRef } from '../../config/document-field-order.mjs';
import { logger } from '../utils/logger.js';

export type ScraperSource =
  | 'ADMIN'           // Manual admin overrides (highest priority)
  | 'DRHP'            // Official regulatory documents
  | 'NSE'             // NSE official scraper
  | 'BSE'             // BSE official scraper
  | 'MONEYCONTROL'    // Moneycontrol scraper
  | 'CHITTORGARH'     // Chittorgarh aggregator scraper
  | 'INVESTORGAIN_GMP'// retired by OD-172, label kept because historical rows carry it
  | 'API_FALLBACK'    // Fallback API scraper
  | 'REG';            // Registrar (allotment/basis data; no fetcher yet — stage 3 S6 NO_FETCHER)

export type NormalizationType =
  | 'currency'           // Indian currency formats (₹500 Cr, 500 Crores, etc.)
  | 'date'               // Date formats (DD-MM-YYYY, DD/MM/YYYY, etc.)
  | 'company_name'       // Company name variations (Ltd, Limited, Pvt, etc.)
  | 'percentage'         // Percentage formats (85%, 85, 0.85)
  | 'number'             // Plain numbers
  | 'none';              // No normalization

export interface FieldRules {
  /**
   * Priority order of sources (first = highest priority)
   * ADMIN always wins if present
   */
  sources: ScraperSource[];

  /**
   * Normalization type to apply before comparison
   */
  normalization?: NormalizationType;

  /**
   * Minimum confidence threshold (0-100)
   * Reject data below this confidence
   */
  confidenceThreshold?: number;

  /**
   * Time-based priority
   * If true, newest data wins regardless of source
   */
  timeBased?: boolean;

  /**
   * Allow a NEWER value from the SAME source to replace the stored value.
   *
   * T-276: a same-source conflict on a non-`timeBased` field previously
   * resolved to `DEFAULT_KEEP_EXISTING`, so once a wrong value landed the
   * source could never correct itself - production logged
   * `NSE 360 vs NSE 342 -> DEFAULT_KEEP_EXISTING` on `priceRangeMin` every
   * cycle for two days while NSE published the right band.
   *
   * Unlike `timeBased` (newest wins REGARDLESS of source), this only applies
   * when both values came from the SAME source AND the matrix lists that
   * source as authoritative for the field (`sources.indexOf(source) !== -1`).
   * Cross-source priority is untouched.
   */
  sameSourceRefresh?: boolean;

  /**
   * T-278 P3-7 (GitHub #165 F1): bounds WHICH sources may exercise
   * `sameSourceRefresh`. Without this, `allowsSameSourceRefresh()` treated
   * every source in `sources` as equally "authoritative" for self-refresh —
   * so a low-priority fallback source (e.g. MONEYCONTROL, listed only as a
   * last-resort) could silently overwrite a value another source had
   * already corrected, since a same-source match skips the cross-source
   * priority contest entirely. When set, ONLY these sources may self-refresh;
   * when omitted, falls back to the full `sources` list (existing behavior)
   * for any other field that opts into `sameSourceRefresh` in the future.
   */
  sameSourceRefreshSources?: ScraperSource[];

  /**
   * #1233 round 2: this field's OWN order between two offer documents (higher number decides),
   * used instead of the generic price-dependent order (document-field-order.mjs) by
   * `incomingDocumentOutranksStored`. `ipos.segment` and `ipos.listing_exchanges` carry the
   * listing-sentence order (scraper/config/listing-sentence-precedence.mjs, OD-129). A type not in
   * the order, or two documents of the same type, cannot be ordered here (no filing date at this
   * layer) and return null.
   */
  documentOrder?: DocumentFieldOrder;

  /**
   * Ignore DRHP for this field (for real-time data)
   */
  ignoreDRHP?: boolean;

  /**
   * Validation rules
   */
  validation?: {
    min?: number;
    max?: number;
    regex?: string;
    allowNull?: boolean;
  };

  /**
   * Description for documentation
   */
  description?: string;
}

/**
 * Field Priority Matrix
 *
 * **How to read this**:
 * - sources: [A, B, C] means A wins over B, B wins over C
 * - ADMIN is implicit highest priority (always wins)
 * - timeBased: true means newest data wins
 * - ignoreDRHP: true means DRHP is not used for this field
 *
 * **Priority Principles**:
 * 1. Admin always wins (manual override)
 * 2. T-520 (owner O-5, 2026-09-08): the OFFER DOCUMENT outranks EVERY website
 *    for the fields it prints. `DRHP` is the single `scraper_source` enum slot
 *    every offer document maps to (`filing-persister.ts` `scraperSourceForDocType`
 *    folds DRHP / RHP / PROSPECTUS / PRICE_BAND_AD into it), so `DRHP` sits
 *    directly after `ADMIN` on every field `docs/reviews/wp-c-extraction-contract.md`
 *    §1 says a filing carries. Websites keep two jobs: filling fields no document
 *    contains (live subscription, listing price/gain, status) and acting as
 *    the second opinion that raises a `data_conflicts` row.
 *    EXCEPTION, deliberate: the TIMELINE dates (open/close/allotment/listing)
 *    keep NSE/BSE above DRHP — W-117: the printed ad is never revised when the
 *    bidding window is extended, so the exchanges hold the live truth there.
 * 3. DRHP is authoritative for financial data
 * 4. NSE is primary for IPO core data
 * 5. BSE is better for lot size than NSE (below the document)
 * 6. Chittorgarh is a low-priority aggregator
 * 7. Real-time data uses latest value
 */
/**
 * #1186: every key is the camelCase property of a column on a table the consolidator writes —
 * the name getFieldRules()/getSourcePriority() are called with. A snake_case or non-column key is never
 * reached (its rules never run) and is refused by
 * scraper/tests/unit/config/field-priority-matrix-keys-are-real-fields.test.ts. Source ORDER for a
 * field with a manifest row is configuration (spec §2.3.5, scraper/config/field-manifest.json).
 */
export const FIELD_PRIORITY_MATRIX: Record<string, FieldRules> = {
  // ==================== FINANCIAL DATA (DRHP is authoritative) ====================

  // Specific fiscal year fields (camelCase - actual database fields)
  revenueFy2022: {
    sources: ['ADMIN', 'DRHP', 'NSE', 'BSE', 'MONEYCONTROL'],
    normalization: 'currency',
    confidenceThreshold: 80,
    description: 'Revenue FY2022 - DRHP is most accurate',
  },

  revenueFy2023: {
    sources: ['ADMIN', 'DRHP', 'NSE', 'BSE', 'MONEYCONTROL'],
    normalization: 'currency',
    confidenceThreshold: 80,
    description: 'Revenue FY2023 - DRHP is most accurate',
  },

  revenueFy2024: {
    sources: ['ADMIN', 'DRHP', 'NSE', 'BSE', 'MONEYCONTROL'],
    normalization: 'currency',
    confidenceThreshold: 80,
    description: 'Revenue FY2024 - DRHP is most accurate',
  },

  profitFy2022: {
    sources: ['ADMIN', 'DRHP', 'NSE', 'BSE', 'MONEYCONTROL'],
    normalization: 'currency',
    confidenceThreshold: 80,
    description: 'Profit FY2022 - DRHP is most accurate',
  },

  profitFy2023: {
    sources: ['ADMIN', 'DRHP', 'NSE', 'BSE', 'MONEYCONTROL'],
    normalization: 'currency',
    confidenceThreshold: 80,
    description: 'Profit FY2023 - DRHP is most accurate',
  },

  profitFy2024: {
    sources: ['ADMIN', 'DRHP', 'NSE', 'BSE', 'MONEYCONTROL'],
    normalization: 'currency',
    confidenceThreshold: 80,
    description: 'Profit FY2024 - DRHP is most accurate',
  },

  // ==================== C3b: Chittorgarh detail-page financials/peers/objectives ====================
  // Live source for these is the per-IPO Chittorgarh detail page. Validation bounds reference
  // FINANCIAL_FIELD_BOUNDS so the extraction gate and conflict-resolution never drift (one SSOT).
  ebitdaFy2022: { sources: ['ADMIN', 'DRHP', 'NSE', 'BSE', 'CHITTORGARH', 'MONEYCONTROL'], normalization: 'currency', confidenceThreshold: 85, description: 'EBITDA FY2022 (₹ Cr)', validation: { ...FINANCIAL_FIELD_BOUNDS.ebitda } },
  ebitdaFy2023: { sources: ['ADMIN', 'DRHP', 'NSE', 'BSE', 'CHITTORGARH', 'MONEYCONTROL'], normalization: 'currency', confidenceThreshold: 85, description: 'EBITDA FY2023 (₹ Cr)', validation: { ...FINANCIAL_FIELD_BOUNDS.ebitda } },
  ebitdaFy2024: { sources: ['ADMIN', 'DRHP', 'NSE', 'BSE', 'CHITTORGARH', 'MONEYCONTROL'], normalization: 'currency', confidenceThreshold: 85, description: 'EBITDA FY2024 (₹ Cr)', validation: { ...FINANCIAL_FIELD_BOUNDS.ebitda } },
  totalIncomeFy2022: { sources: ['ADMIN', 'DRHP', 'NSE', 'BSE', 'CHITTORGARH', 'MONEYCONTROL'], normalization: 'currency', confidenceThreshold: 85, description: 'Total Income FY2022 (₹ Cr)', validation: { ...FINANCIAL_FIELD_BOUNDS.totalIncome } },
  totalIncomeFy2023: { sources: ['ADMIN', 'DRHP', 'NSE', 'BSE', 'CHITTORGARH', 'MONEYCONTROL'], normalization: 'currency', confidenceThreshold: 85, description: 'Total Income FY2023 (₹ Cr)', validation: { ...FINANCIAL_FIELD_BOUNDS.totalIncome } },
  totalIncomeFy2024: { sources: ['ADMIN', 'DRHP', 'NSE', 'BSE', 'CHITTORGARH', 'MONEYCONTROL'], normalization: 'currency', confidenceThreshold: 85, description: 'Total Income FY2024 (₹ Cr)', validation: { ...FINANCIAL_FIELD_BOUNDS.totalIncome } },
  netWorth: { sources: ['ADMIN', 'DRHP', 'NSE', 'BSE', 'CHITTORGARH', 'MONEYCONTROL'], normalization: 'currency', confidenceThreshold: 85, description: 'Net worth — most recent reported (₹ Cr)', validation: { ...FINANCIAL_FIELD_BOUNDS.netWorth } },
  reservesAndSurplus: { sources: ['ADMIN', 'DRHP', 'NSE', 'BSE', 'CHITTORGARH', 'MONEYCONTROL'], normalization: 'currency', confidenceThreshold: 85, description: 'Reserves and surplus — most recent reported (₹ Cr)', validation: { ...FINANCIAL_FIELD_BOUNDS.reservesAndSurplus } },
  totalAssets: { sources: ['ADMIN', 'DRHP', 'NSE', 'BSE', 'CHITTORGARH', 'MONEYCONTROL'], normalization: 'currency', confidenceThreshold: 85, description: 'Total assets — most recent reported (₹ Cr)', validation: { ...FINANCIAL_FIELD_BOUNDS.totalAssets } },
  totalBorrowing: { sources: ['ADMIN', 'DRHP', 'NSE', 'BSE', 'CHITTORGARH', 'MONEYCONTROL'], normalization: 'currency', confidenceThreshold: 85, description: 'Total borrowing — most recent reported (₹ Cr)', validation: { ...FINANCIAL_FIELD_BOUNDS.totalBorrowing } },
  eps: { sources: ['ADMIN', 'DRHP', 'NSE', 'BSE', 'CHITTORGARH', 'MONEYCONTROL'], normalization: 'number', confidenceThreshold: 85, description: 'Earnings per share (post-issue ₹)', validation: { ...FINANCIAL_FIELD_BOUNDS.eps } },
  // OD-240: the KPI rows Chittorgarh prints (EPS, ROE, RoNW, debt/equity) are first written while the IPO is
  // UPCOMING/OPEN and republished after the RHP, so CHITTORGARH may replace its OWN earlier value (never a document's,
  // never ADMIN's: the sources differ, so the cross-source rank still decides).
  preIpoEps: { sources: ['ADMIN', 'DRHP', 'NSE', 'BSE', 'CHITTORGARH', 'MONEYCONTROL'], sameSourceRefresh: true, sameSourceRefreshSources: ['CHITTORGARH'], normalization: 'number', confidenceThreshold: 85, description: 'Pre-IPO EPS (₹)', validation: { ...FINANCIAL_FIELD_BOUNDS.eps } },
  postIpoEps: { sources: ['ADMIN', 'DRHP', 'NSE', 'BSE', 'CHITTORGARH', 'MONEYCONTROL'], sameSourceRefresh: true, sameSourceRefreshSources: ['CHITTORGARH'], normalization: 'number', confidenceThreshold: 85, description: 'Post-IPO EPS (₹)', validation: { ...FINANCIAL_FIELD_BOUNDS.eps } },
  // W-55: canonical entry for pe_ratio/peRatio (was two diverging entries —
  // pe_ratio used {min:0,max:1000}, peRatio used FINANCIAL_FIELD_BOUNDS.peRatio
  // {min:0,max:100000}). Sources/threshold from the camelCase rule (consolidation's
  // actual lookup key); validation is the STRICTER of the two bounds.
  peRatio: { sources: ['ADMIN', 'DRHP', 'NSE', 'BSE', 'CHITTORGARH', 'MONEYCONTROL'], normalization: 'number', confidenceThreshold: 85, description: 'Price-to-Earnings ratio (post-issue)', validation: { min: 0, max: 1000 } },
  roe: { sources: ['ADMIN', 'DRHP', 'NSE', 'BSE', 'CHITTORGARH', 'MONEYCONTROL'], sameSourceRefresh: true, sameSourceRefreshSources: ['CHITTORGARH'], normalization: 'percentage', confidenceThreshold: 85, description: 'Return on Equity (%)', validation: { ...FINANCIAL_FIELD_BOUNDS.roe } },
  ronw: { sources: ['ADMIN', 'DRHP', 'NSE', 'BSE', 'CHITTORGARH', 'MONEYCONTROL'], sameSourceRefresh: true, sameSourceRefreshSources: ['CHITTORGARH'], normalization: 'percentage', confidenceThreshold: 85, description: 'Return on Net Worth (%)', validation: { ...FINANCIAL_FIELD_BOUNDS.ronw } },
  // W-55: canonical entry for debt_to_equity/debtToEquity (was two diverging
  // entries — debt_to_equity used {min:0,max:50}, debtToEquity used
  // FINANCIAL_FIELD_BOUNDS.debtToEquity {min:0,max:1000}). Sources/threshold from
  // the camelCase rule; validation is the STRICTER of the two bounds.
  debtToEquity: { sources: ['ADMIN', 'DRHP', 'NSE', 'BSE', 'CHITTORGARH', 'MONEYCONTROL'], sameSourceRefresh: true, sameSourceRefreshSources: ['CHITTORGARH'], normalization: 'number', confidenceThreshold: 85, description: 'Debt-to-Equity ratio', validation: { min: 0, max: 50 } },
  promoterHoldingPreIssue: { sources: ['ADMIN', 'DRHP'], normalization: 'percentage', confidenceThreshold: 85, description: 'Promoter holding pre-issue (%)', validation: { ...FINANCIAL_FIELD_BOUNDS.promoterHolding } },
  promoterHoldingPostIssue: { sources: ['ADMIN', 'DRHP'], normalization: 'percentage', confidenceThreshold: 85, description: 'Promoter holding post-issue (%)', validation: { ...FINANCIAL_FIELD_BOUNDS.promoterHolding } },
  marketCap: { sources: ['ADMIN', 'DRHP', 'NSE', 'BSE', 'MONEYCONTROL'], normalization: 'currency', confidenceThreshold: 85, description: 'Market capitalization (₹ Cr)', validation: { ...FINANCIAL_FIELD_BOUNDS.marketCap } },
  objectives: { sources: ['ADMIN', 'DRHP', 'CHITTORGARH', 'MONEYCONTROL'], normalization: 'none', confidenceThreshold: 80, description: 'Objects-of-issue payload (ipos.objectives jsonb) from the detail page' },

  // ==================== IPO CORE DATA (NSE is primary) ====================

  // T-287F2: had NO matrix entry before this fix (checker T-287C2
  // FINDING-hold-rebounded.md) -- an unlisted field falls back to
  // getFieldRules()'s DEFAULT rules (['ADMIN','NSE','BSE','DRHP',
  // 'MONEYCONTROL','CHITTORGARH','API_FALLBACK'], no sameSourceRefresh),
  // which is fine for a same-source-vs-same-source CONFLICT (both values
  // present) but does NOT protect a NULL stored segment: consolidateField()'s
  // Case 1 ("no existing value - accept incoming") fires whenever the
  // existing normalized value is null/undefined and accepts ANY incoming
  // value unconditionally, bypassing source priority entirely. For most
  // fields that is correct (null == genuinely missing data, fill it in). For
  // `segment` on a business-trust (InvIT/REIT) row, NULL is the CORRECT
  // terminal value (schema.ts: "segment ... nullable for RIGHTS/InvITs/
  // REITs") -- not missing data awaiting a fill. This matrix entry alone
  // does NOT close that gap (Case 1 still runs before any matrix rule is
  // consulted); the durable guard for the null-segment-on-a-trust case is
  // field-level protection (markFieldAsManuallyEdited -> filterProtectedFields()
  // filters the field OUT of the update before consolidation ever sees it --
  // see admin-field-protection.md). This entry exists to govern the
  // value-vs-value conflict case (e.g. NSE says MAINBOARD, a stale
  // Moneycontrol scrape says SME) with NSE/BSE (authoritative exchange data)
  // outranking Chittorgarh/Moneycontrol.
  // #1233 (OD-129, spec row 23 "DOC, NSE, BSE"): the offer document's listing sentence decides
  // the board, so DRHP (the writer source of every document) ranks above the feeds. Before
  // #1233 DRHP was absent here (rank -1), so no document could ever write the board. ADMIN still
  // outranks every document (section 9).
  // Which DOCUMENT decides is settled BEFORE this matrix, at the filing persister's
  // listing-sentence gate (OD-129 order Prospectus > RHP > price band ad > DRHP; within a type the
  // later FILING date, OD-30; scraper/config/listing-sentence-precedence.mjs). The upsert passes no
  // document type to consolidation, so the same-source refresh below cannot rank two documents and
  // the newest write wins, which is the one the gate let through. `documentOrder` makes any caller
  // that does pass a type use the listing-sentence order, never the price-dependent order.
  segment: {
    sources: ['ADMIN', 'DRHP', 'NSE', 'BSE', 'CHITTORGARH', 'MONEYCONTROL', 'API_FALLBACK'],
    normalization: 'none',
    confidenceThreshold: 70,
    sameSourceRefresh: true,
    sameSourceRefreshSources: ['DRHP'],
    documentOrder: 'LISTING',
    description: 'MAINBOARD/SME board (null for InvIT/REIT business trusts). The offer document decides (OD-129); the exchange feeds, then Chittorgarh, only before a document is read.',
  },

  // ==================== DESCRIPTIVE FIELDS (#69) ====================
  // Both were 0/285: no matrix entry meant consolidation silently dropped them.
  // sector (spec field 13: DOC then CG; #394/#343/#73, 2026-09-26): T-455 (#242) cut the list to
  //   ADMIN because no scraper assigned `sector`. The field-plan walk's CHITTORGARH fetcher now
  //   reads it from the IPO detail page, mapped through the fixed sector list
  //   (scraper/config/sector-list.json), so CHITTORGARH is listed again, below DRHP (the writer
  //   source every DOC answer maps to). NSE/BSE payloads still carry no sector and stay unlisted.
  // company_description: DRHP "Our Business" or Chittorgarh "About" (id=ipoSummary).
  sector: {
    sources: ['ADMIN', 'DRHP', 'CHITTORGARH'],
    normalization: 'none',
    confidenceThreshold: 80,
    description: 'Industry sector (spec field 13): document, then the Chittorgarh industry from the fixed sector list',
    validation: { regex: '^.{2,100}$' },
  },

  // OD-241 (spec Appendix A rows 61-66): the issuer's registered office and contact. The offer document
  // (DRHP rank, the writer every DOC answer maps to) wins; the IPO's own Chittorgarh page fills a blank.
  companyAddress: {
    sources: ['ADMIN', 'DRHP', 'CHITTORGARH'],
    normalization: 'none',
    confidenceThreshold: 75,
    description: 'Registered office address: document first, then the Chittorgarh page (OD-241)',
  },
  companyCity: {
    sources: ['ADMIN', 'DRHP', 'CHITTORGARH'],
    normalization: 'none',
    confidenceThreshold: 75,
    description: 'Registered office city: document first, then the Chittorgarh page (OD-241)',
  },
  companyState: {
    sources: ['ADMIN', 'DRHP', 'CHITTORGARH'],
    normalization: 'none',
    confidenceThreshold: 75,
    description: 'Registered office state: document first, then the Chittorgarh page (OD-241)',
  },
  companyPincode: {
    sources: ['ADMIN', 'DRHP', 'CHITTORGARH'],
    normalization: 'none',
    confidenceThreshold: 75,
    description: 'Registered office pin code: document first, then the Chittorgarh page (OD-241)',
  },
  companyPhone: {
    sources: ['ADMIN', 'DRHP', 'CHITTORGARH'],
    normalization: 'none',
    confidenceThreshold: 75,
    description: 'Issuer phone: document first, then the Chittorgarh page (OD-241)',
  },
  companyEmail: {
    sources: ['ADMIN', 'DRHP', 'CHITTORGARH'],
    normalization: 'none',
    confidenceThreshold: 75,
    description: 'Issuer email: document first, then the Chittorgarh page (OD-241)',
  },

  // camelCase variant - consolidation service keys on this (data-persister writes
  // `companyDescription`). Without it, getFieldRules('companyDescription') falls
  // through to DEFAULT rules (NSE outranks DRHP, validation skipped). Mirrors the
  // lotSize/allotmentDate dual-key pattern. DRHP-first priority is the intent.
  companyDescription: {
    sources: ['ADMIN', 'DRHP', 'CHITTORGARH', 'MONEYCONTROL', 'NSE'],
    normalization: 'none',
    confidenceThreshold: 75,
    description: 'Company business description (camelCase consolidation key)',
    validation: { regex: '^.{20,5000}$' },
  },

  // ONE naming scheme for the price band: `priceRangeMin`/`priceRangeMax`.
  //
  // T-276 (round-2 P3-4): the matrix used to carry a snake_case
  // `price_band_min`/`price_band_max` twin as well. Nothing ever consolidated
  // under those keys - `data-persister.ts` and
  // `data-consolidation-orchestrator.ts` both build camelCase payloads, and
  // prod `field_sources` contains only `priceRangeMin`/`priceRangeMax`. The
  // dead twin was live ambiguity: `cross-source-disagreement-monitor.ts`
  // filtered `data_conflicts.field_name` on the snake_case names, so the
  // price-band disagreement alert could never fire. Do not reintroduce it -
  // if a caller needs a snake_case key, fix the caller.
  priceRangeMin: {
    sources: ['ADMIN', 'DRHP', 'NSE', 'BSE', 'MONEYCONTROL'],
    normalization: 'number',
    confidenceThreshold: 90,
    // T-276: NSE/BSE republish a corrected band mid-issue (an early scrape can
    // see a single price before the band is announced). Without this the
    // correction is discarded as DEFAULT_KEEP_EXISTING - the P1-1 mechanism.
    sameSourceRefresh: true,
    // T-278 P3-7 (#165 F1): only the exchange sources actually "republish a
    // corrected band" the way the T-276 comment above describes — DRHP is a
    // static filing and MONEYCONTROL a lower-priority fallback, neither
    // should be able to self-refresh past a value NSE/BSE already set.
    sameSourceRefreshSources: ['DRHP', 'NSE', 'BSE'],
    description: 'Minimum price in price band',
    validation: { min: 1, max: 100000 },
  },

  /**
   * Item 1 slice s7b — `ipo_details.issueType`.
   *
   * Until this slice `ipo_details` had NO consulted source ranking at all: its
   * only write door was a raw Drizzle upsert, so nothing ever asked the matrix
   * who should win. Routing that write through `consolidateIPOData` is what
   * gives the column a rank; this entry is what makes the rank EXPLICIT rather
   * than inherited from `getFieldRules`' default list.
   *
   * Note honestly what this entry does and does not change. The default rule
   * ALREADY ranks DRHP (index 1) above CHITTORGARH (index 5), so the
   * filing-beats-aggregator ordering does not depend on this entry existing.
   * What the entry adds is: (a) MONEYCONTROL and API_FALLBACK cannot write this
   * column at all, (b) the confidence floor is stated for this field instead of
   * inherited, and (c) the ordering is written down where a reviewer looks
   * rather than being a property of a fallback literal.
   *
   * There is no RHP or PROSPECTUS source to rank: `ScraperSource` has no such
   * members, and `scraperSourceForDocType` maps EVERY filing doc type — DRHP,
   * RHP, PROSPECTUS, PRICE_BAND_AD — to `'DRHP'`. "Below DRHP/RHP/PROSPECTUS"
   * therefore collapses to "below DRHP" in the only vocabulary the matrix has;
   * inventing an enum member to make the sentence literal would be a lie in the
   * type system.
   */
  issueType: {
    sources: ['ADMIN', 'DRHP', 'NSE', 'BSE', 'CHITTORGARH'],
    normalization: 'none',
    confidenceThreshold: 60,
    description:
      'Book-built vs fixed-price. Filings (DRHP/RHP/prospectus, all sourced DRHP) outrank the exchanges; the Chittorgarh report-82 list ranks last.',
  },

  priceRangeMax: {
    sources: ['ADMIN', 'DRHP', 'NSE', 'BSE', 'MONEYCONTROL'],
    normalization: 'number',
    confidenceThreshold: 90,
    sameSourceRefresh: true,
    sameSourceRefreshSources: ['DRHP', 'NSE', 'BSE'],
    description: 'Maximum price in price band',
    validation: { min: 1, max: 100000 },
  },

  // T-309 (T-305 round-6 P3): issueSize and faceValue were BOTH absent from
  // this matrix entirely — getFieldRules() fell through to the DEFAULT rule
  // (`normalization: 'none'`), so a genuinely-same value reported in a
  // different shape by two sources (issueSize: "45.5 Cr" text vs a raw-rupee
  // number; bse-detail-scraper.ts explicitly stores issueSize "in basic units,
  // not crores") could never pass areEquivalent()'s strict typeof-gated
  // comparison and re-detected as a conflict every 30-min cycle forever
  // (~851 issueSize conflicts/cycle per the T-305 review). `currency`
  // normalization already exists for every other Cr-denominated field
  // (netWorth, marketCap, ...) above — issueSize just never got the entry.
  // T-329 (round-7 P1-3 GUARD, evidence/2026-08-26-T-322/FINDING-P1-2-issue-size-shares.md):
  // {min:0, max:999999990000} below is a TYPE check (rejects only negative/
  // absurdly-huge numbers), not a plausibility check — a raw share count
  // (e.g. 17,683,000) passes it trivially. The real plausibility floor
  // (segment-aware: MAINBOARD >= Rs10 Cr, SME >= Rs1 Cr) plus the shares x
  // band coherence check live in data-consolidation-service.ts's
  // `collectImplausibleIssueSizeFields()` — a per-field {min,max} rule here
  // cannot see `segment`/`priceRangeMax` from the same row, so it cannot
  // express either check. Do not "fix" this by narrowing max here; extend
  // the record-level guard instead.
  // T-434 (walk step G4, W-11): DRHP added between ADMIN and NSE. The offer
  // document itself PRINTS the total offer size (fresh issue + OFS at the cap);
  // the exchanges publish a share-count-derived figure that disagrees (Deepa
  // Jewellers: ad Rs 4,597.16 mn vs NSE/BSE Rs 3,278.06 mn). Without DRHP in
  // this list getSourcePriority() returns -1 for a filing write and the ad's
  // own number can never win. It sits BELOW ADMIN (a human override still
  // beats the filing) and ABOVE every scraped source.
  // W-55: canonical entry for issue_size/issueSize (was two diverging entries —
  // issue_size ranked NSE above DRHP and used {min:1e6,max:1e12}; issueSize ranked
  // DRHP above NSE (T-434, filing beats a share-count-derived exchange figure) and
  // used {min:0,max:999999990000}). Sources/order/threshold from the camelCase
  // rule (consolidation's actual lookup key, and the more deliberate T-434
  // ordering); validation is the STRICTER of the two bounds (min:1e6 from
  // issue_size, max:999999990000 from issueSize).
  // T-453 (owner 2026-09-07, schema.ts ~1102): NSE/BSE do not publish a
  // rupee issue size — nse-api-client.ts computeNSEIssueSizeRupees and
  // bse-api-scraper.ts computeBSEIssueSize DERIVE it as (noOfSharesOffered /
  // net offer) x price, which excludes the offer-for-sale portion. The
  // site's definition of issueSize is TOTAL incl. OFS. Chittorgarh's list
  // API field 'Total Issue Amount (Incl.Firm reservations) (Rs.cr.)'
  // (chittorgarh-scraper.ts, chittorgarh-rights-debt-adapter.ts) is read
  // directly from the source — not shares x price — and matches the printed
  // total (verified for Meesho/Wakefit/Aequs: exchange-derived figures
  // undercounted by the OFS share). CHITTORGARH is moved above NSE/BSE for
  // the same reason T-434 ranked DRHP above NSE: a source-backed total beats
  // a share-count-derived exchange figure. DRHP still outranks CHITTORGARH
  // (the offer document is the primary source; Chittorgarh transcribes it).
  // W-55: canonical entry for issue_size/issueSize (was two diverging entries —
  // issue_size ranked NSE above DRHP and used {min:1e6,max:1e12}; issueSize ranked
  // DRHP above NSE (T-434, filing beats a share-count-derived exchange figure) and
  // used {min:0,max:999999990000}). Sources/order/threshold from the camelCase
  // rule (consolidation's actual lookup key, and the more deliberate T-434
  // ordering); validation is the STRICTER of the two bounds (min:1e6 from
  // issue_size, max:999999990000 from issueSize).
  issueSize: {
    sources: ['ADMIN', 'DRHP', 'CHITTORGARH', 'NSE', 'BSE', 'MONEYCONTROL'],
    normalization: 'currency',
    confidenceThreshold: 80,
    description: 'Total issue size (₹) - amounts may arrive as Cr text or raw rupees depending on source. Plausibility (segment floor + shares x band coherence) is enforced record-level, not here — see collectImplausibleIssueSizeFields.',
    validation: { min: 1e6, max: 999999990000 }, // 1 Cr floor (issue_size) to 999,999.9 Cr ceiling (issueSize, mirrors NUMERIC(15,2) cap)
  },

  // T-434 (walk step G4): DRHP added at rank 2. Face value is a charter fact
  // the offer document PRINTS; the exchanges frequently carry a default 10.
  // Deepa Jewellers: ad Rs 2 vs NSE Rs 10, and without this entry the filing
  // write scored -1 and the wrong 10 survived.
  faceValue: {
    sources: ['ADMIN', 'DRHP', 'NSE', 'BSE', 'CHITTORGARH', 'MONEYCONTROL'],
    documentOrder: 'FINAL_FILING',
    normalization: 'number',
    confidenceThreshold: 75,
    description: 'Per-share face value (₹) - typically a small whole number (1/2/5/10)',
    validation: { min: 0, max: 10000 },
  },

  // W-117 (review round 1): the filing beats the AGGREGATORS but NOT the
  // exchanges for bidding-window dates. NSE/BSE publish extensions to the
  // open/close window after the RHP/price-band ad is printed - the ad is
  // never updated when a window is extended, so DRHP sits below NSE/BSE
  // (same rule as listingDate/allotmentDate already document) and above
  // MONEYCONTROL/CHITTORGARH, which have no comparable authority and (in
  // Moneycontrol's case, W-116) previously fabricated these dates outright.

  // W-49: camelCase sibling of `open_date`. `data-persister.ts` builds
  // `ipoData` (the `incomingData` passed to consolidateIPOData) with
  // `openDate`/`closeDate` keys — without this entry that lookup fell to the
  // DEFAULT rule (no ADMIN>NSE>BSE priority, no dedicated confidenceThreshold),
  // exactly like the `open_date`/`close_date`-only gap this fixes. Kept
  // identical to `open_date` on purpose; if you change one, change both.
  openDate: {
    sources: ['ADMIN', 'NSE', 'BSE', 'DRHP', 'MONEYCONTROL', 'CHITTORGARH'],
    normalization: 'date',
    confidenceThreshold: 95,
    description: 'IPO open date - critical field',
    // OD-73 / OD-35 (owner, 2026-09-23): the exchange that stated the timetable may move it
    // (a postponement updates the same row). A website may not move a date it set — equal rank
    // is ignored — so only the exchanges refresh their own value.
    sameSourceRefresh: true,
    sameSourceRefreshSources: ['NSE', 'BSE'],
  },

  // W-49: camelCase sibling of `close_date` - see `openDate` comment above.
  closeDate: {
    sources: ['ADMIN', 'NSE', 'BSE', 'DRHP', 'MONEYCONTROL', 'CHITTORGARH'],
    normalization: 'date',
    confidenceThreshold: 95,
    description: 'IPO close date - critical field',
    // OD-73 / OD-35 (owner, 2026-09-23): the exchange that stated the timetable may move it
    // (a postponement updates the same row). A website may not move a date it set — equal rank
    // is ignored — so only the exchanges refresh their own value.
    sameSourceRefresh: true,
    sameSourceRefreshSources: ['NSE', 'BSE'],
  },

  // W-55: canonical entry for listing_date/listingDate (was two diverging
  // entries — listing_date lacked DRHP, listingDate (the actual consolidation
  // lookup key) added it, T-434). CHITTORGARH is in both (#70 stuck-listing
  // backfill, report-25 is the only working post-close listing-date source).
  // No validation bounds to merge — camelCase's source list is already a
  // strict superset of the deleted snake_case entry's.
  listingDate: {
    sources: ['ADMIN', 'NSE', 'BSE', 'MONEYCONTROL', 'CHITTORGARH', 'DRHP'],
    normalization: 'date',
    confidenceThreshold: 95,
    description: 'Listing date (camelCase consolidation key) - CHITTORGARH for #70 backfill',
    // OD-73 / OD-35 (owner, 2026-09-23): the exchange that stated the timetable may move it
    // (a postponement updates the same row). A website may not move a date it set — equal rank
    // is ignored — so only the exchanges refresh their own value.
    sameSourceRefresh: true,
    sameSourceRefreshSources: ['NSE', 'BSE'],
  },

  // W-55: canonical entry for allotment_date/allotmentDate (was two diverging
  // entries — allotment_date lacked DRHP, allotmentDate (the actual
  // consolidation lookup key) added it, T-434: DRHP appended LAST on purpose —
  // the ad prints an INDICATIVE timeline; the exchanges publish the actual one
  // and can revise it after the ad is printed. Moneycontrol publishes it most
  // reliably (B7); NSE/BSE as fallbacks). No validation bounds to merge —
  // camelCase's source list is already a strict superset of the deleted
  // snake_case entry's.
  allotmentDate: {
    sources: ['ADMIN', 'MONEYCONTROL', 'NSE', 'BSE', 'DRHP'],
    normalization: 'date',
    confidenceThreshold: 90,
    description: 'Basis-of-allotment date (camelCase)',
    // OD-73 review round 1 (MINOR-4): allotment is an exchange timetable date that moves when the
    // window moves (§1.11 row 19 `allotment_date`, "Named exception E-1"; OD-57(a) dates -> the
    // exchange), so the exchange that stated it may postpone it, like open/close/listing.
    sameSourceRefresh: true,
    sameSourceRefreshSources: ['NSE', 'BSE'],
  },

  // ==================== EXCHANGE IDENTIFIERS (NSE authoritative) ====================
  // B7: isin/symbol were missing from the matrix → consolidation never let any source
  // populate them. NSE is the canonical source for both; ISIN is also on DRHP/BSE.
  isin: {
    sources: ['ADMIN', 'NSE', 'BSE', 'DRHP', 'MONEYCONTROL'],
    normalization: 'none',
    confidenceThreshold: 90,
    description: 'ISIN - International Securities Identification Number (NSE authoritative)',
    validation: { regex: '^IN[A-Z0-9]{10}$', allowNull: true },
  },
  symbol: {
    sources: ['ADMIN', 'NSE', 'BSE', 'MONEYCONTROL'],
    normalization: 'none',
    confidenceThreshold: 85,
    description: 'Stock ticker symbol - NSE symbol is canonical',
  },
  // W-82 round 2: the filing persister scrapes CIN but the field had no matrix
  // entry, so consolidation could not arbitrate a conflict on it.
  cin: {
    sources: ['ADMIN', 'DRHP', 'NSE', 'BSE'],
    normalization: 'none',
    confidenceThreshold: 90,
    timeBased: false,
    validation: { regex: '^[A-Z0-9]{21}$' },
    description: 'Corporate Identification Number from the filing',
  },

  // ==================== LOT SIZE (BSE is more accurate) ====================

  // Stage 1 round 3: `min: 10` here was a SECOND, silently-enforced copy of the
  // "legal minimum lot" rule (SEBI sets no universal floor — a high-priced
  // issue can legally have a lot under 10 shares, e.g. lot=8 at a band of
  // ~1700-1785). `validateValue` (normalization-engine.ts) only ever sees the
  // bare number, never the price band, so it cannot tell a legitimate
  // high-price lot from garbage — it can only catch an ABSURD value (0,
  // negative, a lot in the hundreds of thousands). The real legal-lot check —
  // lot x cap price within the SEBI retail window — is `validateIPOData`
  // (data-validation.ts, SEBI_RETAIL_WINDOW) at write time and the nightly
  // `d_lot_band_window` audit on stored rows. Keep this matrix entry as the
  // plausibility floor ONLY.

  // CamelCase (TypeScript field name) - consolidation service uses this
  lotSize: {
    sources: ['ADMIN', 'DRHP', 'BSE', 'NSE', 'MONEYCONTROL'],
    normalization: 'number',
    confidenceThreshold: 90,
    sameSourceRefresh: true,
    sameSourceRefreshSources: ['DRHP'],
    description: 'Lot size (camelCase) - BSE data is more accurate historically',
    validation: { min: 1, max: 100000 },
  },

  // ==================== REAL-TIME DATA (Latest wins) ====================

  status: {
    // CHITTORGARH added (#70): the stuck-listing backfill advances CLOSED->LISTED;
    // without CHITTORGARH registered, consolidation rejects the LISTED write (source
    // priority -1) and the IPO stays CLOSED. Lowest priority — only wins when newer.
    sources: ['ADMIN', 'NSE', 'BSE', 'MONEYCONTROL', 'CHITTORGARH'],
    normalization: 'none',
    timeBased: true,
    ignoreDRHP: true,
    description: 'IPO status - real-time field, newest value wins',
  },

  // OD-172 (2026-12-06): the gmpPrice / gmpPercentageHistorical entries are gone. IPODhan
  // collects and publishes no grey market premium, so no scraper write consolidates a GMP field.

  // ==================== COMPANY INFO ====================

  // W-55: renamed from `company_name` — `data-persister.ts` builds
  // `incomingData` in camelCase (`companyName`), so the snake_case key was
  // never the consolidation lookup key and fell through to the DEFAULT rule
  // (no normalization, no source priority). The normaliser in getFieldRules()
  // still resolves a `company_name` lookup to this entry.
  companyName: {
    sources: ['ADMIN', 'DRHP', 'NSE', 'BSE', 'MONEYCONTROL'],
    normalization: 'company_name',
    confidenceThreshold: 85,
    sameSourceRefresh: true,
    sameSourceRefreshSources: ['DRHP'],
    description: 'Company name - normalized',
  },

  registrar: {
    sources: ['ADMIN', 'DRHP', 'NSE', 'BSE', 'MONEYCONTROL'],
    normalization: 'none',
    confidenceThreshold: 85,
    sameSourceRefresh: true,
    sameSourceRefreshSources: ['DRHP'],
    description: 'Registrar name',
  },

  // W-55: renamed from `lead_managers` — `data-persister.ts` builds
  // `incomingData` in camelCase (`leadManagers`), so the snake_case key was
  // never the consolidation lookup key and fell through to the DEFAULT rule.
  // The normaliser in getFieldRules() still resolves a `lead_managers` lookup
  // to this entry.
  leadManagers: {
    sources: ['ADMIN', 'DRHP', 'NSE', 'BSE', 'MONEYCONTROL'],
    normalization: 'none',
    confidenceThreshold: 80,
    description: 'Lead manager banks',
  },

  // W-145: the one identity field that had NO matrix entry, so it fell through
  // to getFieldRules()'s DEFAULT rule and resolved last-writer-wins — any source
  // could stomp a correct single-board value. The exchanges are a SET
  // (`SET_VALUED_FIELDS` in data-consolidation-service.ts): NSE and BSE each
  // assert only THEMSELVES and the truth is the union of those self-assertions;
  // CHITTORGARH (page-stated "Listing At") ranks below them; MONEYCONTROL and
  // API_FALLBACK sit at the bottom and may only add a board they actually name
  // (their 'BOTH' is dropped as unknown at the boundary — see
  // listing-exchange-resolution.ts). API_FALLBACK being the WORST listed source
  // also means `outranksUntrackedValue()` denies it a silent replacement of an
  // untracked stored value.
  listingExchanges: {
    sources: ['ADMIN', 'DRHP', 'NSE', 'BSE', 'CHITTORGARH', 'MONEYCONTROL', 'API_FALLBACK'],
    normalization: 'none',
    confidenceThreshold: 75,
    // #1233 round 2: the document set comes from the listing sentence (OD-129); its order is the
    // listing-sentence order, the same one the persister gate applies.
    documentOrder: 'LISTING',
    description: 'Listing exchange set — union of exchange self-assertions (NSE/BSE speak only for themselves)',
  },
};

/**
 * The timetable dates: the exchanges hold the live truth (W-117, OD-73), so a document never
 * refreshes them from itself.
 */
const EXCHANGE_OWNED_DATE_FIELDS: ReadonlySet<string> = new Set(['openDate', 'closeDate', 'listingDate', 'allotmentDate']);

/**
 * Every offer document is written under the single source `DRHP` (`scraperSourceForDocType`), so a
 * later, higher-ranked document (RHP, price band ad, prospectus) is a DRHP-vs-DRHP conflict. Without
 * `sameSourceRefresh` that resolves to SOURCE_CHANGED_OWN_VALUE and the first document's value stays
 * for good: Travelstack Tech kept the DRHP's Rs 662.65 Cr issue size while its RHP and Chittorgarh
 * print Rs 646.37 Cr. So DRHP may refresh its own value on EVERY field it ranks for, and
 * `incomingDocumentOutranksStored` (document type, then filing date, OD-30) decides which document
 * wins. Derived here, not opted in field by field, so a new document-ranked field cannot be left stuck.
 */
const DOCUMENT_REFRESH_GRANTED = new Set<string>();

/** True for a field whose DRHP self-refresh came from the grant above (it had none before). */
export function isDocumentRefreshGranted(fieldName: string, tableName?: string): boolean {
  if (DOCUMENT_REFRESH_GRANTED.has(toCamelKey(fieldName))) return true;
  return !hasOwnRefresh(fieldName) && manifestRanksDocument(fieldName, tableName);
}

function hasOwnRefresh(fieldName: string): boolean {
  return !!FIELD_PRIORITY_MATRIX[toCamelKey(fieldName)]?.sameSourceRefresh;
}

/**
 * A column the field manifest ranks a document (DOC) for, whether or not the matrix has an entry for it
 * (ipo_details.fresh_issue / ofs_issue, ipos.offering_type, the valuation and address columns, ...).
 * Those fall to the default rules, which grant no refresh, so the first document's value stayed.
 */
function manifestRanksDocument(fieldName: string, tableName?: string): boolean {
  if (!tableName || !hasManifestRow(fieldName, tableName)) return false;
  const entry = loadFieldManifest().fields[`${tableName}.${fieldNameToColumn(fieldName)}`] as { rank?: Record<string, string[]> };
  return Object.values(entry?.rank ?? {}).some((r) => r.includes('DOC'));
}

function grantDocumentSelfRefresh(matrix: Record<string, FieldRules>): void {
  for (const [name, rules] of Object.entries(matrix)) {
    if (!rules.sources.includes('DRHP') || EXCHANGE_OWNED_DATE_FIELDS.has(name)) continue;
    if (!rules.sameSourceRefresh) DOCUMENT_REFRESH_GRANTED.add(name);
    if (rules.sameSourceRefresh && !rules.sameSourceRefreshSources) continue; // already open to every listed source
    rules.sameSourceRefresh = true;
    if (!rules.sameSourceRefreshSources?.includes('DRHP')) {
      rules.sameSourceRefreshSources = [...(rules.sameSourceRefreshSources ?? []), 'DRHP'];
    }
  }
}
grantDocumentSelfRefresh(FIELD_PRIORITY_MATRIX);

/**
 * Get field rules for a specific field
 * Returns default rules if field not in matrix
 */
/**
 * T-520 round 2 (MAJOR 2): every offer document folds into the single `scraper_source` member `DRHP`
 * (`filing-persister.ts` `scraperSourceForDocType`), so a same-source refresh decided on WRITE TIME
 * would let a re-extraction of an old RHP overwrite a price-band advertisement's band. Refreshes
 * between two documents are ordered by document type, then filing date (OD-30).
 *
 * #1364: the orders and the comparator live in ONE place, scraper/config/document-field-order.mjs
 * (spec §1 "Document type order inside rank 1"). Which order a field follows:
 *  - its own `documentOrder` (segment, listing exchanges: the OD-129 listing-sentence order);
 *  - 'PRICE' when the field manifest names PRICE_BAND_AD as its document (the price-dependent fields);
 *  - otherwise 'POST_ISSUE' (OD-154, owner 2026-10-01, PR #1418): EVERY other document field follows
 *    PROSPECTUS > CORRIGENDUM > PRICE_BAND_AD > RHP > DRHP. No document field is left without an order.
 * A call with no field name (legacy) uses the price order. A manifest that cannot be loaded is logged
 * and rethrown, like every other manifest consumer (hasManifestRow, resolveFieldSourcePolicy): guessing
 * an order for a field we cannot classify would write a wrong value.
 */
export function documentOrderForField(fieldName: string | undefined, tableName = 'ipos'): DocumentFieldOrder {
  if (!fieldName) return 'PRICE';
  const own = getFieldRules(fieldName).documentOrder;
  if (own) return own;
  try {
    const entry = loadFieldManifest().fields[`${tableName}.${fieldNameToColumn(fieldName)}`];
    return entry?.documentType === 'PRICE_BAND_AD' ? 'PRICE' : 'POST_ISSUE';
  } catch (err) {
    logger.error(
      `documentOrderForField: the field manifest could not be loaded for ${tableName}.${fieldName}; refusing to guess a document order: ${
        err instanceof Error ? err.message : String(err)
      }`
    );
    throw err;
  }
}

/**
 * Should an incoming document write replace a stored document write on the same field? `null` means
 * the two cannot be told apart (an unknown type, the same document read again, equal rank without
 * both filing dates) and the caller falls back to its newest-write rule.
 */
export function incomingDocumentOutranksStored(
  stored: FieldDocumentRef | string | null | undefined,
  incoming: FieldDocumentRef | string | null | undefined,
  fieldName?: string,
  tableName = 'ipos'
): boolean | null {
  const ref = (d: FieldDocumentRef | string | null | undefined): FieldDocumentRef =>
    typeof d === 'string' ? { docType: d } : d ?? { docType: null };
  return compareDocumentsForField(ref(stored), ref(incoming), documentOrderForField(fieldName, tableName)).outranks;
}

/**
 * W-55: normalise a snake_case field key to its camelCase spelling
 * (`company_name` -> `companyName`). Several matrix entries were registered
 * under BOTH spellings with DIVERGING rules (pe_ratio/peRatio,
 * debt_to_equity/debtToEquity, issue_size/issueSize, listing_date/listingDate,
 * allotment_date/allotmentDate) — which rule applied depended on which
 * spelling the caller happened to use. The camelCase spelling is now the
 * single canonical entry for those fields (it is what data-persister.ts /
 * data-consolidation-orchestrator.ts actually build incomingData with); a
 * snake_case lookup is normalised to it here rather than kept as a second,
 * driftable rule object.
 */
function toCamelKey(fieldName: string): string {
  return fieldName.replace(/_([a-z0-9])/g, (_m, c: string) => c.toUpperCase());
}

export function getFieldRules(fieldName: string): FieldRules {
  const canonical = toCamelKey(fieldName);
  return (
    FIELD_PRIORITY_MATRIX[canonical] ||
    FIELD_PRIORITY_MATRIX[fieldName] || {
      sources: ['ADMIN', 'DRHP', 'NSE', 'BSE', 'MONEYCONTROL', 'CHITTORGARH', 'API_FALLBACK'],
      normalization: 'none',
      confidenceThreshold: 75,
      description: 'Default rules - NSE priority',
    }
  );
}

/**
 * Item 3 slice S1b: does the field's reconciliation group flip to the resolver? False (and the
 * matrix path runs unchanged) when `ENABLE_POLICY_WRITER` is off, `tableName` is not supplied
 * (every pre-S1b caller — one-arg calls keep compiling and keep today's behaviour byte-for-byte),
 * or the field's group is not in `switchover.json`'s `flipped` list.
 */
export function policyGoverns(fieldName: string, tableName?: string): boolean {
  if (!tableName) return false;
  if (!FEATURE_FLAGS.ENABLE_POLICY_WRITER) return false;
  return isFlipped(tableName, fieldNameToColumn(fieldName));
}

/** Once-per-process dedup keys for the shim/shadow log lines (card: "once per process per field"). */
const shimLoggedFields = new Set<string>();
const shadowLoggedFields = new Set<string>();

/**
 * Item 3 slice S1d: does the field/table have a row in the field manifest at all? Checked
 * directly against `manifest.fields` — never through `resolveFieldSourcePolicy`, which THROWS
 * for an unknown field (its own doc comment / test: "an unknown table.column throws"). A missing
 * row is the row-less-field case the shim exists for, not an error.
 */
export function hasManifestRow(fieldName: string, tableName?: string): boolean {
  if (!tableName) return false;
  const manifest = loadFieldManifest();
  const fieldKey = `${tableName}.${fieldNameToColumn(fieldName)}`;
  return Object.prototype.hasOwnProperty.call(manifest.fields, fieldKey);
}

/**
 * Item 3 slice S1d: does this field's WRITE-DECIDING functions (`getSourcePriority`,
 * `isTimeBased`, `allowsSameSourceRefresh`) delegate to the resolver? Widens S1b's
 * `policyGoverns` (flip-gated) to "has a manifest row" — but the `flipped` list still controls
 * which groups' WRITE DECISIONS actually change: a field with a row whose group is NOT flipped
 * still returns the legacy matrix answer from the three functions above (byte-identical to
 * today), while this function logs `policy-shadow` once per process so the two answers are
 * visible without acting on the resolver's one. A field with NO row is the shim case (below) —
 * `delegatesToPolicy` is false for it, same as `policyGoverns`.
 */
function delegatesToPolicy(fieldName: string, tableName?: string): boolean {
  if (!tableName) return false;
  if (!FEATURE_FLAGS.ENABLE_POLICY_WRITER) return false;
  if (!hasManifestRow(fieldName, tableName)) return false;
  if (!isFlipped(tableName, fieldNameToColumn(fieldName))) {
    logPolicyShadow(fieldName, tableName);
    return false;
  }
  return true;
}

/**
 * A field WITH a manifest row whose group is not flipped: log both the legacy matrix order and
 * the resolver's order, once per process per field, so drift is visible (S6's active-override
 * report counts these) without changing the write decision yet.
 */
function logPolicyShadow(fieldName: string, tableName: string): void {
  const dedupKey = `${tableName}.${fieldName}`;
  if (shadowLoggedFields.has(dedupKey)) return;
  shadowLoggedFields.add(dedupKey);

  const matrixOrder = getFieldRules(fieldName).sources;
  let policyOrder: string[];
  try {
    policyOrder = policyRanksAsWriterSources(fieldName, tableName, 'MAINBOARD');
  } catch {
    policyOrder = [];
  }
  logger.info(
    { field: `${tableName}.${fieldNameToColumn(fieldName)}`, matrixOrder, policyOrder },
    'policy-shadow'
  );
}

/**
 * A field with NO manifest row falls back to the matrix's `sources` — this is the shim the
 * card names: logged once per process per field so a field the manifest never got a row for is
 * visible (never a silent, permanent fallback). `sources` arrays STAY on the matrix rows for
 * exactly this reason (S6 removes them once every writable field has a row).
 */
function logPolicyShim(fieldName: string, tableName: string): void {
  const dedupKey = `${tableName}.${fieldName}`;
  if (shimLoggedFields.has(dedupKey)) return;
  shimLoggedFields.add(dedupKey);
  logger.info(
    { field: `${tableName}.${fieldNameToColumn(fieldName)}`, reason: 'no manifest row' },
    'policy-shim'
  );
}

/** The resolver's ranks for a flipped field, mapped to writer sources. ADMIN is never listed by
 * the resolver (field-source-policy.ts's own doc comment) — it is prepended here so ADMIN keeps
 * the fixed invariant of always ranking first, exactly like the matrix's own `ADMIN` entries. */
function policyRanksAsWriterSources(fieldName: string, tableName: string, ipoType: IpoTypeKey): ScraperSource[] {
  const policy = resolveFieldSourcePolicy({ table: tableName, column: fieldNameToColumn(fieldName), ipoType });
  const mapped = policy.ranks.map((code) => mapManifestSourceToScraperSource(code));
  return ['ADMIN', ...mapped];
}

/**
 * Get source priority index (lower = higher priority)
 * Returns -1 if source not in priority list
 *
 * Item 3 slice S1d: delegates to the resolver whenever the field has a manifest row AND its
 * group is flipped (`delegatesToPolicy` — widened from S1b's flip-only gate to "has a row",
 * while flip state still controls which groups' write decisions actually change). A field with
 * NO manifest row falls back to the matrix `sources` order through the logged shim.
 */
/**
 * OD-64 (owner, 2026-09-21): the fields whose authority belongs to the EXCHANGE
 * THE IPO IS LISTED ON, not to a fixed global order.
 *
 * Owner's words: "For IPOs which are only for NSE ... NSE should be first
 * source ... BSE should not be there because this is an NSE only IPO. If there
 * is a BSE only IPO again the status should come from BSE ... but NSE should
 * not be an option."
 *
 * Deliberately just these two things — status and the price band — because
 * that is what the decision names. `issueSize` and the dates are NOT here:
 * widening the rule to every field would be a different decision.
 */
const LISTING_VENUE_RANKED_FIELDS = new Set(['status', 'priceRangeMin', 'priceRangeMax']);

/**
 * OD-64: an exchange that does not list this IPO has no standing to speak
 * about its status or its band, so it is not a lower-ranked source — it is not
 * a source at all.
 *
 * `-1` is the machinery that already exists for that: `.indexOf` returns it for
 * an unranked source, and the resolver
 * (`data-consolidation-service.ts:2446-2452`) already refuses to let a `-1`
 * incoming source win. This reuses that rather than inventing a second
 * eligibility concept.
 *
 * An UNKNOWN venue (undefined, or an empty array) falls through to the fixed
 * order unchanged. A brand-new IPO may not have its exchanges resolved yet, and
 * making every exchange ineligible would freeze the field rather than protect
 * it — the opposite of the intent.
 */
function venueExcludesSource(
  fieldName: string,
  source: ScraperSource,
  listingExchanges?: readonly string[] | null
): boolean {
  if (!LISTING_VENUE_RANKED_FIELDS.has(fieldName)) return false;
  if (source !== 'NSE' && source !== 'BSE') return false;
  if (!listingExchanges || listingExchanges.length === 0) return false;
  return !listingExchanges.includes(source);
}

export function getSourcePriority(
  fieldName: string,
  source: ScraperSource,
  tableName?: string,
  ipoType: IpoTypeKey = 'MAINBOARD',
  /**
   * OD-64: `ipos.listing_exchanges` for the row being consolidated. Omitted or
   * empty means "venue unknown" and the fixed order applies, unchanged.
   */
  listingExchanges?: readonly string[] | null
): number {
  if (venueExcludesSource(fieldName, source, listingExchanges)) return -1;
  if (delegatesToPolicy(fieldName, tableName)) {
    return policyRanksAsWriterSources(fieldName, tableName!, ipoType).indexOf(source);
  }
  if (tableName && FEATURE_FLAGS.ENABLE_POLICY_WRITER && !hasManifestRow(fieldName, tableName)) {
    logPolicyShim(fieldName, tableName);
  }
  const rules = getFieldRules(fieldName);
  return rules.sources.indexOf(source);
}

/**
 * Check if field is time-based (newest wins)
 *
 * Item 3 slice S1b: a flipped field's time-based-ness is still decided by the matrix — the
 * resolver has no `timeBased` concept (it only ranks sources), so this reads `rules.timeBased`
 * regardless of `tableName`/flip state. `tableName` is accepted for a uniform four-function
 * signature (the card's Interfaces block) even though this function does not consult it.
 */
export function isTimeBased(fieldName: string, _tableName?: string): boolean {
  const rules = getFieldRules(fieldName);
  return rules.timeBased || false;
}

/**
 * The matrix's own same-source-refresh allow list for a field: the narrower
 * `sameSourceRefreshSources` list when the field sets one, else the field's full ranked
 * `sources` list (T-278 P3-7 fallback).
 */
function legacySameSourceRefreshAllowList(rules: FieldRules): ScraperSource[] {
  if (rules.sameSourceRefreshSources) return rules.sameSourceRefreshSources;
  return rules.sources;
}

/**
 * T-276: may a NEWER value from `source` replace the stored value when BOTH
 * values came from `source`? True only when the field opts in via
 * `sameSourceRefresh` AND the matrix lists `source` as authoritative for it,
 * so an unlisted source (priority -1) can never self-refresh.
 *
 * Item 3 slice S1b, card finding 5: for a FLIPPED field the allow-list is the resolver's ranks
 * (`policy.ranks`), not the legacy matrix allow list above — a source the manifest no longer
 * ranks for this field/table/ipoType must not keep self-refresh authority a stale matrix entry
 * once granted it.
 */
export function allowsSameSourceRefresh(
  fieldName: string,
  source: ScraperSource,
  tableName?: string,
  ipoType: IpoTypeKey = 'MAINBOARD'
): boolean {
  const rules = getFieldRules(fieldName);
  if (!rules.sameSourceRefresh) return source === 'DRHP' && manifestRanksDocument(fieldName, tableName);
  if (delegatesToPolicy(fieldName, tableName)) {
    // A grant given only to the document source must not open self-refresh to the websites the policy ranks.
    if (isDocumentRefreshGranted(fieldName, tableName) && source !== 'DRHP') return false;
    return policyRanksAsWriterSources(fieldName, tableName!, ipoType).indexOf(source) !== -1;
  }
  if (tableName && FEATURE_FLAGS.ENABLE_POLICY_WRITER && !hasManifestRow(fieldName, tableName)) {
    logPolicyShim(fieldName, tableName);
  }
  return legacySameSourceRefreshAllowList(rules).indexOf(source) !== -1;
}

/**
 * OD-180 (2026-12-13, amends OD-75): the money totals a website restates once the price band is final.
 * Until the IPO lists, the listed source may replace ITS OWN earlier value of these fields; from LISTED
 * on, and for any status this rule does not name (unknown included, fail closed), OD-75 stands and the
 * stored value is kept. It never lets a website replace another source's value: rank still decides that.
 * Measured on staging 2026-12-13 at 400 days: 51 issue sizes differ from the reference; every sampled
 * row was a source's early figure that its own final figure could not replace.
 */
// OD-180 also names fresh_issue and ofs_issue. They are NOT listed here on purpose: no Chittorgarh
// writer sends them through this consolidator (report 82 fills them through its own fill-only-if-empty
// door, chittorgarh-fresh-ofs-fill.ts), so an entry here would be a rule that can never fire.
const WEBSITE_SELF_CORRECTION: Readonly<Record<string, ReadonlyArray<ScraperSource>>> = {
  issueSize: ['CHITTORGARH'],
};
const SELF_CORRECTION_STATUSES: ReadonlySet<string> = new Set(['UPCOMING', 'OPEN', 'CLOSED']);

/**
 * W11-02 (requirement 11.1): while an issue is live or listed under 7 days, a later offer document may
 * replace the value an earlier one gave on EVERY field. Outside this window (listed 7 days or more, no
 * listing date, any other or unknown status) only the `allowsSameSourceRefresh` grants above apply.
 * Which of two documents wins is decided by the consolidator, never here.
 */
const DOCUMENT_REFRESH_STATUSES: ReadonlySet<string> = new Set(['UPCOMING', 'OPEN', 'CLOSED']);
const LISTED_REFRESH_DAYS = 7;

export function inDocumentRefreshWindow(status: unknown, listingDate: unknown, at: Date): boolean {
  if (typeof status !== 'string') return false;
  if (DOCUMENT_REFRESH_STATUSES.has(status)) return true;
  if (status !== 'LISTED' || !listingDate) return false;
  const listed = new Date(listingDate instanceof Date ? istDayIso(listingDate) : String(listingDate).slice(0, 10));
  const today = new Date(istDayIso(at));
  return (today.getTime() - listed.getTime()) / 86_400_000 < LISTED_REFRESH_DAYS;
}

export function allowsWebsiteSelfCorrection(fieldName: string, source: ScraperSource, ipoStatus: string | null | undefined): boolean {
  if (typeof ipoStatus !== 'string' || !SELF_CORRECTION_STATUSES.has(ipoStatus)) return false;
  return (WEBSITE_SELF_CORRECTION[toCamelKey(fieldName)] ?? []).indexOf(source) !== -1;
}

/**
 * M-1 (moved from data-consolidation-service.ts, item 3 slice S1b): may `source` replace a
 * stored value that has NO provenance row, under the LEGACY matrix rule — only if the matrix
 * ranks it for this field AND strictly better than the worst source it lists, so an unranked or
 * bottom-ranked source (e.g. API_FALLBACK for `registrar`) can never silently replace a value
 * whose origin is unknown. This is the UNFLIPPED path only; `data-consolidation-service.ts`'s
 * `outranksUntrackedValue` calls this for a field whose group is not flipped (or the flag is
 * off) and uses the resolver's ranks directly for a flipped one.
 */
export function outranksUntrackedByMatrix(fieldName: string, source: ScraperSource): boolean {
  const rank = getSourcePriority(fieldName, source);
  if (rank === -1) return false;
  const worstRank = getFieldRules(fieldName).sources.length - 1;
  return rank < worstRank;
}

/**
 * Check if field ignores DRHP data
 */
export function ignoresDRHP(fieldName: string): boolean {
  const rules = getFieldRules(fieldName);
  return rules.ignoreDRHP || false;
}

/**
 * Get all field names with rules
 */
export function getAllTrackedFields(): string[] {
  return Object.keys(FIELD_PRIORITY_MATRIX);
}

/**
 * Get fields by normalization type
 */
export function getFieldsByNormalization(type: NormalizationType): string[] {
  return Object.entries(FIELD_PRIORITY_MATRIX)
    .filter(([_, rules]) => rules.normalization === type)
    .map(([fieldName]) => fieldName);
}

/**
 * Export summary for documentation
 */
export function generatePriorityMatrixSummary(): string {
  const lines = ['# Field Priority Matrix Summary\n'];

  const grouped: Record<string, string[]> = {
    'Financial Data (DRHP Priority)': [],
    'IPO Core Data (NSE Priority)': [],
    'Real-Time Data (Latest Wins)': [],
    'Aggregator Data (Chittorgarh Priority)': [],
    'Other Fields': [],
  };

  for (const [field, rules] of Object.entries(FIELD_PRIORITY_MATRIX)) {
    const topSource = rules.sources[0];
    const line = `- **${field}**: ${rules.sources.join(' > ')} ${rules.timeBased ? '(time-based)' : ''}`;

    if (topSource === 'DRHP' || field.includes('revenue') || field.includes('profit')) {
      grouped['Financial Data (DRHP Priority)'].push(line);
    } else if (rules.timeBased) {
      grouped['Real-Time Data (Latest Wins)'].push(line);
    } else if (topSource === 'CHITTORGARH') {
      grouped['Aggregator Data (Chittorgarh Priority)'].push(line);
    } else if (topSource === 'NSE') {
      grouped['IPO Core Data (NSE Priority)'].push(line);
    } else {
      grouped['Other Fields'].push(line);
    }
  }

  for (const [category, fields] of Object.entries(grouped)) {
    if (fields.length > 0) {
      lines.push(`\n## ${category}\n`);
      lines.push(fields.join('\n'));
    }
  }

  return lines.join('\n');
}
