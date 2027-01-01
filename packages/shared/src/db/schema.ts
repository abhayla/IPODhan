import {
  pgTable,
  primaryKey,
  char,
  uuid,
  varchar,
  text,
  integer,
  numeric,
  date,
  timestamp,
  boolean,
  jsonb,
  bigint,
  bigserial,
  index,
  uniqueIndex,
  pgEnum,
  unique,
  check,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { relations, isNull, sql } from 'drizzle-orm';

// ==================== ENUMS ====================

// Exchange segment where IPO is listed
export const segmentEnum = pgEnum('segment', ['MAINBOARD', 'SME']);

// Type of offering (what it is)
export const offeringTypeEnum = pgEnum('offering_type', [
  'IPO',          // Initial Public Offering
  'FPO',          // Follow-on Public Offering
  'RIGHTS',       // Rights Issue
  'OFS',          // Offer for Sale
  'IPP',          // Institutional Placement Program
  'QIP',          // Qualified Institutional Placement
  'PREFERENTIAL', // Preferential Allotment
  'NCD',          // Non-Convertible Debentures
  'BONDS',        // Corporate Bonds
  'INVITS',       // Infrastructure Investment Trusts
  'REITS',        // Real Estate Investment Trusts
  'BUYBACK',      // Share Buyback
  'DELISTING',    // Delisting from Exchange
  'TENDER',       // Tender Offer
]);

export const ipoStatusEnum = pgEnum('ipo_status', [
  'UPCOMING',
  'OPEN',
  'CLOSED',
  'LISTED',
  // I4 / W-41: terminal states an exchange (or Chittorgarh) can declare. Before
  // these existed nothing could set them, so a pulled issue kept sliding along
  // the date-derived ladder to CLOSED/LISTED and the document cycle kept
  // fetching for it. They are appended (never reordered) — enum order is
  // physical in Postgres, so migration 0046 only ADDs VALUEs.
  'WITHDRAWN',
  'POSTPONED',
  // #983 / OD-132 (spec 2.3.3.3): set by the post-listing price job after three consecutive
  // reads in which the exchange itself reports the scrip delisted. Appended, never reordered.
  'DELISTED',
]);

export const documentTypeEnum = pgEnum('document_type', [
  'DRHP',
  'RHP',
  'PROSPECTUS',
  'BASIS_OF_ALLOTMENT',
  'ADDENDUM',
  // New NSE document types
  'RATIOS_BASIS_ISSUE_PRICE',
  'BIDDING_CENTERS',
  'SAMPLE_APPLICATION_FORMS',
  'SECURITY_PARAMS_PRE_ANCHOR',
  'SECURITY_PARAMS_POST_ANCHOR',
  'ANCHOR_ALLOCATION_REPORT',
  'ASBA_PROCESSING_CIRCULAR',
  // T-403 (lifecycle-plan E14): three filings that previously had nowhere to go.
  // The price-band advertisement and the corrigendum were both being stored as
  // ADDENDUM, which loses the corrigendum's date precedence over the RHP and
  // loses the price-band ad entirely; the basis-of-allotment ADVERTISEMENT is a
  // distinct document from the existing BASIS_OF_ALLOTMENT.
  'PRICE_BAND_AD',
  'CORRIGENDUM',
  'BASIS_OF_ALLOTMENT_AD',
]);

/**
 * Per-(IPO, document type) fetch state — T-403 WP B, matrix §7.1 verbatim.
 *
 * WANTED         due at this stage, not yet looked for (or looked for and still open)
 * NOT_YET_FILED  the exchange ANSWERED and the field/title was empty. NOT a failure —
 *                the filing simply does not exist yet. Retried next cycle.
 * FOUND          link found AND the download passed verification (matrix §3).
 * EXTRACTED      WP C read it. Terminal for the live cycle.
 * EXTRACT_FAILED WP C failed 3x. No automatic retry until extractor_version bumps.
 * BLOCKED_ALL    every source failed. P2 alert; retried every cycle for 24h then 6-hourly.
 * SUPERSEDED     a newer filing of a superseding type replaced this one (by filing_date).
 * NOT_APPLICABLE this type cannot exist for this issue (e.g. a price band ad on a
 *                fixed-price issue) — never retried (R9).
 */
export const documentFetchStatusEnum = pgEnum('document_fetch_status', [
  'WANTED',
  'NOT_YET_FILED',
  'NOT_FOUND',
  'FOUND',
  'EXTRACTED',
  'EXTRACT_FAILED',
  'BLOCKED_ALL',
  'SUPERSEDED',
  'NOT_APPLICABLE',
]);

export const exchangeEnum = pgEnum('exchange', ['NSE', 'BSE', 'BOTH']);

export const holidayTypeEnum = pgEnum('holiday_type', [
  'TRADING',
  'SETTLEMENT',
  'BOTH',
]);

export const financialStatementTypeEnum = pgEnum('financial_statement_type', [
  'CONSOLIDATED',
  'STANDALONE',
]);

export const scraperSourceEnum = pgEnum('scraper_source', [
  'ADMIN',           // Manual admin edits (highest priority)
  'DRHP',            // DRHP PDF extraction (authoritative for financials)
  'NSE',
  'BSE',
  'API_FALLBACK',
  'MONEYCONTROL',
  'CHITTORGARH',
  'INVESTORGAIN_GMP',
  'REG',
]);

// W-03: what market a subscriptions row covers. NSE ships CONSOLIDATED
// (both exchange books) via /api/ipo-active-category; BSE's own API is its
// own book only. Nullable — old rows predate this label and stay valid.
export const subscriptionScopeEnum = pgEnum('subscription_scope', [
  'BSE_ONLY',
  'NSE_ONLY',
  'CONSOLIDATED',
]);

export const dataSourceEnum = pgEnum('data_source', [
  'MANUAL',
  'SCRAPER',
  'NSE_PAST_API',
]);

export const scraperStatusEnum = pgEnum('scraper_status', [
  'SUCCESS',
  'FAILURE',
  'PARTIAL',
]);

export const reviewRecommendationEnum = pgEnum('review_recommendation', [
  'May apply',
  'Subscribe',
  'Avoid',
  'Not Recommended',
]);

/**
 * #676 / F-183: the ONE value set of `documents.extraction_status`. Every writer's type is derived
 * from it and the DB CHECK is generated from it.
 *   PENDING         admitted, queued for an extractor (default)
 *   IN_PROGRESS     an extraction attempt is running (the attempt is counted at this stamp)
 *   COMPLETED       extracted and persisted
 *   FAILED          the last attempt failed; retried by the document cycle
 *   MANUAL_REVIEW   blocked for a human: the retry ceiling was hit, or a scan-quality refusal
 *   NOT_EXTRACTABLE its type has no extractor (#869, scraper/src/config/document-admission-status.ts)
 */
export const DOCUMENT_EXTRACTION_STATUSES = [
  'PENDING',
  'IN_PROGRESS',
  'COMPLETED',
  'FAILED',
  'MANUAL_REVIEW',
  'NOT_EXTRACTABLE',
] as const;
export type DocumentExtractionStatus = (typeof DOCUMENT_EXTRACTION_STATUSES)[number];
/**
 * #1159 item 3: the only statuses a `document_extraction_attempts` row records (a failed attempt with a
 * cause, #634). Declared once; the column's `$type` and `ck_document_extraction_attempts_outcome` both
 * read it, so a write of any other status fails to compile instead of at the CHECK.
 */
export const DOCUMENT_EXTRACTION_ATTEMPT_OUTCOMES = ['FAILED', 'MANUAL_REVIEW'] as const satisfies readonly DocumentExtractionStatus[];
export type DocumentExtractionAttemptOutcome = (typeof DOCUMENT_EXTRACTION_ATTEMPT_OUTCOMES)[number];

export const ipoVerdictEnum = pgEnum('ipo_verdict', [
  'APPLY',
  'CONSIDER',
  'SKIP',
]);

export const confidenceLevelEnum = pgEnum('confidence_level', [
  'HIGH',
  'MEDIUM',
  'LOW',
]);

/**
 * #676: the Postgres enum below types `extraction_logs.status` ONLY. It is NOT the value set of
 * `documents.extraction_status` (SUCCESS / PARTIAL were never written there; measured on
 * ipodhan_staging 2026-09-26, F-183). The documents column's closed set is
 * `DOCUMENT_EXTRACTION_STATUSES`, declared once here and enforced twice: by the column's
 * `$type` (a writer cannot compile with an undeclared literal) and by the DB CHECK
 * `ck_documents_extraction_status` (migration 0065), so a raw-SQL writer cannot slip one past.
 */
export const extractionStatusEnum = pgEnum('extraction_status', [
  'PENDING',
  'IN_PROGRESS',
  'SUCCESS',
  'PARTIAL',
  'FAILED',
]);

export const issueTypeEnum = pgEnum('issue_type', [
  'BOOK_BUILDING',
  'FIXED_PRICE',
  'HYBRID',
]);

// ==================== T-428 WP C-1: filing-field enums ====================
//
// `financial_statement_basis` is deliberately NOT named/reused from the existing
// `financial_statement_type` enum (CONSOLIDATED|STANDALONE, backs `ipo_financials`):
// the price-band-ad filing fields use a different axis (RESTATED|STANDALONE per
// docs/reviews/price-band-ad-field-inventory.md), and the T-403 round-2 lesson was
// exactly this — an enum named like an existing table/enum silently collides.

export const pricingEventEnum = pgEnum('pricing_event', [
  'PRICE_BAND_AD',
  'PROSPECTUS',
]);

export const financialStatementBasisEnum = pgEnum('financial_statement_basis', [
  'RESTATED',
  'STANDALONE',
]);

export const financialUnitEnum = pgEnum('financial_unit', [
  'MILLION',
  'LAKH',
  'CRORE',
]);

export const acquisitionPeriodEnum = pgEnum('acquisition_period', [
  '1Y',
  '18M',
  '3Y',
]);

export const intermediaryRoleEnum = pgEnum('intermediary_role', [
  'BRLM',
  'REGISTRAR',
  'SYNDICATE',
  'SUB_SYNDICATE',
  'SPONSOR_BANK',
  'ESCROW_BANK',
  'PUBLIC_ISSUE_BANK',
]);

// ==================== TABLE 1: IPOS (Core Entity) ====================

export const ipos = pgTable(
  'ipos',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyName: varchar('company_name', { length: 255 }).notNull(),
    slug: varchar('slug', { length: 255 }).notNull().unique(),
    symbol: varchar('symbol', { length: 20 }), // Stock ticker symbol (nullable - upcoming IPOs may not have symbols yet)
    isin: varchar('isin', { length: 12 }), // International Securities Identification Number (nullable)
    bseScripCode: varchar('bse_scrip_code', { length: 20 }), // BSE numeric scrip code (e.g. "543320"); used by listing-performance-updater to fetch BSE prices (nullable)
    // T-403: BSE's IPO_NO — the key its core document API (GetMkt_ISSUE_BBS_IPO)
    // is addressed by. It is NOT the scrip code and there is no way to derive one
    // from the other outside the board payload. It must be REMEMBERED, because
    // IPO_HomePageDetail only lists live and forthcoming issues: verified
    // 2026-08-28, Skyways (IPO_NO 7903) had already dropped off the board the day
    // after it closed — which is exactly when its final Prospectus becomes due.
    // Captured while the IPO is still on the board, then used for the rest of its life.
    bseIpoNo: integer('bse_ipo_no'),
    // T-403 detection upgrade for the F17 class. How many lead managers the BSE
    // payload ACTUALLY listed at write time. The co-BRLM bug (Skyways: 3 in the
    // payload, 2 stored) survived because nothing ever compared the two numbers;
    // the nightly audit now FAILs when lead_managers is shorter than this.
    bsePayloadLeadManagerCount: integer('bse_payload_lead_manager_count'),

    /**
     * The issuer's own website, read off the RHP/DRHP cover (T-403 M-6).
     *
     * Load-bearing: the document chain's fourth rung is the issuer's investor
     * page, and before this column NOTHING supplied a URL for it — the rung was
     * unreachable in production and could only record
     * `COMPANY:skipped:no_company_url`.
     *
     * ON `ipos`, NOT `ipo_details`, deliberately: no journaled migration creates
     * `ipo_details` at all (verified by replaying the journal into an empty
     * database), so a column added there would not exist on any journal-built
     * environment and the rung would stay unreachable — the same "a repair
     * nobody applies" trap as the enum values in 0036. These sit beside
     * `bse_ipo_no`, which is the same kind of discovery bookkeeping.
     */
    companyWebsite: varchar('company_website', { length: 255 }),

    /**
     * The third-party IPO page (Chittorgarh) used ONLY to verify which exchange
     * URL is correct — never a document source (owner rule, 2026-08-28).
     * Recorded by the scraper orchestrator, which already fetches that page.
     */
    verifierUrl: varchar('verifier_url', { length: 512 }),

    // T-428 WP C-1: Corporate Identification Number, printed on every price-band
    // ad / prospectus cover. 21 chars is the fixed CIN length (India, MCA format).
    cin: varchar('cin', { length: 21 }),

    segment: segmentEnum('segment'), // Exchange segment (MAINBOARD | SME) - nullable for RIGHTS/InvITs/REITs
    offeringType: offeringTypeEnum('offering_type').notNull(), // Type of offering (IPO, RIGHTS, TENDER, etc.)
    sector: varchar('sector', { length: 100 }),
    // T-504/#402: widened 15,2 -> 18,2 for the same class as ipo_details
    // (every rupee-AMOUNT column below 18,2 widened together, owner
    // 2026-09-08) — this one already had headroom to ~Rs 999,999 Cr and was
    // never at real risk, widened for consistency across the class.
    issueSize: numeric('issue_size', { precision: 18, scale: 2 }), // in INR RUPEES (normalizeCurrency stores rupees; render via formatIssueSizeCrores) - GitHub #9
    priceRangeMin: integer('price_range_min'), // min price per share
    priceRangeMax: integer('price_range_max'), // max price per share
    lotSize: integer('lot_size'),
    status: ipoStatusEnum('status').notNull(),
    openDate: date('open_date'),
    closeDate: date('close_date'),
    allotmentDate: date('allotment_date'),
    listingDate: date('listing_date'),
    companyDescription: text('company_description'),
    faceValue: integer('face_value'),
    listingExchanges: jsonb('listing_exchanges').$type<('NSE' | 'BSE')[]>(),
    registrar: varchar('registrar', { length: 255 }),
    registrarId: uuid('registrar_id').references(() => registrars.id),
    leadManagers: jsonb('lead_managers').$type<string[]>(),
    rating: integer('rating'), // 1-5 stars
    ratingRationale: text('rating_rationale'),
    ratingOverride: boolean('rating_override').default(false), // Manual override flag for admin
    lastScrapedAt: timestamp('last_scraped_at'), // Timestamp of last successful scrape

    // Manual Data Management (Phase 6)
    scraperLocked: boolean('scraper_locked').default(false), // IPO-level protection flag (master lock)
    scraperLockNote: text('scraper_lock_note'), // Admin note explaining why IPO is locked
    lastManualEditAt: timestamp('last_manual_edit_at'), // Last time admin manually edited any field

    // Historical IPO Performance Data (Story 7.10)
    // Subscription data
    subscriptionRetail: numeric('subscription_retail', { precision: 10, scale: 2 }), // Retail investor subscription multiple
    subscriptionHni: numeric('subscription_hni', { precision: 10, scale: 2 }), // HNI subscription multiple
    subscriptionQib: numeric('subscription_qib', { precision: 10, scale: 2 }), // QIB subscription multiple
    subscriptionTotal: numeric('subscription_total', { precision: 10, scale: 2 }), // Total subscription multiple

    // GMP (Grey Market Premium) data
    gmpPrice: numeric('gmp_price', { precision: 10, scale: 2 }), // GMP absolute value in rupees
    gmpPercentageHistorical: numeric('gmp_percentage_historical', { precision: 5, scale: 2 }), // GMP as percentage
    gmpUpdatedAtHistorical: timestamp('gmp_updated_at_historical'), // Last GMP update timestamp

    // Listing performance
    listingPriceHistorical: numeric('listing_price_historical', { precision: 10, scale: 2 }), // Listing price
    listingGainPercentage: numeric('listing_gain_percentage', { precision: 5, scale: 2 }), // Listing gain %
    listingGainAmount: numeric('listing_gain_amount', { precision: 10, scale: 2 }), // Listing gain amount
    listingDateHistorical: date('listing_date_historical'), // Date when IPO listed

    // Current price tracking
    currentPrice: numeric('current_price', { precision: 10, scale: 2 }), // Current market price
    currentGainPercentage: numeric('current_gain_percentage', { precision: 5, scale: 2 }), // Current gain %
    currentGainAmount: numeric('current_gain_amount', { precision: 10, scale: 2 }), // Current gain amount
    currentPriceUpdatedAt: timestamp('current_price_updated_at'), // Last current price update
    // #1310 (listed-rotation-stall, 2nd write path): stamped on EVERY post-listing price
    // attempt for this row -- priced, no-price, refused, or an unexpected error -- never only
    // on a successful price write. `selectPriceCandidates` orders by THIS column (ASC NULLS
    // FIRST), not `currentPriceUpdatedAt`: a row that never prices (no symbol, a delisted
    // read, a timeout) still gets stamped, so it stops pinning the front of the queue forever.
    priceLastAttemptAt: timestamp('price_last_attempt_at'),
    // Item 7 S5 (spec §2.1 "Post-listing price"): the stock's working NSE trading series
    // (EQ/BE/SM/ST), asked first so a run costs one call per stock.
    priceNseSeries: varchar('price_nse_series', { length: 4 }),
    // #983 / OD-132 (spec 2.3.3.3): consecutive price-job reads in which an exchange reported the
    // scrip delisted. Reset to 0 by any price read; an UNKNOWN read (outage, refusal, wrong series,
    // a voided run) leaves it untouched. `delisting_strike_reads` keeps the reads that make up the
    // current run of strikes ({ at, exchange, detail }[], newest last) so a DELISTED row shows the
    // exact three reads that set it; `delisted_at` is the third read's instant.
    delistingStrikes: integer('delisting_strikes').notNull().default(0),
    delistingStrikeReads: jsonb('delisting_strike_reads').$type<Array<{ at: string; exchange: string; detail: string }>>(),
    delistedAt: timestamp('delisted_at'),

    // Metadata
    historicalDataSource: varchar('historical_data_source', { length: 100 }), // e.g., 'Chittorgarh'
    historicalDataScrapedAt: timestamp('historical_data_scraped_at'), // Last historical scrape timestamp

    // IPO Objectives (Story 11.13)
    objectives: jsonb('objectives').$type<IPOObjective[]>(), // Array of {serial, description, amount}

    // §9.2 item 23 (OD-116 as corrected by OD-118): an admin HIDES a row, never deletes it. A hidden
    // row answers 410 Gone, leaves every reader list, search and the sitemap, and the scraper binds
    // it (its identifiers stay, so it is never recreated) but stops walking it (OD-151). NULL = visible.
    hiddenAt: timestamp('hidden_at'),
    hiddenReason: text('hidden_reason'),
    hiddenBy: varchar('hidden_by', { length: 100 }),
    hiddenByAdminId: uuid('hidden_by_admin_id'),

    // #1304 M1 (§2.9, OD-120, OD-139): when the IPO last MOVED to POSTPONED, on the database clock.
    // Stamped by the trigger ipos_stamp_postponed_at (migration 20261001*_ipos_postponed_at) on every
    // write that moves status to POSTPONED, whichever writer it is. NULL = unknown: the relaunch clear
    // does not fire and the IPO is listed for the admin (a clear missed, never added).
    postponedAt: timestamp('postponed_at'),

    // OD-163(b) (item 42): when this IPO's ONE answers-only round finished (UTC). NULL = the round has
    // not finished, so the field walk may still run it; set = never run again for this IPO. Stored
    // values written after this time without other-source answers are covered by OD-163(a).
    answersRoundAt: timestamp('answers_round_at'),

    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => ({
    statusIdx: index('idx_ipos_status').on(table.status),
    slugIdx: index('idx_ipos_slug').on(table.slug),
    symbolIdx: index('idx_ipos_symbol').on(table.symbol), // Index for symbol search performance
    segmentIdx: index('idx_ipos_segment').on(table.segment),
    offeringTypeIdx: index('idx_ipos_offering_type').on(table.offeringType),
    segmentOfferingTypeIdx: index('idx_ipos_segment_offering_type').on(table.segment, table.offeringType),
    // Note: Trigram index for fuzzy company name search created in migration 0000_initial_schema.sql
    // CREATE INDEX idx_ipos_company_name_trgm ON ipos USING gin(company_name gin_trgm_ops);
  })
);

// ==================== TABLE 2: SUBSCRIPTIONS (Time-series) ====================

export const subscriptions = pgTable(
  'subscriptions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ipoId: uuid('ipo_id')
      .notNull()
      .references(() => ipos.id, { onDelete: 'cascade' }),
    timestamp: timestamp('timestamp').notNull(),

    // High-level categories
    qibSubscription: numeric('qib_subscription', { precision: 10, scale: 2 }),
    niiSubscription: numeric('nii_subscription', { precision: 10, scale: 2 }),
    retailSubscription: numeric('retail_subscription', {
      precision: 10,
      scale: 2,
    }),
    totalSubscription: numeric('total_subscription', {
      precision: 10,
      scale: 2,
    }),
    employeeSubscription: numeric('employee_subscription', {
      precision: 10,
      scale: 2,
    }),
    othersSubscription: numeric('others_subscription', {
      precision: 10,
      scale: 2,
    }),

    // Granular breakdown
    anchorInvestorSubscription: numeric('anchor_investor_subscription', {
      precision: 10,
      scale: 2,
    }),
    retailHNISubscription: numeric('retail_hni_subscription', {
      precision: 10,
      scale: 2,
    }),
    retailOthersSubscription: numeric('retail_others_subscription', {
      precision: 10,
      scale: 2,
    }),
    bNIISubscription: numeric('b_nii_subscription', {
      precision: 10,
      scale: 2,
    }),
    sNIISubscription: numeric('s_nii_subscription', {
      precision: 10,
      scale: 2,
    }),

    // Additional metrics
    totalApplications: integer('total_applications'),
    totalSharesBid: bigint('total_shares_bid', { mode: 'number' }),
    sharesOffered: bigint('shares_offered', { mode: 'number' }),

    // NEW NSE FIELDS - Sub-category breakdowns
    qibFiiSubscription: numeric('qib_fii_subscription', { precision: 10, scale: 2 }),
    qibDomesticFiSubscription: numeric('qib_domestic_fi_subscription', { precision: 10, scale: 2 }),
    qibMutualFundSubscription: numeric('qib_mutual_fund_subscription', { precision: 10, scale: 2 }),
    qibOthersSubscription: numeric('qib_others_subscription', { precision: 10, scale: 2 }),

    niiCorporatesSubscription: numeric('nii_corporates_subscription', { precision: 10, scale: 2 }),
    niiIndividualsSubscription: numeric('nii_individuals_subscription', { precision: 10, scale: 2 }),
    niiOthersSubscription: numeric('nii_others_subscription', { precision: 10, scale: 2 }),

    retailCutOffShares: bigint('retail_cut_off_shares', { mode: 'number' }),
    retailPriceBidShares: bigint('retail_price_bid_shares', { mode: 'number' }),

    employeeCutOffShares: bigint('employee_cut_off_shares', { mode: 'number' }),
    employeePriceBidShares: bigint('employee_price_bid_shares', { mode: 'number' }),

    cutOffBidsTotal: bigint('cut_off_bids_total', { mode: 'number' }), // Total cut-off bids

    // Exchange breakdown
    totalBidsNSE: bigint('total_bids_nse', { mode: 'number' }),
    totalBidsBSE: bigint('total_bids_bse', { mode: 'number' }),
    totalBidsCombined: bigint('total_bids_combined', { mode: 'number' }),

    // W-03: BSE_ONLY | NSE_ONLY | CONSOLIDATED. Nullable — rows written before
    // this column existed have no scope label.
    scope: subscriptionScopeEnum('scope'),

    // Write path (spec field 1): per-category bids and application counts of one reading.
    qibSharesBid: bigint('qib_shares_bid', { mode: 'number' }),
    niiSharesBid: bigint('nii_shares_bid', { mode: 'number' }),
    bNiiSharesBid: bigint('b_nii_shares_bid', { mode: 'number' }),
    sNiiSharesBid: bigint('s_nii_shares_bid', { mode: 'number' }),
    // OD-397: the NII and bNII bids of this reading may include the market maker's bid (requirement 1.31).
    niiMayIncludeMarketMaker: boolean('nii_may_include_market_maker').notNull().default(false),
    retailSharesBid: bigint('retail_shares_bid', { mode: 'number' }),
    employeeSharesBid: bigint('employee_shares_bid', { mode: 'number' }),
    // E-sub-detail: per-category shares offered of the same reading (total: shares_offered).
    qibSharesOffered: bigint('qib_shares_offered', { mode: 'number' }),
    niiSharesOffered: bigint('nii_shares_offered', { mode: 'number' }),
    bNiiSharesOffered: bigint('b_nii_shares_offered', { mode: 'number' }),
    sNiiSharesOffered: bigint('s_nii_shares_offered', { mode: 'number' }),
    retailSharesOffered: bigint('retail_shares_offered', { mode: 'number' }),
    employeeSharesOffered: bigint('employee_shares_offered', { mode: 'number' }),
    retailApplications: integer('retail_applications'),
    bNiiApplications: integer('b_nii_applications'),
    sNiiApplications: integer('s_nii_applications'),
  },
  (table) => ({
    ipoTimestampIdx: index('idx_subscriptions_ipo_timestamp').on(
      table.ipoId,
      table.timestamp
    ),
  })
);

