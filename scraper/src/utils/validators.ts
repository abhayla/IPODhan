import { z } from 'zod';
import { isVerifierUrl } from '../services/company-host-source.js';
import { generateIPOSlug } from '@ipodhan/shared/utils/slug';
import { sanitizeDisplayCompanyName } from '@ipodhan/shared/utils/company-name-normalizer';

// ==================== SCRAPED IPO SCHEMA ====================

export const ScrapedIPOSchema = z.object({
  companyName: z.string().min(1, 'Company name is required').max(255),
  // T-329 (round-7 P1-3): optional, not required-with-0-fallback. A source
  // that cannot derive a real rupee issue size (e.g. NSE has only a share
  // count and no price band yet) MUST omit the field so a higher-priority
  // source can supply it, never coerce to a wrong number. data-persister.ts's
  // `coercePositiveOrNull` already treats 0/undefined as "unknown -> NULL".
  issueSize: z.number().nonnegative('Issue size must be non-negative').optional(),
  // A literal 0 means "unannounced" (the source returned a blank price cell),
  // never a real ₹0 band - normalize it to undefined here so every caller of
  // every schema built on ScrapedIPOSchema treats an unannounced band as
  // absent-and-kept rather than rejecting the whole IPO (T-236).
  priceRangeMin: z.preprocess(
    (val) => (val === 0 ? undefined : val),
    z.number().positive('Price range min must be positive').optional()
  ),
  priceRangeMax: z.preprocess(
    (val) => (val === 0 ? undefined : val),
    z.number().positive('Price range max must be positive').optional()
  ),
  // #963: was required (non-optional) — NSE always had a real date column
  // until it did not. NSE can list an IPO before its dates are fixed
  // (issueStartDate/issueEndDate blank); the old code fabricated today's date
  // to satisfy this required-string constraint, which then read as a real
  // open/close date downstream. Optional here for the same reason W-116
  // (Moneycontrol) and W-116b (Chittorgarh) already are below: a source with
  // no real value for the field must omit it, never invent one to pass
  // validation (absence-written-as-a-sentinel-value class).
  openDate: z.string().optional().refine(
    (date) => !date || !isNaN(Date.parse(date)),
    'Open date must be a valid ISO 8601 date string'
  ),
  closeDate: z.string().optional().refine(
    (date) => !date || !isNaN(Date.parse(date)),
    'Close date must be a valid ISO 8601 date string'
  ),
  // W-145: OPTIONAL. A source that cannot see which board an issue lists on
  // must report nothing rather than default to 'BOTH' — unknown never
  // overwrites, whereas a defaulted 'BOTH' overwrote correct single-board
  // values on every cycle. NSE/BSE self-assert their own board; the canonical
  // stored field is the `listingExchanges` ARRAY (see
  // services/listing-exchange-resolution.ts).
  listingExchange: z.enum(['NSE', 'BSE', 'BOTH'], {
    message: 'Invalid listing exchange'
  }).optional(),
  // Story 11.8: Replaced category with segment + offeringType
  // NOTE: segment is nullable for RIGHTS/InvITs/REITs/NCDs (they don't have market segments)
  segment: z.enum(['MAINBOARD', 'SME']).nullable().optional(),
  offeringType: z.enum(['IPO', 'FPO', 'RIGHTS', 'OFS', 'BUYBACK', 'DELISTING', 'TENDER', 'NCD', 'BONDS', 'INVITS', 'REITS', 'IPP', 'QIP', 'PREFERENTIAL'], {
    message: 'Invalid offering type'
  }),
  /**
   * T-478 round 3 (issue #225 follow-up, CRITICAL fix): true ONLY when the
   * source read the offering type from a genuine payload signal (e.g. the
   * NSE OFS endpoint's `category=ofs`). Every other scraper hard-defaults
   * `offeringType: 'IPO'` with no real signal (nse-api-client.ts's fallback
   * branch, moneycontrol/bse/chittorgarh scrapers) — those MUST leave this
   * unset/false so the identity guard in resolveIpoRow stays a no-op for
   * them (legacy behavior). Setting it true when it should not be would
   * make a defaulted-IPO re-scrape of a legacy OFS row decline every tier
   * and attempt a colliding create (23505) every cycle.
   */
  offeringTypeExplicit: z.boolean().optional(),
  sector: z.string().max(100).optional(),
  // I4 / W-41: WITHDRAWN/POSTPONED are terminal states an exchange declares
  // (BSE public notice, NSE status text). Additive — no previously valid status
  // stops validating.
  status: z.enum(['UPCOMING', 'OPEN', 'CLOSED', 'LISTED', 'WITHDRAWN', 'POSTPONED', 'DELISTED'], {
    message: 'Invalid IPO status - must be UPCOMING, OPEN, CLOSED, LISTED, WITHDRAWN, POSTPONED or DELISTED'
  }),
  lotSize: z.number().int().positive().optional(),
  faceValue: z.number().int().positive().optional(),
  allotmentDate: z.string().optional().refine(
    (date) => !date || !isNaN(Date.parse(date)),
    'Allotment date must be a valid ISO 8601 date string'
  ),
  listingDate: z.string().optional().refine(
    (date) => !date || !isNaN(Date.parse(date)),
    'Listing date must be a valid ISO 8601 date string'
  ),
  companyDescription: z.string().optional(),
  registrar: z.string().max(255).nullable().optional(), // Allow null when not available
  leadManagers: z.array(z.string()).nullable().optional(),
  symbol: z.string().nullable().optional(), // NSE/BSE stock symbol (nullable for RIGHTS/NCD)
  isin: z.string().length(12).nullable().optional(), // ISIN code (12 characters, nullable when not available)
  // W-82 round 2: filing persister sent `cin` in the upsertIPO payload but this
  // schema had no field for it, so it was silently dropped before ipoData was
  // ever built. CIN format: 21 chars, uppercase letters + digits only.
  cin: z.string().regex(/^[A-Z0-9]{21}$/, 'CIN must be 21 uppercase alphanumeric characters').optional(),
  // OD-85 (§2.3.3.2 "Source record keys"): the source's own OFFERING-level record number(s) for
  // this record. Declared here because z.object strips unknown keys — without it the keys would be
  // dropped before resolveIpoRow ever saw them.
  sourceKeys: z.array(z.object({
    source: z.string().min(1).max(40),
    keyType: z.enum(['BSE_IPO_NO', 'CG_PAGE_ID', 'NSE_ISSUE']),
    keyValue: z.string().min(1).max(64),
    attrs: z.record(z.string(), z.unknown()).optional(),
    recordOpenDate: z.string().nullable().optional(),
  })).optional()
}).refine(
  (data) => {
    // #963: openDate/closeDate are now optional (a source can have neither).
    // Only compare when both are actually present — an absent date is not a
    // date-ordering violation.
    if (data.openDate === undefined || data.closeDate === undefined) {
      return true;
    }
    return new Date(data.closeDate) >= new Date(data.openDate);
  },
  {
    message: 'Close date must be after or equal to open date',
    path: ['closeDate']
  }
).refine(
  (data) => {
    // Only validate if both values are present (not undefined)
    if (data.priceRangeMin === undefined || data.priceRangeMax === undefined) {
      return true;
    }
    return data.priceRangeMax >= data.priceRangeMin;
  },
  {
    message: 'Price range max must be greater than or equal to price range min',
    path: ['priceRangeMax']
  }
)
// Note: Removed strict validation for symbol/leadManagers
// These fields are optional/nullable and may not be available from all sources
// Particularly for Rights Issues (RI) and Debt Issues (NCD) on BSE
// The application layer should handle missing fields appropriately;

