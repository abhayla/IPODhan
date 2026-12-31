/**
 * Chittorgarh IPO Scraper - Rewritten for API-based data fetching (2025-10-17)
 *
 * Page Structure Changes:
 * - Old: Static HTML tables with Cheerio parsing
 * - New: React/Next.js app with API-based data loading
 * - API Endpoint: https://webnodejs.chittorgarh.com/cloud/report/data-read/82/...
 * - GMP: never collected (OD-172, SEBI PR No. 76/2026 — IPODhan publishes no GMP)
 */

import logger from '../utils/logger.js';
import { OPTIONAL_REPORT82_COLUMNS, findMissingReport82Columns, Report82ColumnsMissingError, leftLeadManagerFromRecord } from './chittorgarh-report82-columns.js';
import { issueTypeFromPricingMethod } from './chittorgarh-report82-fields.js';
import { isVerifierUrl } from '../services/company-host-source.js';
import { sanitizeText, retryWithExponentialBackoff } from '../utils/scraper-utils.js';
import type { ChittorgarhIPO } from '../utils/validators.js';
import { chittorgarhPageId } from '@ipodhan/shared/repositories';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { chittorgarhFetch, readChittorgarhReport } from './nse-host-guard.js';
import { report82ListingDate, isPlaceholderIsoDate } from '../utils/report82-listing-date.js';

/** OD-85: the CG_PAGE_ID key from the row's page URL, or none when the URL carries no numeric id. */
export function chittorgarhSourceKeys(
  pageUrl: string | undefined,
  price: { min: number; max: number },
  openDate: string | undefined | null
): NonNullable<ChittorgarhIPO['sourceKeys']> {
  const id = chittorgarhPageId(pageUrl);
  if (!id) return [];
  return [{
    source: 'CHITTORGARH',
    keyType: 'CG_PAGE_ID',
    keyValue: id,
    attrs: { priceMin: price.min > 0 ? price.min : null, priceMax: price.max > 0 ? price.max : null },
    recordOpenDate: openDate ?? null,
  }];
}
import { offeringTypeFromBusinessTrustName } from '../utils/data-validation.js';
import { scaleToRupees, RUPEES_PER_CRORE } from '../utils/rupee-amount.js';

const CHITTORGARH_API_BASE = 'https://webnodejs.chittorgarh.com/cloud/report/data-read';
const REPORT_ID = '82'; // IPO list report ID

/**
 * The ONLY page size report 82 accepts. Not a tuning knob - measured against the
 * live endpoint on 2026-09-11: 10 returns HTTP 200 with ALL 231 rows (the report
 * ignores the page size), while 20, 50, 100 and 300 each return HTTP 200 with
 * ZERO rows and `error: "Invalid API Call<year>-<perPage>-01"`.
 *
 * That failure is silent in the worst way - a 200 with an empty list reads as
 * "no IPOs today" rather than as a broken call. The previous default of 100 was
 * exactly this landmine: it worked only because the single caller passed 10.
 */
export const REPORT82_PAGE_SIZE = 10;
/**
 * Report 82 is keyed by CALENDAR year. Measured 2026-12-13: `/2027/2027-28/` returns
 * zero rows while `/2026/2026-27/` holds every 2026 issue (opens 2026-01-06 to
 * 2026-12-18), so a reader that asks only for "this year" loses every December
 * issue on 1 January, weeks before those issues list. January to March therefore
 * reads the previous year as well (IST calendar, the market's own).
 */
export function report82YearsFor(now: Date): number[] {
  const ist = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
  const year = ist.getUTCFullYear();
  return ist.getUTCMonth() < 3 ? [year, year - 1] : [year];
}

/** A past year pages 5 rows at a time, newest first (measured on 2025, 2026-12-13). */
const REPORT82_PRIOR_YEAR_MAX_PAGES = 40;
/** A wide lookback (the reconcile's 420 days) can need most of a year: 5 rows a page. */
const REPORT82_PRIOR_YEAR_WIDE_MAX_PAGES = 100;
/** How far back the prior-year walk goes: an issue this old has listed and settled. */
const REPORT82_PRIOR_YEAR_LOOKBACK_DAYS = 120;
/** Pause between prior-year pages: up to 40 calls to a third party must not arrive as a burst. */
const REPORT82_PRIOR_YEAR_PAGE_GAP_MS = 150;

