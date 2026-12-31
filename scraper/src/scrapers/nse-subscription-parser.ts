/**
 * NSE subscription parsers (T-266).
 *
 * ROOT CAUSE THIS FILE EXISTS FOR
 * -------------------------------
 * `nse-api-client.transformSubscriptionData()` iterated a `bidDetails` array
 * on the `/api/ipo-current-issue` payload. The live payload has never carried
 * that field (see `tests/fixtures/nse/ipo-current-issue.live-2026-08-22.json`),
 * so the parser returned `null` on every IPO of every cycle - prod logged
 * `{"totalSubscriptions":0,...,"msg":"Scraped data received from NSE"}` every
 * 30 minutes. BSE was left as the only writer of subscription snapshots, and
 * BSE only sees its own side of the bid book, so the site published a partial
 * figure as if it were the whole market. Investors saw Augmont at 0.95x
 * (under-subscribed) while it was 2.74x covered.
 *
 * THE TWO NSE ENDPOINTS AND WHAT THEY MEAN
 * ----------------------------------------
 *   /api/ipo-current-issue                      -> NSE's OWN book       (EXCHANGE_ONLY)
 *   /api/ipo-active-category?symbol=&issueType= -> both books, per category (CONSOLIDATED)
 *
 * Verified arithmetically on the captured fixtures: NSE-only + BSE-only equals
 * the active-category total on both open IPOs (1.7902 + 0.95 = 2.7402;
 * 13.7039 + 7.95 = 21.6562). See `tests/fixtures/nse/README.md`.
 *
 * WHY srNo, NOT THE CATEGORY TEXT
 * -------------------------------
 * The category labels are ambiguous. `Individuals(Other than RIIs)` is an NII
 * sub-row but contains the word "Individuals"; `Others` appears three times
 * under three different parents. `srNo` ("1", "2.1", "3(a)", ...) is the only
 * unambiguous key NSE gives us, so every mapping here is keyed on it.
 */

import logger from '../utils/logger.js';
import type { ScrapedSubscription } from '../utils/validators.js';
import { parseNseIstTimestamp } from './post-listing-quote.js';

/** `srNo` -> snapshot fields. 2.1 is bids above Rs 10 lakh, 2.2 is Rs 2-10 lakh; 4 is the employee quota. */
const NSE_CATEGORY_FIELDS = {
  '1': ['qibSubscription', 'qibSharesOffered', 'qibSharesBid'],
  '2': ['niiSubscription', 'niiSharesOffered', 'niiSharesBid'],
  '2.1': ['bNIISubscription', 'bNiiSharesOffered', 'bNiiSharesBid'],
  '2.2': ['sNIISubscription', 'sNiiSharesOffered', 'sNiiSharesBid'],
  '3': ['retailSubscription', 'retailSharesOffered', 'retailSharesBid'],
  '4': ['employeeSubscription', 'employeeSharesOffered', 'employeeSharesBid'],
} as const;

/** How much of the market a subscription figure represents. */
export type SubscriptionCoverage = 'CONSOLIDATED' | 'EXCHANGE_ONLY';

/** One row of the NSE `/api/ipo-active-category` `dataList`. */
export interface NSEActiveCategoryRow {
  category?: string | null;
  noOfShareOffered?: string | null;
  noOfSharesBid?: string | null;
  noOfTotalMeant?: string | null;
  srNo?: string | null;
}

export interface NSEActiveCategoryPayload {
  dataList?: NSEActiveCategoryRow[] | null;
  updateTime?: string | null;
}

/**
 * Parse a numeric NSE string. NSE serialises large counts in Java scientific
 * notation ("2.1143029E7") and leaves blanks ("") on sub-rows that carry no
 * multiple. Returns null - never 0 - when there is no number, so callers can
 * tell "not reported" apart from "zero times subscribed".
 */
