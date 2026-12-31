/**
 * Offering Type Detection Utility
 *
 * Detects offering type and segment from stock symbol and exchange metadata.
 * Story 11.8: Restructure Category Field into Segment + Offering Type
 */

import { canonicalNseSeries } from './nse-series.js';

/**
 * Detect offering type from stock symbol suffix
 *
 * Analyzes symbol patterns to identify offering type:
 * - TDR suffix → TENDER offer
 * - BUYBACK keyword → BUYBACK
 * - DELISTING keyword → DELISTING
 * - Default → IPO
 *
 * @param symbol - Stock symbol (e.g., "3IINFOLTDR", "ACMELTD")
 * @returns Offering type enum value
 *
 * @example
 * detectOfferingTypeFromSymbol("3IINFOLTDR") // returns "TENDER"
 * detectOfferingTypeFromSymbol("ACMELTD") // returns "IPO"
 * detectOfferingTypeFromSymbol("COMPANY-BUYBACK") // returns "BUYBACK"
 */
export function detectOfferingTypeFromSymbol(symbol: string): string {
  if (!symbol) {
    return 'IPO';
  }

  const symbolUpper = symbol.toUpperCase().trim();

  // Corporate actions - high priority detection
  // TENDER offers (like "3i Infotech" TDR)
  if (symbolUpper.endsWith('TDR') || symbolUpper.includes('TENDER')) {
    return 'TENDER';
  }

  // BUYBACK offers
  if (symbolUpper.includes('BUYBACK')) {
    return 'BUYBACK';
  }

  // DELISTING offers
  if (symbolUpper.includes('DELISTING')) {
    return 'DELISTING';
  }

  // Default to IPO
  return 'IPO';
}

/**
 * Detect segment (MAINBOARD vs SME) from exchange list
 *
 * Analyzes exchange platform metadata to determine listing segment:
 * - NSE-SME or BSE-SME → SME
 * - NSE EMERGE platform → SME
 * - NSE or BSE (main) → MAINBOARD
 * - No usable exchange text at all → unknown (null), never defaulted
 *
 * Item 2 slice 3a (RCA doc item 2, write site #4 — the BSE list-page caller
 * feeds `[platform]` where `platform` can be a blank cell): an empty array,
 * or an array whose entries are all blank/falsy, carries NO board signal.
 * The old default of MAINBOARD here asserted a fact the caller never had. A
 * non-blank exchange string naming an actual board (e.g. "NSE", "BSE-MAIN")
 * IS a genuine positive MAINBOARD signal and still resolves to MAINBOARD.
 *
 * @param listingExchanges - Array of exchange codes (e.g., ["NSE", "BSE-MAIN"])
 * @returns Segment enum value ("MAINBOARD" or "SME"), or `null` when no
 *          caller-supplied exchange text carries any signal at all.
 *
 * @example
 * detectSegmentFromExchange(["NSE", "BSE-MAIN"]) // returns "MAINBOARD"
 * detectSegmentFromExchange(["BSE-SME"]) // returns "SME"
 * detectSegmentFromExchange(["NSE-SME"]) // returns "SME"
 * detectSegmentFromExchange(["NSE EMERGE"]) // returns "SME"
 * detectSegmentFromExchange([]) // returns null (unknown)
 * detectSegmentFromExchange(['']) // returns null (unknown)
 */
export function detectSegmentFromExchange(listingExchanges: string[]): string | null {
  const meaningful = (listingExchanges || [])
    .map((exchange) => (exchange || '').trim())
    .filter(Boolean);

  if (meaningful.length === 0) {
    return null; // no signal at all — never default to MAINBOARD
  }

  // Check each exchange for SME indicators
  const hasSME = meaningful.some((exchange) => {
    const exchangeUpper = exchange.toUpperCase().trim();
    return (
      exchangeUpper.includes('SME') ||
      exchangeUpper.includes('EMERGE') || // BSE SME platform name
      exchangeUpper === 'NSE-SME' ||
      exchangeUpper === 'BSE-SME'
    );
  });

  return hasSME ? 'SME' : 'MAINBOARD';
}