export interface ChittorgarhScraperResult {
  ipos: ChittorgarhIPO[];
  errors: string[];
  /** Report reads that failed (refused address, wrong form, HTTP). Rows that arrived are still written. */
  readFailures?: string[];
}

interface ChittorgarhAPIResponse {
  msg: number;
  sSearchWhere: string;
  reportTableData: ChittorgarhAPIRecord[];
  /** Prior years whose read failed in fetchReport82Merged; the rows are then the current year only. */
  priorYearsFailed?: number[];
}

interface ChittorgarhAPIRecord {
  'Company': string; // HTML: <a href="/ipo/slug/id/">Company Name</a>
  'Opening Date': string; // "Tue, Oct 07, 2025"
  'Closing Date': string; // "Thu, Oct 09, 2025"
  'Listing Date': string; // "Fri, Oct 10, 2025" or empty
  'Issue Price (Rs.)': string; // "1140.00" or "120.00 to 125.00"
  'Pricing Method'?: string; // "Bookbuilding" | "Fixed Price" (stated independently of the price)
  'Total Issue Amount (Incl.Firm reservations) (Rs.cr.)': string; // "11607.01"
  'Listing at': string; // "BSE, NSE" or "NSE SME" or "BSE SME"
  'Left Lead Manager'?: string; // HTML: <a href=".../ipo-lead-manager-review/99/all/28/" title="Full Name Lead Manager Review">Short name</a>
  '~Issue_Open_Date'?: string; // ISO: "2025-10-07T00:00:00.000Z"
  '~IssueCloseDate'?: string; // ISO: "2025-10-09T00:00:00.000Z"
  '~ListingDate'?: string; // ISO: "2025-10-10T00:00:00.000Z"
  '~URLRewrite_Folder_Name'?: string; // "company-slug"
}

/**
 * Extract plain text from HTML anchor tag
 * @param html - HTML string like "<a href='/ipo/slug/id/'>Company Name</a>"
 * @returns Plain text "Company Name"
 */
/**
 * Extract the href from an anchor ("<a href='/ipo/slug/id/'>X</a>") as an
 * absolute Chittorgarh URL. Used ONLY to record a link-VERIFIER page for
 * document discovery (T-403 M-6); a document is never stored from this host.
 */
/**
 * The verifier-page URL from a row's company anchor.
 *
 * M-b: an ABSOLUTE href used to be returned verbatim on the strength of
 * `startsWith('http')` alone. This value is persisted and later FETCHED by the
 * discovery runner, so an off-host absolute link on a scraped page was a
 * server-side request we would make on its behalf. Both branches now end at the
 * same host check, and a link that is not a Chittorgarh page is simply dropped —
 * the verifier rung then records `no_verifier_url`, which is the truth.
 */
export function extractHrefFromAnchor(html: string): string | undefined {
  if (!html) return undefined;
  const m = html.match(/href\s*=\s*['"]([^'"]+)['"]/i);
  if (!m) return undefined;
  const href = m[1].trim();
  if (href === '') return undefined;
  const absolute = /^https?:\/\//i.test(href)
    ? href
    : `https://www.chittorgarh.com${href.startsWith('/') ? '' : '/'}${href}`;
  return isVerifierUrl(absolute) ? absolute : undefined;
}