export type ScrapedIPO = z.infer<typeof ScrapedIPOSchema>;

// E-bse-missing-date-today: BSE alone may send no status (no window and no stated withdrawal or
// postponement), so the stored one stays. Every other source is still refused without one.
export const BSEScrapedIPOSchema = ScrapedIPOSchema.safeExtend({
  status: ScrapedIPOSchema.shape.status.optional(),
});

export function validateBSEIPOData(data: unknown): ReturnType<typeof validateIPOData> {
  const parsed = BSEScrapedIPOSchema.safeParse(data);
  return parsed.success ? { success: true, data: parsed.data as ScrapedIPO } : { success: false, error: parsed.error };
}

// ==================== MONEYCONTROL IPO SCHEMA ====================

export const MoneycontrolIPOSchema = ScrapedIPOSchema.merge(z.object({
  dataSource: z.literal('MONEYCONTROL'),
  rating: z.number().min(0).max(5).optional(), // Moneycontrol's IPO rating (0-5 stars)
  listingGains: z.number().optional(), // Expected listing gains percentage
  // Subscription %s parsed from Moneycontrol's table, carried so the orchestrator
  // can persist a subscription snapshot for symbol-less SME IPOs (optional —
  // only present/populated for currently-bidding rows).
  totalSubscription: z.number().min(0).optional(),
  qibSubscription: z.number().min(0).optional(),
  niiSubscription: z.number().min(0).optional(),
  retailSubscription: z.number().min(0).optional(),
  // W-116: Moneycontrol's list/table pages never print a separate open/close
  // date column — the scraper used to ESTIMATE them from listingDate/allotmentDate
  // (closeDate = listingDate - 3d, openDate = closeDate - 7d) and emitted the
  // guess as if it were a scraped value. On production every IPO Moneycontrol
  // touched got fabricated dates (Skyways: real 24-27 Aug, Moneycontrol printed
  // "22-29 Aug", both landing on a Saturday). ScrapedIPOSchema requires these as
  // non-optional strings for sources that DO expose a real column (NSE/BSE);
  // Moneycontrol has no such column, so override both to optional here and let
  // the scraper omit them entirely rather than compute a value it never read.
  openDate: z.string().optional().refine(
    (date) => !date || !isNaN(Date.parse(date)),
    'Open date must be a valid ISO 8601 date string'
  ),
  closeDate: z.string().optional().refine(
    (date) => !date || !isNaN(Date.parse(date)),
    'Close date must be a valid ISO 8601 date string'
  ),
}));