/**
 * Detect offering type from BSE IPO type field
 *
 * BSE provides an explicit IPO type field in their data.
 * This function maps BSE types to our offering type enum.
 *
 * @param bseIpoType - BSE IPO type string
 * @returns Offering type enum value
 *
 * @example
 * detectOfferingTypeFromBSEType("RIGHTS ISSUE") // returns "RIGHTS"
 * detectOfferingTypeFromBSEType("NCD") // returns "NCD"
 * detectOfferingTypeFromBSEType("IPO") // returns "IPO"
 */
export function detectOfferingTypeFromBSEType(bseIpoType: string): string {
  if (!bseIpoType) {
    return 'IPO';
  }

  const typeUpper = bseIpoType.toUpperCase().trim();

  // BSE SHORT CODES first (the public-issues table/API "Type of Issue" values).
  // These are what BSE actually serves — the long-word matches below never hit them,
  // which is how OTB/DPI/RI corporate actions were ingested as offering_type='IPO'
  // (the #23 pollution recurrence: Zydus/Garware buybacks, Muthoot NCDs, rights).
  if (/\bOTB\b/.test(typeUpper)) {
    // Offer To Buy: takeover open offer or buyback tender — conservatively TENDER
    // (the authoritative BUYBACK split needs IR_FLAG_FULL — see detectOfferingTypeFromBSEIRFlag)
    return 'TENDER';
  }
  if (/\bDPI\b/.test(typeUpper) || typeUpper.includes('DEBT ISSUE')) {
    return 'NCD'; // Debt Public Issue
  }
  if (/\bRI\b/.test(typeUpper)) {
    return 'RIGHTS';
  }

  // Map BSE types to our enum
  if (typeUpper.includes('RIGHTS')) {
    return 'RIGHTS';
  }

  if (typeUpper.includes('NCD') || typeUpper.includes('DEBENTURE')) {
    return 'NCD';
  }

  if (typeUpper.includes('BOND')) {
    return 'BONDS';
  }

  if (typeUpper.includes('FPO') || typeUpper.includes('FOLLOW')) {
    return 'FPO';
  }

  if (typeUpper.includes('OFS') || typeUpper.includes('OFFER FOR SALE')) {
    return 'OFS';
  }

  // ISS-011 Fix: Add missing offering types
  if (typeUpper.includes('INVIT') || typeUpper.includes('INV IT') || typeUpper.includes('INFRASTRUCTURE INVESTMENT TRUST')) {
    return 'INVITS';
  }

  if (typeUpper.includes('REIT') || typeUpper.includes('REAL ESTATE INVESTMENT TRUST')) {
    return 'REITS';
  }

  if (typeUpper.includes('IPP') || typeUpper.includes('INSTITUTIONAL PLACEMENT PROGRAMME')) {
    return 'IPP';
  }

  if (typeUpper.includes('QIP') || typeUpper.includes('QUALIFIED INSTITUTIONAL PLACEMENT')) {
    return 'QIP';
  }

  if (typeUpper.includes('PREFERENTIAL')) {
    return 'PREFERENTIAL';
  }

  // Default to IPO
  return 'IPO';
}

/**
 * Comprehensive offering type detection
 *
 * Combines multiple detection strategies for best accuracy:
 * 1. Check symbol for special suffixes (TDR, BUYBACK, etc.)
 * 2. Check BSE type field if available
 * 3. Check NSE issue type field if available
 * 4. Default to IPO
 *
 * @param params - Detection parameters
 * @param params.symbol - Stock symbol
 * @param params.bseType - Optional BSE IPO type field
 * @param params.issueType - Optional NSE issue type field
 * @returns Offering type enum value
 *
 * @example
 * detectOfferingType({ symbol: "3IINFOLTDR", bseType: undefined, issueType: undefined }) // returns "TENDER"
 * detectOfferingType({ symbol: "ACME", bseType: "RIGHTS ISSUE", issueType: undefined }) // returns "RIGHTS"
 * detectOfferingType({ symbol: "COMPANY", bseType: undefined, issueType: undefined }) // returns "IPO"
 */