function parseNSENumber(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  const text = String(raw).trim().replace(/,/g, '');
  if (text === '') return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

/** Non-negative multiples only; a negative subscription is nonsense data. */
function parseMultiple(raw: unknown): number | null {
  const value = parseNSENumber(raw);
  if (value === null || value < 0) return null;
  return value;
}

function parseShares(raw: unknown): number | undefined {
  const value = parseNSENumber(raw);
  if (value === null || value < 0) return undefined;
  return Math.round(value);
}

/** `srNo` normalised for comparison: "2.1(B)" -> "2.1(b)", null -> "". */
function normalizeSrNo(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  return String(raw).trim().toLowerCase();
}

function emptySubscription(
  symbol: string,
  companyName: string,
  coverage: SubscriptionCoverage
): ScrapedSubscription {
  return {
    ipoCompanyName: companyName,
    ipoSymbol: symbol,
    totalSubscription: 0,
    coverage,
    timestamp: new Date().toISOString(),
  };
}

/** One row of the subscription table on NSE's detail page: the category cell and the last cell. */
export interface NSESubscriptionTableRow {
  category: string;
  value: string;
}

/**
 * The browser fallback's table. A category the table does not list stays absent, never 0, and a
 * table with no Total row is not a reading: the largest category is not the issue's total.
 */
export function parseNSESubscriptionTableRows(
  rows: NSESubscriptionTableRow[],
  symbol: string,
  companyName: string
): ScrapedSubscription | null {
  const found: Partial<ScrapedSubscription> = {};
  for (const row of rows) {
    const category = row.category.trim().toUpperCase();
    const match = row.value.replace(/,/g, '').match(/\d+(\.\d+)?/);
    if (!match) continue;
    const times = Number(match[0]);
    if (category.includes('QIB') || category.includes('QUALIFIED INSTITUTIONAL')) found.qibSubscription = times;
    else if (category.includes('NII') || category.includes('NON-INSTITUTIONAL') || category.includes('NON INSTITUTIONAL')) found.niiSubscription = times;
    else if (category.includes('RETAIL') || category.includes('RII') || category.includes('INDIVIDUAL')) found.retailSubscription = times;
    else if (category.includes('EMPLOYEE')) found.employeeSubscription = times;
    else if (category.includes('TOTAL') || category.includes('OVERALL')) found.totalSubscription = times;
  }
  if (found.totalSubscription === undefined) return null;
  return {
    ...found,
    ipoCompanyName: companyName,
    ipoSymbol: symbol,
    totalSubscription: found.totalSubscription,
    // app-clock-ok: the reading's own fetch time, moved unchanged from the browser fallback
    timestamp: new Date().toISOString(),
  };
}

/**
 * Parse `/api/ipo-active-category` into a CONSOLIDATED subscription snapshot.
 *
 * Returns null when the payload carries no usable category row, so a broken or
 * empty response can never be persisted as a genuine "0x subscribed" snapshot.
 */
export function transformActiveCategorySubscription(
  payload: NSEActiveCategoryPayload | null | undefined,
  symbol: string,
  companyName: string
): ScrapedSubscription | null {
  const rows = payload?.dataList;
  if (!Array.isArray(rows) || rows.length === 0) return null;

  const subscription = emptySubscription(symbol, companyName, 'CONSOLIDATED');
  let sawUsableRow = false;

  for (const row of rows) {
    const srNo = normalizeSrNo(row?.srNo);

    // Header row: NSE ships the column captions as the first data row.
    if (srNo === 'sr.no.') continue;

    const multiple = parseMultiple(row?.noOfTotalMeant);
    const sharesBid = parseShares(row?.noOfSharesBid);
    const sharesOffered = parseShares(row?.noOfShareOffered);

    const keys = NSE_CATEGORY_FIELDS[srNo as keyof typeof NSE_CATEGORY_FIELDS];
    if (keys) {
      if (multiple === null) continue;
      const [timesKey, offeredKey, bidKey] = keys;
      subscription[timesKey] = multiple;
      if (sharesOffered) subscription[offeredKey] = sharesOffered;
      if (sharesBid !== undefined) subscription[bidKey] = sharesBid;
      sawUsableRow = true;
    } else if (srNo === '' && String(row?.category ?? '').trim().toLowerCase() === 'total') {
      // The Total row is the only one NSE ships with a null srNo.
      if (multiple === null) continue;
      subscription.totalSubscription = multiple;
      if (sharesBid !== undefined) subscription.totalSharesBid = sharesBid;
      if (sharesOffered !== undefined) subscription.sharesOffered = sharesOffered;
      sawUsableRow = true;
    }
    // Every other srNo ("1(a)".."4(b)") is a sub-breakdown NSE reports without a
    // multiple. Mapping them by category text is what mis-assigned
    // "Individuals(Other than RIIs)" to Retail.
  }

  const exchangeTime = parseNseIstTimestamp(String(payload?.updateTime ?? '').replace(/^\s*Updated as on\s+/i, ''));
  if (exchangeTime) {
    subscription.timestamp = exchangeTime.toISOString(); // app-clock-ok: the exchange's own update time, not the app clock
    subscription.exchangeTimed = true;
  }

  if (!sawUsableRow) {
    logger.warn(
      { symbol, companyName, rowCount: rows.length },
      'NSE ipo-active-category returned no usable category row - not persisting a 0x snapshot'
    );
    return null;
  }

  if (subscription.totalSubscription === 0) {
    logger.warn(
      { symbol, companyName, qib: subscription.qibSubscription, nii: subscription.niiSubscription },
      'NSE ipo-active-category had category rows but no Total row - snapshot rejected'
    );
    return null;
  }

  logger.debug(
    {
      symbol,
      total: subscription.totalSubscription,
      qib: subscription.qibSubscription,
      nii: subscription.niiSubscription,
      retail: subscription.retailSubscription,
      updateTime: payload?.updateTime ?? null,
    },
    'NSE consolidated subscription parsed from ipo-active-category (T-266)'
  );

  return subscription;
}

/** NSE's SME category table: every category states "0" shares offered and the Total is 0 of 0. */
export function isSmeActiveCategory(payload: NSEActiveCategoryPayload | null | undefined): boolean {
  const rows = (payload?.dataList ?? []).filter((r) => normalizeSrNo(r?.srNo) !== 'sr.no.');
  const offered = rows.filter((r) => String(r.noOfShareOffered ?? '').trim() !== '');
  return offered.length > 0 && offered.every((r) => parseNSENumber(r.noOfShareOffered) === 0);
}

/** The parts of `/api/ipo-detail?series=SME` that carry the bid book. */
export interface NSESmeDetailPayload {
  bidDetails?: Array<{ srNo?: string | null; noOfshareBid?: string | null; noofapplication?: string | null }> | null;
  issueInfo?: { dataList?: Array<{ value?: string | null }> | null } | null;
  demandGraph?: { totalIssueSize?: string | null; TOTAL_BIDS?: string | null; noOfTimesIssueSubscribed?: string | null } | null;
  activeCat?: NSEActiveCategoryPayload | null;
}

/** The categories that add up to NSE's Total row; 2.1 and 2.2 sit inside 2. */
const TOP_LEVEL_SR_NOS = ['1', '2', '3', '4'];

/** "(Including Market Maker portion of 1,62,000 Equity Shares)" in the issue information. */
function marketMakerPortion(detail: NSESmeDetailPayload): number | undefined {
  for (const row of detail.issueInfo?.dataList ?? []) {
    const match = /market\s*maker\s*portion\s*of\s*([\d,]+)/i.exec(String(row?.value ?? ''));
    if (match) return parseShares(match[1]);
  }
  return undefined;
}

/**
 * NSE's NII rows hold the market maker's own bid, which is not a public bid (OD-277). It comes out of
 * NII and bNII only where its application is there to see: one application for exactly the reserved
 * shares (a maker can bid less than it: Green Asia bid 3,36,000 of 3,55,200). Otherwise, where the
 * portion is under 1% of NII, both are kept as NSE states them and marked so the page says so
 * (requirement 1.31, OD-397); from 1% on, or with no stated portion, both stay blank. A NII of zero
 * holds no maker bid.
 */
function removeMarketMakerBid(reading: ScrapedSubscription, detail: NSESmeDetailPayload): void {
  const reserved = marketMakerPortion(detail);
  const bid = reading.niiSharesBid;
  if (!bid) return;
  const own = (detail.bidDetails ?? []).find(
    (row) => normalizeSrNo(row?.srNo).startsWith('2.1(') && parseShares(row?.noOfshareBid) === reserved && parseShares(row?.noofapplication) === 1
  );
  if (reserved && own && reading.bNiiSharesBid !== undefined) {
    reading.niiSharesBid = bid - reserved;
    reading.bNiiSharesBid -= reserved;
    return;
  }
  if (reserved && reserved * 100 < bid) {
    reading.niiMayIncludeMarketMaker = true;
    return;
  }
  delete reading.niiSharesBid;
  delete reading.bNiiSharesBid;
}

/**
 * NSE SME bids per category. `ipo-active-category` leaves the individual investors out of an SME
 * issue (and so of its Total), and states 0 shares offered for every category; `ipo-detail`'s
 * `bidDetails` carries all the bids and its demand graph the issue's offered shares and multiple.
 * NSE publishes no offered shares per category, so no category multiple is claimed.
 * Null unless the categories add up to the Total.
 */
export function transformSmeBidDetails(
  detail: NSESmeDetailPayload | null | undefined,
  symbol: string,
  companyName: string
): ScrapedSubscription | null {
  const subscription = emptySubscription(symbol, companyName, 'EXCHANGE_ONLY');
  let total: number | undefined;
  let topLevel = 0;
  for (const row of detail?.bidDetails ?? []) {
    const srNo = normalizeSrNo(row?.srNo);
    const bid = parseShares(row?.noOfshareBid);
    if (bid === undefined) continue;
    if (srNo === '') total = bid;
    const keys = NSE_CATEGORY_FIELDS[srNo as keyof typeof NSE_CATEGORY_FIELDS];
    if (!keys) continue;
    subscription[keys[2]] = bid;
    if (TOP_LEVEL_SR_NOS.includes(srNo)) topLevel += bid;
  }
  const offered = parseShares(detail?.demandGraph?.totalIssueSize);
  const times = parseMultiple(detail?.demandGraph?.noOfTimesIssueSubscribed);
  if (!total || total !== topLevel || !offered || !times) return null;
  removeMarketMakerBid(subscription, detail!);

  subscription.totalSharesBid = total;
  subscription.sharesOffered = offered;
  subscription.totalSubscription = times;
  const exchangeTime = parseNseIstTimestamp(String(detail?.activeCat?.updateTime ?? '').replace(/^\s*Updated as on\s+/i, ''));
  if (exchangeTime) {
    subscription.timestamp = exchangeTime.toISOString(); // app-clock-ok: the exchange's own update time, not the app clock
    subscription.exchangeTimed = true;
  }
  return subscription;
}

/**
 * Parse one `/api/ipo-current-issue` row into an EXCHANGE_ONLY snapshot.
 *
 * This is the fallback when `ipo-active-category` is unavailable. It is NSE's
 * own book only, so it MUST NOT be published as the whole-market figure - the
 * `coverage` marker is what stops that downstream.
 */
export function transformCurrentIssueSubscription(
  row: Record<string, unknown> | null | undefined
): ScrapedSubscription | null {
  if (!row) return null;

  const companyName = String(row.companyName ?? row.company ?? '').trim();
  const symbol = String(row.symbol ?? '').trim();
  if (!companyName) return null;

  const total = parseMultiple(row.noOfTime);
  if (total === null) return null;

  const subscription = emptySubscription(symbol, companyName, 'EXCHANGE_ONLY');
  subscription.totalSubscription = total;

  const sharesBid = parseShares(row.noOfsharesBid ?? row.noOfSharesBid);
  const sharesOffered = parseShares(row.noOfSharesOffered ?? row.noOfShareOffered);
  if (sharesBid !== undefined) subscription.totalSharesBid = sharesBid;
  if (sharesOffered !== undefined) subscription.sharesOffered = sharesOffered;

  return subscription;
}