export type MoneycontrolIPO = z.infer<typeof MoneycontrolIPOSchema>;

/**
 * Validate Moneycontrol scraped IPO data
 * @param data - Raw scraped Moneycontrol data
 * @returns Validation result with parsed data or error
 */
export function validateMoneycontrolIPOData(data: unknown): {
  success: boolean;
  data?: MoneycontrolIPO;
  error?: z.ZodError;
} {
  try {
    const parsed = MoneycontrolIPOSchema.parse(data);
    return { success: true, data: parsed };
  } catch (error) {
    if (error instanceof z.ZodError) {
      return { success: false, error };
    }
    throw error;
  }
}

// ==================== CHITTORGARH IPO SCHEMA ====================

export const ChittorgarhIPOSchema = ScrapedIPOSchema.merge(z.object({
  dataSource: z.literal('CHITTORGARH'),
  /**
   * The link-VERIFIER page this row's anchor pointed at (T-403 M-6/H-1).
   *
   * H-1: this lived OUTSIDE the schema, as a type-level intersection only. zod
   * strips unknown keys, so `ChittorgarhIPOSchema.parse()` deleted it on every
   * row and the orchestrator's `validatedIPO.verifierUrl` was ALWAYS undefined —
   * `ipos.verifier_url` was NULL for every IPO in production and the verifier
   * rung could never run. A field the pipeline reads must be a field the schema
   * keeps.
   *
   * Host-validated here as well as at the write (`recordDocumentSourceHints`)
   * and at the read (`loadCandidateIpos`): this value is fetched later, so the
   * host is not a formality.
   */
  verifierUrl: z
    .string()
    .url()
    .refine(isVerifierUrl, 'verifierUrl must be an https URL on chittorgarh.com')
    .optional(),
  // OD-172 (SEBI PR No. 76/2026): no GMP field. `parse()` deletes any key not
  // in the schema, so a Chittorgarh row can never carry a GMP value onward.
  // W-116b: Chittorgarh's own close-date column is sometimes empty for a
  // far-future IPO or a RIGHTS/NCD record. The scraper used to default this
  // to openDate + 3 days and emit the guess as if it were scraped (same
  // class as W-116's Moneycontrol fix) - override to optional so the
  // scraper can omit it instead of fabricating a value it never read.
  closeDate: z.string().optional().refine(
    (date) => !date || !isNaN(Date.parse(date)),
    'Close date must be a valid ISO 8601 date string'
  ),
}));

/**
 * A Chittorgarh row, including the link-VERIFIER page the row's anchor pointed
 * at (T-403 M-6/H-1).
 *
 * `verifierUrl` is not IPO data — no source competes over it and it is not in
 * the field-priority matrix. It is a pointer document discovery uses to check
 * whether an exchange URL we failed on was simply the wrong URL; a document is
 * NEVER stored from that host (`company-host-source.ts` enforces that
 * structurally). It is nonetheless part of the SCHEMA rather than a type-level
 * add-on, because anything not in the schema is deleted by `parse()`.
 */
export type ChittorgarhIPO = z.infer<typeof ChittorgarhIPOSchema>;

/**
 * Validate Chittorgarh scraped IPO data
 * @param data - Raw scraped Chittorgarh data
 * @returns Validation result with parsed data or error
 */
export function validateChittorgarhIPOData(data: unknown): {
  success: boolean;
  data?: ChittorgarhIPO;
  error?: z.ZodError;
} {
  try {
    const parsed = ChittorgarhIPOSchema.parse(data);
    return { success: true, data: parsed };
  } catch (error) {
    if (error instanceof z.ZodError) {
      return { success: false, error };
    }
    throw error;
  }
}

// ==================== SCRAPED SUBSCRIPTION SCHEMA ====================