export function detectOfferingType(params: {
  symbol: string;
  bseType?: string | null | undefined;
  issueType?: string | null | undefined;
}): string {
  const { symbol, bseType, issueType } = params;

  let result = 'IPO'; // Default

  // Priority 1: Symbol-based detection (catches TENDER, BUYBACK, DELISTING)
  const symbolType = detectOfferingTypeFromSymbol(symbol || '');
  if (symbolType !== 'IPO') {
    result = symbolType;
  }

  // Priority 2: BSE type field (if available)
  if (result === 'IPO' && bseType) {
    const bseTypeResult = detectOfferingTypeFromBSEType(bseType);
    if (bseTypeResult !== 'IPO') {
      result = bseTypeResult;
    }
  }

  // Priority 3: NSE issue type field (if available)
  if (result === 'IPO' && issueType) {
    const issueTypeResult = detectOfferingTypeFromBSEType(issueType); // Reuse BSE logic as it's generic
    if (issueTypeResult !== 'IPO') {
      result = issueTypeResult;
    }
  }

  // Validate result is in allowed enum
  if (!isValidOfferingType(result)) {
    console.warn(`[detectOfferingType] Invalid offering type "${result}", defaulting to IPO. Symbol: ${symbol}, BSE Type: ${bseType}, Issue Type: ${issueType}`);
    return 'IPO';
  }

  return result;
}

/**
 * The one rule for a row of NSE's IPO lists (its page and its data service): what the row's own type text
 * names, or `null` when it names nothing we store from a list (tender, buyback, OFS, blank, unknown).
 */
export function nseListRowType(
  series: string | null | undefined,
  issueType: string | null | undefined
): 'IPO' | 'FPO' | 'RIGHTS' | 'NCD' | 'INVITS' | 'REITS' | null {
  const clean = (text: string | null | undefined) => (text ?? '').toUpperCase().replace(/\s+/g, ' ').trim();
  const named = `${clean(series)} | ${clean(issueType)}`;
  if (/TENDER|BUY ?-?BACK|\bOFS\b|OFFER FOR SALE|DELIST/.test(named)) return null;
  if (/\bRIGHTS\b|(^| )RI( |$)/.test(named)) return 'RIGHTS';
  if (/\bNCDS?\b|\bDEBT\b/.test(named)) return 'NCD';
  if (/\bINVITS?\b/.test(named)) return 'INVITS';
  if (/\bREITS?\b/.test(named)) return 'REITS';
  if (/\bFPO\b|FOLLOW/.test(named)) return 'FPO';
  return canonicalNseSeries(series) || clean(series) === 'IPO' || clean(issueType) === 'IPO' ? 'IPO' : null;
}

/**
 * For the list readers that pass the company name as the symbol: `false` when only the name suggested
 * the type, so it is never used to separate the record from the company's IPO row (requirement 3.9).
 */
export function offeringTypeExplicitForNameReader(params: {
  bseType?: string | null | undefined;
  issueType?: string | null | undefined;
  detected: string;
}): false | undefined {
  const { bseType, issueType, detected } = params;
  // An exchange that itself stated a later event is believed, whatever word the name also carries.
  return detected !== 'IPO' && detectOfferingType({ symbol: '', bseType, issueType }) === 'IPO' ? false : undefined;
}

/**
 * Sentinel returned by `detectOfferingTypeFromBSEIRFlag` for a BSE board row that is
 * authoritatively NOT an IPO, but whose specific corporate-action category is not
 * (yet) mapped to a value in `offeringTypeEnum` (packages/shared/src/db/schema.ts).
 *
 * This is deliberately NOT a valid `offering_type` enum value — it is not meant to be
 * persisted directly. Callers (e.g. the reclassifier) MUST treat it as "confirmed
 * non-IPO, needs human/schema follow-up before a DB write", the same way they already
 * treat `null` from OTB/DPI/RI-adjacent unknowns, except this signal is unambiguous:
 * unlike `null` (which could mean "flag not recognized at all"), this sentinel means
 * "BSE flag WAS recognized and IS confirmed non-IPO."
 */
export const NON_IPO_UNMAPPED_SENTINEL = 'NON_IPO_UNMAPPED';