export function extractTextFromAnchor(html: string): string {
  if (!html) return '';

  // W-36: the report-table cell can carry a status badge/span alongside the
  // anchor (e.g. Chittorgarh's "Open" pill: `<span class="badge ...">O</span>`,
  // sibling to or nested inside the <a>). Blindly stripping all tags and
  // concatenating the leftover text turned "Deepa Jewellers Ltd." into
  // "Deepa Jewellers Ltd. O". Strip badge/status elements FIRST, then keep
  // only the anchor's own text (falling back to the remaining cell text when
  // there is no anchor at all).
  const withoutBadges = html.replace(/<(span|sup|sub)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  const anchorMatch = withoutBadges.match(/<a\b[^>]*>([\s\S]*?)<\/a>/i);
  const text = anchorMatch ? anchorMatch[1] : withoutBadges;
  return sanitizeText(text);
}

/**
 * Parse Chittorgarh API date format to ISO 8601
 * Prefers metadata ISO date, falls back to display date parsing
 * Returns undefined for missing/invalid dates to ensure proper database handling
 */
export function parseChittorgarhDate(displayDate: string, isoDate?: string): string | undefined {
  // A blank display cell with a time-of-day in the ISO field is Chittorgarh's placeholder for "date not announced":
  // the value is made from the clock at read time (Transline Technologies, 16 Dec 2026: 2027-03-26T12:42:50Z on one
  // read, 12:49:21Z on the next), not a date anyone stated. Real dates are midnight. Never store it (blank beats a guess).
  if (isPlaceholderIsoDate(displayDate, isoDate)) return undefined;
  // Prefer ISO date from metadata (already in correct format)
  if (isoDate) {
    return isoDate.split('T')[0]; // "2025-10-07T00:00:00.000Z" → "2025-10-07"
  }

  // Fallback: parse display date "Tue, Oct 07, 2025" / "04-Dec-2025".
  if (!displayDate || displayDate.trim() === '') return undefined;

  try {
    const date = new Date(displayDate);
    if (isNaN(date.getTime())) {
      return undefined;
    }
    // Use LOCAL date components, NOT toISOString(). `new Date("04-Dec-2025")` builds a
    // LOCAL-midnight Date; toISOString() converts it to UTC, and on any server east of
    // UTC (the IST prod VPS, UTC+5:30) that shifts the calendar date back one day
    // ("04-Dec" → "2025-12-03"). This silently stored ~55 SME IPO open/close dates one
    // day early — caught by the chittorgarh oracle cross-check, invisible to UTC-CI unit
    // tests. Local components preserve the parsed calendar date TZ-independently.
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  } catch {
    return undefined;
  }
}

export { isPlaceholderIsoDate };

/**
 * One place for every reader of report 82 (list scrape, fills, timetable catch-up, link plan): a placeholder open or
 * close date becomes an empty string, so no caller can store or compare a date nobody stated.
 */
export function blankPlaceholderDates(records: ChittorgarhAPIRecord[] | undefined): void {
  for (const r of records ?? []) {
    if (isPlaceholderIsoDate(r['Opening Date'], r['~Issue_Open_Date'])) r['~Issue_Open_Date'] = '';
    if (isPlaceholderIsoDate(r['Closing Date'], r['~IssueCloseDate'])) r['~IssueCloseDate'] = '';
  }
}

/**
 * Parse price string (fixed or range)
 * @param priceStr - "1140.00" or "120.00 to 125.00"
 * @param pricingMethod - the row's `Pricing Method` cell. Only a row the source
 *   itself labels "Fixed Price" may turn a lone price into min = max.
 * @returns {min, max}
 */
export function parseChittorgarhPrice(
  priceStr: string,
  pricingMethod?: string | null
): { min: number; max: number } {
  if (!priceStr) return { min: 0, max: 0 };

  const cleaned = priceStr.trim();

  // Handle range: "120.00 to 125.00"
  if (cleaned.includes(' to ')) {
    const parts = cleaned.split(' to ').map(p => parseFloat(p.trim()));
    if (parts.length === 2 && !isNaN(parts[0]) && !isNaN(parts[1])) {
      return { min: parts[0], max: parts[1] };
    }
  }

  // A FIXED-PRICE issue has no band: its one price IS the price, and the
  // convention across the pipeline is min === max (see data-validation.ts,
  // document-cycle deriveIssueShape). The label comes from the report's own
  // `Pricing Method` cell, never from the shape of the price (that would
  // re-open T-308 below).
  if (issueTypeFromPricingMethod(pricingMethod) === 'FIXED_PRICE') {
    const fixed = parseFloat(cleaned);
    if (Number.isFinite(fixed) && fixed > 0) return { min: fixed, max: fixed };
    return { min: 0, max: 0 };
  }

  // T-308 (round-6 P1, 3rd occurrence of this class): a lone price string
  // (no "to" range) is NOT a real book-built band -- writing it into both
  // min and max silently collapses a previously-published band once
  // Chittorgarh's report stops showing the range at close/listing. Return
  // {0,0} (the existing "no band" sentinel this function already used for
  // unparseable input) so the caller's `price.min > 0 ? ... : undefined`
  // guard leaves the band fields unset instead of overwriting.
  return { min: 0, max: 0 };
}

/**
 * Parse issue amount in crores
 * @param amountStr - "11607.01" (in crores)
 * @returns Number in basic units
 */
export function parseChittorgarhAmount(amountStr: string): number {
  if (!amountStr) return 0;

  const cleaned = amountStr.replace(/[,\s]/g, '');
  const amount = parseFloat(cleaned);

  if (isNaN(amount)) return 0;

  // Amount is already in crores, convert to basic units (multiply by 10^7)
  return scaleToRupees(amount, RUPEES_PER_CRORE);
}

/**
 * The list row's "Total Issue Amount" cell as a rupee value. An empty cell is absent (the cell is filled
 * only once Chittorgarh has the figure), never 0: a 0 reached the pull walk as a value, the matrix bounds
 * refused it and the plan row was parked (Krishna Buildspace, 16-17 Dec 2026, E-new-ipo-blank-size-type).
 * A non-empty cell that does not read as a positive amount is also absent, but carries a cause so the
 * caller can log it instead of hiding a changed report layout.
 */
export function readChittorgarhIssueAmount(cell: string | null | undefined): { value: number | undefined; cause?: string } {
  if (cell === null || cell === undefined || cell.trim() === '') return { value: undefined };
  const amount = parseChittorgarhAmount(cell);
  if (!(amount > 0)) return { value: undefined, cause: `issue amount cell ${JSON.stringify(cell)} does not read as a positive amount` };
  return { value: amount };
}

/**
 * Determine listing exchange and segment from "Listing at" field
 * Story 11.8: Returns segment instead of category
 * @param listingAt - "BSE, NSE" or "NSE SME" or "BSE SME"
 * @returns {exchange, segment}
 */
export function parseListingInfo(listingAt: string): {
  exchange: 'NSE' | 'BSE' | 'BOTH' | undefined;
  segment: 'MAINBOARD' | 'SME' | null;
} {
  const normalized = (listingAt || '').toUpperCase().trim();

  // Item 2 slice 3a: a blank/missing "Listing at" cell carries no board
  // signal at all -- it must yield unknown for BOTH fields, never a
  // defaulted MAINBOARD/BOTH (the class this slice fixes). `listingExchange`
  // uses `undefined` for unknown (its zod schema is .optional(), not
  // .nullable() -- see validators.ts); `segment` uses `null` per its schema.
  if (!normalized) {
    return { exchange: undefined, segment: null };
  }

  // Item 2 slice 3a fix round: a non-blank cell is not automatically a
  // positive board signal -- a typo'd board name or unrelated junk text
  // containing neither the word "NSE" nor the word "BSE" must yield unknown
  // for BOTH fields too, not a defaulted MAINBOARD/BOTH guess. Only the
  // literal word "NSE" or "BSE" is treated as a genuine signal here.
  //
  // Round 3 (word-boundary): `includes('NSE')` / `includes('BSE')` matched
  // as an unanchored substring, so junk text like "Nonsense" or "Absent"
  // falsely produced a positive MAINBOARD signal -- exactly the "junk text
  // asserts a board" shape this slice exists to kill. Match the board word
  // on a word boundary instead.
  const hasBSE = /\bBSE\b/.test(normalized);
  const hasNSE = /\bNSE\b/.test(normalized);

  if (!hasBSE && !hasNSE) {
    return { exchange: undefined, segment: null };
  }

  // A populated "Listing at" naming an actual board without "SME"/"EMERGE"
  // is a genuine positive MAINBOARD signal (the field literally states the
  // board).
  let segment: 'MAINBOARD' | 'SME' = 'MAINBOARD';
  let exchange: 'NSE' | 'BSE' | 'BOTH';

  // Determine segment. "EMERGE" is recognised alongside "SME" because it is
  // NSE's real SME platform name -- the same convention the authoritative
  // NSE API path already uses (nse-api-client.ts transformIPOData: `series
  // === 'SME' || platform.includes('SME') || platform.includes('EMERGE')`).
  // This only runs once a genuine board word (NSE/BSE) has already been
  // matched above, so a bare "Emerge" with no board word still falls into
  // the unknown branch above -- only "<board> Emerge ..." resolves to SME.
  if (normalized.includes('SME') || normalized.includes('EMERGE')) {
    segment = 'SME';
  }

  // Determine exchange -- a board word was matched above, so exactly one
  // of these three branches always applies; BOTH is a genuine signal here
  // (both words present), never a default.
  if (hasBSE && hasNSE) {
    exchange = 'BOTH';
  } else if (hasNSE) {
    exchange = 'NSE';
  } else {
    exchange = 'BSE';
  }

  return { exchange, segment };
}

/**
 * Determine IPO status based on dates.
 *
 * The open and close dates are Indian market dates ('YYYY-MM-DD'). They are compared with today's IST day string,
 * never with `new Date('YYYY-MM-DD')`, which is UTC midnight = 05:30 IST and flipped an IPO to CLOSED from 05:30 IST on
 * its own close day while the offer was still open until 5 PM (E-status-closeday, 15 Dec 2026). NSE and BSE already
 * compare IST day strings. `now` is a parameter so the instant can be pinned in tests.
 */
export function determineStatus(
  openDate: string,
  closeDate: string | undefined,
  listingDate: string,
  now: Date = new Date()
): 'UPCOMING' | 'OPEN' | 'CLOSED' | 'LISTED' {
  const today = istDayIso(now);

  // A46-W6: a listing date Chittorgarh prints is tentative (OD-190), so it never decides a status here. Only a close
  // date that has passed reads CLOSED. A row with an open date that has arrived and no close date yet is OPEN, never
  // CLOSED and never UPCOMING; the web status updater alone moves it on and is the only writer of LISTED.
  if (!openDate) return 'UPCOMING';
  if (!closeDate) return today >= openDate ? 'OPEN' : 'UPCOMING';

  if (today > closeDate) return 'CLOSED';
  if (today >= openDate) return 'OPEN';
  return 'UPCOMING';
}

/**
 * Fetch IPO data from Chittorgarh API
 * @param page - Page number (1-indexed)
 * @param perPage - Records per page
 * @param category - Filter: "all" | "mainboard" | "sme" | "reit" | "invit" | "mainboard-fpo" | "sme-fpo"
 * @returns API response data
 */
export async function fetchChittorgarhAPI(
  page: number = 1,
  perPage: number = REPORT82_PAGE_SIZE,
  category: string = 'all',
  year: number = report82YearsFor(new Date())[0]
): Promise<ChittorgarhAPIResponse> {
  const yearRange = `${year}-${(year + 1) % 100}`; // e.g., "2025-26"
  const url = `${CHITTORGARH_API_BASE}/${REPORT_ID}/${page}/${perPage}/${year}/${yearRange}/0/${category}/0?search=&v=15-11`;

  logger.info({
    url,
    page,
    perPage,
    category,
    currentYear: year,
    yearRange,
    reportId: REPORT_ID
  }, 'Fetching Chittorgarh API with parameters');

  const response = await chittorgarhFetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      'Accept': 'application/json'
    }
  });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status}: ${response.statusText}`);
  }

  const data = await readChittorgarhReport<ChittorgarhAPIResponse>(response, 'report 82');
  blankPlaceholderDates(data.reportTableData);

  const missingColumns = findMissingReport82Columns(data.reportTableData);
  if (missingColumns.length > 0) {
    const seen = Object.keys(data.reportTableData[0] ?? {});
    logger.error({ url, year, page, missingColumns, columnsSeen: seen },
      'Chittorgarh report 82: expected columns missing or renamed - refusing this read instead of blanking every row');
    throw new Report82ColumnsMissingError(missingColumns, seen);
  }
  const missingOptional = findMissingReport82Columns(data.reportTableData, OPTIONAL_REPORT82_COLUMNS);
  if (missingOptional.length > 0) {
    logger.warn({ url, year, page, missingColumns: missingOptional, columnsSeen: Object.keys(data.reportTableData[0] ?? {}) },
      'Chittorgarh report 82: expected columns missing or renamed - optional column blank for this read, other fields still loaded');
  }

  logger.debug(
    {
      url,
      msg: data.msg,
      recordCount: data.reportTableData?.length || 0,
      sampleRecord: data.reportTableData?.[0]
    },
    'Chittorgarh API response received'
  );

  return data;
}

type Report82PageFetcher = (page: number, perPage: number, category: string, year: number) => Promise<ChittorgarhAPIResponse>;

/** One prior-year walk per (year, IST day) per process: the scrape, both fills and the field-plan walk share it. */
const priorYearWalks = new Map<string, Promise<ChittorgarhAPIRecord[]>>();

/**
 * A prior year's rows, newest first, back to the lookback. Each page gets its own short
 * retry; a page that answers with an `error` throws, so a short read is never silent.
 */
async function walkReport82PriorYear(year: number, now: Date, fetchPage: Report82PageFetcher, lookbackDays: number = REPORT82_PRIOR_YEAR_LOOKBACK_DAYS): Promise<ChittorgarhAPIRecord[]> {
  const cutoff = new Date(now.getTime() - lookbackDays * 86400000).toISOString().slice(0, 10);
  const rows: ChittorgarhAPIRecord[] = [];
  const seen = new Set<string>();
  let stop = 'page ceiling';
  let page = 1;
  const maxPages = lookbackDays === REPORT82_PRIOR_YEAR_LOOKBACK_DAYS ? REPORT82_PRIOR_YEAR_MAX_PAGES : REPORT82_PRIOR_YEAR_WIDE_MAX_PAGES;
  for (; page <= maxPages; page++) {
    const data = await retryWithExponentialBackoff(async () => {
      const d = await fetchPage(page, REPORT82_PAGE_SIZE, 'all', year);
      if ((d as { error?: unknown }).error) {
        throw new Error(`report 82 ${year} page ${page}: ${String((d as { error?: unknown }).error)}`);
      }
      return d;
    }, 2, 500);
    let added = 0;
    let dated = 0;
    let recent = 0;
    for (const r of data.reportTableData ?? []) {
      const open = parseChittorgarhDate(r['Opening Date'], r['~Issue_Open_Date']);
      if (open) { dated++; if (open >= cutoff) recent++; }
      const key = report82RowKey(r);
      if (key && !seen.has(key)) { seen.add(key); rows.push(r); added++; }
    }
    if (added === 0) { stop = 'no new rows'; break; }
    // Undated rows never end the walk: only a page whose dated rows are ALL older does.
    if (dated > 0 && recent === 0) { stop = 'older than lookback'; break; }
    await new Promise(resolve => setTimeout(resolve, REPORT82_PRIOR_YEAR_PAGE_GAP_MS));
  }
  if (stop === 'page ceiling' && lookbackDays !== REPORT82_PRIOR_YEAR_LOOKBACK_DAYS) {
    throw new Error(`report 82 ${year}: page ceiling ${maxPages} reached before the ${lookbackDays}-day cutoff ${cutoff}; the list is short`);
  }
  logger.info({ year, pagesRead: Math.min(page, maxPages), rows: rows.length, stop, cutoff },
    'Chittorgarh report 82: prior-year walk finished');
  return rows;
}

const report82RowKey = (r: ChittorgarhAPIRecord): string =>
  String(r['~URLRewrite_Folder_Name'] || r['Company'] || '');

/**
 * Report 82 for every year `report82YearsFor(now)` names, merged by the row's page slug.
 * The current year is one call (it returns the whole year). A prior year is walked page
 * by page (see walkReport82PriorYear). A current-year answer carrying an `error` is
 * returned as it is, so callers fail on it exactly as before. A failed prior-year read
 * keeps the current year's rows and is logged at error level with its cause.
 */
export interface Report82ReadOptions {
  /** Read back this many days, whatever the month: every calendar year the window touches is read (the closed-row reconcile). */
  lookbackDays?: number;
}

export async function fetchReport82Merged(
  now: Date = new Date(),
  fetchPage: Report82PageFetcher = fetchChittorgarhAPI,
  opts: Report82ReadOptions = {}
): Promise<ChittorgarhAPIResponse> {
  const lookbackDays = opts.lookbackDays;
  const [currentYear, ...defaultPrior] = report82YearsFor(now);
  let priorYears = defaultPrior;
  if (lookbackDays) {
    const firstYear = new Date(now.getTime() + 5.5 * 3600000 - lookbackDays * 86400000).getUTCFullYear();
    priorYears = [];
    for (let y = currentYear - 1; y >= firstYear; y--) priorYears.push(y);
  }
  const head = await fetchPage(1, REPORT82_PAGE_SIZE, 'all', currentYear);
  if (priorYears.length === 0 || (head as { error?: unknown }).error) return head;

  const rows: ChittorgarhAPIRecord[] = [];
  const seen = new Set<string>();
  const take = (r: ChittorgarhAPIRecord) => {
    const key = report82RowKey(r);
    if (key && !seen.has(key)) { seen.add(key); rows.push(r); }
  };
  (head.reportTableData ?? []).forEach(take);
  const istDay = new Date(now.getTime() + 5.5 * 3600000).toISOString().slice(0, 10);
  const priorYearsFailed: number[] = [];
  for (const year of priorYears) {
    try {
      let walk: Promise<ChittorgarhAPIRecord[]>;
      if (fetchPage === fetchChittorgarhAPI) {
        const cacheKey = `${year}|${istDay}|${lookbackDays ?? 'default'}`;
        walk = priorYearWalks.get(cacheKey) ?? walkReport82PriorYear(year, now, fetchPage, lookbackDays);
        priorYearWalks.set(cacheKey, walk);
        walk.catch(() => priorYearWalks.delete(cacheKey));
      } else {
        walk = walkReport82PriorYear(year, now, fetchPage, lookbackDays);
      }
      (await walk).forEach(take);
    } catch (err) {
      priorYearsFailed.push(year);
      logger.error({ year, cause: err instanceof Error ? err.message : String(err) },
        'Chittorgarh report 82: prior-year read failed - continuing with the current year only');
    }
  }
  logger.info({ currentYear, priorYears, currentRows: head.reportTableData?.length ?? 0, mergedRows: rows.length },
    'Chittorgarh report 82 read across the year boundary');
  return { ...head, reportTableData: rows, ...(priorYearsFailed.length ? { priorYearsFailed } : {}) };
}

/**
 * Scrape IPO data from Chittorgarh API
 * GMP is never collected (OD-172); the row schema carries no GMP field.
 */
export async function scrapeChittorgarhIPOs(readOpts: Report82ReadOptions = {}): Promise<ChittorgarhScraperResult> {
  const result: ChittorgarhScraperResult = {
    ipos: [],
    errors: []
  };

  try {
    logger.info({ url: CHITTORGARH_API_BASE }, 'Starting Chittorgarh IPO scraper (API version)');

    // Fetch with retry. The page size is REPORT82_PAGE_SIZE and nothing else works
    // - see its comment; any other value returns 200 with zero rows.
    const apiData = await retryWithExponentialBackoff(
      () => fetchReport82Merged(new Date(), fetchChittorgarhAPI, readOpts),
      3,
      1000
    );

    logger.info(
      {
        hasData: !!apiData,
        hasReportTableData: !!apiData.reportTableData,
        dataType: typeof apiData.reportTableData,
        isArray: Array.isArray(apiData.reportTableData),
        length: apiData.reportTableData?.length,
        msg: apiData.msg,
        error: (apiData as any).error,
        keys: apiData ? Object.keys(apiData) : []
      },
      'API response structure'
    );

    // Check for API error
    if ((apiData as any).error) {
      const errorMsg = `Chittorgarh API error: ${(apiData as any).error}`;
      logger.error({ error: (apiData as any).error }, errorMsg);
      result.errors.push(errorMsg);
      result.readFailures = [errorMsg];
      return result;
    }

    const priorYearsFailed = (apiData as { priorYearsFailed?: number[] }).priorYearsFailed;
    if (priorYearsFailed?.length) {
      result.readFailures = [`report 82 read failed for ${priorYearsFailed.join(', ')}`];
    }

    if (!apiData.reportTableData || apiData.reportTableData.length === 0) {
      logger.warn('No IPO data returned from Chittorgarh API');
      result.errors.push('No IPO data found');
      return result;
    }

    logger.info(
      { recordCount: apiData.reportTableData.length },
      'Received IPO data from Chittorgarh API'
    );

    // Parse each IPO record
    for (const record of apiData.reportTableData) {
      try {
        // Extract company name (from HTML anchor tag)
        const companyName = extractTextFromAnchor(record['Company']);
        if (!companyName) continue;
        // The same anchor carries this IPO's Chittorgarh page. Recorded as a
        // link verifier only (T-403 M-6) — never as a document source.
        const verifierUrl = extractHrefFromAnchor(record['Company']);

        // Parse dates (prefer ISO metadata over display date)
        const openDate = parseChittorgarhDate(
          record['Opening Date'],
          record['~Issue_Open_Date']
        );
        const closeDate = parseChittorgarhDate(
          record['Closing Date'],
          record['~IssueCloseDate']
        );
        const listingDate = report82ListingDate(record as unknown as Record<string, unknown>);

        // Skip if missing open date (close date can be empty for far-future IPOs)
        if (!openDate) {
          logger.debug(
            { companyName, openDate, closeDate },
            'Skipping IPO with missing open date'
          );
          continue;
        }

        // W-116b: Chittorgarh's own close-date column is sometimes empty
        // (far-future IPOs). This used to default to openDate + 3 days and
        // emit the guess as if it were scraped - same class as W-116
        // (Moneycontrol fabricating open/close dates). Leave closeDate
        // undefined when the source didn't provide one; never compute a
        // value it did not read. determineStatus() never reads the listing date
        // (a website date is tentative, OD-190, A46-W6): a missing closeDate reads
        // OPEN once the open date has arrived and UPCOMING before it.
        const effectiveCloseDate = closeDate || undefined;

        // Parse price
        const price = parseChittorgarhPrice(record['Issue Price (Rs.)'], record['Pricing Method']);

        // Parse issue amount
        const issueAmount = readChittorgarhIssueAmount(
          record['Total Issue Amount (Incl.Firm reservations) (Rs.cr.)']
        );
        if (issueAmount.cause) logger.warn({ companyName }, `Chittorgarh list: ${issueAmount.cause}`);
        const issueSize = issueAmount.value;

        // Parse listing info (exchange + segment)
        const listingInfo = parseListingInfo(record['Listing at']);

        // Determine status
        const status = determineStatus(openDate, effectiveCloseDate, listingDate);

        // Extract lead manager (optional)
        // Report 82 names only the LEFT lead, and the lead_managers manifest ranks CHITTORGARH only for the
        // two SME boards (never MAINBOARD), so only an SME row offers it; it can fill a blank and is
        // replaced by any higher source (document, exchange). Unknown stays blank.
        const leadManager = listingInfo.segment === 'SME' ? leftLeadManagerFromRecord(record) : null;

        // T-287F2: a business trust (InvIT/REIT) does not sit on the equity
        // mainboard/SME axis at all (see schema.ts: "segment ... nullable for
        // RIGHTS/InvITs/REITs"), so `listingInfo.segment` (which only ever
        // resolves to MAINBOARD or SME from the "Listing at" text) is WRONG
        // for these rows -- it was previously written unconditionally,
        // re-defaulting a manually-corrected segment=NULL back to MAINBOARD
        // on every scrape cycle (checker T-287C2 FINDING-hold-rebounded.md).
        // Detect the trust shape from the company name BEFORE assigning
        // segment/offeringType, instead of hardcoding both and relying on a
        // downstream validation pass to catch it after the wrong value has
        // already been scraped.
        const trustOfferingType = offeringTypeFromBusinessTrustName(companyName);

        // Story 11.8: Default to IPO offering type for Chittorgarh data,
        // EXCEPT business trusts (T-287F2) which are never IPOs.
        const ipo: ChittorgarhIPO = {
          companyName: sanitizeText(companyName),
          issueSize,
          // T-228: an unannounced price band comes back as 0 from the source.
          // The schema types these as optional-but-positive, so passing 0 made the
          // whole record fail validation and get dropped -- losing the name, dates
          // and lot size of every IPO whose band is not published yet.
          // "Not announced" is UNKNOWN, not zero: omit the field instead.
          priceRangeMin: price.min > 0 ? price.min : undefined,
          priceRangeMax: price.max > 0 ? price.max : undefined,
          openDate,
          closeDate: effectiveCloseDate,
          listingDate,
          verifierUrl,
          // OD-85: Chittorgarh's page id is its record number for this offering; the slug in the
          // same URL is decoration (F-148) and is ignored.
          sourceKeys: chittorgarhSourceKeys(verifierUrl, price, openDate),
          listingExchange: listingInfo.exchange,
          // T-287F2: null (not MAINBOARD) for a detected business trust.
          segment: trustOfferingType ? null : listingInfo.segment,
          offeringType: trustOfferingType ?? 'IPO',
          status,
          leadManagers: leadManager ? [leadManager] : undefined,
          dataSource: 'CHITTORGARH',
        };

        result.ipos.push(ipo);

        logger.debug(
          {
            companyName: ipo.companyName,
            status: ipo.status,
            exchange: ipo.listingExchange,
            segment: ipo.segment,
            offeringType: ipo.offeringType
          },
          'Successfully parsed Chittorgarh IPO'
        );

      } catch (error) {
        const errorMsg = error instanceof Error ? error.message : String(error);
        logger.warn({ error: errorMsg }, 'Failed to parse Chittorgarh API record');
        result.errors.push(`Record parsing error: ${errorMsg}`);
      }
    }

    logger.info(
      { iposScraped: result.ipos.length, errors: result.errors.length },
      'Chittorgarh scraper completed'
    );

    return result;

  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : String(error);
    logger.error({ error: errorMsg }, 'Chittorgarh scraper failed');
    result.errors.push(`Scraper error: ${errorMsg}`);
    result.readFailures = [...(result.readFailures ?? []), errorMsg];
    return result;
  }
}