export const ScrapedSubscriptionSchema = z.object({
  ipoCompanyName: z.string().min(1, 'IPO company name is required'),
  ipoSymbol: z.string().optional(), // NSE/BSE stock symbol
  qibSubscription: z.number().min(0, 'QIB subscription must be non-negative').optional(),
  niiSubscription: z.number().min(0, 'NII subscription must be non-negative').optional(),
  retailSubscription: z.number().min(0, 'Retail subscription must be non-negative').optional(),
  totalSubscription: z.number().min(0, 'Total subscription must be non-negative'),
  employeeSubscription: z.number().min(0, 'Employee subscription must be non-negative').optional(),
  anchorInvestorSubscription: z.number().min(0).optional(),
  bNIISubscription: z.number().min(0).optional(),
  sNIISubscription: z.number().min(0).optional(),
  retailHNISubscription: z.number().min(0).optional(),
  retailOthersSubscription: z.number().min(0).optional(),
  // Share counts behind the multiples (NSE ships these on the Total row).
  qibSharesOffered: z.number().int().min(0).optional(),
  qibSharesBid: z.number().int().min(0).optional(),
  niiSharesOffered: z.number().int().min(0).optional(),
  niiSharesBid: z.number().int().min(0).optional(),
  bNiiSharesOffered: z.number().int().min(0).optional(),
  bNiiSharesBid: z.number().int().min(0).optional(),
  sNiiSharesOffered: z.number().int().min(0).optional(),
  sNiiSharesBid: z.number().int().min(0).optional(),
  retailSharesOffered: z.number().int().min(0).optional(),
  retailSharesBid: z.number().int().min(0).optional(),
  employeeSharesOffered: z.number().int().min(0).optional(),
  employeeSharesBid: z.number().int().min(0).optional(),
  totalSharesBid: z.number().int().min(0).optional(),
  sharesOffered: z.number().int().min(0).optional(),
  // T-266: how much of the market this figure covers. CONSOLIDATED = both
  // exchange books (NSE /api/ipo-active-category); EXCHANGE_ONLY = one book
  // (NSE /api/ipo-current-issue, or the BSE API). A partial figure must never
  // be published as the whole-market number - see data-persister.ts.
  coverage: z.enum(['CONSOLIDATED', 'EXCHANGE_ONLY']).optional(),
  // SME only: the reserved shares the exchange counts inside NII. Read by the writer, never stored here.
  marketMakerShares: z.number().int().positive().optional(),
  // NSE SME only: NII and bNII bids are NSE's own and may hold the market maker's bid (OD-397). Stored with them.
  niiMayIncludeMarketMaker: z.boolean().optional(),
  // Set only by a reader that passes on a time the exchange printed; absent means `timestamp` is not the exchange's.
  exchangeTimed: z.boolean().optional(),
  // The exchange printed the bids but no total; the total is ours (bids over the issue's shares).
  computedFromBids: z.boolean().optional(),
  timestamp: z.string().refine(
    (date) => !isNaN(Date.parse(date)),
    'Timestamp must be a valid ISO 8601 date string'
  )
});

export type ScrapedSubscription = z.infer<typeof ScrapedSubscriptionSchema>;

// ==================== VALIDATION FUNCTIONS ====================

/**
 * Validate scraped IPO data with Zod schema
 * @param data - Raw scraped IPO data
 * @returns Validation result with parsed data or error
 */
export function validateIPOData(data: unknown): {
  success: boolean;
  data?: ScrapedIPO;
  error?: z.ZodError;
} {
  try {
    const parsed = ScrapedIPOSchema.parse(data);
    return { success: true, data: parsed };
  } catch (error) {
    if (error instanceof z.ZodError) {
      return { success: false, error };
    }
    throw error;
  }
}

/**
 * Validate scraped subscription data with Zod schema
 * @param data - Raw scraped subscription data
 * @returns Validation result with parsed data or error
 */
export function validateSubscriptionData(data: unknown): {
  success: boolean;
  data?: ScrapedSubscription;
  error?: z.ZodError;
} {
  try {
    const parsed = ScrapedSubscriptionSchema.parse(data);
    return { success: true, data: parsed };
  } catch (error) {
    if (error instanceof z.ZodError) {
      return { success: false, error };
    }
    throw error;
  }
}

/**
 * Sanitize company name for safe database insertion
 * Removes HTML tags, trims whitespace, limits length
 */
export function sanitizeCompanyName(name: string): string {
  // Delegates to the shared canonical display-name sanitizer (#42) so the
  // HTML-strip + trailing-status-token rule lives in exactly one place and the
  // scraper create-path and the IPORepository write choke point stay in lock-step.
  if (!name) {
    console.warn('[sanitizeCompanyName] Called with null/undefined name');
    return '';
  }
  return sanitizeDisplayCompanyName(name);
}

/**
 * Coerce a non-positive or absent numeric to null (Stage A.5 / substance gate).
 * IPO money/size fields stored as 0 are a substance bug — 0 does NOT mean a free
 * issue, it means "unknown" — and a stored 0 masquerades as 100% coverage in any
 * non-null count. Use this at the write boundary so issue_size (etc.) is NULL when
 * unknown rather than a misleading 0. Accepts a number or a numeric string.
 */
export function coercePositiveOrNull(value: number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n;
}

export interface IpoDateSet {
  openDate?: Date | string | null;
  closeDate?: Date | string | null;
  allotmentDate?: Date | string | null;
  listingDate?: Date | string | null;
}

function toEpoch(value: Date | string | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  const t = value instanceof Date ? value.getTime() : Date.parse(String(value));
  return Number.isFinite(t) ? t : null;
}

const IPO_DATE_KEYS = ['openDate', 'closeDate', 'allotmentDate', 'listingDate'] as const;

/**
 * #1229: the date set a cross-field rule must judge — this write's value where
 * it carries the key, else the stored row's. Exported so every door that judges
 * dates builds the merged view the same way.
 */
export function mergedDateSet(
  incoming: Record<string, any>,
  storedRow?: Record<string, any> | null
): Required<IpoDateSet> {
  const merged: Required<IpoDateSet> = { openDate: null, closeDate: null, allotmentDate: null, listingDate: null };
  for (const key of IPO_DATE_KEYS) {
    // An undefined key is not a claim (mappers emit `openDate: undefined`); an
    // explicit null is this write's claim and is kept.
    merged[key] = incoming[key] !== undefined ? incoming[key] : (storedRow?.[key] ?? null);
  }
  return merged;
}