/**
 * Detect offering type from BSE's authoritative `IR_flag` (and `IR_FLAG_FULL`)
 * returned by the BSE public-issues JSON API (`IPO_HomePageDetail/w`).
 *
 * This is the AUTHORITATIVE classifier — BSE explicitly tags whether a current
 * "issue" is a genuine public issue (IPO) or a corporate action (takeover open
 * offer, buyback, rights, debt). Other sources (Moneycontrol/Chittorgarh/fallback)
 * blindly default to 'IPO', which is how takeovers/buybacks pollute IPO listings
 * (e.g. SARDA PROTEINS, WIPRO, RESTAURANT BRANDS — all OTB, not IPOs). Use this to
 * correct the classification so non-IPO corporate actions are excluded from IPO views.
 *
 * BSE IR_flag values observed: IPO (Book Building), OTB (Offer To Buy — Takeover or
 * Buyback), DPI (Debt Public Issue), RI (Rights Issue), BuyBack (a standalone flag —
 * distinct from the OTB/Buyback-tender variant, seen live on ADVENZYMES/SIS), CMN
 * (verified live 2026-09-02 against ACE SOFTWARE EXPORTS LTD, IPO_NO=7937, via
 * `GetMkt_ISSUE_BBS_IPO/w`: `Notes` = "Call Notice for First Call Money ... per
 * Partly Paid-up Equity Share" — CMN = "Call Money Notice", a call for the remaining
 * instalment on shares from an EARLIER partly-paid allotment. It is not a new public
 * issue and has no matching `offeringTypeEnum` value — mapped to
 * `NON_IPO_UNMAPPED_SENTINEL`, never to 'IPO').
 *
 * @returns the mapped offering type; `NON_IPO_UNMAPPED_SENTINEL` when the flag is
 *          confirmed non-IPO but has no matching enum value (e.g. CMN) or is
 *          genuinely unrecognized. Callers MUST NOT write this sentinel to the
 *          `offering_type` column as-is — it is a "definitely not IPO, needs
 *          review" signal, never a guess at 'IPO'.
 */
export function detectOfferingTypeFromBSEIRFlag(
  irFlag: string | null | undefined,
  irFlagFull?: string | null | undefined
): string {
  if (!irFlag) return NON_IPO_UNMAPPED_SENTINEL;

  const flag = irFlag.toUpperCase().trim();
  const full = (irFlagFull || '').toUpperCase();

  switch (flag) {
    case 'IPO':
      return 'IPO'; // genuine public issue (Book Building / Fixed Price)
    case 'OTB':
      // Offer To Buy: a takeover open offer or a buyback tender — NOT an IPO.
      return full.includes('BUYBACK') ? 'BUYBACK' : 'TENDER';
    case 'BUYBACK':
    case 'BUY BACK':
    case 'BUY-BACK':
      // Standalone BuyBack flag (distinct from OTB/Buyback tender variant above) —
      // live rows: ADVENZYMES, SIS (2026-09-02).
      return 'BUYBACK';
    case 'DPI':
      return 'NCD'; // Debt Public Issue
    case 'RI':
      return 'RIGHTS';
    case 'FPO':
      // BSE tags FIXED-PRICE issues (mostly SME IPOs) IR_flag=FPO with IR_FLAG_FULL
      // "Fixed Price" (live board 2026-09-30: SJP ULTRASONICS). That is an IPO, not a
      // follow-on; keep it in step with bse-api-scraper isBseIpoBoardRow.
      return full === 'FIXED PRICE' ? 'IPO' : 'FPO';
    case 'OFS':
      return 'OFS';
    case 'CMN':
      // Call Money Notice — a call for a remaining instalment on partly-paid shares
      // from an earlier allotment, not a new public issue. No matching enum value.
      return NON_IPO_UNMAPPED_SENTINEL;
    default:
      return NON_IPO_UNMAPPED_SENTINEL; // unrecognized — never guess IPO
  }
}

/**
 * Valid offering types that match the database enum
 *
 * This list should match the offering_type_enum in packages/shared/src/db/schema.ts
 */
const VALID_OFFERING_TYPES = [
  'IPO', 'FPO', 'RIGHTS', 'OFS', 'BUYBACK', 'DELISTING',
  'TENDER', 'NCD', 'BONDS', 'INVITS', 'REITS', 'IPP', 'QIP', 'PREFERENTIAL'
] as const;