// ==================== NEW TABLE: IPO_DEMAND_GRAPH (Price-wise demand) ====================

export const ipoDemandGraph = pgTable(
  'ipo_demand_graph',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ipoId: uuid('ipo_id')
      .notNull()
      .references(() => ipos.id, { onDelete: 'cascade' }),
    timestamp: timestamp('timestamp').notNull(), // When data was captured

    // Price point details
    pricePoint: numeric('price_point', { precision: 10, scale: 2 }), // 695.00, 696.00, ..., 730.00, or null for "Cut-Off"
    isCutOff: boolean('is_cut_off').default(false).notNull(), // true for cut-off price

    // Demand data
    cumulativeQuantity: bigint('cumulative_quantity', { mode: 'number' }).notNull(), // Total shares bid at this price and above

    // Exchange breakdown
    exchange: exchangeEnum('exchange').notNull(), // NSE, BSE, or BOTH (for combined)

    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => ({
    ipoExchangePriceIdx: index('idx_demand_ipo_exchange_price').on(
      table.ipoId,
      table.exchange,
      table.pricePoint
    ),
    timestampIdx: index('idx_demand_timestamp').on(table.timestamp),
  })
);

// ==================== TABLE 3: GMP_RECORDS (Time-series) ====================

export const gmpRecords = pgTable(
  'gmp_records',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ipoId: uuid('ipo_id')
      .notNull()
      .references(() => ipos.id, { onDelete: 'cascade' }),
    timestamp: timestamp('timestamp').notNull(),
    // B2/G14: numeric(10,2) so fractional GMP/rates aren't truncated. mode:'number'
    // keeps the TS type as `number` (no consumer ripple) and reads correctly whether
    // the prod column is still integer (pre-ALTER) or numeric (post-ALTER, gated).
    gmp: numeric('gmp', { precision: 10, scale: 2, mode: 'number' }).notNull(), // grey market premium in INR
    gmpPercentage: numeric('gmp_percentage', { precision: 10, scale: 2, mode: 'number' }), // GMP as % of issue price (B1/G11)
    expectedListingPrice: numeric('expected_listing_price', { precision: 10, scale: 2, mode: 'number' }),
    subjectRate: numeric('subject_rate', { precision: 10, scale: 2, mode: 'number' }), // subject/safalya rate
    kostakRate: numeric('kostak_rate', { precision: 10, scale: 2, mode: 'number' }), // kostak rate
    saudaDetails: text('sauda_details'), // trading info
    source: varchar('source', { length: 100 }).notNull(),
  },
  (table) => ({
    ipoTimestampIdx: index('idx_gmp_records_ipo_timestamp').on(
      table.ipoId,
      table.timestamp
    ),
  })
);

// ==================== TABLE 4: FINANCIAL_DATA (One-to-One) ====================

export const financialData = pgTable('financial_data', {
  id: uuid('id').primaryKey().defaultRandom(),
  ipoId: uuid('ipo_id')
    .notNull()
    .unique()
    .references(() => ipos.id, { onDelete: 'cascade' }),

  // Revenue by fiscal year (in INR crores)
  revenueFy2022: numeric('revenue_fy2022', { precision: 12, scale: 2 }),
  revenueFy2023: numeric('revenue_fy2023', { precision: 12, scale: 2 }),
  revenueFy2024: numeric('revenue_fy2024', { precision: 12, scale: 2 }),

  // Profit by fiscal year (in INR crores)
  profitFy2022: numeric('profit_fy2022', { precision: 12, scale: 2 }),
  profitFy2023: numeric('profit_fy2023', { precision: 12, scale: 2 }),
  profitFy2024: numeric('profit_fy2024', { precision: 12, scale: 2 }),

  // Other financial metrics
  netWorth: numeric('net_worth', { precision: 12, scale: 2 }),
  peRatio: numeric('pe_ratio', { precision: 10, scale: 2 }),
  eps: numeric('eps', { precision: 10, scale: 2 }),
  roe: numeric('roe', { precision: 5, scale: 2 }), // percentage
  debtToEquity: numeric('debt_to_equity', { precision: 10, scale: 2 }),
  reservesAndSurplus: numeric('reserves_and_surplus', {
    precision: 12,
    scale: 2,
  }),
  totalAssets: numeric('total_assets', { precision: 12, scale: 2 }),
  totalBorrowing: numeric('total_borrowing', { precision: 12, scale: 2 }),

  // Promoter Holding Fields (Story 11.9)
  promoterHoldingPreIssue: numeric('promoter_holding_pre_issue', {
    precision: 5,
    scale: 2,
  }), // percentage (e.g., 77.00)
  promoterHoldingPostIssue: numeric('promoter_holding_post_issue', {
    precision: 5,
    scale: 2,
  }), // percentage (e.g., 62.00)

  // KPI Highlight Fields (Story 11.11)
  marketCap: numeric('market_cap', { precision: 15, scale: 2 }), // Market capitalization in ₹ crores
  preIpoEps: numeric('pre_ipo_eps', { precision: 10, scale: 2 }), // Pre-IPO Earnings Per Share
  postIpoEps: numeric('post_ipo_eps', { precision: 10, scale: 2 }), // Post-IPO Earnings Per Share
  ronw: numeric('ronw', { precision: 5, scale: 2 }), // Return on Net Worth %
  // E-kpi-part-year-return: the full fiscal year each period figure was proven for, with the proven value
  // (`utils/kpi-period.ts`). A figure with no matching stamp is not shown.
  kpiPeriods: jsonb('kpi_periods'),
  // OD-331: Chittorgarh's P/E on the shares before the issue, and the full year of the profit it divides. Written
  // only by the checked fill; never shown (it can differ from the printed P/E), only used to refuse a misread one.
  backupPe: numeric('backup_pe', { precision: 10, scale: 2 }),
  backupPeYear: integer('backup_pe_year'),
  backupPeCap: numeric('backup_pe_cap', { precision: 10, scale: 2 }),

  // Enhanced Financial Metrics (Story 11.12)
  ebitdaFy2022: numeric('ebitda_fy2022', { precision: 12, scale: 2 }), // EBITDA for FY2022 in ₹ crores
  ebitdaFy2023: numeric('ebitda_fy2023', { precision: 12, scale: 2 }), // EBITDA for FY2023 in ₹ crores
  ebitdaFy2024: numeric('ebitda_fy2024', { precision: 12, scale: 2 }), // EBITDA for FY2024 in ₹ crores
  totalIncomeFy2022: numeric('total_income_fy2022', { precision: 12, scale: 2 }), // Total Income for FY2022 in ₹ crores
  totalIncomeFy2023: numeric('total_income_fy2023', { precision: 12, scale: 2 }), // Total Income for FY2023 in ₹ crores
  totalIncomeFy2024: numeric('total_income_fy2024', { precision: 12, scale: 2 }), // Total Income for FY2024 in ₹ crores
  totalBorrowings: numeric('total_borrowings', { precision: 12, scale: 2 }), // Total borrowings in ₹ crores
  currentRatio: numeric('current_ratio', { precision: 5, scale: 2 }), // Current Ratio (current assets / current liabilities)
  quickRatio: numeric('quick_ratio', { precision: 5, scale: 2 }), // Quick Ratio (quick assets / current liabilities)
  inventoryTurnover: numeric('inventory_turnover', { precision: 5, scale: 2 }), // Inventory Turnover Ratio
});

// ==================== TABLE 15: IPO_FINANCIALS (One-to-One - Enhanced) ====================

export const ipoFinancials = pgTable(
  'ipo_financials',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ipoId: uuid('ipo_id')
      .notNull()
      .unique()
      .references(() => ipos.id, { onDelete: 'cascade' }),

    // Revenue by fiscal year (in INR crores)
    revenueFy1: numeric('revenue_fy1', { precision: 12, scale: 2 }),
    revenueFy2: numeric('revenue_fy2', { precision: 12, scale: 2 }),
    revenueFy3: numeric('revenue_fy3', { precision: 12, scale: 2 }),

    // Profit by fiscal year
    profitFy1: numeric('profit_fy1', { precision: 12, scale: 2 }),
    profitFy2: numeric('profit_fy2', { precision: 12, scale: 2 }),
    profitFy3: numeric('profit_fy3', { precision: 12, scale: 2 }),

    // Existing metrics
    peRatio: numeric('pe_ratio', { precision: 8, scale: 2 }),
    roePercentage: numeric('roe_percentage', { precision: 5, scale: 2 }),
    debtToEquity: numeric('debt_to_equity', { precision: 8, scale: 2 }),

    // NEW METRICS (Story 4.10)
    pbRatio: numeric('pb_ratio', { precision: 8, scale: 2 }), // Price-to-Book ratio
    rocePercentage: numeric('roce_percentage', { precision: 5, scale: 2 }), // Return on Capital Employed %
    industryPe: numeric('industry_pe', { precision: 8, scale: 2 }), // Industry average P/E
    peerCompanies: text('peer_companies').array(), // Peer company names
    financialYearEnd: varchar('financial_year_end', { length: 10 }), // FY end date

    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => ({
    ipoIdIdx: index('idx_ipo_financials_ipo_id').on(table.ipoId),
  })
);

// ==================== TABLE 5: DOCUMENTS (One-to-Many) ====================

export const documents = pgTable(
  'documents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ipoId: uuid('ipo_id')
      .notNull()
      .references(() => ipos.id, { onDelete: 'cascade' }),
    type: documentTypeEnum('type').notNull(),

    // Media type and sequencing fields for handling multiple documents
    mediaType: varchar('media_type', { length: 20 }).default('PDF').notNull(), // 'PDF' or 'VIDEO'
    sequenceNumber: integer('sequence_number').default(1).notNull(), // For multiple documents of same type (addendums, etc.)
    isActive: boolean('is_active').default(true).notNull(), // Track superseded documents

    title: varchar('title', { length: 255 }).notNull(),
    url: text('url').notNull(), // file path or external URL
    fileSize: bigint('file_size', { mode: 'number' }), // in bytes
    /**
     * sha256 of the stored bytes (T-403 W-1).
     *
     * The dedup rule the discovery runner implements — matrix E7/R2, "the same
     * bytes served by BSE and by NSE are ONE document, not two" — was computed
     * per run and then thrown away: nothing persisted the hash, so the rule
     * could not survive a restart and no query could prove two rows were the
     * same filing. char(64) because a sha256 hex digest is exactly 64
     * characters, always.
     */
    sha256: char('sha256', { length: 64 }),
    // T-428 WP C-1: the date the filing was made with the exchange/registrar
    // (distinct from uploadedAt, which is when WE fetched it).
    filingDate: date('filing_date'),
    uploadedAt: timestamp('uploaded_at').defaultNow().notNull(),
    exchange: varchar('exchange', { length: 10 }), // 'NSE' | 'BSE' - source exchange

    // DRHP extraction tracking (Phase 0: Data Flow Architecture)
    // #676: closed set DOCUMENT_EXTRACTION_STATUSES, enforced by $type and ck_documents_extraction_status.
    extractionStatus: varchar('extraction_status', { length: 50 }).$type<DocumentExtractionStatus>().default('PENDING'),
    extractionConfidence: numeric('extraction_confidence', { precision: 5, scale: 2 }), // 0-100%
    extractedAt: timestamp('extracted_at'),
    // The LAST attempt's cause only; every attempt's cause is kept in document_extraction_attempts (#634).
    extractionError: text('extraction_error'),
    retryCount: integer('retry_count').default(0).notNull(), // Number of extraction attempts

    // OD-32 (item 18): this document's PDF was purged while its text had never
    // been extracted, so the bytes are gone and nothing was kept. Recorded
    // rather than inferred, because the alternative is a document row that
    // simply has no text and no way to tell "never extracted" from "extracted
    // and empty" from "purged before we got to it".
    purgedUnread: boolean('purged_unread').default(false).notNull(),

    /**
     * Item 22 slice 4. NSE and BSE sometimes publish one filing as several PDFs
     * ("Part 1 of 3"), and every exchange gives a filing its own stable id.
     *
     * Both are NULLABLE and neither has a default, deliberately. `1` as a
     * default for partNumber would make every one of the existing rows claim to
     * be part one of a multi-part filing - a value nobody measured, reading as
     * though somebody had. NULL means "this document is the whole thing", which
     * is true of nearly all of them.
     *
     * partNumber is NOT sequenceNumber. sequenceNumber distinguishes an
     * addendum from the original document; partNumber splits ONE document
     * across several files. Conflating them would make "page 118 of part 2"
     * point at the wrong page in a three-part RHP.
     */
    partNumber: integer('part_number'),
    exchangeDocumentId: varchar('exchange_document_id', { length: 255 }),
    /**
     * Item 22 (OD-36, F-154; migration 0055): when the OTHER members of the zip
     * this row was fetched from were last examined (stored, deduped, or
     * reported as GID / unclassified). NULL on a zip row means "never
     * examined", which is exactly the selection of the stored-zip expansion
     * pass; set on every zip the runner fetches now, and by that pass. A
     * separate column rather than part_number: a one-member zip keeps
     * part_number NULL ("the whole document") and must still leave the
     * selection. Meaningless (NULL) on a bare-PDF row.
     */
    zipMembersCheckedAt: timestamp('zip_members_checked_at'),
    /**
     * Item 22 round 4 (Tier A MAJOR, F-151's class): how many DISTINCT data
     * slots a re-fetch of this zip has failed in, and the epoch-minute
     * (`mostRecentDataJobSlotEpochMinute`) of the most recent one. A dead zip
     * (404, timeout, refused) used to leave `zipMembersCheckedAt` NULL forever
     * and get re-downloaded every wake, starving the rest of the backlog
     * behind it (selection ordered by `uploaded_at`). Counted per SLOT, not
     * per wake (there are ~16 wakes/slot): a wake that repeats the same
     * transient failure inside one slot must not burn through the 3-attempt
     * budget by itself. At 3 distinct-slot failures the zip is marked checked
     * with `zipUnresolvedReason = 'zip_unreachable'` — closed, not expanded.
     */
    zipExpandAttempts: integer('zip_expand_attempts').default(0).notNull(),
    zipLastAttemptSlot: bigint('zip_last_attempt_slot', { mode: 'number' }),
    /**
     * Item 22 round 4: set alongside `zipMembersCheckedAt` whenever the zip
     * was marked checked WITHOUT being expanded (a definite refusal — the
     * archive changed, the cover check failed with no stored sha256, or
     * `zip_unreachable` after 3 slots) so a checked-but-unresolved zip is
     * distinguishable from one that was actually expanded. NULL means either
     * "never checked" or "checked and expanded".
     */
    zipUnresolvedReason: varchar('zip_unresolved_reason', { length: 64 }),

    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => ({
    exchangeIdx: index('idx_documents_exchange').on(table.exchange),
    extractionStatusIdx: index('idx_documents_extraction_status').on(table.extractionStatus),

    // Composite unique constraint: one document per (IPO + type + mediaType + exchange + sequence)
    // Allows multiple documents of same type (e.g., Addendum 1, 2, 3)
    // Distinguishes PDF vs VIDEO versions
    // Supports documents from both NSE and BSE
    uniqueDocPerIpo: unique('unique_doc_per_ipo').on(
      table.ipoId,
      table.type,
      table.mediaType,
      table.exchange,
      table.sequenceNumber
    ),

    // Keep URL unique globally to prevent exact duplicates
    uniqueUrl: unique('unique_url').on(table.url),

    // #676: a writer (typed or raw SQL) cannot store a status outside the declared set.
    extractionStatusDeclared: check(
      'ck_documents_extraction_status',
      sql`${table.extractionStatus} IN (${sql.raw(DOCUMENT_EXTRACTION_STATUSES.map((v) => `'${v}'`).join(', '))})`
    ),
  })
);

// ==================== TABLE 5-attempts: DOCUMENT_EXTRACTION_ATTEMPTS (#634) ====================