/**
 * #1229: the date keys THIS write carries that the merged record (stored row +
 * this write) really refuses. A stored value the merged verdict blames is never
 * returned: it is not this write's claim, and repairing a stored row is a repair
 * tool's job, not a write door's. With no stored row the merged view is the
 * write alone (the stricter evaluation: it may refuse more, never admit more).
 */
export function incomingDatesRefusedOnMergedRecord(
  incoming: Record<string, any>,
  storedRow?: Record<string, any> | null
): Array<(typeof IPO_DATE_KEYS)[number]> {
  const merged = mergedDateSet(incoming, storedRow);
  const safe = sanitizeIpoDates(merged);
  return IPO_DATE_KEYS.filter((key) => incoming[key] !== undefined && merged[key] != null && safe[key] == null);
}

/**
 * Write-path date-plausibility guard (#41 / #52). A current scrape MUST NOT stomp
 * an IPO's dates. The lifecycle ordering is strict: open < close < allotment <
 * listing. This guard drops the single field that contradicts the others, using
 * `listing_date` as the disambiguator since the corrupt field is not always the
 * same one:
 *   - WINDLAS/AAA/CMS/STALLION: old IPO, listing absent, allotment is the stable
 *     original (years ago) and a current scrape stomped open/close into the future
 *     -> anchor on allotment; null the open/close that don't precede it.
 *   - Leapfrog: current IPO, listing present and consistent with open/close, and the
 *     ALLOTMENT is the outlier (lands before open) -> trust listing-corroborated
 *     open/close; null the bad allotment instead.
 * Also nulls an open>close inversion. Returns a NEW object with offending fields
 * nulled; never throws. Pure (no clock) — the verdict is derivable from the inputs.
 */
// T-306 F2: when a present listing_date conflicts with open/close, this threshold
// decides which side is the corrupt one. A listing that sits FAR in the past
// relative to open/close (> this many ms) is the WINDLAS "stomp" signature — a
// rescrape overwrote open/close with future junk while the old, stable listing
// survived, so listing is the trustworthy anchor. A listing that is only
// mildly/near-term inconsistent with an otherwise self-coherent open/close pair
// is itself the outlier (the kwality-walls-india-ltd shape: open/close ~80 days
// after listing) — keep open/close, null the listing instead. 180 days cleanly
// separates the two real prod shapes seen so far (~80 days vs ~4.7 years).
const FAR_PAST_ANCHOR_THRESHOLD_MS = 180 * 24 * 60 * 60 * 1000;

/**
 * Same open/close/allotment/listing ordering rule that `isDateSequenceCoherent`
 * (ipo-date-plausibility.ts) DETECTS — this function is the write-path twin that
 * RESOLVES a detected violation by nulling the offending field(s). Keep both in
 * sync: a pair this function treats as impossible must also be a pair the
 * coherence check flags, and vice versa (T-306 reconciliation).
 */
export function sanitizeIpoDates(dates: IpoDateSet): IpoDateSet {
  const result: IpoDateSet = { ...dates };
  const open = toEpoch(dates.openDate);
  const close = toEpoch(dates.closeDate);
  const allot = toEpoch(dates.allotmentDate);
  const listing = toEpoch(dates.listingDate);

  // open > close is impossible — both are suspect, drop both.
  if (open !== null && close !== null && open > close) {
    result.openDate = null;
    result.closeDate = null;
    return result;
  }

  // T-309 presence-coherence: a FUTURE-or-recent listing_date with NEITHER an
  // open_date NOR a close_date is unconfirmable (an IPO cannot be scheduled to
  // list before it is scheduled to open) — null the listing rather than let it
  // stand alone. Gated on close also being absent so a T-306-shape row (open
  // null, close present) is left for the ORDER-based branches below to
  // resolve on their own terms. Gated to future/near-term listings (mirrors
  // isDateSequenceCoherent's identical gate) so this does not fight the
  // WINDLAS-shape stomp further below, which deliberately keeps a far-past
  // listing alone as the trustworthy anchor.
  if (listing !== null && open === null && close === null) {
    const isFarPast = Date.now() - listing > FAR_PAST_ANCHOR_THRESHOLD_MS;
    if (!isFarPast) {
      result.listingDate = null;
      return result;
    }
  }

  if (listing !== null) {
    const closeConflict = close !== null && close >= listing;
    const openConflict = open !== null && open >= listing;
    if (closeConflict || openConflict) {
      const anchor = close ?? open;
      const gap = anchor !== null ? anchor - listing : null;
      if (gap !== null && gap > FAR_PAST_ANCHOR_THRESHOLD_MS) {
        // WINDLAS-shape stomp: listing is the stable anchor, open/close are junk.
        if (closeConflict) result.closeDate = null;
        if (openConflict) result.openDate = null;
      } else {
        // kwality-shape: open/close are self-coherent and near-term; listing is
        // the outlier that must not be allowed to null two GOOD dates.
        result.listingDate = null;
      }
    }

    // allotment must sit between the (possibly just-resolved) close/open and
    // listing; if it precedes that window or follows a still-present listing
    // it is the outlier, not open/close/listing.
    if (allot !== null) {
      const resolvedClose = toEpoch(result.closeDate);
      const resolvedOpen = toEpoch(result.openDate);
      const resolvedListing = toEpoch(result.listingDate);
      // (T-306 F reconciliation) close>=allotment is incoherent on its own —
      // matches isDateSequenceCoherent's "close_date is at/after allotment_date"
      // rule, independent of whether listing also conflicts.
      const closeConflict = resolvedClose !== null && resolvedClose >= allot;
      // open>allotment (strict) only matters when close was already nulled above
      // (the WINDLAS-shape stomp) — mirrors the detector's open-vs-allotment rule.
      const openConflict = resolvedClose === null && resolvedOpen !== null && resolvedOpen > allot;
      // allotment>=listing (was strict `>`) — matches the detector's
      // "allotment_date is at/after listing_date" rule, which treats equality
      // as incoherent too.
      const listingConflict = resolvedListing !== null && allot >= resolvedListing;
      if (closeConflict || openConflict || listingConflict) result.allotmentDate = null;
    }
  } else if (allot !== null) {
    // No listing: allotment is the stable original record — open/close must precede it.
    if (close !== null && close >= allot) result.closeDate = null;
    if (open !== null && open >= allot) result.openDate = null;
  }
  return result;
}