/**
 * Validate that an offering type is valid according to the database schema
 *
 * @param offeringType - The offering type to validate
 * @returns true if valid, false otherwise
 */
export function isValidOfferingType(offeringType: string): boolean {
  return VALID_OFFERING_TYPES.includes(offeringType as any);
}

/**
 * Guard against a scraper downgrading a specific corporate-action classification to the
 * generic 'IPO'. Moneycontrol/Chittorgarh/fallback default offering_type='IPO' blindly, so
 * without this the cron re-pollutes IPO listings (re-marking takeovers/buybacks/rights/debt
 * as IPOs). A specific existing classification MUST win over an incoming generic 'IPO'.
 *
 * @returns the offering type to persist.
 */
export function resolveOfferingTypeKeepingClassification(
  existing: string | null | undefined,
  incoming: string
): string {
  if (existing && existing !== 'IPO' && incoming === 'IPO') {
    return existing;
  }
  return incoming;
}

/**
 * Guard against a lower-trust source demoting an SME-segment row to FPO.
 *
 * SME-segment rows list on the BSE-SME / NSE-SME first-time-listing platform, where
 * every issue is the company's first public offer — a genuine SME "FPO" does not occur
 * on these boards. Only a mid-priority source (e.g. Moneycontrol) that supplies
 * offering_type when the authoritative exchange source (NSE/BSE) does not can flip a
 * real SME IPO to FPO uncontested, silently removing it from every IPO surface (it
 * fails the `offeringType === 'IPO'` filter site-wide). T-292 P1-1 (Mopshop
 * Distribution Ltd. — real BSE SME fixed-price IPO stored as FPO, 404 across the site).
 *
 * Applies to BOTH create and update paths: a fresh row can be created with the wrong
 * type just as easily as an existing one can be flipped.
 *
 * @returns the offering type to persist — `'IPO'` in place of an incoming/existing
 *          `'FPO'` whenever the row's segment is SME, otherwise `incoming` unchanged.
 */
/**
 * Sources trusted enough to assert a genuine SME FPO unopposed (#180 Tier-A
 * round: the original guard flipped FPO->IPO on segment alone, with no
 * corroboration — indistinguishable from an authoritative exchange source
 * genuinely reporting a real SME FPO, however rare). NSE/BSE are the
 * exchanges themselves; a real FPO on their own board is not something a
 * heuristic should override. Mid/low-trust aggregators (MONEYCONTROL,
 * CHITTORGARH, API_FALLBACK) get no such benefit of the doubt — they are
 * exactly the sources that produced the Mopshop/#180 false-FPO shape.
 */
const SME_FPO_TRUSTED_SOURCES = ['NSE', 'BSE'] as const;

/**
 * @returns true when `source` is trusted enough to assert a genuine SME FPO
 * unopposed (the exchanges themselves — NSE/BSE).
 */
export function isTrustedSmeFpoSource(source: string | null | undefined): boolean {
  return !!source && (SME_FPO_TRUSTED_SOURCES as readonly string[]).includes(source);
}

/**
 * #180 Tier-A round 5: checking ONLY the stored value's provenance left a
 * hole — a row with NO stored provenance yet (a first-ever write) whose
 * INCOMING source IS the exchange itself (NSE/BSE genuinely reporting a real
 * SME FPO) was still flipped to IPO, because `storedSource` was null. The
 * gate must trust EITHER signal: the source asserting the value right now,
 * or the source that already vouched for the stored value. Every call site
 * MUST route through this function — a doorway that skips it silently
 * reopens the F1 hole at that one door.
 */
export function guardSmeOfferingTypeAgainstFpo(
  segment: string | null | undefined,
  incoming: string,
  incomingSource?: string | null,
  storedSource?: string | null
): string {
  if (
    segment === 'SME' &&
    incoming === 'FPO' &&
    !isTrustedSmeFpoSource(incomingSource) &&
    !isTrustedSmeFpoSource(storedSource)
  ) {
    return 'IPO';
  }
  return incoming;
}