/**
 * One row per FAILED extraction attempt of a document, append-only.
 *
 * Why this exists (#634): `documents.extraction_error` is one column each attempt overwrites, and
 * `ipo_pipeline_steps` keeps one row per (ipo, step), so a document at the 10-attempt ceiling
 * could not answer "the same fault ten times, or ten different faults?" from its own data.
 *
 * Why a table and not an array column on `documents`: an INSERT is append-only by construction
 * (no read-modify-write of a growing array racing a concurrent writer), a cause can be grouped
 * and counted in plain SQL, and the history of a document at the ceiling does not bloat every
 * read of the hot `documents` row.
 *
 * `attempt_number` is the document's `retry_count` at the failure (the attempt is counted at the
 * IN_PROGRESS stamp). It is not unique: an extractor-version bump resets the count to 1, so the
 * order of record is `id` (bigserial) / `attempted_at`. No backfill: attempts before migration
 * 0065 were never recorded and cannot be reconstructed; those documents keep only their last
 * `extraction_error`.
 */
export const documentExtractionAttempts = pgTable(
  'document_extraction_attempts',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    attemptNumber: integer('attempt_number').notNull(),
    outcome: varchar('outcome', { length: 50 }).$type<DocumentExtractionAttemptOutcome>().notNull(),
    cause: text('cause').notNull(),
    attemptedAt: timestamp('attempted_at').defaultNow().notNull(),
  },
  (table) => ({
    documentIdIdx: index('idx_document_extraction_attempts_document').on(table.documentId, table.id),
    outcomeIsFailure: check(
      'ck_document_extraction_attempts_outcome',
      sql`${table.outcome} IN (${sql.raw(DOCUMENT_EXTRACTION_ATTEMPT_OUTCOMES.map((v) => `'${v}'`).join(', '))})`
    ),
  })
);

export type DocumentExtractionAttempt = typeof documentExtractionAttempts.$inferSelect;

// ==================== TABLE 5a: DOCUMENT_PAGES (OD-32, item 18) ====================

/**
 * Extracted text, one row per PAGE of a stored document.
 *
 * Why this table exists: OD-32 deletes a stored PDF on a new schedule. That is
 * only safe if the text taken out of it outlives it — otherwise the purge
 * destroys the only copy, and OD-32's own answer to the counter-case ("re-run
 * on the stored text") has nothing to run on. So this lands BEFORE any change
 * to the purge schedule, never alongside it.
 *
 * Why per page rather than one JSON blob on `documents`: a page-numbered
 * citation is what the re-read loop cites, and a partial re-extraction can
 * replace only the pages that changed instead of rewriting one large column.
 *
 * No backfill for documents purged under the OLD rule: their bytes are already
 * gone, so there is nothing to extract. Those rows read as "PDF unavailable,
 * never extracted" rather than being guessed into existence.
 */
export const documentPages = pgTable(
  'document_pages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    pageNumber: integer('page_number').notNull(),
    text: text('text').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => ({
    // One row per page of a document; a re-extraction upserts, never duplicates.
    uniquePagePerDocument: unique('unique_page_per_document').on(table.documentId, table.pageNumber),
    documentIdIdx: index('idx_document_pages_document_id').on(table.documentId),
  })
);

// ==================== TABLE 5b: DOCUMENT_FETCH_STATE (T-403 WP B) ====================

/**
 * OD-358: the reader's answer for every field at the last completed read of a document. Its own table,
 * not a `documents` column, because the public API returns `documents` rows whole.
 */
export const documentFieldStates = pgTable('document_field_states', {
  documentId: uuid('document_id')
    .primaryKey()
    .references(() => documents.id, { onDelete: 'cascade' }),
  readerVersion: varchar('reader_version', { length: 50 }).notNull(),
  answers: jsonb('answers').$type<Record<string, { s: string; r?: string; p?: number }>>().notNull(),
  readAt: timestamp('read_at').defaultNow().notNull(),
});

// OD-358: why one page field of one IPO is blank. Internal fault codes; never served by a public route.
export const ipoBlankCauses = pgTable(
  'ipo_blank_causes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ipoId: uuid('ipo_id')
      .notNull()
      .references(() => ipos.id, { onDelete: 'cascade' }),
    fieldKey: varchar('field_key', { length: 60 }).notNull(),
    cause: varchar('cause', { length: 30 }).notNull(),
    proof: jsonb('proof').notNull(),
    anotherSiteShows: boolean('another_site_shows').notNull().default(false),
    firstSeenAt: timestamp('first_seen_at').notNull().defaultNow(),
    lastCheckedAt: timestamp('last_checked_at').notNull().defaultNow(),
    resolvedAt: timestamp('resolved_at'),
  },
  (table) => ({
    ipoFieldUnique: uniqueIndex('ipo_blank_causes_ipo_field_idx').on(table.ipoId, table.fieldKey),
    causeSeenIdx: index('ipo_blank_causes_cause_seen_idx').on(table.cause, table.firstSeenAt),
  })
);

/**
 * One row per (ipo_id, doc_type): what we WANT, what we have, and what happened.
 *
 * Why a new table rather than a column on `documents`: `documents` only has rows
 * for things already FOUND, so "wanted but not filed yet", "blocked on every
 * source" and "not applicable to this issue" have nowhere to live — which is why
 * the old discovery job had no memory and re-fetched the same NSE payload every
 * day (matrix §7.1).
 *
 * `last_attempt` is the per-run attempt log the admin page and the nightly audit
 * read, e.g.
 *   [{"source":"BSE","http":200,"ms":812,"outcome":"no_link"},
 *    {"source":"NSE","http":0,"ms":15000,"outcome":"timeout"}]
 */
export const documentFetchState = pgTable(
  'document_fetch_state',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ipoId: uuid('ipo_id')
      .notNull()
      .references(() => ipos.id, { onDelete: 'cascade' }),
    docType: documentTypeEnum('doc_type').notNull(),
    state: documentFetchStatusEnum('state').notNull().default('WANTED'),

    // Set once the document is FOUND. ON DELETE SET NULL, not CASCADE: purging a
    // documents row must not erase the memory that we already looked for it.
    documentId: uuid('document_id').references(() => documents.id, {
      onDelete: 'set null',
    }),

    attempts: integer('attempts').default(0).notNull(),
    lastAttemptAt: timestamp('last_attempt_at'),
    /**
     * The lifecycle stage the IPO was at when this row was last attempted by a
     * chain that concluded (never written by `chain_incomplete` or the rotation
     * stamp). OD-56 / §2.5.1: a LISTED IPO's open row is attempted ONCE after the
     * IPO entered LISTED; this is how "already attempted at LISTED" is known
     * without inferring the stage change from `listing_date` (#932). NULL = never
     * attempted since this column existed, which reads as "not yet at this stage".
     */
    attemptedAtStage: varchar('attempted_at_stage', { length: 16 }),
    nextRetryAt: timestamp('next_retry_at'),
    /** Every source tried in the last run, in order (see the example above). */
    lastAttempt: jsonb('last_attempt'),

    firstSeenAt: timestamp('first_seen_at').defaultNow().notNull(),
    /** When BLOCKED_ALL was first entered — drives the 24h -> 6h retry ladder (§7.3). */
    blockedSinceAt: timestamp('blocked_since_at'),
    extractedAt: timestamp('extracted_at'),
    extractorVersion: varchar('extractor_version', { length: 50 }),
    /** OD-302: the field switches on at that read, comma separated; NULL = none recorded. */
    readSwitches: text('read_switches'),

    /**
     * The date printed ON the document. Supersession is decided by this, never by
     * fetch order — a late-discovered IPO fetches its filings newest-first and an
     * older filing must not overwrite a newer one (lifecycle-plan E1/E8).
     */
    filingDate: date('filing_date'),

    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => ({
    // One state row per (IPO, doc type) — the identity the whole machine is keyed on.
    uniqueStatePerIpoType: unique('unique_doc_fetch_state_per_ipo_type').on(
      table.ipoId,
      table.docType
    ),
    stateIdx: index('idx_document_fetch_state_state').on(table.state),
    // The cycle's hot query: "which rows are due to be retried now?"
    nextRetryIdx: index('idx_document_fetch_state_next_retry').on(
      table.state,
      table.nextRetryAt
    ),
    ipoIdx: index('idx_document_fetch_state_ipo').on(table.ipoId),
    // The rotation cycle's GROUP BY ipo_id / MAX(last_attempt_at) scan
    // (document-cycle.ts CANDIDATE_IPOS_SQL) — every 30-min wake.
    ipoLastAttemptIdx: index('idx_document_fetch_state_ipo_last_attempt').on(
      table.ipoId,
      table.lastAttemptAt
    ),
  })
);

// ==================== TABLE 6: LISTING_PERFORMANCE (One-to-One) ====================

export const listingPerformance = pgTable('listing_performance', {
  id: uuid('id').primaryKey().defaultRandom(),
  ipoId: uuid('ipo_id')
    .unique()
    .references(() => ipos.id, { onDelete: 'cascade' }),
  symbol: varchar('symbol', { length: 20 }),
  companyName: varchar('company_name', { length: 255 }),
  listingDate: date('listing_date'),
  // Prices are numeric(10,2), not integer (#79): Chittorgarh sends decimal rupee
  // prices (e.g. ₹145.78) which an integer column rejects. mode:'number' keeps the
  // Drizzle return type a JS number (financial-column-precision.md pattern), so
  // consumers are unaffected by the numeric→string ripple.
  listingPrice: numeric('listing_price', { precision: 10, scale: 2, mode: 'number' }),
  issuePrice: numeric('issue_price', { precision: 10, scale: 2, mode: 'number' }),
  // Gain % widened numeric(5,2)→numeric(7,2) (#79): current_gain (price vs issue,
  // years after listing) is unbounded and older IPOs up >1000% overflow the ±999.99
  // cap. numeric(7,2) admits up to ±99999.99%.
  listingGainPercent: numeric('listing_gain_percent', {
    precision: 7,
    scale: 2,
  }),
  currentPrice: numeric('current_price', { precision: 10, scale: 2, mode: 'number' }), // @deprecated Use currentPriceBse or currentPriceNse
  currentPriceBse: numeric('current_price_bse', { precision: 10, scale: 2, mode: 'number' }),
  currentPriceNse: numeric('current_price_nse', { precision: 10, scale: 2, mode: 'number' }),
  // OD-246: the exchange's own as-of instant (NSE lastUpdateTime / BSE Ason) of each quote above,
  // written by the 15-minute post-listing price job together with the price. A reader shows the
  // time, and serves no quote once it is older than CURRENT_QUOTE_MAX_AGE_MS or has no as-of.
  currentPriceBseAsOf: timestamp('current_price_bse_as_of'),
  currentPriceNseAsOf: timestamp('current_price_nse_as_of'),
  currentGainPercent: numeric('current_gain_percent', {
    precision: 7,
    scale: 2,
  }),
  // Listing-day OHLC trading information — captured from the exchange on listing day.
  // numeric (not integer) so paise are preserved (₹/financial-column-precision rule);
  // the legacy listingPrice/issuePrice/currentPrice integer columns above are pre-existing.
  listingOpenPrice: numeric('listing_open_price', { precision: 10, scale: 2 }),
  listingHighPrice: numeric('listing_high_price', { precision: 10, scale: 2 }),
  listingLowPrice: numeric('listing_low_price', { precision: 10, scale: 2 }),
  listingClosePrice: numeric('listing_close_price', { precision: 10, scale: 2 }),
  lastTradedPrice: numeric('last_traded_price', { precision: 10, scale: 2 }),
  // Write path (spec field 26): exchange end-of-day price block of a listed IPO.
  previousClosePrice: numeric('previous_close_price', { precision: 10, scale: 2 }),
  dayLowPrice: numeric('day_low_price', { precision: 10, scale: 2 }),
  dayHighPrice: numeric('day_high_price', { precision: 10, scale: 2 }),
  dayVolume: bigint('day_volume', { mode: 'number' }),
  sinceListingLowPrice: numeric('since_listing_low_price', { precision: 10, scale: 2 }),
  sinceListingHighPrice: numeric('since_listing_high_price', { precision: 10, scale: 2 }),
  dataSource: dataSourceEnum('data_source').default('MANUAL'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
  lastUpdated: timestamp('last_updated').defaultNow().notNull(), // @deprecated Use updatedAt

  // First bonus issue, split or consolidation after listing, from the exchange's corporate action data. From that
  // date the price is not comparable with the issue price.
  shareActionExDate: date('share_action_ex_date'),
  shareActionNote: varchar('share_action_note', { length: 200 }),
});

// ==================== LISTING_DAILY_CLOSES (one row per IPO per day) ====================

// End-of-day rows of the exchange daily files for a listed IPO. Prices null on a read day with no trade.
export const listingDailyCloses = pgTable(
  'listing_daily_closes',
  {
    ipoId: uuid('ipo_id')
      .notNull()
      .references(() => ipos.id, { onDelete: 'cascade' }),
    tradeDate: date('trade_date').notNull(),
    exchange: varchar('exchange', { length: 3 }).$type<'NSE' | 'BSE'>().notNull(),
    highPrice: numeric('high_price', { precision: 10, scale: 2, mode: 'number' }),
    lowPrice: numeric('low_price', { precision: 10, scale: 2, mode: 'number' }),
    closePrice: numeric('close_price', { precision: 10, scale: 2, mode: 'number' }),
    previousClosePrice: numeric('previous_close_price', { precision: 10, scale: 2, mode: 'number' }),
    volume: bigint('volume', { mode: 'number' }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.ipoId, table.tradeDate] }),
  })
);

// ==================== TABLE 7: MARKET_HOLIDAYS (Utility) ====================

export const marketHolidays = pgTable(
  'market_holidays',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    date: date('date').notNull(),
    description: varchar('description', { length: 255 }).notNull(),
    exchange: exchangeEnum('exchange').notNull(),
    type: holidayTypeEnum('type').notNull(),
    year: integer('year').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => ({
    dateIdx: index('idx_market_holidays_date').on(table.date),
    yearIdx: index('idx_market_holidays_year').on(table.year),
  })
);

// ==================== TABLE 8: REGISTRARS (Utility) ====================