// Tokens that mark a string as a registrar NAME (vs an address/garbage segment).
const REGISTRAR_KEYWORDS = /(registrar|technolog|services|consultant|securities|share|investor|corporate|capital|bigshare|link\s*intime|cameo|kfin|karvy|maashitla|skyline|purva|integrated|beetal|alankit|\bmas\b)/i;

/**
 * Sanitize a scraped registrar string (#45). Registrars arrive polluted with address
 * and contact blocks delimited by '^', tabs, or newlines (e.g.
 * "CAMEO CORPORATE SERVICES LTD.^Subramanian Building,..." or
 * "1\tKfin Technologies Limited\tM Murali Krishna\tTel.: ..."). This picks the
 * registrar-name segment, trims trailing address/contact text, and re-spaces a glued
 * legal suffix. It does NOT collapse distinct variants (Kfin vs Karvy) — that is the
 * risky canonicalization deferred for mis-map risk; this only removes pollution.
 * Returns null for an empty/absent value.
 */
export function sanitizeRegistrar(value: string | null | undefined): string | null {
  if (!value) return null;
  const segments = String(value).split(/[\^\t\n\r]+/).map((s) => s.trim()).filter(Boolean);
  if (segments.length === 0) return null;
  // Prefer a segment that reads like a registrar name; else the most-alphabetic segment.
  const byAlpha = [...segments].sort((a, b) => b.replace(/[^a-z]/gi, '').length - a.replace(/[^a-z]/gi, '').length);
  let s = segments.find((x) => REGISTRAR_KEYWORDS.test(x)) ?? byAlpha[0];
  // Cut trailing contact/address riding on the same segment.
  s = s.split(/\s*(?:Tel\.?:|E-?mail:|Phone:|,\s*\d)/i)[0].trim();
  // Re-insert a space where a legal suffix got glued to the name ("TechnologiesLimited").
  s = s.replace(/([a-z])(Limited|Ltd\.?|Private\b)/g, '$1 $2').replace(/\s+/g, ' ').trim();
  return s || null;
}

// A cell/segment that reads like a company (vs a bare person name or a
// contact-detail fragment) for lead-manager pollution filtering.
const CONTACT_MARKER = /\s*(?:Tel\.?:|E-?mail:|Phone:)/i;
const COMPANY_ENTITY_KEYWORDS = /(securities|capital|finance|financial|bank|services|advisors?|advisory|partners|corp\.?|inc\.?|limited|ltd\.?|llp|pvt\.?)/i;

const GENERIC_FIRM_WORDS = new Set(
  'advisor advisors advisory private pvt limited ltd llp service services capital financial finance securities management markets market company co the and'.split(' ')
);

/** A name made only of generic words is the tail of a wrapped or cut name ("Advisors Private Limited"), never a firm. */
export function isFirmNameFragment(name: string): boolean {
  const words = name.toLowerCase().replace(/\([^)]*\)/g, ' ').split(/[^a-z0-9]+/).filter(Boolean);
  return words.every((w) => GENERIC_FIRM_WORDS.has(w));
}

/**
 * Sanitize a scraped lead_managers array (#T-299 P2-8). Some sources capture a
 * two-column contact table (e.g. compliance-officer name + phone/email) instead
 * of, or glued alongside, the actual Book Running Lead Manager row, joining the
 * two table cells with a literal tab inside one array entry — e.g.
 * `["ICICI Securities Limited\tKishan Rastogi", "Rahul Sharma\tTel: ...E-mail: ..."]`.
 * Every entry is split on tabs into its cells; a cell is kept only if it reads
 * like a company name (legal-entity keyword) and has any trailing contact info
 * (Tel:/E-mail:/Phone:) cut off. The keyword test applies only to those contact-table
 * shapes; a standalone entry without keyword ("BNP Paribas") is kept. Returns null for an empty/absent value or when
 * nothing survives the filter (never invents a manager name).
 */
export function sanitizeLeadManagers(value: string[] | null | undefined): string[] | null {
  if (!value || value.length === 0) return null;

  const kept: string[] = [];
  for (const raw of value) {
    const cells = String(raw).split(/\t+/).map((c) => c.trim()).filter(Boolean);
    for (let cell of cells) {
      const hadContact = CONTACT_MARKER.test(cell);
      cell = cell.split(CONTACT_MARKER)[0].trim();
      if (!cell || isFirmNameFragment(cell)) continue;
      // Only a contact-table shape (tab-joined cells, or trailing Tel:/E-mail:) needs the
      // company-keyword test. A standalone entry is a list item in its own right, and many real
      // lead managers carry no legal keyword ("BNP Paribas", "JP Morgan India", "Nuvama Wealth").
      const pollutionShape = cells.length > 1 || hadContact;
      const hasKeyword = COMPANY_ENTITY_KEYWORDS.test(cell);
      if (pollutionShape && !hasKeyword) continue;
      if (!hasKeyword) {
        // A keyword-less standalone entry must still read like a firm: at least two words (a
        // lone token is a split fragment such as "Batlivala" from "Batlivala & Karani"), no
        // e-mail or phone digits.
        if (cell.split(/\s+/).length < 2 || /@|\d{3,}/.test(cell)) continue;
      }
      kept.push(cell);
    }
  }

  const deduped = Array.from(new Set(kept));
  return deduped.length > 0 ? deduped : null;
}

/**
 * Consolidation-output write choke (#42/#45/#52). The create path sanitizes
 * company_name / registrar / dates inline while building the insert record, but the
 * consolidation UPDATE path writes `consolidationResult.consolidatedData` directly
 * via `ipoRepository.update` — so a per-field merge that picks an unsanitized winning
 * value (a name with a trailing status token, a registrar with an address block, or a
 * date field merged from a different-vintage source that breaks the ordering) is
 * persisted UNGUARDED, re-introducing exactly the pollution the create path removed.
 *
 * This re-applies all three sanitizers to a merged write record just before it is
 * written, so every write path — create AND consolidation-update — enforces the same
 * substance guarantees. Only fields PRESENT on the record are touched (so a partial
 * update never invents keys); the input is not mutated.
 */
export function sanitizeIpoWriteFields<T extends Record<string, any>>(
  record: T,
  storedRow?: Record<string, any> | null
): T {
  const out: Record<string, any> = { ...record };

  if (typeof out.companyName === 'string' && out.companyName) {
    out.companyName = sanitizeCompanyName(out.companyName);
  }
  if ('registrar' in out) {
    out.registrar = sanitizeRegistrar(out.registrar);
  }
  if ('leadManagers' in out) {
    out.leadManagers = sanitizeLeadManagers(out.leadManagers);
  }
  if ('sector' in out && typeof out.sector === 'string') {
    // '' passes z.string().optional() and plants a blank that both renders as empty
    // AND defeats NULL-based backfill filters — normalize to undefined (column untouched).
    out.sector = out.sector.trim() || undefined;
  }

  const hasAnyDate = ['openDate', 'closeDate', 'allotmentDate', 'listingDate'].some(
    (k) => k in out
  );
  if (hasAnyDate) {
    // #1229: every date rule here is cross-field (open<close<allotment<listing,
    // "listing needs an open or close"), so it MUST be evaluated on the MERGED
    // record: this update's key when it carries one, else the stored row's value.
    // Evaluated on the partial update alone, a listing-only write (glass-wall,
    // stored open/close, incoming listing 2026-09-16) looked like "listing with
    // no open" and was nulled every cycle. With no stored row (create door, or a
    // row that could not be read) the merged view IS the record, i.e. the
    // stricter partial-only evaluation: it may drop, it never admits more.
    // Only the keys the record actually carried are written back, so an absent
    // key stays absent (a partial update must not null a column it never
    // intended to touch).
    for (const key of incomingDatesRefusedOnMergedRecord(out, storedRow)) out[key] = null;
  }

  return out as T;
}

/**
 * Sanitize subscription number to prevent injection
 * Ensures valid numeric value within reasonable bounds
 */
export function sanitizeSubscriptionNumber(value: any): number {
  const parsed = parseFloat(value);
  if (isNaN(parsed) || parsed < 0) {
    throw new Error('Invalid subscription number');
  }
  // Cap at reasonable max (10000x subscribed is extremely rare)
  return Math.min(parsed, 10000);
}

/**
 * Generate slug from company name (using canonical slug utility)
 *
 * @deprecated Import directly from '@ipodhan/shared/utils/slug' instead
 * This re-export is provided for backward compatibility
 *
 * @param companyName - Company name to slugify
 * @returns URL-friendly slug
 */