export const registrars = pgTable('registrars', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: varchar('name', { length: 255 }).notNull(),
  shortName: varchar('short_name', { length: 100 }),
  email: varchar('email', { length: 255 }),
  phone: varchar('phone', { length: 20 }),
  website: text('website'),
  allotmentCheckUrl: text('allotment_check_url'),
  address: text('address'),
  logoUrl: text('logo_url'),
  active: boolean('active').default(true).notNull(),
  // T-300: standing daily URL health check writes these so the serving layer
  // can degrade gracefully (hide a dead CTA) without a live fetch per request.
  // allotmentUrlHealthy defaults true (unknown == assume OK) until the first
  // health-check cycle observes it; NULL allotmentUrlCheckedAt means "never
  // checked yet", not "checked and healthy".
  allotmentUrlHealthy: boolean('allotment_url_healthy').default(true).notNull(),
  allotmentUrlCheckedAt: timestamp('allotment_url_checked_at'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// ==================== TABLE 9: PEER_COMPANIES (One-to-Many) ====================

export const peerCompanies = pgTable(
  'peer_companies',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ipoId: uuid('ipo_id')
      .notNull()
      .references(() => ipos.id, { onDelete: 'cascade' }),
    companyName: varchar('company_name', { length: 255 }).notNull(),
    // Item 1 slice s1 (row-key prep, F-74): the normalised identity key this
    // table's future `(ipoId, normalizedName)` unique constraint will use
    // (slice s2, after the duplicate scan). Written by every insert path via
    // `normalizeCompanyNameForMatching`; '' default only for rows written
    // before this slice, backfilled by scraper/scripts/backfill-normalized-name.ts.
    // slice s2's gated DDL (web/drizzle/migrations/_gated/E1_row_key_unique_constraints.sql)
    // also DROPs this default once applied — kept here until then so schema.ts
    // matches the live pre-apply shape (precedent: _gated/README.md).
    normalizedName: varchar('normalized_name', { length: 255 }).notNull().default(''),
    sector: varchar('sector', { length: 100 }),
    isListed: boolean('is_listed').notNull(),

    // Financial metrics
    peRatio: numeric('pe_ratio', { precision: 10, scale: 2 }),
    eps: numeric('eps', { precision: 10, scale: 2 }),
    dilutedEps: numeric('diluted_eps', { precision: 10, scale: 2 }),
    ronw: numeric('ronw', { precision: 5, scale: 2 }), // return on net worth %
    nav: numeric('nav', { precision: 10, scale: 2 }), // net asset value
    pbvRatio: numeric('pbv_ratio', { precision: 10, scale: 2 }), // price-to-book value
    financialStatementType: financialStatementTypeEnum('financial_statement_type'),
    // Write path (spec field 12): figures as printed at filing.
    price: numeric('price', { precision: 12, scale: 2 }),
    faceValue: numeric('face_value', { precision: 10, scale: 2 }),
    asOfDate: date('as_of_date'),
    sourceRowId: uuid('source_row_id').references(() => ipoSourceRows.id, { onDelete: 'set null' }),

    // Metadata
    dataSource: varchar('data_source', { length: 100 }),
    // OD-156 (#1166 item 1): the offer document type (DRHP | RHP | PROSPECTUS | PRICE_BAND_AD)
    // that wrote this row. data_source says 'DRHP' for every document (scraper_source has no
    // RHP member), so this is the only record of the real type. Null = not written by a
    // document, or written before OD-156 (type unknown): such a row is never removed by a
    // document peer list (fail closed).
    sourceDocumentType: varchar('source_document_type', { length: 32 }),
    lastUpdated: timestamp('last_updated'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => ({
    ipoIdNormalizedNameIdx: index('idx_peer_companies_ipo_id_normalized_name').on(
      table.ipoId,
      table.normalizedName
    ),
    // Item 1 slice s2: row-key uniqueness. DDL lives in
    // web/drizzle/migrations/_gated/ (owner-applied AFTER the backfill), never
    // in the journal — see that directory's README for the apply order.
    // Declared here so schema.ts (the SSOT) matches the eventual live shape;
    // drizzle-kit generate output for this constraint is diverted to _gated/,
    // not journaled, per the same rule.
    uniquePeerCompaniesIpoNormalizedName: unique(
      'unique_peer_companies_ipo_id_normalized_name'
    ).on(table.ipoId, table.normalizedName),
  })
);

// ==================== TABLE 10: BROKER_AFFILIATES (One-to-Many) ====================

export const brokerAffiliates = pgTable(
  'broker_affiliates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    brokerName: varchar('broker_name', { length: 255 }).notNull(),
    brokerLogo: text('broker_logo'),
    affiliateUrl: text('affiliate_url').notNull(),
    displayText: varchar('display_text', { length: 100 }),
    active: boolean('active').default(true).notNull(),
    displayOrder: integer('display_order').default(0).notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => ({
    activeOrderIdx: index('idx_broker_affiliates_active_order').on(
      table.active,
      table.displayOrder
    ),
  })
);

// ==================== TABLE 11: AFFILIATE_CLICKS (Time-series) ====================

export const affiliateClicks = pgTable(
  'affiliate_clicks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ipoId: uuid('ipo_id').references(() => ipos.id, { onDelete: 'set null' }),
    broker: varchar('broker', { length: 50 }).notNull(), // 'zerodha' or 'angelone'
    source: varchar('source', { length: 50 }).notNull(), // 'ipo_detail' or 'homepage'
    userSession: varchar('user_session', { length: 255 }), // Session identifier for analytics
    clickedAt: timestamp('clicked_at').defaultNow().notNull(),
  },
  (table) => ({
    brokerIdx: index('idx_affiliate_clicks_broker').on(table.broker),
    clickedAtIdx: index('idx_affiliate_clicks_clicked_at').on(table.clickedAt),
    ipoIdIdx: index('idx_affiliate_clicks_ipo_id').on(table.ipoId),
  })
);

// ==================== TABLE 12: SCRAPER_LOGS (Monitoring) ====================

export const scraperLogs = pgTable(
  'scraper_logs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    source: text('source').notNull(), // 'NSE' | 'BSE' | 'API_FALLBACK'
    status: text('status').notNull(), // 'SUCCESS' | 'FAILURE' | 'PARTIAL'
    recordsProcessed: integer('records_processed').default(0),
    recordsReturned: integer('records_returned'), // rows the source sent back; NULL when the read threw
    recordsFailed: integer('records_failed').default(0),
    durationMs: integer('duration_ms').notNull(),
    errorMessage: text('error_message'),
    errorStack: text('error_stack'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => ({
    createdAtIdx: index('idx_scraper_logs_created_at').on(table.createdAt),
    sourceCreatedAtIdx: index('idx_scraper_logs_source_created_at').on(
      table.source,
      table.createdAt
    ),
    statusIdx: index('idx_scraper_logs_status').on(table.status),
  })
);

// ==================== TABLE 12b: SCRAPER_STEPS (T-340 post-scrape step ledger) ====================
// A NEW table, deliberately NOT reusing scraper_logs above: scraper_logs'
// `source` column is a SOURCE name (NSE/BSE/API_FALLBACK/...) and its
// `status` enum (SUCCESS/FAILURE/PARTIAL) has no 'skipped' state, so a
// post-scrape step (statusUpdate, registrarReresolve, ...) skipped for a
// documented reason (e.g. ADMIN_API_TOKEN unset, outside a cadence window)
// cannot be represented without either overloading `source` with non-source
// values or losing the reason entirely. See the T-340 PR body for the full
// "why a new table" rationale.
export const scraperSteps = pgTable(
  'scraper_steps',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    cycleId: uuid('cycle_id').notNull(), // one value per `--source=all` run, links every step of that cycle
    step: text('step').notNull(), // one of scraper/src/index.ts's exported STEP_NAMES
    status: text('status').notNull(), // 'ok' | 'skipped' | 'failed'; 'running' on a `job:<name>` row (job-run-record.ts) not ended yet
    reason: text('reason'), // required when status='skipped'; the failure message when status='failed'
    durationMs: integer('duration_ms').notNull(),
    // #698: what launched the run that wrote this row - 'schedule' (a cron
    // wake), 'deploy' (the deploy's pm2 start) or 'unknown'. Set from the
    // wake wrapper's SCRAPER_WAKE_TRIGGER. NULL on rows written before the
    // column existed. scripts/assert-repair-held.mjs counts only 'schedule'.
    trigger: text('trigger'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => ({
    createdAtIdx: index('idx_scraper_steps_created_at').on(table.createdAt),
    stepCreatedAtIdx: index('idx_scraper_steps_step_created_at').on(
      table.step,
      table.createdAt
    ),
    cycleIdIdx: index('idx_scraper_steps_cycle_id').on(table.cycleId),
  })
);

// ==================== TABLE 13: EXTRACTION_LOGS (DRHP PDF Extraction Tracking) ====================

export const extractionLogs = pgTable(
  'extraction_logs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ipoId: uuid('ipo_id').references(() => ipos.id, { onDelete: 'cascade' }),
    companyName: varchar('company_name', { length: 255 }).notNull(),

    // File Information
    fileName: varchar('file_name', { length: 255 }).notNull(),
    filePath: varchar('file_path', { length: 500 }),
    fileSize: integer('file_size'), // in bytes
    totalPages: integer('total_pages'),

    // Extraction Status
    status: extractionStatusEnum('status').notNull().default('PENDING'),
    extractorVersion: varchar('extractor_version', { length: 20 }),
    extractionMethod: varchar('extraction_method', { length: 50 }), // 'pdfplumber', 'pymupdf4llm', 'manual'

    // Extracted Data Summary
    fieldsExtracted: integer('fields_extracted').default(0),
    totalFields: integer('total_fields').default(16),
    extractedData: jsonb('extracted_data'), // JSON of extracted financial data

    // Quality Metrics
    confidenceScore: integer('confidence_score'), // 0-100
    confidenceLevel: confidenceLevelEnum('confidence_level'),
    dataIssues: jsonb('data_issues').$type<string[]>(), // Array of detected issues

    // Processing Metrics
    durationMs: integer('duration_ms'),
    plPageNumber: integer('pl_page_number'), // Page where P&L was found
    tablesProcessed: integer('tables_processed'),
    unitDetected: varchar('unit_detected', { length: 20 }), // 'lakhs', 'crores', 'millions'

    // Error Tracking
    errorMessage: text('error_message'),
    errorStack: text('error_stack'),
    failureReason: text('failure_reason'),

    // Admin Metadata
    uploadedBy: varchar('uploaded_by', { length: 255 }), // Admin username
    reviewedBy: varchar('reviewed_by', { length: 255 }),
    reviewNotes: text('review_notes'),
    isVerified: boolean('is_verified').default(false),

    // Timestamps
    createdAt: timestamp('created_at').defaultNow().notNull(),
    processedAt: timestamp('processed_at'),
    reviewedAt: timestamp('reviewed_at'),
  },
  (table) => ({
    ipoIdIdx: index('idx_extraction_logs_ipo_id').on(table.ipoId),
    statusIdx: index('idx_extraction_logs_status').on(table.status),
    createdAtIdx: index('idx_extraction_logs_created_at').on(table.createdAt),
    confidenceLevelIdx: index('idx_extraction_logs_confidence').on(table.confidenceLevel),
    companyNameIdx: index('idx_extraction_logs_company').on(table.companyName),
  })
);

// ==================== TABLE 14: IPO_REVIEWS (One-to-Many) ====================

export const ipoReviews = pgTable(
  'ipo_reviews',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    reviewTitle: varchar('review_title', { length: 500 }).notNull(),
    author: varchar('author', { length: 255 }).notNull(),
    recommendation: reviewRecommendationEnum('recommendation').notNull(),
    ipoId: uuid('ipo_id')
      .notNull()
      .references(() => ipos.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    publishedDate: timestamp('published_date').notNull(),
    year: integer('year').notNull(),
    segment: segmentEnum('segment').notNull(), // Changed from category to segment
    reviewUrl: text('review_url'),
    reviewContent: text('review_content'),
    // Moderation fields (Story 11.16)
    isApproved: boolean('is_approved').default(false).notNull(),
    moderatedBy: varchar('moderated_by', { length: 255 }),
    moderatedAt: timestamp('moderated_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => ({
    ipoIdIdx: index('idx_ipo_reviews_ipo_id').on(table.ipoId),
    yearIdx: index('idx_ipo_reviews_year').on(table.year),
    segmentIdx: index('idx_ipo_reviews_segment').on(table.segment),
    segmentYearPublishedIdx: index('idx_ipo_reviews_segment_year_published').on(
      table.segment,
      table.year,
      table.publishedDate
    ),
    approvedIdx: index('idx_ipo_reviews_approved').on(table.isApproved, table.ipoId),
  })
);

// ==================== TABLE 14: IPO_SCORES (One-to-One) ====================

export const ipoScores = pgTable('ipo_scores', {
  id: uuid('id').primaryKey().defaultRandom(),
  ipoId: uuid('ipo_id')
    .notNull()
    .unique()
    .references(() => ipos.id, { onDelete: 'cascade' }),

  // Score components (each 0-25, total 0-100)
  totalScore: integer('total_score').notNull(), // 0-100
  fundamentalScore: integer('fundamental_score').notNull(), // 0-25
  sentimentScore: integer('sentiment_score').notNull(), // 0-25
  subscriptionScore: integer('subscription_score').notNull(), // 0-25
  sectorScore: integer('sector_score').notNull(), // 0-25

  // Verdict and confidence
  verdict: ipoVerdictEnum('verdict').notNull(),
  confidence: confidenceLevelEnum('confidence').notNull(),
  reasoning: text('reasoning'),

  // Metadata
  calculatedAt: timestamp('calculated_at').defaultNow().notNull(),
  algorithmVersion: varchar('algorithm_version', { length: 50 }).notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// ==================== TABLE 16: IPO_DETAILS (One-to-One) ====================

export const ipoDetails = pgTable(
  'ipo_details',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ipoId: uuid('ipo_id')
      .notNull()
      .unique()
      .references(() => ipos.id, { onDelete: 'cascade' }),

    // Issue structure fields (Story 4.11)
    issueType: issueTypeEnum('issue_type'),
    // in INR RUPEES (same convention as ipos.issue_size, which fresh+ofs sum to;
    // render via formatIssueSizeCrores). GitHub #8 — unit consistency.
    // T-504/#402: widened 12,2 -> 18,2 (matches every other rupee-amount
    // column in this schema, e.g. financial_data.revenue) after Rentomojo's
    // real Rs 1,255.567 Cr offer overflowed numeric(12,2)'s Rs 999.99 Cr cap
    // on every scraper cycle (staging + prod, code 22003).
    freshIssue: numeric('fresh_issue', { precision: 18, scale: 2 }),
    ofsIssue: numeric('ofs_issue', { precision: 18, scale: 2 }),
    cutOffPrice: numeric('cut_off_price', { precision: 10, scale: 2 }),
    minInvestment: numeric('min_investment', { precision: 18, scale: 2 }),
    registrarLink: varchar('registrar_link', { length: 500 }),

    // Other fields
    isin: varchar('isin', { length: 12 }),
    faceValue: numeric('face_value', { precision: 10, scale: 2 }),
    basisOfAllotmentDate: date('basis_of_allotment_date'),
    initiationOfRefundsDate: date('initiation_of_refunds_date'),
    creditOfSharesDate: date('credit_of_shares_date'),
    leadManagers: text('lead_managers').array(),
    // E-lm-combined-track-record (D88): the one figure an advert prints for ALL its lead managers
    // together: {issues, closedBelow, period, quote, page}. Per-manager rows are in brlm_track_record.
    leadManagersCombinedRecord: jsonb('lead_managers_combined_record'),
    exchanges: text('exchanges').array(),
    companyDescription: text('company_description'),
    dataSource: varchar('data_source', { length: 50 }).notNull(),
    lastVerifiedAt: timestamp('last_verified_at'),

    // Company Contact Information (Story 11.14)
    companyAddress: text('company_address'),
    companyPhone: varchar('company_phone', { length: 50 }),
    companyEmail: varchar('company_email', { length: 255 }),
    companyCity: varchar('company_city', { length: 100 }),
    companyState: varchar('company_state', { length: 100 }),
    companyPincode: varchar('company_pincode', { length: 10 }),
    complianceOfficer: varchar('compliance_officer', { length: 255 }),
    complianceOfficerPhone: varchar('compliance_officer_phone', { length: 50 }),
    complianceOfficerEmail: varchar('compliance_officer_email', { length: 255 }),

    // Category Reservation (Story 11.15)
    qibSharesOffered: bigint('qib_shares_offered', { mode: 'number' }),
    niiSharesOffered: bigint('nii_shares_offered', { mode: 'number' }),
    retailSharesOffered: bigint('retail_shares_offered', { mode: 'number' }),
    retailMaxAllottees: integer('retail_max_allottees'),
    employeeSharesOffered: bigint('employee_shares_offered', { mode: 'number' }),
    anchorSharesOffered: bigint('anchor_shares_offered', { mode: 'number' }),

    // NEW NSE FIELDS - Phase 1 (High Priority)
    upiCutoffTime: varchar('upi_cutoff_time', { length: 50 }), // "5:00 PM on last day"
    maxRetailSubscription: numeric('max_retail_subscription', { precision: 18, scale: 2 }), // 200000.00
    maxEmployeeSubscription: numeric('max_employee_subscription', { precision: 18, scale: 2 }), // 500000.00
    employeeDiscount: numeric('employee_discount', { precision: 10, scale: 2 }), // 69.00
    sponsorBanks: text('sponsor_banks').array(), // ["ICICI Bank", "Kotak Mahindra Bank"]

    // NEW NSE FIELDS - Phase 2 (Medium Priority)
    tickSize: numeric('tick_size', { precision: 10, scale: 2 }), // 1.00
    ipoMarketTimings: varchar('ipo_market_timings', { length: 50 }), // "10:00 AM - 5:00 PM"
    categoryDetails: jsonb('category_details'), // Category codes object
    subCategoriesUpi: text('sub_categories_upi').array(), // ["IND", "EMP"]

    // NEW NSE FIELDS - Phase 3 (Low Priority)
    remarks: text('remarks'), // IPO-specific notices
    eFormLink: varchar('e_form_link', { length: 500 }),
    scsbBranchesLink: varchar('scsb_branches_link', { length: 500 }),
    graphLogicPdfLink: varchar('graph_logic_pdf_link', { length: 500 }),

    // Educational resources
    videoLinkUPI: varchar('video_link_upi', { length: 500 }),
    videoLinkBHIM: varchar('video_link_bhim', { length: 500 }),
    mobileAppsUPILink: varchar('mobile_apps_upi_link', { length: 500 }),

    // T-428 WP C-1: price-band-ad fields (docs/reviews/price-band-ad-field-inventory.md).
    // designatedExchange stays a plain varchar (not an enum) — the DoD did not specify
    // an enum for it and the ad copy is free text (e.g. "BSE" vs "BSE Limited").
    designatedExchange: varchar('designated_exchange', { length: 10 }),
    lotMultiple: integer('lot_multiple'),
    allocationPct: jsonb('allocation_pct'),
    preIpoPlacement: boolean('pre_ipo_placement'),

    // W-88 (migration 0049): price-band-advertisement facts with no prior home.
    // bidWindows is [{activity, window}] - the per-investor-class clock windows
    // the ad prints under "Submission of Bids (other than Bids from Anchor
    // Investors)". Deliberately NOT ipoMarketTimings, which is a varchar(50)
    // the NSE API scraper fills with the exchange's trading hours.
    bidWindows: jsonb('bid_windows'),
    // The AGGREGATE promoter holding; promoters.shares_held is per promoter.
    promoterSharesHeld: bigint('promoter_shares_held', { mode: 'number' }),
    // The SEBI ICDR regulation the book-building offer is made under, as cited
    // by the ad, e.g. "Regulation 6(1)".
    sebiRegulationCited: varchar('sebi_regulation_cited', { length: 32 }),
    // [{summary}] - promoter/promoter-group share transactions of 1% or more
    // since the DRHP. An EMPTY array means the ad states there were none, which
    // is an answer; null means the ad does not carry the statement.
    promoterGroupTransactionsSinceDrhp: jsonb('promoter_group_transactions_since_drhp'),

    // Write path (spec fields 2, 9, 13, 15).
    refundDateIsActual: boolean('refund_date_is_actual'),
    creditDateIsActual: boolean('credit_date_is_actual'),
    sharesPreIssue: bigint('shares_pre_issue', { mode: 'number' }),
    sharesPostIssue: bigint('shares_post_issue', { mode: 'number' }),
    // The "Net Offer" row the offer document prints (OD-364).
    netOfferShares: bigint('net_offer_shares', { mode: 'number' }),
    marketMakerName: varchar('market_maker_name', { length: 255 }),
    marketMakerShares: bigint('market_maker_shares', { mode: 'number' }),
    competitiveStrengths: jsonb('competitive_strengths').$type<string[]>(),

    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => ({
    ipoIdIdx: index('idx_ipo_details_ipo_id').on(table.ipoId),
    dataSourceIdx: index('idx_ipo_details_data_source').on(table.dataSource),
    isinIdx: index('idx_ipo_details_isin').on(table.isin),

    // NOTE: Timeline date validation is enforced at the application level
    // (in seed script, repositories, and scrapers) rather than database constraints.
    // PostgreSQL doesn't support CHECK constraints with subqueries referencing other tables.
    //
    // Business Rules:
    //   - Timeline dates must be >= close_date
    //   - Timeline dates must be <= close_date + 30 days
    //   - Standard: basis (+2d), refunds (+4d), credit (+6d) after close_date
    //
    // Implementation:
    //   - Utility: web/lib/validation/timeline-dates.ts
    //   - Documentation: docs/16-database/TIMELINE_DATE_BUSINESS_RULES.md
    //   - Seed Script: web/scripts/seed-database.ts (lines 840-848)
  })
);

// ==================== TABLE 17: FIELD_PROTECTION_METADATA (Manual Data Management) ====================

export const fieldProtectionMetadata = pgTable(
  'field_protection_metadata',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tableName: varchar('table_name', { length: 100 }).notNull(),
    fieldName: varchar('field_name', { length: 100 }).notNull(),
    ipoId: uuid('ipo_id')
      .notNull()
      .references(() => ipos.id, { onDelete: 'cascade' }),

    // Protection flags
    isProtected: boolean('is_protected').default(false).notNull(),
    autoProtected: boolean('auto_protected').default(false).notNull(), // Auto-locked after manual edit
    isPermanent: boolean('is_permanent').default(false).notNull(), // Permanent protection (never auto-remove)

    // Manual edit tracking
    manuallyEditedAt: timestamp('manually_edited_at'),
    manuallyEditedBy: varchar('manually_edited_by', { length: 255 }),
    editNote: text('edit_note'), // Admin note explaining the edit

    // Metadata
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => ({
    ipoIdIdx: index('idx_field_protection_ipo_id').on(table.ipoId),
    tableNameIdx: index('idx_field_protection_table_name').on(table.tableName),
    isProtectedIdx: index('idx_field_protection_is_protected').on(table.isProtected),

    // Composite unique constraint: one protection record per (table + field + IPO)
    uniqueFieldPerIpo: unique('unique_field_per_ipo').on(
      table.tableName,
      table.fieldName,
      table.ipoId
    ),
  })
);

// ==================== TABLE 18: ADMIN_SETTINGS (Configuration) ====================

export const adminSettings = pgTable(
  'admin_settings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    settingKey: varchar('setting_key', { length: 100 }).notNull().unique(),
    settingValue: text('setting_value'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => ({
    settingKeyIdx: index('idx_admin_settings_key').on(table.settingKey),
  })
);

// ==================== TABLE 19: ANCHOR_INVESTORS (One-to-One) ====================

export const anchorInvestors = pgTable(
  'anchor_investors',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ipoId: uuid('ipo_id')
      .notNull()
      .references(() => ipos.id, { onDelete: 'cascade' }),
    bidDate: date('bid_date').notNull(),
    totalSharesOffered: bigint('total_shares_offered', { mode: 'number' }).notNull(),
    // T-504/#402: widened 12,2 -> 18,2 — a large anchor book (e.g. an
    // LIC-sized IPO) can raise well over Rs 999.99 Cr from anchors alone.
    totalAmountRaised: numeric('total_amount_raised', { precision: 18, scale: 2 }).notNull(),
    // Null when the source prints no count (the Chittorgarh fill); the exchange report always gives one.
    anchorInvestorsCount: integer('anchor_investors_count'),
    // Not a source of truth: the web computes both from ipos.allotment_date at read time.
    lockIn50PercentDate: date('lock_in_50_percent_date'),
    lockInRemainingDate: date('lock_in_remaining_date'),
    investorList: jsonb('investor_list').$type<IndividualInvestor[]>(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => ({
    ipoIdIdx: index('idx_anchor_investors_ipo_id').on(table.ipoId),
    bidDateIdx: index('idx_anchor_investors_bid_date').on(table.bidDate),
  })
);

export interface IndividualInvestor {
  name: string;
  type: string; // e.g., "Mutual Fund", "FII", "Insurance"
  shares: number;
  amount: number; // in ₹ Crores
  percentOfIssue: number;
}

export interface IPOObjective {
  sno: number;                  // Serial number (1, 2, 3...)
  description: string;          // Objective description
  amount: number | null;        // Amount in crores (null for unallocated)
  basis?: 'table';              // OD-325: read from the offer document's ruled objects table
}

// ==================== TABLE 20: AUDIT_LOGS ====================
// Activity audit log for admin actions (immutable)

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: uuid('id').primaryKey().defaultRandom(),

    // Timestamp
    timestamp: timestamp('timestamp').defaultNow().notNull(),

    // Admin identity
    adminUser: varchar('admin_user', { length: 255 }).notNull(),

    // Action information
    actionType: varchar('action_type', { length: 100 }).notNull(), // Field Updated, IPO Locked, Protection Enabled, etc.

    // Related IPO (nullable - some actions may not be IPO-specific)
    ipoId: uuid('ipo_id').references(() => ipos.id, { onDelete: 'set null' }),

    // Field-level information
    tableName: varchar('table_name', { length: 100 }),
    fieldName: varchar('field_name', { length: 100 }),
    oldValue: text('old_value'),
    newValue: text('new_value'),

    // Additional context
    details: jsonb('details'), // Structured data about the action

    // Request metadata
    ipAddress: varchar('ip_address', { length: 45 }), // IPv4 max 15, IPv6 max 45
    userAgent: text('user_agent'),

    // Execution status
    success: boolean('success').default(true).notNull(),
    errorMessage: text('error_message'),

    // Created timestamp (immutable)
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => ({
    // Performance indexes for filtering
    timestampIdx: index('idx_audit_logs_timestamp').on(table.timestamp.desc()),
    adminUserIdx: index('idx_audit_logs_admin_user').on(table.adminUser),
    ipoIdIdx: index('idx_audit_logs_ipo_id').on(table.ipoId),
    actionTypeIdx: index('idx_audit_logs_action_type').on(table.actionType),

    // Composite index for common query patterns
    timestampAdminIdx: index('idx_audit_logs_timestamp_admin').on(
      table.timestamp.desc(),
      table.adminUser
    ),
  })
);

// ==================== TABLE 21: FIELD_SOURCES (Phase 0: Data Flow Architecture) ====================
// Tracks which scraper source provided each field value for audit trail

export const fieldSources = pgTable(
  'field_sources',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ipoId: uuid('ipo_id')
      .notNull()
      .references(() => ipos.id, { onDelete: 'cascade' }),
    tableName: varchar('table_name', { length: 100 }).notNull(), // e.g., 'ipos', 'financial_data'
    // Natural key of the row within tableName. '' for every table with exactly one row per
    // IPO (ipos, ipo_details, anchor_investors, financial_data). Non-empty for tables that
    // can hold multiple rows per IPO (e.g. financial_statements: '2024:RESTATED'). Never
    // null — a nullable column can't sit inside a unique constraint the way an empty string
    // can (two NULLs are not equal under a unique index; two '' are), which is exactly why
    // '' is the singleton sentinel, not null.
    rowKey: varchar('row_key', { length: 200 }).notNull().default(''),
    fieldName: varchar('field_name', { length: 100 }).notNull(), // e.g., 'issueSize', 'revenue_fy2024'

    // Source tracking
    source: scraperSourceEnum('source').notNull(), // ADMIN|DRHP|NSE|BSE|etc.
    confidence: integer('confidence').default(100).notNull(), // 0-100 (data quality score)

    // Change history
    previousValue: text('previous_value'), // Previous value (JSON stringified if needed)
    previousSource: scraperSourceEnum('previous_source'), // What source provided previous value

    // Data lineage (structured metadata)
    dataLineage: jsonb('data_lineage'), // {method: 'API'|'SCRAPE', endpoint: '/xyz', confidence: 95}

    // S2 (docs/design/s2-witnesses-plan.md): the OTHER answers seen for this field, besides
    // the winning source/value above. jsonb, not a row per witness, because
    // unique_field_source_per_ipo below makes one row per (ipo, table, rowKey, field) BY
    // CONSTRUCTION — a witness table would need to widen or drop that constraint, which is
    // exactly the guarantee S2 was written to keep. Shape: [{source, value, at, docType?}].
    witnesses: jsonb('witnesses'),
    // S2: the consensus verdict for this field — CONFIRMED | DISPUTED | UNCONFIRMED |
    // SINGLE_SOURCE | NO_WITNESS. Nullable: every row written before this slice predates the
    // model, and a NOT NULL default would assert a verdict nothing computed for them.
    verdict: varchar('verdict', { length: 16 }),

    // Timestamps
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
    updatedBy: varchar('updated_by', { length: 255 }), // Admin username or 'SYSTEM'
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => ({
    // Performance indexes
    ipoIdIdx: index('idx_field_sources_ipo_id').on(table.ipoId),
    tableNameIdx: index('idx_field_sources_table_name').on(table.tableName),
    fieldNameIdx: index('idx_field_sources_field_name').on(table.fieldName),
    sourceIdx: index('idx_field_sources_source').on(table.source),

    // Composite index for common queries — WIDENED to include rowKey (was ipoId, tableName,
    // fieldName): two child rows of the same table (e.g. two fiscal years) each need their
    // own provenance-lookup path.
    ipoTableFieldIdx: index('idx_field_sources_ipo_table_field').on(
      table.ipoId,
      table.tableName,
      table.rowKey,
      table.fieldName
    ),

    // Unique constraint: one source record per field per ROW per IPO. Widened from
    // (ipoId, tableName, fieldName) in item 1 slice s18 — under the 3-column key, two rows
    // of one child table (two fiscal years, two promoters) writing the same field for one
    // IPO collided, and trackFieldUpdate's ON CONFLICT `set` clause replaced source,
    // confidence and dataLineage: row B destroyed row A's provenance. Adding a column to a
    // unique key strictly WEAKENS it, so no existing row can violate the widened form.
    // The repository's ON CONFLICT target must stay in lockstep with this list — a mismatch
    // is Postgres 42P10 on the first write, not a silent bug.
    uniqueFieldPerIpo: unique('unique_field_source_per_ipo').on(
      table.ipoId,
      table.tableName,
      table.rowKey,
      table.fieldName
    ),
  })
);

// ==================== WRITE PATH TABLES (W2; designlog D7, D8, D34, D37) ====================
// Nothing writes to these yet: the write-path gate fills them in shadow mode (W6) and enforces
// later (W12). Rows here never change what readers see.

// D34, D8: ONE row per source document or page per IPO, holding that source's LATEST answer only
// (no versions, no change log, D10). `fields` is the JSON block {fieldName: {status, value, quote,
// page | pageLink, errorCode}} validated by packages/shared/src/write-path before it is saved
// (D35, D36); lists are values inside the block. Unique per (ipo, source type, link): a corrigendum
// has its own link, so several documents of one type per IPO are separate rows.
export const ipoSourceRows = pgTable(
  'ipo_source_rows',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ipoId: uuid('ipo_id')
      .notNull()
      .references(() => ipos.id, { onDelete: 'cascade' }),
    // D35 list; LEGACY is the kept copy of a pre-gate stored value (D23). A CHECK, not a pg enum,
    // so a new source type is a one-line migration, not an ALTER TYPE.
    sourceType: varchar('source_type', { length: 20 }).notNull(),
    link: text('link').notNull(),
    // Filing / published date; NULL only with dateUnknown = true (D19: unknown date + disagreement
    // = Awaited + flag, so "unknown" must be explicit, never a silent NULL).
    publishedDate: date('published_date'),
    dateUnknown: boolean('date_unknown').notNull().default(false),
    // sha256 hex of the file; documents only (DRHP, RHP, advert, corrigendum, addendum, prospectus, anchor).
    fingerprint: varchar('fingerprint', { length: 128 }),
    // CIN printed on the document cover, checked against the IPO's CIN (D12, Kanohar case).
    coverCin: varchar('cover_cin', { length: 21 }),
    readAt: timestamp('read_at').notNull(), // UTC, converted to IST at the edge (ist-timezone rule)
    // Whole-source outcome; per-field outcomes live in `fields` (D25).
    readStatus: varchar('read_status', { length: 10 }).notNull(),
    fields: jsonb('fields').notNull().default(sql`'{}'::jsonb`),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => ({
    ipoIdx: index('idx_ipo_source_rows_ipo').on(table.ipoId),
    uniqueSourcePerIpo: unique('unique_ipo_source_row').on(table.ipoId, table.sourceType, table.link),
    sourceTypeCheck: check(
      'ipo_source_rows_source_type_check',
      sql`${table.sourceType} IN ('NSE','BSE','DRHP','RHP','ADVERT','CORRIGENDUM','ADDENDUM','PROSPECTUS','ANCHOR_REPORT','CHITTORGARH','ADMIN','LEGACY')`
    ),
    readStatusCheck: check('ipo_source_rows_read_status_check', sql`${table.readStatus} IN ('OK','PARTIAL','FAILED')`),
    dateOrUnknownCheck: check(
      'ipo_source_rows_date_or_unknown_check',
      sql`${table.publishedDate} IS NOT NULL OR ${table.dateUnknown}`
    ),
    documentFingerprintCheck: check(
      'ipo_source_rows_document_fingerprint_check',
      sql`${table.sourceType} NOT IN ('DRHP','RHP','ADVERT','CORRIGENDUM','ADDENDUM','PROSPECTUS','ANCHOR_REPORT') OR ${table.fingerprint} IS NOT NULL`
    ),
  })
);

// D7: which source row won each final field, and why. One row per (ipo, table, rowKey, field),
// latest decision only (D8, D10); same key shape as field_sources so the two line up. Not a column
// per field on ipos/ipo_details: that would widen two hot tables by ~100 columns.
export const ipoFieldWinners = pgTable(
  'ipo_field_winners',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ipoId: uuid('ipo_id')
      .notNull()
      .references(() => ipos.id, { onDelete: 'cascade' }),
    tableName: varchar('table_name', { length: 100 }).notNull(),
    rowKey: varchar('row_key', { length: 200 }).notNull().default(''),
    fieldName: varchar('field_name', { length: 100 }).notNull(),
    // NULL when the shown value has no source row yet (rows written before the gate exists).
    winnerSourceRowId: uuid('winner_source_row_id').references(() => ipoSourceRows.id, { onDelete: 'set null' }),
    // Rule set that decided it (D9): NSE_MAINBOARD | BSE_MAINBOARD | NSE_SME | BSE_SME.
    ruleSet: varchar('rule_set', { length: 20 }),
    // Why it won, in a stable code: RANK (D26/D28/D29), SIZE_EXCEPTION (D30), ADMIN (D13),
    // OVERRIDE (D31), SANITY_FALLBACK (D14), TIE_DATE (D19), LEGACY_CONFIRMED (D23).
    reasonCode: varchar('reason_code', { length: 30 }).notNull(),
    reasonText: text('reason_text'),
    decidedAt: timestamp('decided_at').defaultNow().notNull(),
  },
  (table) => ({
    uniqueWinnerPerField: unique('unique_ipo_field_winner').on(
      table.ipoId,
      table.tableName,
      table.rowKey,
      table.fieldName
    ),
    winnerSourceRowIdx: index('idx_ipo_field_winners_source_row').on(table.winnerSourceRowId),
  })
);

// D31 (coordinator clarification 18 Dec 2026 02:12 IST): a deliberate admin DECISION for ONE field of
// ONE IPO (a group action writes one row per IPO). It holds no value: an admin value is an ADMIN
// source row (D13, ipo_source_rows), referenced here, so a fact has one home. SOURCE_ORDER = for this
// IPO and field, rank these source types in this order. Latest only (D10). The resolver (W6) reads
// these rows; until then they change nothing readers see. Rule-set edits never write here and never
// touch past IPOs (D22).
export const ipoFieldOverrides = pgTable(
  'ipo_field_overrides',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ipoId: uuid('ipo_id')
      .notNull()
      .references(() => ipos.id, { onDelete: 'cascade' }),
    tableName: varchar('table_name', { length: 100 }).notNull(),
    rowKey: varchar('row_key', { length: 200 }).notNull().default(''),
    fieldName: varchar('field_name', { length: 100 }).notNull(),
    // ADMIN_WINS (the ADMIN source row below wins this field) | SOURCE_ORDER (rank `source_order`).
    decision: varchar('decision', { length: 20 }).notNull(),
    sourceOrder: jsonb('source_order'),
    adminSourceRowId: uuid('admin_source_row_id').references(() => ipoSourceRows.id, { onDelete: 'set null' }),
    reason: text('reason').notNull(),
    createdBy: varchar('created_by', { length: 100 }).notNull(),
    // Same id on every row saved by one group action; NULL for a single-IPO save.
    batchId: uuid('batch_id'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => ({
    uniqueOverridePerField: unique('unique_ipo_field_override').on(
      table.ipoId,
      table.tableName,
      table.rowKey,
      table.fieldName
    ),
    fieldIdx: index('idx_ipo_field_overrides_field').on(table.tableName, table.fieldName),
    decisionCheck: check(
      'ipo_field_overrides_decision_check',
      sql`(${table.decision} = 'ADMIN_WINS' AND ${table.sourceOrder} IS NULL) OR (${table.decision} = 'SOURCE_ORDER' AND ${table.sourceOrder} IS NOT NULL AND ${table.adminSourceRowId} IS NULL)`
    ),
  })
);

// D31: the record of a rank-rule-set change (who, when, why, old order vs new order). One row per
// change; the table itself holds the current rules (W5b) and is not touched here.
export const writePathRuleChanges = pgTable(
  'write_path_rule_changes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ruleSet: varchar('rule_set', { length: 20 }).notNull(),
    fieldGroup: varchar('field_group', { length: 40 }),
    reason: text('reason').notNull(),
    changedBy: varchar('changed_by', { length: 100 }).notNull(),
    oldOrder: jsonb('old_order').notNull(),
    newOrder: jsonb('new_order').notNull(),
    changedAt: timestamp('changed_at').defaultNow().notNull(),
  },
  (table) => ({
    ruleSetIdx: index('idx_write_path_rule_changes_set').on(table.ruleSet, table.changedAt),
  })
);

// D6/D31/W5b: the rank rules, one row per rule set and field group, same table on prod and staging (D3).
// `tiers` is the ordered list of tiers, best first; each tier is a list of source types of equal rank.
// Rows are seeded by the migration; an admin edit (W10c) updates a row and writes write_path_rule_changes.
export const writePathRankRules = pgTable(
  'write_path_rank_rules',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ruleSet: varchar('rule_set', { length: 20 }).notNull(),
    fieldGroup: varchar('field_group', { length: 40 }).notNull(),
    tiers: jsonb('tiers').notNull(),
    updatedBy: varchar('updated_by', { length: 100 }).notNull().default('seed'),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => ({
    uniqueRuleSetGroup: unique('unique_write_path_rank_rule').on(table.ruleSet, table.fieldGroup),
  })
);

// Write path new page fields (spec rows 3, 8, 11, 23; D57): one child table per repeating shape.
// Every row carries the source row that won it. Nothing writes them until a reader goes through
// the registry in write-path/new-field-registry.ts.
export const ipoReservation = pgTable(
  'ipo_reservation',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ipoId: uuid('ipo_id')
      .notNull()
      .references(() => ipos.id, { onDelete: 'cascade' }),
    category: varchar('category', { length: 40 }).notNull(),
    shares: bigint('shares', { mode: 'number' }),
    pctNetOffer: numeric('pct_net_offer', { precision: 6, scale: 2 }),
    pctTotalIssue: numeric('pct_total_issue', { precision: 6, scale: 2 }),
    maxAllottees: integer('max_allottees'),
    sourceRowId: uuid('source_row_id').references(() => ipoSourceRows.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => ({
    uniqueRow: unique('unique_ipo_reservation_category').on(table.ipoId, table.category),
  })
);

export const ipoShareholding = pgTable(
  'ipo_shareholding',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ipoId: uuid('ipo_id')
      .notNull()
      .references(() => ipos.id, { onDelete: 'cascade' }),
    holderClass: varchar('holder_class', { length: 100 }).notNull(),
    sharesPre: bigint('shares_pre', { mode: 'number' }),
    pctPre: numeric('pct_pre', { precision: 6, scale: 2 }),
    sharesPost: bigint('shares_post', { mode: 'number' }),
    pctPost: numeric('pct_post', { precision: 6, scale: 2 }),
    sourceRowId: uuid('source_row_id').references(() => ipoSourceRows.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => ({
    uniqueRow: unique('unique_ipo_shareholding_holder').on(table.ipoId, table.holderClass),
  })
);

export const ipoKpis = pgTable(
  'ipo_kpis',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ipoId: uuid('ipo_id')
      .notNull()
      .references(() => ipos.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 100 }).notNull(),
    periodLabel: varchar('period_label', { length: 20 }).notNull(),
    periodEnd: date('period_end'),
    value: numeric('value', { precision: 18, scale: 4 }).notNull(),
    unit: varchar('unit', { length: 20 }).notNull(),
    sourceRowId: uuid('source_row_id').references(() => ipoSourceRows.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => ({
    uniqueRow: unique('unique_ipo_kpis_name_period').on(table.ipoId, table.name, table.periodLabel),
  })
);

export const ipoSellingShareholders = pgTable(
  'ipo_selling_shareholders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ipoId: uuid('ipo_id')
      .notNull()
      .references(() => ipos.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 255 }).notNull(),
    normalizedName: varchar('normalized_name', { length: 255 }).notNull(),
    holderType: varchar('holder_type', { length: 40 }),
    sharesOffered: bigint('shares_offered', { mode: 'number' }),
    amountInr: numeric('amount_inr', { precision: 18, scale: 2 }),
    sourceRowId: uuid('source_row_id').references(() => ipoSourceRows.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => ({
    uniqueRow: unique('unique_ipo_selling_shareholders_name').on(table.ipoId, table.normalizedName),
  })
);

// D37: regulatory limits as dated rows, never in code. `verified` = read from primary text (SEBI
// ICDR, SEBI circular); only verified rows may REJECT a value, unverified rows only FLAG.
// A limit that changes gets a NEW row with a later effective_from; the old row gets an effective_to.
export const regulatoryLimits = pgTable(
  'regulatory_limits',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ruleKey: varchar('rule_key', { length: 80 }).notNull(),
    // ALL | MAINBOARD | SME (a NOT NULL sentinel so the unique key below works; NULLs never collide).
    segment: varchar('segment', { length: 10 }).notNull().default('ALL'),
    value: jsonb('value').notNull(), // e.g. {"min_lots":2,"min_value_inr":200000}
    // NULL = in force in the text read, start date not verified from primary text. Never guessed.
    effectiveFrom: date('effective_from'),
    effectiveTo: date('effective_to'),
    verified: boolean('verified').notNull(),
    source: text('source').notNull(), // regulation or circular number
    sourceUrl: text('source_url'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => ({
    uniqueLimitVersion: uniqueIndex('unique_regulatory_limit_version').on(
      table.ruleKey,
      table.segment,
      sql`coalesce(${table.effectiveFrom}, date '0001-01-01')`
    ),
    segmentCheck: check('regulatory_limits_segment_check', sql`${table.segment} IN ('ALL','MAINBOARD','SME')`),
    rangeCheck: check('regulatory_limits_range_check', sql`${table.effectiveTo} > ${table.effectiveFrom}`),
  })
);

// ==================== FIELD_SOURCES_RETIRED (OD-157, #1166 item 3) ====================
// The source records of a child row that a replacing source set deleted. They are KEPT
// (OD-157) but moved out of field_sources, so no reader of field_sources can read a deleted
// row's provenance as live: retirement is structural, not a filter each reader must remember.
// `record` is the full field_sources row as it stood when retired.

export const fieldSourcesRetired = pgTable(
  'field_sources_retired',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ipoId: uuid('ipo_id')
      .notNull()
      .references(() => ipos.id, { onDelete: 'cascade' }),
    tableName: varchar('table_name', { length: 100 }).notNull(),
    rowKey: varchar('row_key', { length: 200 }).notNull(),
    fieldName: varchar('field_name', { length: 100 }).notNull(),
    source: scraperSourceEnum('source').notNull(),
    record: jsonb('record').notNull(),
    retiredAt: timestamp('retired_at').defaultNow().notNull(),
    retiredReason: text('retired_reason').notNull(),
  },
  (table) => ({
    ipoTableRowIdx: index('idx_field_sources_retired_ipo_table_row').on(
      table.ipoId,
      table.tableName,
      table.rowKey
    ),
  })
);

// ==================== TABLE 22: DATA_CONFLICTS (Phase 0: Data Flow Architecture) ====================
// Logs detected conflicts between scraper sources for admin review

export const dataConflicts = pgTable(
  'data_conflicts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ipoId: uuid('ipo_id')
      .notNull()
      .references(() => ipos.id, { onDelete: 'cascade' }),
    tableName: varchar('table_name', { length: 100 }).notNull(),
    // Same row_key convention as field_sources (see that table's comment) — '' for singleton
    // tables, non-empty natural key for tables with multiple rows per IPO.
    rowKey: varchar('row_key', { length: 200 }).notNull().default(''),
    fieldName: varchar('field_name', { length: 100 }).notNull(),

    // Conflicting sources
    source1: scraperSourceEnum('source1').notNull(), // e.g., NSE
    value1: text('value1'), // Value from source1 (JSON stringified if needed)
    source2: scraperSourceEnum('source2').notNull(), // e.g., BSE
    value2: text('value2'), // Value from source2

    // Resolution
    resolvedSource: scraperSourceEnum('resolved_source'), // Which source won
    resolutionReason: varchar('resolution_reason', { length: 100 }), // SOURCE_PRIORITY|ADMIN_CHOICE|CONFIDENCE_SCORE
    severity: varchar('severity', { length: 20 }).default('INFO').notNull(), // INFO|WARNING|CRITICAL

    // Admin resolution
    adminNote: text('admin_note'), // Admin explanation for manual resolution
    resolvedAt: timestamp('resolved_at'),
    resolvedBy: varchar('resolved_by', { length: 255 }), // 'SYSTEM' or admin username

    // OD-90 (item 9): a CORRIGENDUM SUGGESTION rides in this table as a proposed value against
    // the stored one — value1/source1 = what is stored now (for an E-1 field that IS the
    // exchange value), value2 = what the corrigendum says. All three columns are NULL on every
    // source-vs-source conflict row. `document_id` names the corrigendum the suggestion was read
    // from (the marker that routes the admin's resolve to accept-as-ADMIN / dismiss);
    // `evidence` holds {origin, quote, page, ocr, ocrConfidence, exchangeOwned, storedSource};
    // `suggestion_key` = sha256(document_id|field|quote) makes a re-read of the same document a
    // no-op instead of a duplicate row.
    documentId: uuid('document_id').references(() => documents.id, { onDelete: 'cascade' }),
    evidence: jsonb('evidence'),
    suggestionKey: varchar('suggestion_key', { length: 64 }),

    // Timestamps
    detectedAt: timestamp('detected_at').defaultNow().notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => ({
    // Performance indexes
    ipoIdIdx: index('idx_data_conflicts_ipo_id').on(table.ipoId),
    // OD-90: one suggestion per (document, field, quote). NULL on ordinary conflict rows, and
    // Postgres treats NULLs as distinct, so the constraint never touches them.
    suggestionKeyUnique: unique('unique_data_conflicts_suggestion_key').on(table.suggestionKey),
    fieldNameIdx: index('idx_data_conflicts_field_name').on(table.fieldName),
    severityIdx: index('idx_data_conflicts_severity').on(table.severity),
    detectedAtIdx: index('idx_data_conflicts_detected_at').on(table.detectedAt.desc()),

    // Unresolved conflicts index (most important query)
    unresolvedIdx: index('idx_data_conflicts_unresolved').on(table.resolvedAt)
      .where(isNull(table.resolvedAt)),

    // Composite index for conflict dashboard
    ipoUnresolvedIdx: index('idx_data_conflicts_ipo_unresolved').on(
      table.ipoId,
      table.resolvedAt
    ),

    // Open-conflicts-for-this-row index — no unique constraint exists on this table today so
    // none is added, but the row-scoped lookup needs its own index scan path.
    ipoTableRowIdx: index('idx_data_conflicts_ipo_table_row').on(
      table.ipoId,
      table.tableName,
      table.rowKey
    ),
  })
);

// ==================== TABLE 22b: FIELD_EXTRACTION_FAILURES (OD-21) ====================
// One row per field that a validation rule rejected before it could be
// written. Distinct from `data_conflicts` (which logs two DIFFERENT sources
// disagreeing on a value both consider valid) — this table logs a single
// source's value failing a rule outright, regardless of whether anything
// else disagrees with it.

export const fieldExtractionFailures = pgTable(
  'field_extraction_failures',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ipoId: uuid('ipo_id')
      .notNull()
      .references(() => ipos.id, { onDelete: 'cascade' }),
    tableName: varchar('table_name', { length: 100 }).notNull(),
    fieldName: varchar('field_name', { length: 100 }).notNull(),
    // Item 1's row_key. NOT NULL with an empty-string sentinel, exactly as items 1 and 5 define it
    // (F-78: a nullable row_key would silently break the field_sources join — `NULL = ''` is false).
    rowKey: varchar('row_key', { length: 200 }).notNull().default(''),

    documentId: uuid('document_id').references(() => documents.id, { onDelete: 'set null' }),
    // nullable: a class-T/X/M field (e.g. `status`, real-time subscription
    // numbers) can fail a rule with no document behind the value at all.
    documentSha256: char('document_sha256', { length: 64 }),

    ruleId: varchar('rule_id', { length: 100 }).notNull(), // matches validation-rules.json's `id`
    rankAttempted: scraperSourceEnum('rank_attempted').notNull(), // which source produced the rejected value
    extractedValue: text('extracted_value'), // truncated to 2,000 chars at the write site, never reshaped
    cause: text('cause').notNull(), // plain words — signal-ownership.md R6, never null

    occurredAt: timestamp('occurred_at').defaultNow().notNull(),
    // Set when a later rank (or a later cycle) supplies a value for the SAME
    // (ipoId, tableName, fieldName, rowKey) that passes validation — the row
    // is kept, never deleted, so the history of what was tried is provable.
    resolvedAt: timestamp('resolved_at'),

    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => ({
    ipoIdIdx: index('idx_field_extraction_failures_ipo_id').on(table.ipoId),
    fieldNameIdx: index('idx_field_extraction_failures_field_name').on(table.fieldName),
    ruleIdIdx: index('idx_field_extraction_failures_rule_id').on(table.ruleId),
    unresolvedIdx: index('idx_field_extraction_failures_unresolved')
      .on(table.ipoId, table.tableName, table.fieldName)
      .where(isNull(table.resolvedAt)),
  })
);

// ==================== TABLE 23: IPO_SLUG_REDIRECTS (P3-1, T-278) ====================
// A permanent redirect from a retired IPO slug (name pollution cleanup, dedup merge,
// admin correction) to the IPO's current slug, so an old bookmarked/indexed URL 301s
// instead of 404ing. Looked up by the detail page BEFORE fuzzy fallback (SEO — no
// dead links). One old slug always maps to exactly one IPO; the IPO's live slug is
// read fresh from `ipos.slug` at request time so a redirect chain never goes stale
// if the target is renamed again later.
export const ipoSlugRedirects = pgTable(
  'ipo_slug_redirects',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    oldSlug: varchar('old_slug', { length: 255 }).notNull().unique(),
    ipoId: uuid('ipo_id')
      .notNull()
      .references(() => ipos.id, { onDelete: 'cascade' }),
    reason: varchar('reason', { length: 100 }), // e.g. 'NAME_POLLUTION_CLEANUP', 'DUPLICATE_MERGE'
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => ({
    oldSlugIdx: index('idx_ipo_slug_redirects_old_slug').on(table.oldSlug),
    ipoIdIdx: index('idx_ipo_slug_redirects_ipo_id').on(table.ipoId),
  })
);

// ==================== TABLE 24: IPO_FIELD_PLAN (pull model, design §2.3) ====================
// What the pull loop ASKED for, not only what it got.
//
// `field_sources` records successful writes only, so a field that was never attempted and a
// field that was attempted and failed are indistinguishable in it — both absent. This table is
// the row that separates them: one planned row per (IPO, table, field), written from the RESULT
// of a write, never in parallel with it.
//
// Columns are exactly the list in docs/design/data-sourcing-pull-model.md §2.3. Two notes the
// design leaves implicit and this schema makes explicit:
//   * rank1/2/3_source are varchar, NOT scraper_source. The manifest's SourceCode namespace
//     (DOC, REG, PRICE_BAND_AD, ...) is wider than the scraper_source pgEnum (which has no DOC),
//     and coercing one into the other would silently drop the document rank.
//   * item 5 slice 2 (#618) widened the key to (ipo_id, table_name, row_key, field_name) — the
//     key stated above as (ipo_id, table_name, field_name) collided across fiscal years for
//     financial_statements (both years' `revenue` plan row map to the same key), so this table
//     could not record "FY2023 supplied, FY2024 never printed". row_key is the SAME
//     discriminator field_sources already uses (sentinel '' for singleton tables), not a
//     `fiscal_year` column: Postgres treats NULL as DISTINCT in a UNIQUE constraint, so a
//     nullable fiscal_year would let every non-yearly field insert unlimited duplicate rows.
export const fieldPlanStateEnum = pgEnum('field_plan_state', [
  'PENDING',
  'SUPPLIED',
  'NOT_PRINTED',
  'NOT_AVAILABLE_YET',
  'CHECK_FAILED',
  'EXHAUSTED',
]);

export const ipoFieldPlan = pgTable(
  'ipo_field_plan',
  {
    id: uuid('id').primaryKey().defaultRandom(),

    // ---- the key ----
    ipoId: uuid('ipo_id')
      .notNull()
      .references(() => ipos.id, { onDelete: 'cascade' }),
    tableName: varchar('table_name', { length: 100 }).notNull(),
    // Same discriminator field_sources uses (see SINGLETON_ROW_CHILD_TABLES,
    // scraper/src/services/child-row-keys.ts): '' for a singleton table,
    // the child row's real identity (e.g. a fiscal year) otherwise. NOT a
    // `fiscal_year` column -- Postgres treats NULL as DISTINCT in a UNIQUE
    // constraint, so a nullable fiscal_year would let every non-yearly field
    // (the majority) insert unlimited duplicate rows.
    rowKey: varchar('row_key', { length: 200 }).notNull().default(''),
    fieldName: varchar('field_name', { length: 100 }).notNull(),

    // ---- the ranks, resolved for THIS IPO's type ----
    // An SME-on-BSE IPO never lists NSE here: the manifest keys its rank arrays by
    // MAINBOARD / SME_BSE / SME_NSE and the generator reads the IPO's own key.
    rank1Source: varchar('rank1_source', { length: 32 }),
    rank2Source: varchar('rank2_source', { length: 32 }),
    rank3Source: varchar('rank3_source', { length: 32 }),

    // ---- where the ask stands ----
    state: fieldPlanStateEnum('state').default('PENDING').notNull(),

    // ---- what won, and on what evidence ----
    chosenSource: varchar('chosen_source', { length: 32 }),
    chosenRank: integer('chosen_rank'),
    chosenDocumentId: uuid('chosen_document_id').references(() => documents.id, {
      onDelete: 'set null',
    }),
    chosenDocumentType: varchar('chosen_document_type', { length: 50 }),
    chosenSha256: varchar('chosen_sha256', { length: 64 }),
    chosenPage: integer('chosen_page'),

    // ---- per-field backoff ----
    attempts: integer('attempts').default(0).notNull(),
    lastAttemptAt: timestamp('last_attempt_at'),
    nextDueAt: timestamp('next_due_at'),

    // ---- reclaim of a killed walk's in-flight row (mirrors isStaleInProgress) ----
    claimedAt: timestamp('claimed_at'),
    claimToken: varchar('claim_token', { length: 64 }),

    // S2 (docs/design/s2-witnesses-plan.md): the five verify* columns that used to live here
    // (verify_due_at, verify_state, verify_source, verify_value, disagreement_count) are
    // DROPPED. Measured on staging this session: 13,512/13,512 plan rows had verify_due_at
    // NULL, verify_state/verify_source/verify_value 0/13,512, disagreement_count > 0 in 0
    // rows. No scraper write path ever populated them — the re-read loop that would have
    // (item 9) was never built, and OD-56 supersedes it. Their only reader
    // (web/lib/repositories/ipo-field-plan-repository.ts) is updated in the same change.

    // ---- so the plan is RECONCILED when the manifest changes, never regenerated per cycle ----
    manifestVersion: integer('manifest_version').notNull(),

    // ---- which configuration produced this row's ranks (item 3 slice S1a) ----
    // 'registry:<version>' | 'override:<id>' (S4); null on rows written before this slice.
    policyOrigin: varchar('policy_origin', { length: 64 }),

    // ---- why the field could not be supplied (S4, #779) ----
    // The walk already computes a precise per-rank cause in `failures[]`
    // (scraper/src/services/field-plan-walk.ts) — it was logged and thrown
    // away. These two columns persist it going forward. BOTH nullable,
    // deliberately: pre-S4 rows genuinely have no reason (their causes were
    // logged and are gone — back-filling them would be fabricated evidence,
    // #776 made the same argument for `verdict`), and a SUPPLIED/EXHAUSTED-
    // from-a-definitive-no row may also have nothing to record here.
    // `reasonCode` is the classification (one of OD-62's codes); `cause` is
    // the raw evidence string the classification was derived from.
    reasonCode: varchar('reason_code', { length: 32 }),
    cause: text('cause'),

    // ---- when the chosen source was read (item 21, OD-39 + OD-72) ----
    // Set only when a row is recorded SUPPLIED with its evidence: the moment the
    // winning source was read. `updated_at` is NOT this date -- any write to the
    // row (a skipped claim release, a rank reconcile) moves it. NULLABLE on
    // purpose: rows supplied before this column existed have no recorded read
    // date, and the page then names the source with no date rather than a guess.
    chosenConfirmedAt: timestamp('chosen_confirmed_at'),

    // ---- item 6 (spec §2.5, OD-91): the document that reopened this row ----
    // Set when a COMPLETED document that outranks chosen_document_id, and whose
    // receipt (document_field_receipts) has this field, moves the row
    // SUPPLIED -> PENDING. NULL on every row no supersession has touched.
    supersededBy: uuid('superseded_by').references(() => documents.id, { onDelete: 'set null' }),

    // ---- #968 (spec §2.3.5, OD-73, OD-95): the override that reopened this SETTLED row ----
    // 'override:<id>' when an active override put a source above the one that settled the
    // field and moved the row SUPPLIED -> PENDING. While set, the walk asks only the sources
    // ranked above chosen_source (the narrowing), and the plan upsert leaves the row's ranks
    // and policy_origin alone. Cleared when the row is SUPPLIED again: re-supplied by a higher
    // source, or restored to its previous value because no higher source answered or the
    // override ended. NULL on every row no override has reopened.
    reopenedUnderPolicy: varchar('reopened_under_policy', { length: 64 }),

    // OD-137: each ranked source's answer of the last pass that stored NO value (witness shape);
    // NULL when the last pass stored one (field_sources.witnesses holds it) or on rows never walked since.
    answers: jsonb('answers'),

    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => ({
    uniqueFieldPerIpo: unique('unique_ipo_field_plan').on(
      table.ipoId,
      table.tableName,
      table.rowKey,
      table.fieldName
    ),
    ipoIdIdx: index('idx_ipo_field_plan_ipo_id').on(table.ipoId),
    // The walk's driving query: "which rows are due now, oldest first".
    stateNextDueIdx: index('idx_ipo_field_plan_state_next_due').on(table.state, table.nextDueAt),
    // idx_ipo_field_plan_verify_due DROPPED in S2 along with verify_due_at (see above).
    // Reconciliation after a manifest version bump reads by version, not by IPO.
    manifestVersionIdx: index('idx_ipo_field_plan_manifest_version').on(table.manifestVersion),
    // #762 (S8) CRITICAL-2 fix: the restored reclaim triggers (2 and 3) filter
    // on `last_attempt_at` under a state-specific WHERE, which
    // idx_ipo_field_plan_state_next_due (leading column next_due_at) cannot
    // serve -- that index only helps the PENDING branch. Two partial indexes,
    // one per reclaimable non-PENDING state, so claimNextDueField's UNION ALL
    // (packages/shared/src/repositories/ipo-field-plan-repository.ts) gets a
    // Bitmap/Index Scan on each branch instead of a table-wide Seq Scan.
    // Partial-index predicates must be IMMUTABLE constants (Postgres cannot
    // index against a mutable session parameter), so the CHECK_FAILED index's
    // `attempts < 5` literal must be kept equal to
    // FIELD_PLAN_RECLAIM_MAX_ATTEMPTS by hand -- there is no way to reference
    // a TS export from a SQL partial-index predicate. Pinned by
    // scripts/tests/field-plan-reclaim-max-attempts-pin.test.mjs, which
    // PARSES this file's real source text and compares it against the real
    // FIELD_PLAN_RECLAIM_MAX_ATTEMPTS export and the detection check's own
    // copy (review round 2 MAJOR-1: an earlier version of this comment
    // claimed such a test already existed here; it did not -- the same
    // false-guard class MAJOR-3 caught the round before. Never claim a pin
    // exists without a test that reads the actual source files).
    //
    // MINOR (review round 2, recorded not fixed): this migration's
    // `CREATE INDEX` statements do not use `CONCURRENTLY`, so each takes an
    // ACCESS EXCLUSIVE lock for its duration. Sub-second at the table's
    // current size (~12.7k rows, measured), acceptable for this migration,
    // but undeclared until this note — a future migration on this table at
    // materially larger scale should use `CONCURRENTLY` (which drizzle-kit
    // does not generate automatically; it would need hand-editing the
    // generated SQL, same as any other CONCURRENTLY index in this repo).
    reclaimNotAvailableYetIdx: index('idx_ipo_field_plan_reclaim_not_available_yet')
      .on(table.lastAttemptAt)
      .where(sql`${table.state} = 'NOT_AVAILABLE_YET'`),
    reclaimCheckFailedIdx: index('idx_ipo_field_plan_reclaim_check_failed')
      .on(table.lastAttemptAt)
      .where(sql`${table.state} = 'CHECK_FAILED' AND ${table.attempts} < 5`),
  })
);

// ==================== DOCUMENT_FIELD_RECEIPTS (item 6, OD-91) ====================
// Which fields ONE document's extraction produced, written in the same
// transaction that marks the document COMPLETED. field_sources keeps only the
// last writer per field, so it cannot say whether a later document printed a
// field; this table can. A receipt is not provenance: writing one never
// re-stamps field_sources (OD-73 unchanged). Rows exist only for documents
// extracted after this table shipped (OD-91: going forward, no re-read, OD-65).
// field_name is camelCase, the same convention as field_sources.field_name.
export const documentFieldReceipts = pgTable(
  'document_field_receipts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    tableName: varchar('table_name', { length: 100 }).notNull(),
    rowKey: varchar('row_key', { length: 200 }).notNull().default(''),
    fieldName: varchar('field_name', { length: 100 }).notNull(),
    // The normalised value THIS document's extraction produced for the field
    // (text; JSON for arrays/objects). The DOC fetcher credits the document
    // only when this equals the column's current value (OD-73 "identical").
    value: text('value'),
    // OD-97 (item 22): where THIS document read the value. 'TEXT' = the PDF's
    // own text layer, 'OCR' = only OCR'd pages, 'MIXED' = parts from each or a
    // page the extractor did not name in an OCR'd document. NULL = a receipt
    // written before the mark existed (unknown). ocr_confidence is the lowest
    // page confidence behind an 'OCR' value.
    sourceText: varchar('source_text', { length: 8 }),
    ocrConfidence: numeric('ocr_confidence', { precision: 5, scale: 4 }),
    // D36: the sentence of THIS document that prints the value, and the page a reader turns to. A
    // calculated column (issue size, exchanges) has none of its own and keeps the quoted figures it
    // was calculated from in derived_from. NULL = no line prints it, or a read before these columns.
    quote: text('quote'),
    page: integer('page'),
    derivedFrom: jsonb('derived_from').$type<{ inputs: Array<{ value: unknown; quote: string; page: number }>; scale?: number }>(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => ({
    uniqueReceipt: unique('unique_document_field_receipt').on(
      table.documentId,
      table.tableName,
      table.rowKey,
      table.fieldName
    ),
  })
);

export type DocumentFieldReceipt = typeof documentFieldReceipts.$inferSelect;

// ==================== RELATIONS ====================

export const iposRelations = relations(ipos, ({ many, one }) => ({
  subscriptions: many(subscriptions),
  gmpRecords: many(gmpRecords),
  documents: many(documents),
  peerCompanies: many(peerCompanies),
  ipoReviews: many(ipoReviews),
  fieldProtections: many(fieldProtectionMetadata),
  fieldSources: many(fieldSources),
  dataConflicts: many(dataConflicts),
  ipoDemandGraph: many(ipoDemandGraph),
  financialData: one(financialData, {
    fields: [ipos.id],
    references: [financialData.ipoId],
  }),
  ipoFinancials: one(ipoFinancials, {
    fields: [ipos.id],
    references: [ipoFinancials.ipoId],
  }),
  listingPerformance: one(listingPerformance, {
    fields: [ipos.id],
    references: [listingPerformance.ipoId],
  }),
  ipoScore: one(ipoScores, {
    fields: [ipos.id],
    references: [ipoScores.ipoId],
  }),
  ipoDetails: one(ipoDetails, {
    fields: [ipos.id],
    references: [ipoDetails.ipoId],
  }),
  anchorInvestor: one(anchorInvestors, {
    fields: [ipos.id],
    references: [anchorInvestors.ipoId],
  }),
  registrarRelation: one(registrars, {
    fields: [ipos.registrarId],
    references: [registrars.id],
  }),
}));

export const subscriptionsRelations = relations(subscriptions, ({ one }) => ({
  ipo: one(ipos, {
    fields: [subscriptions.ipoId],
    references: [ipos.id],
  }),
}));

export const ipoDemandGraphRelations = relations(ipoDemandGraph, ({ one }) => ({
  ipo: one(ipos, {
    fields: [ipoDemandGraph.ipoId],
    references: [ipos.id],
  }),
}));

export const gmpRecordsRelations = relations(gmpRecords, ({ one }) => ({
  ipo: one(ipos, {
    fields: [gmpRecords.ipoId],
    references: [ipos.id],
  }),
}));

export const financialDataRelations = relations(financialData, ({ one }) => ({
  ipo: one(ipos, {
    fields: [financialData.ipoId],
    references: [ipos.id],
  }),
}));

export const documentsRelations = relations(documents, ({ one }) => ({
  ipo: one(ipos, {
    fields: [documents.ipoId],
    references: [ipos.id],
  }),
}));

export const listingPerformanceRelations = relations(
  listingPerformance,
  ({ one }) => ({
    ipo: one(ipos, {
      fields: [listingPerformance.ipoId],
      references: [ipos.id],
    }),
  })
);

export const peerCompaniesRelations = relations(peerCompanies, ({ one }) => ({
  ipo: one(ipos, {
    fields: [peerCompanies.ipoId],
    references: [ipos.id],
  }),
}));

export const affiliateClicksRelations = relations(affiliateClicks, ({ one }) => ({
  ipo: one(ipos, {
    fields: [affiliateClicks.ipoId],
    references: [ipos.id],
  }),
}));

export const ipoReviewsRelations = relations(ipoReviews, ({ one }) => ({
  ipo: one(ipos, {
    fields: [ipoReviews.ipoId],
    references: [ipos.id],
  }),
}));

export const ipoScoresRelations = relations(ipoScores, ({ one }) => ({
  ipo: one(ipos, {
    fields: [ipoScores.ipoId],
    references: [ipos.id],
  }),
}));

export const ipoFinancialsRelations = relations(ipoFinancials, ({ one }) => ({
  ipo: one(ipos, {
    fields: [ipoFinancials.ipoId],
    references: [ipos.id],
  }),
}));

export const ipoDetailsRelations = relations(ipoDetails, ({ one }) => ({
  ipo: one(ipos, {
    fields: [ipoDetails.ipoId],
    references: [ipos.id],
  }),
}));

export const fieldProtectionMetadataRelations = relations(
  fieldProtectionMetadata,
  ({ one }) => ({
    ipo: one(ipos, {
      fields: [fieldProtectionMetadata.ipoId],
      references: [ipos.id],
    }),
  })
);

export const anchorInvestorsRelations = relations(anchorInvestors, ({ one }) => ({
  ipo: one(ipos, {
    fields: [anchorInvestors.ipoId],
    references: [ipos.id],
  }),
}));

export const auditLogsRelations = relations(auditLogs, ({ one }) => ({
  ipo: one(ipos, {
    fields: [auditLogs.ipoId],
    references: [ipos.id],
  }),
}));

export const fieldSourcesRelations = relations(fieldSources, ({ one }) => ({
  ipo: one(ipos, {
    fields: [fieldSources.ipoId],
    references: [ipos.id],
  }),
}));

export const ipoSlugRedirectsRelations = relations(ipoSlugRedirects, ({ one }) => ({
  ipo: one(ipos, {
    fields: [ipoSlugRedirects.ipoId],
    references: [ipos.id],
  }),
}));

export const dataConflictsRelations = relations(dataConflicts, ({ one }) => ({
  ipo: one(ipos, {
    fields: [dataConflicts.ipoId],
    references: [ipos.id],
  }),
}));

export const fieldExtractionFailuresRelations = relations(fieldExtractionFailures, ({ one }) => ({
  ipo: one(ipos, { fields: [fieldExtractionFailures.ipoId], references: [ipos.id] }),
  document: one(documents, { fields: [fieldExtractionFailures.documentId], references: [documents.id] }),
}));

// ==================== T-428 WP C-1: filing-field tables ====================
// Source: docs/reviews/wp-c-extraction-contract.md section 4,
// docs/reviews/price-band-ad-field-inventory.md "Schema changes this implies".
// Write target for WP C (extraction happens in WP C-2, persistence wiring in WP
// C-3 behind ENABLE_FILING_EXTRACTION, default OFF) -- nothing writes here yet.
// Existing financial_data FY2022-2024 columns stay untouched (gated drop later).

export const financialStatements = pgTable(
  'financial_statements',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ipoId: uuid('ipo_id')
      .notNull()
      .references(() => ipos.id, { onDelete: 'cascade' }),
    fiscalYear: integer('fiscal_year').notNull(),
    basis: financialStatementBasisEnum('basis').notNull(),
    // True when the document labels the figures consolidated, false when standalone, null when it
    // does not say. Kept apart from `basis` so naming it never adds a second row for the same year.
    isConsolidated: boolean('is_consolidated'),
    unit: financialUnitEnum('unit').notNull(),
    revenue: numeric('revenue', { precision: 18, scale: 2 }),
    totalIncome: numeric('total_income', { precision: 18, scale: 2 }),
    ebitda: numeric('ebitda', { precision: 18, scale: 2 }),
    pat: numeric('pat', { precision: 18, scale: 2 }),
    netWorth: numeric('net_worth', { precision: 18, scale: 2 }),
    epsBasic: numeric('eps_basic', { precision: 18, scale: 2 }),
    epsDiluted: numeric('eps_diluted', { precision: 18, scale: 2 }),
    opCashFlow: numeric('op_cash_flow', { precision: 18, scale: 2 }),
    dscr: numeric('dscr', { precision: 18, scale: 2 }),
    rentExpense: numeric('rent_expense', { precision: 18, scale: 2 }),
    // Write path (spec fields 5 and 7): restated balance sheet lines and valuation inputs.
    // periodEnd is set for a stub period (e.g. 31 Aug 2026).
    periodEnd: date('period_end'),
    totalAssets: numeric('total_assets', { precision: 18, scale: 2 }),
    totalBorrowing: numeric('total_borrowing', { precision: 18, scale: 2 }),
    // Printed total of liabilities, without equity. Never "total equity and liabilities".
    totalLiabilities: numeric('total_liabilities', { precision: 18, scale: 2 }),
    reserves: numeric('reserves', { precision: 18, scale: 2 }),
    nav: numeric('nav', { precision: 18, scale: 2 }),
    ronw: numeric('ronw', { precision: 8, scale: 2 }),
    // Per-period ratios as the offer document prints them (percent, percent, times). Never computed.
    roe: numeric('roe', { precision: 10, scale: 2 }),
    roce: numeric('roce', { precision: 10, scale: 2 }),
    debtToEquity: numeric('debt_to_equity', { precision: 10, scale: 2 }),
    sourceRowId: uuid('source_row_id').references(() => ipoSourceRows.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => ({
    ipoIdIdx: index('idx_financial_statements_ipo_id').on(table.ipoId),
    uniqueIpoFyBasis: unique('unique_financial_statements_ipo_fy_basis').on(
      table.ipoId,
      table.fiscalYear,
      table.basis
    ),
  })
);

export const financialStatementsRelations = relations(financialStatements, ({ one }) => ({
  ipo: one(ipos, {
    fields: [financialStatements.ipoId],
    references: [ipos.id],
  }),
}));

export const ipoValuation = pgTable(
  'ipo_valuation',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ipoId: uuid('ipo_id')
      .notNull()
      .references(() => ipos.id, { onDelete: 'cascade' }),
    pricingEvent: pricingEventEnum('pricing_event').notNull(),
    priceFloor: numeric('price_floor', { precision: 18, scale: 2 }),
    priceCap: numeric('price_cap', { precision: 18, scale: 2 }),
    // W-88: shares_at_floor/shares_at_cap hold the FRESH-issue leg only (that is
    // the row extract_filing.py reads them off). They keep that meaning for
    // backward compatibility; fresh_shares_at_floor/at_cap carry the same value
    // under an unambiguous name, and the OFS / total legs are their own columns.
    sharesAtFloor: bigint('shares_at_floor', { mode: 'number' }), // share count -- never numeric; round-7 class
    sharesAtCap: bigint('shares_at_cap', { mode: 'number' }), // share count -- never numeric; round-7 class
    freshSharesAtFloor: bigint('fresh_shares_at_floor', { mode: 'number' }),
    freshSharesAtCap: bigint('fresh_shares_at_cap', { mode: 'number' }),
    ofsShares: bigint('ofs_shares', { mode: 'number' }),
    totalSharesAtFloor: bigint('total_shares_at_floor', { mode: 'number' }),
    totalSharesAtCap: bigint('total_shares_at_cap', { mode: 'number' }),
    mcapAtFloor: numeric('mcap_at_floor', { precision: 18, scale: 2 }),
    mcapAtCap: numeric('mcap_at_cap', { precision: 18, scale: 2 }),
    peAtFloor: numeric('pe_at_floor', { precision: 18, scale: 2 }),
    peAtCap: numeric('pe_at_cap', { precision: 18, scale: 2 }),
    // Promoters plus promoter group after the issue at each end of the price band (advert table). One figure
    // exists only once the price is fixed; that one is financial_data.promoter_holding_post_issue.
    holdingPostPctAtFloor: numeric('holding_post_pct_at_floor', { precision: 5, scale: 2 }),
    holdingPostPctAtCap: numeric('holding_post_pct_at_cap', { precision: 5, scale: 2 }),
    peNotAscertainableReason: text('pe_not_ascertainable_reason'),
    ronwWeighted3y: numeric('ronw_weighted_3y', { precision: 18, scale: 2 }),
    faceValueMultipleFloor: numeric('face_value_multiple_floor', { precision: 18, scale: 2 }),
    faceValueMultipleCap: numeric('face_value_multiple_cap', { precision: 18, scale: 2 }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => ({
    ipoIdIdx: index('idx_ipo_valuation_ipo_id').on(table.ipoId),
    uniqueIpoPricingEvent: unique('unique_ipo_valuation_ipo_pricing_event').on(
      table.ipoId,
      table.pricingEvent
    ),
  })
);

export const ipoValuationRelations = relations(ipoValuation, ({ one }) => ({
  ipo: one(ipos, {
    fields: [ipoValuation.ipoId],
    references: [ipos.id],
  }),
}));

export const promoters = pgTable(
  'promoters',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ipoId: uuid('ipo_id')
      .notNull()
      .references(() => ipos.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 255 }).notNull(),
    // Item 1 slice s1 (row-key prep, F-74): see peerCompanies.normalizedName
    // for the rationale — the future `(ipoId, normalizedName)` unique
    // constraint lands in slice s2. Same gated-DROP-DEFAULT note as
    // peerCompanies.normalizedName above.
    normalizedName: varchar('normalized_name', { length: 255 }).notNull().default(''),
    sharesHeld: bigint('shares_held', { mode: 'number' }),
    waca: numeric('waca', { precision: 18, scale: 2 }),
    wacaLastYear: numeric('waca_last_year', { precision: 18, scale: 2 }),
    isPromoterGroup: boolean('is_promoter_group').default(false).notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => ({
    ipoIdIdx: index('idx_promoters_ipo_id').on(table.ipoId),
    ipoIdNormalizedNameIdx: index('idx_promoters_ipo_id_normalized_name').on(
      table.ipoId,
      table.normalizedName
    ),
    // Item 1 slice s2: row-key uniqueness. DDL lives in
    // web/drizzle/migrations/_gated/ (owner-applied AFTER the backfill), never
    // in the journal — see that directory's README for the apply order.
    uniquePromotersIpoNormalizedName: unique('unique_promoters_ipo_id_normalized_name').on(
      table.ipoId,
      table.normalizedName
    ),
  })
);

export const promotersRelations = relations(promoters, ({ one }) => ({
  ipo: one(ipos, {
    fields: [promoters.ipoId],
    references: [ipos.id],
  }),
}));

export const promoterAcquisitionRanges = pgTable(
  'promoter_acquisition_ranges',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ipoId: uuid('ipo_id')
      .notNull()
      .references(() => ipos.id, { onDelete: 'cascade' }),
    period: acquisitionPeriodEnum('period').notNull(),
    waca: numeric('waca', { precision: 18, scale: 2 }),
    capMultiple: numeric('cap_multiple', { precision: 18, scale: 2 }),
    priceLow: numeric('price_low', { precision: 18, scale: 2 }),
    priceHigh: numeric('price_high', { precision: 18, scale: 2 }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => ({
    ipoIdIdx: index('idx_promoter_acquisition_ranges_ipo_id').on(table.ipoId),
  })
);

export const promoterAcquisitionRangesRelations = relations(
  promoterAcquisitionRanges,
  ({ one }) => ({
    ipo: one(ipos, {
      fields: [promoterAcquisitionRanges.ipoId],
      references: [ipos.id],
    }),
  })
);

export const ipoIntermediaries = pgTable(
  'ipo_intermediaries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ipoId: uuid('ipo_id')
      .notNull()
      .references(() => ipos.id, { onDelete: 'cascade' }),
    role: intermediaryRoleEnum('role').notNull(),
    name: varchar('name', { length: 255 }).notNull(),
    // Item 1 slice s1 (row-key prep, F-74): the normalised NAME only — the
    // future row key is `role:normalizedName` (build card), a composite this
    // slice does not compute; it stores the name half, per peerCompanies.
    // Same gated-DROP-DEFAULT note as peerCompanies.normalizedName above.
    normalizedName: varchar('normalized_name', { length: 255 }).notNull().default(''),
    sebiRegNo: varchar('sebi_reg_no', { length: 50 }),
    contactPerson: varchar('contact_person', { length: 255 }),
    phone: varchar('phone', { length: 50 }),
    email: varchar('email', { length: 255 }),
    grievanceEmail: varchar('grievance_email', { length: 255 }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => ({
    ipoIdIdx: index('idx_ipo_intermediaries_ipo_id').on(table.ipoId),
    ipoIdNormalizedNameIdx: index('idx_ipo_intermediaries_ipo_id_normalized_name').on(
      table.ipoId,
      table.normalizedName
    ),
    ipoIdRoleIdx: index('idx_ipo_intermediaries_ipo_id_role').on(table.ipoId, table.role),
    // Item 1 slice s2: row key is (ipoId, role, normalizedName), NOT
    // (ipoId, normalizedName) — the staging scan found 5 real, correct
    // collisions on the two-column key (e.g. ICICI Bank as both
    // SPONSOR_BANK and PUBLIC_ISSUE_BANK for one IPO). Same legal entity,
    // two distinct roles, two distinct rows. DDL lives in
    // web/drizzle/migrations/_gated/ (owner-applied AFTER the backfill),
    // never in the journal — see that directory's README for the apply order.
    uniqueIntermediariesIpoRoleNormalizedName: unique(
      'unique_ipo_intermediaries_ipo_id_role_normalized_name'
    ).on(table.ipoId, table.role, table.normalizedName),
  })
);

export const ipoIntermediariesRelations = relations(ipoIntermediaries, ({ one }) => ({
  ipo: one(ipos, {
    fields: [ipoIntermediaries.ipoId],
    references: [ipos.id],
  }),
}));

export const brlmTrackRecord = pgTable(
  'brlm_track_record',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    brlmName: varchar('brlm_name', { length: 255 }).notNull(),
    asOfDate: date('as_of_date').notNull(),
    issues3y: integer('issues_3y'),
    closedBelowIssuePrice: integer('closed_below_issue_price'),
    // Provenance FK: which IPO's filing this track-record row was read off of.
    // The same BRLM track record repeats across every ad it appears in -- this
    // is the ipo_id FK + index every new row-table gets, per the DoD.
    sourceIpoId: uuid('source_ipo_id')
      .notNull()
      .references(() => ipos.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => ({
    sourceIpoIdIdx: index('idx_brlm_track_record_source_ipo_id').on(table.sourceIpoId),
    brlmNameIdx: index('idx_brlm_track_record_brlm_name').on(table.brlmName),
  })
);

export const brlmTrackRecordRelations = relations(brlmTrackRecord, ({ one }) => ({
  sourceIpo: one(ipos, {
    fields: [brlmTrackRecord.sourceIpoId],
    references: [ipos.id],
  }),
}));

export const ipoRiskFactors = pgTable(
  'ipo_risk_factors',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ipoId: uuid('ipo_id')
      .notNull()
      .references(() => ipos.id, { onDelete: 'cascade' }),
    // Item 1 slice s6: DISPLAY ORDER ONLY. Re-derived from array position on
    // every write and no longer load-bearing for identity — that is
    // `headingHash` below.
    seq: integer('seq').notNull(),
    heading: varchar('heading', { length: 500 }).notNull(),
    // Item 1 slice s6 (row key): first 16 hex chars of sha256 over the
    // normalized heading — `headingHashForRiskFactor`, packages/shared/src/
    // utils/risk-factor-heading-key.ts, the ONE implementation. Keeps the
    // `''` DEFAULT until the gated file E2 is applied per slot (same shape
    // and same reason as `normalizedName` on promoters/peers/intermediaries,
    // slice s2): the default is what makes the journaled ADD COLUMN safe on
    // the ~2130 pre-existing rows that have no hash yet. E2 drops it, so a
    // caller can no longer omit the identity key.
    headingHash: varchar('heading_hash', { length: 32 }).notNull().default(''),
    body: text('body'),
    kpis: jsonb('kpis'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => ({
    ipoIdIdx: index('idx_ipo_risk_factors_ipo_id').on(table.ipoId),
    // Item 1 slice s6: identity is the heading's content, NOT the position.
    // The old `unique_ipo_risk_factors_ipo_seq` is dropped, and this one added, by the
    // journaled 20261206190738_promote_gated_c3_e1_e2 (promoted from _gated/E2).
    uniqueIpoHeadingHash: unique('unique_ipo_risk_factors_ipo_heading_hash').on(
      table.ipoId,
      table.headingHash
    ),
  })
);

export const ipoRiskFactorsRelations = relations(ipoRiskFactors, ({ one }) => ({
  ipo: one(ipos, {
    fields: [ipoRiskFactors.ipoId],
    references: [ipos.id],
  }),
}));

// ==================== PER-IPO PIPELINE STEP LEDGER (S-01) ====================

// Status of a single catalogue step for a single IPO.
// Spec: docs/specs/per-ipo-due-step-pipeline.md section 4.1
export const ipoStepStatusEnum = pgEnum('ipo_step_status', [
  'NOT_DUE',
  'DUE',
  'RUNNING',
  'DONE',
  'FAILED',
  'NOT_AVAILABLE_YET',
  'BLOCKED',
  'SKIPPED',
]);

export const ipoPipelineSteps = pgTable(
  'ipo_pipeline_steps',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ipoId: uuid('ipo_id')
      .notNull()
      .references(() => ipos.id, { onDelete: 'cascade' }),
    // Catalogue id (B1..J3) — enum-checked in code via packages/shared/src/pipeline/step-catalogue.ts
    stepId: text('step_id').notNull(),
    status: ipoStepStatusEnum('status').notNull().default('NOT_DUE'),
    attempts: integer('attempts').notNull().default(0),
    lastRunAt: timestamp('last_run_at', { withTimezone: true }),
    nextDueAt: timestamp('next_due_at', { withTimezone: true }),
    // Which source satisfied the step (BSE, NSE, RHP, WALK, ...)
    source: text('source'),
    // sha256 / document id / upstream step run id
    inputRef: text('input_ref'),
    evidence: jsonb('evidence'),
    error: text('error'),
    // Extractor/parser version that produced DONE
    version: text('version'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    uniqueIpoStep: unique('unique_ipo_pipeline_steps_ipo_step').on(table.ipoId, table.stepId),
    statusDueIdx: index('idx_ipo_pipeline_steps_status_next_due_at').on(
      table.status,
      table.nextDueAt
    ),
  })
);

export const ipoPipelineStepsRelations = relations(ipoPipelineSteps, ({ one }) => ({
  ipo: one(ipos, {
    fields: [ipoPipelineSteps.ipoId],
    references: [ipos.id],
  }),
}));

export type IpoPipelineStep = typeof ipoPipelineSteps.$inferSelect;
export type NewIpoPipelineStep = typeof ipoPipelineSteps.$inferInsert;

// ==================== ITEM 3 SLICE S4: FIELD SOURCE OVERRIDES (layer 2) ====================

// Per-(table,field[,ipo]) admin override of the field-manifest's rank order (layer 2 of the
// three-layer policy — scraper/src/config/field-source-policy.ts's `deps.overrides`). Additive,
// journaled. A missing table (pre-migration prod) means layer 2 is simply absent — the resolver
// must tolerate that, never crash (see the resolver's table-absent handling).
export const fieldSourceOverrides = pgTable(
  'field_source_overrides',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tableName: varchar('table_name', { length: 64 }).notNull(),
    fieldName: varchar('field_name', { length: 64 }).notNull(),
    // null = applies to all IPOs; non-null = this one IPO only (beats a global override).
    ipoId: uuid('ipo_id').references(() => ipos.id, { onDelete: 'cascade' }),
    rank1Source: varchar('rank1_source', { length: 32 }).notNull(),
    rank2Source: varchar('rank2_source', { length: 32 }),
    rank3Source: varchar('rank3_source', { length: 32 }),
    reason: text('reason').notNull(),
    setBy: varchar('set_by', { length: 64 }).notNull(),
    setAt: timestamp('set_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    // Set by `expire`; the row is never deleted, so history survives.
    expiredAt: timestamp('expired_at', { withTimezone: true }),
  },
  (table) => ({
    activeIdx: index('idx_fso_active').on(
      table.tableName,
      table.fieldName,
      table.ipoId,
      table.expiresAt
    ),
  })
);

export type FieldSourceOverride = typeof fieldSourceOverrides.$inferSelect;
export type NewFieldSourceOverride = typeof fieldSourceOverrides.$inferInsert;

// ==================== TABLE: CLOSED_IPO_RESOURCING (item 17, OD-22) ====================
//
// The 22:00 IST closed-IPO job's ledger: one row per IPO it has attempted, so a
// second pass knows what the first one already did and why it stopped.
//
// Why it exists (#717, measured on staging 2026-09-20): 74 PROSPECTUS documents
// sit PENDING, every one of them on a LISTED IPO, the oldest filed 2026-06-16.
// `PROSPECTUS` IS in EXTRACTABLE_DOC_TYPES, so the extractor knows how to read
// them -- 10 of the same type on the same statuses are COMPLETED. What is
// missing is a consumer: nothing walks a LISTED IPO a second time to read a
// prospectus filed after the initial DRHP/RHP-era pass.
//
// `cause_class` is an enum rather than free text on purpose: "why did this IPO
// not finish" has to be countable per class (signal-ownership R1 -- a count
// resolved to identities), not a string someone greps.
export const closedIpoResourcingOutcomeEnum = pgEnum('closed_ipo_resourcing_outcome', [
  'DONE',
  'PARTIAL',
  'FAILED',
]);

export const closedIpoResourcingCauseClassEnum = pgEnum('closed_ipo_resourcing_cause_class', [
  'DOCUMENT_UNOBTAINABLE',
  'EXTRACTOR_MISSING',
  'VALIDATION_REJECTED',
  'SOURCE_UNREACHABLE',
  'WRITE_SKIPPED',
  // OD-80: fields remain not due yet or waiting to retry. Nothing was down,
  // missing, rejected or skipped -- the IPO is simply not finished yet.
  'FIELDS_PENDING',
]);

export const closedIpoResourcing = pgTable(
  'closed_ipo_resourcing',
  {
    ipoId: uuid('ipo_id')
      .primaryKey()
      .references(() => ipos.id, { onDelete: 'cascade' }),
    firstAttemptAt: timestamp('first_attempt_at', { withTimezone: true }).notNull(),
    lastAttemptAt: timestamp('last_attempt_at', { withTimezone: true }).notNull(),
    attempts: integer('attempts').notNull().default(0),
    outcome: closedIpoResourcingOutcomeEnum('outcome').notNull(),
    causeClass: closedIpoResourcingCauseClassEnum('cause_class'),
    causeDetail: text('cause_detail'),
    fieldsWritten: integer('fields_written').notNull().default(0),
    fieldsLeftEmpty: integer('fields_left_empty').notNull().default(0),
    resourcedAtVersion: varchar('resourced_at_version', { length: 50 }).notNull(),
    // OD-81 event (1), #932: the IPO's status (`ipos.status::text`) as the job saw it
    // when it selected the IPO for this attempt. A PARTIAL / FIELDS_PENDING IPO is
    // re-picked only on the forward step: recorded CLOSED, now LISTED (a backward
    // flip is not a stage change, OD-127). NULL = a row last attempted before
    // this column existed; the selection falls back to the listing_date inference
    // for it once, and the next attempt fills it.
    statusAtAttempt: varchar('status_at_attempt', { length: 20 }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    outcomeIdx: index('idx_closed_ipo_resourcing_outcome').on(table.outcome),
    causeClassIdx: index('idx_closed_ipo_resourcing_cause_class').on(table.causeClass),
    lastAttemptIdx: index('idx_closed_ipo_resourcing_last_attempt').on(table.lastAttemptAt),
  })
);

export const closedIpoResourcingRelations = relations(closedIpoResourcing, ({ one }) => ({
  ipo: one(ipos, {
    fields: [closedIpoResourcing.ipoId],
    references: [ipos.id],
  }),
}));

export type ClosedIpoResourcing = typeof closedIpoResourcing.$inferSelect;
export type NewClosedIpoResourcing = typeof closedIpoResourcing.$inferInsert;

// ==================== TABLE 25: IPO_MERGE_LOG (item 19, #807) ====================
// What a duplicate merge CONSUMED, so the merge can be reasoned about — and, later,
// undone (§2.3.3.3 `unmerge`, which cannot exist without this table).
//
// Why it is needed, precisely. `IPORepository.mergeDuplicateInto` deletes the dropped
// `ipos` row (ipo-repository.ts, inside the merge transaction) after repointing or
// deleting its children. Three things already survive a merge, and none of them is
// enough to reverse one:
//   * `ipo_slug_redirects` keeps the dropped SLUG and names the survivor — so the fact
//     of a merge is recoverable, but nothing about what was consumed.
//   * `field_sources` rows for CARRIED columns carry `previousValue`/`previousSource`
//     and `dataLineage.mergedFrom` — so a value the survivor TOOK can be traced. A
//     column the dropped row held and the survivor did not take appears nowhere.
//   * `audit_logs` exists but the merge path writes nothing to it, and its shape is
//     one-field-per-row, not one-event-per-merge.
// So the dropped row's own columns are lost at the moment of deletion. This table is
// the snapshot taken before that.
//
// Written INSIDE the merge transaction, before the delete. A log written after the
// commit can miss a merge that crashed halfway; one written in a separate transaction
// before it can record a merge that never happened. Same transaction, or it is not a
// log of what actually occurred.
//
// What it deliberately does NOT capture: the CHILD ROWS deleted by the merge. Only
// their counts, per table, in `deletedChildCounts`. Those rows are scraper-derived and
// re-derivable (the merge code calls them "rebuildable children"), and capturing them
// would mean snapshotting an unbounded set of rows across ~40 tables inside the merge
// transaction. Whether `unmerge` re-scrapes them or restores them is a design question
// this table does not prejudge — it records the counts so that question can be asked
// with numbers. `repointedChildCounts` records the other half: person-created rows
// (watchlists, reviews) that were MOVED to the survivor rather than deleted, and which
// an unmerge would have to move back.
export const ipoMergeLog = pgTable(
  'ipo_merge_log',
  {
    id: uuid('id').primaryKey().defaultRandom(),

    // The survivor. ON DELETE SET NULL rather than CASCADE: if the survivor is itself
    // later merged away or deleted, the record of THIS merge must not vanish with it —
    // that is exactly the history the table exists to keep.
    keepIpoId: uuid('keep_ipo_id').references(() => ipos.id, { onDelete: 'set null' }),
    keepSlug: varchar('keep_slug', { length: 255 }).notNull(),

    // The consumed row. No FK: the row it names is deleted in the same transaction, so
    // a foreign key here could never be satisfied. The id is kept as a plain uuid so a
    // later `unmerge` can restore the row under its original id.
    dropIpoId: uuid('drop_ipo_id').notNull(),
    dropSlug: varchar('drop_slug', { length: 255 }).notNull(),

    // The consumed `ipos` row as it stood immediately before deletion, re-read under a
    // row lock inside the merge transaction. This is the column `unmerge` restores
    // from; everything else here is context.
    //
    // "Whole" means every column the LIVE table has (#900): written as `to_jsonb(i.*)`
    // under FOR UPDATE, as JSON text Postgres parses, so an undeclared column and a
    // numeric's scale both survive. Keys are the SQL column names (snake_case); restore
    // with `jsonb_populate_record(null::ipos, drop_row)`. Logs written before #900 hold
    // the ORM's camelCase object of DECLARED columns only.
    dropRow: jsonb('drop_row').notNull(),

    // The mutation applied to the SURVIVOR by this merge: the carried columns and any
    // ADMIN override (opts.setIssueSize). An unmerge has to undo this too, or say that
    // it does not — the survivor can end up holding a value neither original row had.
    // Since #900 (format 2): { format: 2, patch, keepRowBefore, fieldSourcesBefore:
    // { keep, drop } } — the survivor's whole pre-merge row (locked) and BOTH IPOs'
    // field_sources rows whole, per spec §2.3.3.3 "every provenance row".
    survivorPatch: jsonb('survivor_patch'),

    // What happened to the dropped row's children, from the rows the statements
    // RETURNED inside the transaction (never a pre-transaction count).
    // deleted:   [{ table, col, count }]  scraper-derived rows (count only).
    // repointed: [{ table, col, count, repointedIds, deletedOnConflictCount,
    //              deletedOnConflictRows }]  person-created rows; a row is deleted only
    //              when the survivor already holds its twin under a unique key.
    deletedChildCounts: jsonb('deleted_child_counts'),
    repointedChildCounts: jsonb('repointed_child_counts'),

    // Who and when. `mergedBy` is the tool or operator name the caller passes
    // (e.g. 'merge-duplicate-ipos.ts', an admin user) — never inferred here.
    mergedBy: varchar('merged_by', { length: 255 }).notNull(),
    mergedAt: timestamp('merged_at').defaultNow().notNull(),

    // Set when an unmerge reverses this entry, so a merge cannot be undone twice.
    // Null means "still in force".
    unmergedAt: timestamp('unmerged_at'),
    unmergedBy: varchar('unmerged_by', { length: 255 }),

    // OD-92 (§2.3.3.3, migration 0058): what an EXACT unmerge needs beyond the columns above.
    // { format: 3, deletedRows: [{ table, depth, rows }], nulledRefs: [{ table, col, id, value }],
    //   sourceKeysBefore, supersededKeyIds, keepRowAfter, redirectId } — every row the merge
    // deletes (direct children AND the rows their FK cascades remove) whole as to_jsonb, every
    // reference a SET NULL cascade clears, both IPOs' source keys before the merge, and the
    // survivor after it. NULL on entries logged before 0058: those are partly reversible.
    restoreData: jsonb('restore_data'),

    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => ({
    keepIdx: index('idx_ipo_merge_log_keep').on(table.keepIpoId),
    dropIdx: index('idx_ipo_merge_log_drop').on(table.dropIpoId),
    mergedAtIdx: index('idx_ipo_merge_log_merged_at').on(table.mergedAt),
  })
);

export type IpoMergeLog = typeof ipoMergeLog.$inferSelect;
export type NewIpoMergeLog = typeof ipoMergeLog.$inferInsert;

// ==================== SOURCE RECORD KEYS (OD-85, OD-86) ====================
//
// docs/design/data-sourcing-pull-model.md §2.3.3.2 "Source record keys". Each source numbers the
// SAME offering with its own record number (BSE IPO_NO, the Chittorgarh page id, the NSE issue
// symbol + series), and that number can change under a relaunch (F-127: Dhanwel BSE 7794 -> 7900;
// IC Electricals NSE ICEL -> ICELCO). Before this table nothing on `ipos` recorded which source
// record a row came from, so every cycle re-matched every record by name.
//
// OFFERING-level numbers only. CIN, ISIN, PAN, BSE's listing scrip code and BSE's `Symbol` field stay
// on `ipos`; SEBI / exchange document ids stay on `documents`.
export const ipoSourceKeyTypeEnum = pgEnum('ipo_source_key_type', ['BSE_IPO_NO', 'CG_PAGE_ID', 'NSE_ISSUE']);

// ACTIVE binds + writes; SUPERSEDED binds, never writes (an older number after an OD-83 relaunch);
// RELEASED binds nothing, value reusable (WITHDRAWN / lapsed / DELISTED / NSE key N days after
// listing); DISPUTED binds nothing (a bind the CIN/ISIN re-check proved wrong).
export const ipoSourceKeyStateEnum = pgEnum('ipo_source_key_state', ['ACTIVE', 'SUPERSEDED', 'RELEASED', 'DISPUTED']);

export const ipoSourceKeys = pgTable(
  'ipo_source_keys',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ipoId: uuid('ipo_id')
      .notNull()
      .references(() => ipos.id, { onDelete: 'cascade' }),
    source: varchar('source', { length: 40 }).notNull(),
    keyType: ipoSourceKeyTypeEnum('key_type').notNull(),
    // trimmed, upper-cased (BSE sends "MOMSBELIEF " with a trailing space, F-133)
    keyValue: varchar('key_value', { length: 64 }).notNull(),
    // what the source record said when the key was bound: shares, band, postponed flag, scrip code,
    // issue period. The OD-83 supersede test and the OD-86 merge exception read it.
    attrs: jsonb('attrs'),
    state: ipoSourceKeyStateEnum('state').notNull().default('ACTIVE'),
    // = key_value while ACTIVE/SUPERSEDED, NULL otherwise, so a RELEASED/DISPUTED value is reusable
    // under the PLAIN unique index below (no partial or expression index: the merge tool's repoint
    // conflict predicate refuses those, #900).
    bindingValue: varchar('binding_value', { length: 64 }),
    recordOpenDate: date('record_open_date'),
    // CIN | ISIN | SYMBOL | NAME | HOLD_RESOLUTION | BACKFILL (spec) + KEY | CREATE
    // (docs/design/data-sourcing-pull-model.md §2.3.3.2 "Source record keys")
    boundVia: varchar('bound_via', { length: 32 }).notNull(),
    boundBy: varchar('bound_by', { length: 64 }).notNull(),
    boundAt: timestamp('bound_at').defaultNow().notNull(),
    stateChangedAt: timestamp('state_changed_at').defaultNow().notNull(),
    stateReason: text('state_reason'),
    supersededBy: uuid('superseded_by').references((): AnyPgColumn => ipoSourceKeys.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => ({
    bindingUnique: unique('uq_ipo_source_keys_binding').on(table.source, table.keyType, table.bindingValue),
    ipoIdx: index('idx_ipo_source_keys_ipo').on(table.ipoId),
    bindingConsistent: check(
      'ck_ipo_source_keys_binding_state',
      sql`(${table.state} IN ('ACTIVE', 'SUPERSEDED') AND ${table.bindingValue} IS NOT NULL AND ${table.bindingValue} = ${table.keyValue}) OR (${table.state} IN ('RELEASED', 'DISPUTED') AND ${table.bindingValue} IS NULL)`
    ),
  })
);

export type IpoSourceKey = typeof ipoSourceKeys.$inferSelect;
export type NewIpoSourceKey = typeof ipoSourceKeys.$inferInsert;

// ==================== IDENTIFIER ALIASES (spec §9.2 item 26; OD-68, OD-85, OD-35) ====================
// When an admin changes a company- or share-level identifier on `ipos` (CIN, ISIN, symbol), the old
// value is kept here and identity binding still matches it, so the next scrape carrying the old value
// binds to this row instead of creating a second one. Offering-level source record numbers keep their
// old value in `ipo_source_keys` as SUPERSEDED instead (OD-85). `value` is normalised (trimmed,
// upper-cased). The (kind, value) index is deliberately NOT unique: a symbol is reused across years,
// and the merge tool repoints these rows (REPOINT_TABLES), which a unique index could make conflict.
export const ipoIdentifierAliasKindEnum = pgEnum('ipo_identifier_alias_kind', ['CIN', 'ISIN', 'SYMBOL']);

export const ipoIdentifierAliases = pgTable(
  'ipo_identifier_aliases',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ipoId: uuid('ipo_id')
      .notNull()
      .references(() => ipos.id, { onDelete: 'cascade' }),
    kind: ipoIdentifierAliasKindEnum('kind').notNull(),
    value: varchar('value', { length: 64 }).notNull(),
    replacedAt: timestamp('replaced_at').defaultNow().notNull(),
    // the admin account id (OD-104, OD-113); text, not a FK, so a disabled admin never blocks history
    replacedByAdminId: varchar('replaced_by_admin_id', { length: 64 }),
    reason: text('reason'),
  },
  (table) => ({
    kindValueIdx: index('idx_ipo_identifier_aliases_kind_value').on(table.kind, table.value),
    ipoIdx: index('idx_ipo_identifier_aliases_ipo').on(table.ipoId),
  })
);

export type IpoIdentifierAlias = typeof ipoIdentifierAliases.$inferSelect;

// ==================== ADMIN ACCOUNTS + SESSIONS (spec §9.2 item 6; OD-104, OD-113, OD-114) ====================
// A personal login per admin. The account holds only name, email, phone and an optional Telegram ID
// (OD-114); only the owner adds, removes (disabled_at) or resets an admin (OD-113). A removed admin is
// disabled, never deleted, so every edit they made stays attributed to them.
export const adminUsers = pgTable(
  'admin_users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: varchar('name', { length: 100 }).notNull(),
    // Stored lowercased by the repository; the unique index is on the stored value.
    email: varchar('email', { length: 254 }).notNull(),
    phone: varchar('phone', { length: 20 }).notNull(),
    telegramId: varchar('telegram_id', { length: 64 }),
    // scrypt$N$r$p$salt$hash (web/lib/admin-accounts/password-hash.ts); never returned by any route.
    passwordHash: text('password_hash').notNull(),
    isOwner: boolean('is_owner').notNull().default(false),
    disabledAt: timestamp('disabled_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => ({
    emailUnique: unique('uq_admin_users_email').on(table.email),
    // At most ONE owner, enforced by the database (OD-113; Tier A review m1): a partial unique index
    // over is_owner for the rows where it is true, so a second owner row fails to insert.
    singleOwner: uniqueIndex('uq_admin_users_single_owner').on(table.isOwner).where(sql`${table.isOwner}`),
  })
);

export type AdminUser = typeof adminUsers.$inferSelect;
export type NewAdminUser = typeof adminUsers.$inferInsert;

// One row per signed-in browser. `id` is the SHA-256 hex of the random cookie token: the token itself
// is never stored, so a leaked table row cannot be replayed as a cookie.
export const adminSessions = pgTable(
  'admin_sessions',
  {
    id: varchar('id', { length: 64 }).primaryKey(),
    adminUserId: uuid('admin_user_id')
      .notNull()
      .references(() => adminUsers.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    expiresAt: timestamp('expires_at').notNull(),
    lastSeenAt: timestamp('last_seen_at').defaultNow().notNull(),
  },
  (table) => ({
    adminUserIdx: index('idx_admin_sessions_admin_user').on(table.adminUserId),
  })
);

export type AdminSession = typeof adminSessions.$inferSelect;
export type NewAdminSession = typeof adminSessions.$inferInsert;

// ==================== IDENTITY (M-ID, OD-248 to OD-256) ====================
// Thresholds, held claims, link verdicts and shadow observations. user_id names the admin who owns or decided a
// record; nothing here changes an ipos column.
export const identityRules = pgTable('identity_rules', {
  ruleKey: varchar('rule_key', { length: 60 }).primaryKey(),
  value: numeric('value', { precision: 12, scale: 4 }).notNull(),
  userId: uuid('user_id').references(() => adminUsers.id, { onDelete: 'set null' }),
  updatedBy: varchar('updated_by', { length: 100 }).notNull().default('seed'),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const identityHolds = pgTable(
  'identity_holds',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').references(() => adminUsers.id, { onDelete: 'set null' }),
    /** `<incoming slug>|<first candidate ipo id>`: one open claim per pair. */
    claimKey: varchar('claim_key', { length: 320 }).notNull(),
    ipoId: uuid('ipo_id').references(() => ipos.id, { onDelete: 'set null' }),
    incomingSlug: varchar('incoming_slug', { length: 255 }).notNull(),
    claim: jsonb('claim').notNull(),
    reason: text('reason').notNull(),
    candidates: jsonb('candidates').notNull(),
    firstSeenAt: timestamp('first_seen_at').notNull(),
    lastSeenAt: timestamp('last_seen_at').notNull(),
    lastCheckedAt: timestamp('last_checked_at'),
    escalatedAt: timestamp('escalated_at'),
    state: varchar('state', { length: 10 }).notNull().default('OPEN'),
    closedAt: timestamp('closed_at'),
    decisionNote: text('decision_note'),
  },
  (table) => ({
    openClaim: uniqueIndex('unique_identity_hold_open_claim').on(table.claimKey).where(sql`${table.state} = 'OPEN'`),
    stateIdx: index('idx_identity_holds_state').on(table.state, table.firstSeenAt),
    stateCheck: check('identity_holds_state_check', sql`${table.state} IN ('OPEN','RESOLVED','DECIDED','EXPIRED')`),
  })
);

export const identityLinkVerdicts = pgTable(
  'identity_link_verdicts',
  {
    ipoId: uuid('ipo_id').primaryKey().references(() => ipos.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').references(() => adminUsers.id, { onDelete: 'set null' }),
    pageId: varchar('page_id', { length: 20 }).notNull(),
    /** The last verdict read from the page itself: PASS or FAIL (kept when a later read fails). */
    pageVerdict: varchar('page_verdict', { length: 4 }),
    score: numeric('score', { precision: 6, scale: 2 }),
    judgedAt: timestamp('judged_at'),
    readFailedAt: timestamp('read_failed_at'),
    /** The row's dates and link when `pageVerdict` was read: a FAIL holds only while these stand. */
    judgedRow: varchar('judged_row', { length: 64 }),
  },
  (table) => ({
    verdictCheck: check('identity_link_verdicts_verdict_check', sql`${table.pageVerdict} IN ('PASS','FAIL')`),
  })
);

/** Shadow records (key lookups, early-row recorder). Never read by a write path. */
export const identityObservations = pgTable(
  'identity_observations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').references(() => adminUsers.id, { onDelete: 'set null' }),
    kind: varchar('kind', { length: 20 }).notNull(),
    claimKey: varchar('claim_key', { length: 320 }).notNull(),
    ipoId: uuid('ipo_id').references(() => ipos.id, { onDelete: 'cascade' }),
    observedOn: date('observed_on').notNull(),
    payload: jsonb('payload').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => ({
    claimIdx: index('idx_identity_observations_claim').on(table.kind, table.claimKey, table.observedOn),
  })
);

/**
 * The database guard on admin-locked values (E-lock-guard). One row: 'log' records an attempt to
 * change a locked value and lets it through, 'enforce' also keeps the stored value.
 */
export const lockGuardSettings = pgTable(
  'lock_guard_settings',
  {
    id: boolean('id').primaryKey().default(true),
    mode: varchar('mode', { length: 7 }).notNull().default('log'),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => ({
    oneRow: check('lock_guard_settings_one_row', sql`${table.id}`),
    modeCheck: check('lock_guard_settings_mode_check', sql`${table.mode} IN ('log','enforce')`),
  })
);

/** Every attempt the guard saw: what was locked, both values, and who tried. Written by the trigger only. */
export const lockedWriteAttempts = pgTable(
  'locked_write_attempts',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    ipoId: uuid('ipo_id').notNull(),
    tableName: varchar('table_name', { length: 400 }).notNull(),
    fieldName: varchar('field_name', { length: 100 }).notNull(),
    oldValue: jsonb('old_value'),
    newValue: jsonb('new_value'),
    mode: varchar('mode', { length: 7 }).notNull(),
    program: text('program'),
    dbUser: text('db_user'),
    statement: text('statement'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => ({
    createdIdx: index('idx_locked_write_attempts_created').on(table.createdAt),
  })
);