export function generateSlug(companyName: string): string {
  return generateIPOSlug(companyName);
}

// ==================== IPO ALERTS API SCHEMAS ====================

/**
 * IPO Alerts API Response Schema
 * Note: API uses underscore_case field naming
 */
export const IPOAlertsAPIIPOSchema = z.object({
  id: z.string().min(1, 'API IPO ID is required'),
  company_name: z.string().min(1, 'Company name is required'),
  issue_size: z.number().positive('Issue size must be positive'),
  price_range: z.object({
    min: z.number().positive('Price range min must be positive'),
    max: z.number().positive('Price range max must be positive')
  }).refine(
    (data) => data.max >= data.min,
    {
      message: 'Price range max must be greater than or equal to min',
      path: ['max']
    }
  ),
  open_date: z.string().refine(
    (date) => !isNaN(Date.parse(date)),
    'Open date must be a valid date string'
  ),
  close_date: z.string().refine(
    (date) => !isNaN(Date.parse(date)),
    'Close date must be a valid date string'
  ),
  status: z.enum(['OPEN', 'UPCOMING', 'CLOSED', 'LISTED', 'WITHDRAWN', 'POSTPONED', 'DELISTED'], {
    message: 'Invalid IPO status'
  }),
  category: z.enum(['MAINBOARD', 'SME', 'RIGHTS', 'NCD'], {
    message: 'Invalid IPO category'
  }),
  exchange: z.enum(['NSE', 'BSE', 'BOTH'], {
    message: 'Invalid exchange'
  }),
  sector: z.string().max(100).optional(),
  lot_size: z.number().int().positive().optional(),
  face_value: z.number().int().positive().optional(),
  allotment_date: z.string().optional().refine(
    (date) => !date || !isNaN(Date.parse(date)),
    'Allotment date must be a valid date string'
  ),
  listing_date: z.string().optional().refine(
    (date) => !date || !isNaN(Date.parse(date)),
    'Listing date must be a valid date string'
  ),
  company_description: z.string().optional(),
  registrar: z.string().max(255).optional(),
  lead_managers: z.array(z.string()).optional()
}).refine(
  (data) => new Date(data.close_date) >= new Date(data.open_date),
  {
    message: 'Close date must be after or equal to open date',
    path: ['close_date']
  }
);

export type IPOAlertsAPIIPO = z.infer<typeof IPOAlertsAPIIPOSchema>;

/**
 * Validate IPO Alerts API response data
 * @param data - Raw API response data
 * @returns Validation result with parsed data or error
 */
export function validateIPOAlertsIPOData(data: unknown): {
  success: boolean;
  data?: IPOAlertsAPIIPO;
  error?: z.ZodError;
} {
  try {
    const parsed = IPOAlertsAPIIPOSchema.parse(data);
    return { success: true, data: parsed };
  } catch (error) {
    if (error instanceof z.ZodError) {
      return { success: false, error };
    }
    throw error;
  }
}

/**
 * Map the IPO Alerts API's `category` (MAINBOARD/SME/RIGHTS/NCD) onto the
 * post-Story-11.8 segment + offeringType pair. MAINBOARD/SME are market
 * segments (offeringType stays the IPO Alerts default of 'IPO'); RIGHTS/NCD
 * are offering types with no market segment (segment is null, matching
 * `ScrapedIPOSchema`'s "nullable for RIGHTS/InvITs/REITs/NCDs" contract).
 */
function segmentAndOfferingTypeFromAlertsCategory(
  category: IPOAlertsAPIIPO['category']
): { segment: 'MAINBOARD' | 'SME' | null; offeringType: 'IPO' | 'RIGHTS' | 'NCD' } {
  if (category === 'RIGHTS' || category === 'NCD') {
    return { segment: null, offeringType: category };
  }
  return { segment: category, offeringType: 'IPO' };
}

/**
 * Transform IPO Alerts API data to IPODhan ScrapedIPO format
 * Converts API underscore_case to camelCase and maps fields
 * @param apiData - Validated IPO Alerts API data
 * @returns Transformed ScrapedIPO data
 */
export function transformIPOAlertsData(apiData: IPOAlertsAPIIPO): ScrapedIPO {
  const { segment, offeringType } = segmentAndOfferingTypeFromAlertsCategory(apiData.category);

  return {
    companyName: sanitizeCompanyName(apiData.company_name),
    issueSize: apiData.issue_size,
    priceRangeMin: apiData.price_range.min,
    priceRangeMax: apiData.price_range.max,
    openDate: apiData.open_date,
    closeDate: apiData.close_date,
    listingExchange: apiData.exchange,
    segment,
    offeringType,
    sector: apiData.sector,
    status: apiData.status,
    lotSize: apiData.lot_size,
    faceValue: apiData.face_value,
    allotmentDate: apiData.allotment_date,
    listingDate: apiData.listing_date,
    companyDescription: apiData.company_description,
    registrar: apiData.registrar,
    leadManagers: apiData.lead_managers
  };
}
