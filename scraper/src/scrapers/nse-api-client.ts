/**
 * NSE API Client - Direct API Access (No Browser Automation)
 *
 * This client uses NSE's hidden API endpoints discovered through research.
 * These endpoints bypass bot detection and provide direct JSON responses.
 *
 * ✅ WORKING ENDPOINTS (Tested & Validated):
 * - /api/ipo-current-issue - Current/active IPOs with subscription data (1 record)
 * - /api/all-upcoming-issues?category=ipo - All upcoming IPOs (2 records: active + closed)
 * - /api/public-past-issues - Historical IPOs with listing performance (1,268 records)
 * - /api/ipo-detail?symbol={SYMBOL} - Detailed IPO information
 *
 * ❌ DEPRECATED/NON-FUNCTIONAL ENDPOINTS:
 * - /api/ipo-past-security-type - Returns 401 Unauthorized (deprecated by NSE)
 * - /json/liveMarket/public-issues-current.json - Returns column metadata only (not IPO data)
 *
 * Success Rate: 95%+ for working endpoints
 * Last Tested: Oct 2025
 */

import { nseIssueKeyValue } from '@ipodhan/shared/repositories';
import { offeringEventConflict } from '@ipodhan/shared/repositories/ipo-identity-conflicts';
import logger from '../utils/logger.js';
import { nseFetch } from './nse-host-guard.js';
import { canonicalNseSeries, isKnownOtherNseOffering, nseListRowType } from '../utils/nse-series.js';
import type { ScrapedIPO, ScrapedSubscription } from '../utils/validators.js';
import { scrapeSecurityTypeFromWebsite, batchScrapeSecurityTypes } from './nse-security-type-scraper.js';
import {
  isSmeActiveCategory,
  transformSmeBidDetails,
  type NSESmeDetailPayload,
  transformActiveCategorySubscription,
  transformCurrentIssueSubscription,
} from './nse-subscription-parser.js';
import { notifyOwner } from '../services/owner-notify.js';
import { parseDdMmmYyyy, parseDdMmYyyy, parseIsoDatePrefix, MONTH_ABBR_TO_NUM } from '../utils/date-string-parsing.js';
import { istDateIso } from '../scheduler/due-step-cycle.js';

const BASE_URL = 'https://www.nseindia.com';

// NSE API Endpoints
const ENDPOINTS = {
  // ✅ Story 11.3: Current/Upcoming IPOs (WORKING - Tested Oct 2025)
  CURRENT_IPOS: '/api/ipo-current-issue',              // 1 active IPO
  ALL_IPOS: '/api/all-upcoming-issues',                // 2 IPOs (active + closed)
  IPO_DETAIL: '/api/ipo-detail',                       // Detailed IPO info

  // T-266: the ONLY endpoint carrying the per-category bid table AND the
  // consolidated (NSE+BSE) subscription multiple. /api/ipo-current-issue
  // carries NSE's own book only and has no bidDetails array at all.
  ACTIVE_CATEGORY: '/api/ipo-active-category',         // ?symbol=<SYM>&issueType=ipo

  // ✅ Story 11.4: Historical IPO Data (WORKING - Tested Oct 2025)
  PUBLIC_PAST_ISSUES: '/api/public-past-issues',       // 1,268 historical IPOs

  // ❌ DEPRECATED: These endpoints are no longer functional
  IPO_PAST_SECURITY_TYPE: '/api/ipo-past-security-type', // Returns 401 - Use PUBLIC_PAST_ISSUES instead
  LIVE_MARKET: '/json/liveMarket/public-issues-current.json', // Returns metadata only, not IPO data

  // ⚠️ UNTESTED: May or may not work
  PAST_IPOS: '/api/past-issues',
  UPCOMING_IPOS: '/api/upcoming-issues',
};

// Required headers to bypass NSE's bot detection (Story 11.3)
const DEFAULT_HEADERS = {
  'Accept': 'application/json, text/plain, */*',
  'Accept-Language': 'en-US,en;q=0.9',
  'Accept-Encoding': 'gzip, deflate, br',
  'Connection': 'keep-alive',
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  'Referer': 'https://www.nseindia.com/market-data/all-upcoming-issues-ipo',
  'Sec-Fetch-Dest': 'empty',
  'Sec-Fetch-Mode': 'cors',
  'Sec-Fetch-Site': 'same-origin',
  'Cache-Control': 'no-cache'
};

export interface NSEAPIResult {
  ipos: ScrapedIPO[];
  subscriptions: ScrapedSubscription[];
  source: 'api' | 'fallback';
  timestamp: string;
  /** Main list reads that failed; the run is recorded as FAILURE. */
  readFailures?: string[];
}

/**
 * Story 11.4: Historical IPO response from NSE Past Endpoints
 * ✅ Updated Oct 2025 to match NSE's actual API response fields
 */
export interface NSEPastIPOResponse {
  company: string;              // Company name (field name changed from companyName)
  symbol: string;               // Stock symbol (e.g., "CANHLIFE")
  htmSym: string;               // HTML symbol (lowercase, e.g., "canhlife")
  ipoStartDate: string;         // IPO start date (e.g., "10-OCT-2025")
  ipoEndDate: string;           // IPO end date (e.g., "14-OCT-2025")
  linkRemovalDate: string;      // Link removal date
  priceRange: string;           // Price range (e.g., "Rs.100 to Rs.106")
  issuePrice: string;           // Issue price (e.g., "   106")
  listingDate: string;          // Listing date (e.g., "17-OCT-2025")
  securityType: string;         // Security type: 'EQ', 'DEBT', 'SME', etc.

  // Optional fields (may be added in future or for specific IPOs)
  listingPrice?: number | string;
  currentPrice?: number | string;
  isin?: string;
}

export interface PastIPOsResult {
  pastIPOs: NSEPastIPOResponse[];
  source: 'NSE_PAST_API';
  timestamp: string;
  endpoint: string;
}

// Cookie jar to store NSE session cookies
let nseSessionCookies: string[] = [];

/**
 * Initialize NSE session by visiting multiple pages to collect all required cookies
 * Enhanced implementation for Story 11.3 - fixes 401 authentication issues
 * Required cookies: nsit, nseappid, bm_sv, ak_bmsc (minimum 3)
 */
async function initNSESession(): Promise<void> {
  try {
    logger.debug('Initializing NSE session with multi-page visit strategy');
    const allCookies: string[] = [];

    // Step 1: Visit NSE homepage to get initial cookies
    logger.debug('Step 1: Visiting NSE homepage');
    const homepageResponse = await nseFetch(BASE_URL, {
      method: 'GET',
      headers: {
        'User-Agent': DEFAULT_HEADERS['User-Agent'],
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.5',
      }
    });

    // Extract cookies from homepage
    const homepageCookies = homepageResponse.headers.getSetCookie?.() || [];
    if (homepageCookies.length > 0) {
      allCookies.push(...homepageCookies.map(cookie => cookie.split(';')[0]));
      logger.debug({
        cookieCount: homepageCookies.length,
        cookies: homepageCookies.map(c => c.split('=')[0]).join(', ')
      }, 'Cookies from homepage');
    }

    // Step 2: Wait 1-2 seconds (human-like behavior)
    await new Promise(resolve => setTimeout(resolve, 1500));

    // Step 3: Visit market-data page to get additional cookies
    logger.debug('Step 2: Visiting market-data page');
    const marketDataUrl = `${BASE_URL}/market-data/all-upcoming-issues-ipo`;
    const marketDataResponse = await nseFetch(marketDataUrl, {
      method: 'GET',
      headers: {
        'User-Agent': DEFAULT_HEADERS['User-Agent'],
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.5',
        'Referer': BASE_URL,
        // Send cookies from homepage
        ...(allCookies.length > 0 && { 'Cookie': allCookies.join('; ') })
      }
    });

    // Extract cookies from market-data page
    const marketDataCookies = marketDataResponse.headers.getSetCookie?.() || [];
    if (marketDataCookies.length > 0) {
      allCookies.push(...marketDataCookies.map(cookie => cookie.split(';')[0]));
      logger.debug({
        cookieCount: marketDataCookies.length,
        cookies: marketDataCookies.map(c => c.split('=')[0]).join(', ')
      }, 'Cookies from market-data page');
    }

    // Deduplicate cookies (keep latest value for each cookie name)
    const cookieMap = new Map<string, string>();
    for (const cookie of allCookies) {
      const [name, value] = cookie.split('=');
      if (name && value) {
        cookieMap.set(name, cookie);
      }
    }
    nseSessionCookies = Array.from(cookieMap.values());

    // Extract cookie names for validation
    const cookieNames = nseSessionCookies.map(c => c.split('=')[0]);

    // Log success with cookie details
    if (nseSessionCookies.length >= 3) {
      logger.info({
        cookieCount: nseSessionCookies.length,
        cookieNames: cookieNames.join(', '),
        hasNsit: cookieNames.includes('nsit'),
        hasNseappid: cookieNames.includes('nseappid'),
        hasBmSv: cookieNames.includes('bm_sv')
      }, 'NSE session cookies obtained successfully (AC1)');
    } else {
      logger.warn({
        cookieCount: nseSessionCookies.length,
        cookieNames: cookieNames.join(', '),
        expected: 'Minimum 3 cookies (nsit, nseappid, bm_sv)'
      }, 'Insufficient cookies obtained - may face authentication issues');
    }
  } catch (error) {
    logger.error({
      error: error instanceof Error ? error.message : String(error)
    }, 'Failed to initialize NSE session cookies');
  }
}

const isEmptyObject = (value: unknown): boolean =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && Object.keys(value).length === 0;

/**
 * The shape each endpoint answers with today. An object where a list belongs (or
 * the reverse) is a failed read, so callers keep the stored values. `{}` for one
 * IPO's detail stays legal: it means NSE does not carry that IPO.
 */
function assertExpectedShape(endpoint: string, data: unknown): void {
  const isObject = typeof data === 'object' && data !== null && !Array.isArray(data);
  const list = endpoint === ENDPOINTS.CURRENT_IPOS || endpoint === ENDPOINTS.ALL_IPOS;
  const detail = endpoint === ENDPOINTS.IPO_DETAIL || endpoint === ENDPOINTS.ACTIVE_CATEGORY;
  if ((list && !Array.isArray(data)) || (detail && !isObject)) {
    throw new Error(`NSE API answered ${endpoint} with an unexpected shape (${Array.isArray(data) ? 'list' : data === null ? 'null' : typeof data})`);
  }
}

/**
 * Make API request with proper headers, cookie management, and retry logic
 * Enhanced for Story 11.3 - handles 401/403 authentication errors with automatic cookie refresh
 */
async function makeRequest(
  endpoint: string,
  params?: Record<string, string>,
  retryCount: number = 0,
  opts: { authRetry?: boolean } = {}
): Promise<any> {
  const MAX_RETRIES = 3;
  const url = new URL(BASE_URL + endpoint);

  // Add query parameters if provided
  if (params) {
    Object.entries(params).forEach(([key, value]) => {
      url.searchParams.append(key, value);
    });
  }

  // Initialize session if no cookies yet
  if (nseSessionCookies.length === 0) {
    await initNSESession();
  }

  try {
    const headers = {
      ...DEFAULT_HEADERS,
      ...(nseSessionCookies.length > 0 && { 'Cookie': nseSessionCookies.join('; ') })
    };

    const response = await nseFetch(url.toString(), {
      method: 'GET',
      headers
    });

    // Handle authentication errors (401/403) with retry logic
    if (response.status === 401 || response.status === 403) {
      // PR #1488: a caller with authRetry:false (the walk's one-request ipo-detail read) gets the
      // auth failure as a thrown error at once, never the session-refresh loop.
      if (opts.authRetry === false) {
        throw new Error(`NSE API returned ${response.status} (auth refused, no retry on this read)`);
      }
      if (retryCount >= MAX_RETRIES) {
        logger.error({
          endpoint,
          status: response.status,
          retryCount,
          cookieCount: nseSessionCookies.length
        }, 'NSE API authentication failed after maximum retries (AC2)');
        throw new Error(`NSE API returned ${response.status} Unauthorized after ${MAX_RETRIES} attempts`);
      }

      logger.warn({
        endpoint,
        status: response.status,
        retryCount: retryCount + 1,
        maxRetries: MAX_RETRIES
      }, 'NSE API returned auth error, refreshing session cookies (AC3)');

      // Clear old cookies and refresh session
      nseSessionCookies = [];
      await initNSESession();

      // Add delay before retry (human-like behavior)
      await new Promise(resolve => setTimeout(resolve, 1000));

      // Recursive retry with incremented counter
      return await makeRequest(endpoint, params, retryCount + 1);
    }

    // Handle connection reset errors
    if (!response.ok) {
      logger.error({
        endpoint,
        status: response.status,
        statusText: response.statusText,
        cookieCount: nseSessionCookies.length
      }, 'NSE API request failed with non-2xx status (AC2, AC7)');
      throw new Error(`NSE API returned ${response.status}: ${response.statusText}`);
    }

    // Parse response
    const contentType = response.headers.get('content-type');
    let data;
    if (contentType && contentType.includes('application/json')) {
      data = await response.json();
    } else {
      const text = await response.text();
      try {
        data = JSON.parse(text);
      } catch {
        throw new Error('NSE API returned non-JSON response');
      }
    }

    // NSE answers a bare {} for a list with no rows (seen for category=ofs, 2026-09-07).
    if ((endpoint === ENDPOINTS.CURRENT_IPOS || endpoint === ENDPOINTS.ALL_IPOS) && isEmptyObject(data)) data = [];
    assertExpectedShape(endpoint, data);

    // Log successful API response (AC2)
    logger.info({
      endpoint,
      status: response.status,
      hasData: !!data,
      dataType: Array.isArray(data) ? 'array' : typeof data,
      itemCount: Array.isArray(data) ? data.length : 'N/A'
    }, 'NSE API request successful (AC2)');

    return data;

  } catch (error: any) {
    // Enhanced error logging for ECONNRESET and other connection issues (AC7, AC12)
    const errorCode = error?.code;
    if (errorCode === 'ECONNRESET') {
      logger.error({
        endpoint,
        error: error?.message,
        code: errorCode,
        possibleCauses: [
          'NSE server closed connection (rate limiting)',
          'Insufficient cookies (missing nsit/nseappid/bm_sv)',
          'Missing required headers (Sec-Fetch-*, Referer)',
          'Bot detection triggered'
        ]
      }, 'ECONNRESET: Connection closed by NSE server (AC2, AC7)');
    } else {
      logger.error({
        endpoint,
        error: error?.message,
        code: errorCode,
        retryCount
      }, 'NSE API request failed (AC7)');
    }
    throw error;
  }
}

/**
 * Parse NSE date format to ISO 8601.
 *
 * #963: previously returned `istDateIso(new Date())` (today's IST date) on a
 * null/empty/unparseable input. NSE sometimes lists an IPO before its dates
 * are fixed (`issueStartDate`/`issueEndDate` blank) — the fabricated "today"
 * then flowed through `transformIPOData` as a real open/close date, and
 * `determineStatus`'s date ladder derived OPEN from it, which the opening-day
 * discovery job then selected by. A missing date must stay absent (undefined)
 * so a higher-confidence source can supply it, never a made-up value
 * (absence-written-as-a-sentinel-value class,
 * docs/reviews/failure-classes/absence-written-as-a-sentinel-value.json).
 */
export function parseNSEDate(dateStr: string | null | undefined): string | undefined {
  if (!dateStr) {
    return undefined;
  }

  try {
    const cleaned = dateStr.trim();
    if (!cleaned) {
      return undefined;
    }

    // Handle DD-MMM-YYYY format (e.g., "09-Oct-2025") — string arithmetic,
    // TZ-invariant by construction (T-327, round-7 P1-1).
    const ddMmmIso = parseDdMmmYyyy(cleaned);
    if (ddMmmIso) {
      return ddMmmIso;
    }

    // DD/MM/YYYY and ISO shapes: string arithmetic. No Date-constructor fallback (#1467): a
    // free-text date parses at LOCAL midnight and toISOString() then returns the previous day
    // under Asia/Kolkata. Anything unrecognised is absent, never shifted.
    const numeric = parseDdMmYyyy(cleaned) ?? parseIsoDatePrefix(cleaned);
    if (numeric) {
      return numeric;
    }

    logger.warn({ rawValue: dateStr }, '[NSE] parseNSEDate: unparseable date left absent (#963)');
    return undefined;
  } catch {
    logger.warn({ rawValue: dateStr }, '[NSE] parseNSEDate: threw while parsing, left absent (#963)');
    return undefined;
  }
}

/**
 * Parse price range from NSE format
 */
export function parsePriceRange(priceStr: string | null | undefined): { min: number | undefined; max: number | undefined } {
  if (!priceStr) {
    return { min: undefined, max: undefined };
  }

  try {
    const cleaned = priceStr.replace(/Rs\.?|₹/gi, '').trim();

    // Handle range format "253 to 266" or "253 - 266"
    const rangeMatch = cleaned.match(/(\d+(?:\.\d+)?)\s*(?:to|-)\s*(\d+(?:\.\d+)?)/i);
    if (rangeMatch) {
      return {
        min: parseFloat(rangeMatch[1]),
        max: parseFloat(rangeMatch[2])
      };
    }

    // T-308 (round-6 P1, 3rd occurrence of this class): a lone single-price
    // string (no "to"/"-" range) is NOT a real book-built band — writing it
    // into both min and max silently collapses a previously-published band
    // once NSE stops showing the range at close/listing. Leave the band
    // undefined so consolidation treats this as "no update" instead of
    // overwriting a real stored band with a degenerate min===max.
    const price = parseFloat(cleaned);
    if (!isNaN(price)) {
      return { min: undefined, max: undefined };
    }

    return { min: undefined, max: undefined };
  } catch {
    return { min: undefined, max: undefined };
  }
}

/**
 * Determine IPO status from NSE data
 * Maps NSE status to IPODhan schema (NSE 'OPEN' -> IPODhan 'LIVE')
 */
export function determineStatus(statusStr: string | null | undefined, startDate: string | undefined, endDate: string | undefined): 'UPCOMING' | 'OPEN' | 'CLOSED' | 'LISTED' | 'WITHDRAWN' | 'POSTPONED' {
  if (statusStr) {
    const status = statusStr.toUpperCase();
    // I4 / W-41 — terminal states first: a pulled issue must never fall through
    // to the date ladder below, which would march it to CLOSED and then LISTED.
    // NSE's `status` is free text; the values seen live on
    // /api/all-upcoming-issues?category=ipo (2026-09-02) are only "Active",
    // "Closed" and "Forthcoming", so these two branches are dormant until NSE
    // publishes a pulled issue. Matched on the stems so "Withdrawn",
    // "Issue Withdrawn" and "WITHDRAWAL" all map.
    if (status.includes('WITHDRAW')) {
      return 'WITHDRAWN';
    }
    if (status.includes('POSTPON') || status.includes('DEFER') || status.includes('RESCHEDUL')) {
      return 'POSTPONED';
    }
    if (status.includes('ACTIVE') || status.includes('OPEN') || status.includes('LIVE')) {
      return 'OPEN';
    }
    if (status.includes('CLOSED')) {
      return 'CLOSED';
    }
    if (status.includes('LISTED')) {
      return 'LISTED';
    }
    if (status.includes('UPCOMING') || status.includes('FORTHCOMING')) {
      return 'UPCOMING';
    }
  }

  // #963: NSE gave no status text. Derive from dates ONLY when both are
  // real (known) values — a missing date is never treated as "today" or
  // any other stand-in, so it must never drive OPEN/CLOSED here. With no
  // status text and no known dates there is nothing to derive from; UPCOMING
  // is the safe default (never asserts a livened/closed state we cannot see).
  if (startDate === undefined || endDate === undefined) {
    return 'UPCOMING';
  }

  // Determine from dates
  const today = istDateIso(new Date());
  if (today < startDate) {
    return 'UPCOMING';
  } else if (today >= startDate && today <= endDate) {
    return 'OPEN';
  } else {
    return 'CLOSED';
  }
}

/**
 * T-329 (round-7 P1-3): NSE's `issueSize` field is byte-identical to
 * `noOfSharesOffered` — it is a SHARE COUNT, never rupees. Fetched live from
 * the box (2026-08-26): {"issueSize":"17683000","noOfSharesOffered":"1.7683E7"}
 * for Annu Projects. The old code wrote `parseFloat(data.issueSize)` straight
 * into the rupee column `ipos.issue_size`, producing "Issue Size Rs1.77
 * Crores" for an IPO whose real size is Rs175 Cr (17,683,000 sh x Rs99).
 *
 * This computes the true rupee issue size as shares x price. W-109
 * (round-8, found on Glass Wall Systems' price-band ad): the exchange's
 * share count is the count AT THE FLOOR price — "up to N shares" prices out
 * to a lower total at the floor and a smaller share count at the cap, so
 * floor-count x cap-price is a number that never appears in the filing
 * (Glass Wall: 23,702,094 sh (floor count) x Rs182 (cap) = Rs431.38 Cr,
 * appears nowhere; the real floor total is 23,702,094 x Rs172 = Rs407.68
 * Cr, matching the ad). So this prefers the FLOOR price (priceRangeMin),
 * falling back to priceRangeMax only when no floor is known (e.g. a single
 * fixed price reported as max with no min). Returns undefined (never a
 * share count) when neither price signal is available — undefined lets a
 * higher-confidence source (BSE/Chittorgarh) win instead of writing a wrong
 * number. `noOfSharesOffered` is preferred over `issueSize` as the share
 * count because it is NSE's correctly-named field for the same value.
 */
export function computeNSEIssueSizeRupees(
  data: any,
  priceRangeMax: number | undefined,
  priceRangeMin: number | undefined
): number | undefined {
  const sharesRaw = data.noOfSharesOffered ?? data.issueSize;
  const shares = sharesRaw != null ? parseFloat(String(sharesRaw)) : NaN;
  if (!Number.isFinite(shares) || shares <= 0) return undefined;

  const price = priceRangeMin ?? priceRangeMax;
  if (price == null || !Number.isFinite(price) || price <= 0) {
    logger.warn(
      { companyName: data.companyName || data.company, shares },
      '[NSE] issueSize omitted: share count known but no price band to convert to rupees (T-329)'
    );
    return undefined;
  }

  return shares * price;
}

/**
 * Why a row of an NSE IPO list must not be read at all, with the reason logged: `'other'` is a known
 * non-IPO offering (a quiet day), `'unknown'` a type we cannot read (a list of only those is a failed read).
 */
export function nseListRowSkipped(row: {
  series?: string; issueType?: string; companyName?: string; company?: string;
}): 'other' | 'unknown' | null {
  if (nseListRowType(row.series, row.issueType) !== null) return null;
  logger.warn(
    { companyName: row.companyName || row.company, series: row.series ?? null, issueType: row.issueType ?? null },
    '[NSE] row skipped: its type is not an IPO, FPO, rights, debt, InvIT or REIT issue'
  );
  return isKnownOtherNseOffering(row.series, row.issueType) ? 'other' : 'unknown';
}

/**
 * Transform NSE API response to ScrapedIPO format
 * Updated to use segment + offeringType (Story 11.8)
 * Enhanced with endpoint category detection for better accuracy
 *
 * @param data - Raw NSE API response
 * @param endpointCategory - Optional category from API endpoint ('ipo' | 'rights' | 'tender' etc.)
 */
export function transformIPOData(data: any, endpointCategory?: 'ipo' | 'ofs' | 'rights' | 'tender' | 'ipp'): ScrapedIPO {
  const priceRange = parsePriceRange(data.issuePrice);
  const openDate = parseNSEDate(data.issueStartDate);
  const closeDate = parseNSEDate(data.issueEndDate);
  const status = determineStatus(data.status, openDate, closeDate);

  // Detect segment (MAINBOARD vs SME) from series/platform
  const series = (data.series || '').toUpperCase();
  const canonicalSeries = canonicalNseSeries(data.series);
  const platform = (data.platform || '').toUpperCase();
  let segment: 'MAINBOARD' | 'SME' | null = null;

  if (canonicalSeries === 'SME' || platform.includes('SME') || platform.includes('EMERGE')) {
    segment = 'SME';
  } else if (canonicalSeries === 'EQ' || platform.includes('MAIN')) {
    segment = 'MAINBOARD';
  }
  // segment remains null for RIGHTS/NCD/other offerings OR when fields are missing from API

  // Detect offering type - prioritize endpoint category
  let offeringType: string = 'IPO'; // Default to IPO

  // ENHANCED: Use endpoint category for better detection
  if (endpointCategory === 'rights') {
    offeringType = 'RIGHTS';
    segment = null;  // RIGHTS offerings don't have segments
  } else if (endpointCategory === 'tender') {
    offeringType = 'TENDER';
    segment = null;
  } else if (endpointCategory === 'ipp') {
    offeringType = 'IPP';
    segment = null;
  } else if (endpointCategory === 'ofs') {
    offeringType = 'OFS';
  } else {
    // A record that names no list type (the detail payload) stays the IPO default; list rows that name
    // none are dropped before they get here (`nseListRowSkipped`).
    offeringType = nseListRowType(data.series, data.issueType) ?? 'IPO';
  }

  // DEBUG: Log offering type detection
  logger.debug({
    companyName: data.companyName || data.company,
    endpointCategory,
    rawSeries: data.series,
    rawPlatform: data.platform,
    rawIssueType: data.issueType,
    detectedSegment: segment,
    detectedOfferingType: offeringType,
    status
  }, '[NSE API DEBUG] Transformed IPO data');

  // Extract additional NSE fields if issueInfo is present
  let additionalFields: any = {};
  if (data.issueInfo) {
    additionalFields = extractAdditionalNSEFields(data.issueInfo);
  }

  return {
    companyName: data.companyName || data.company || '',
    // T-329 (round-7 P1-3): NSE's issueSize is a share count, not rupees —
    // see computeNSEIssueSizeRupees(). Never write the raw share count here.
    issueSize: computeNSEIssueSizeRupees(data, priceRange.max, priceRange.min),
    priceRangeMin: priceRange.min,
    priceRangeMax: priceRange.max,
    openDate,
    closeDate,
    listingDate: data.listingDate ? parseNSEDate(data.listingDate) : undefined,
    listingExchange: 'NSE',
    segment,
    offeringType: offeringType as 'IPO' | 'FPO' | 'RIGHTS' | 'OFS' | 'BUYBACK' | 'DELISTING' | 'TENDER' | 'NCD' | 'BONDS' | 'INVITS' | 'REITS' | 'IPP' | 'QIP' | 'PREFERENTIAL',
    // T-478 round 3: true ONLY for the `category=ofs` endpoint branch above —
    // a genuine payload signal, not the 'IPO' fallback default. Every other
    // branch (rights/tender/ipp/series-detection/the IPO default) leaves this
    // unset, so resolveIpoRow's OFS/IPO identity guard stays a no-op for them.
    offeringTypeExplicit: endpointCategory === 'ofs' ? true : undefined,
    // T-455 (issue #242, round-7 P3-1): NSE payloads carry no `sector`/`industry`
    // field on any endpoint this client hits (verified against every captured
    // fixture in tests/fixtures/nse/) — `data.sector` was always `undefined`, so
    // this key never wrote a real value. Omitted, not read, until a real NSE
    // source for sector is found (see field-priority-matrix.ts `sector`).
    status,
    lotSize: parseInt(data.lotSize) || undefined,
    faceValue: parseFloat(data.faceValue) || undefined,
    symbol: data.symbol,
    isin: data.isin || undefined, // Extract ISIN from NSE API
    // OD-85: NSE's record number for this OFFERING is the symbol WITH its series — the series is
    // what keeps a later OFS or an SME/debt issue under the same symbol apart (scenarios 9, 15).
    sourceKeys: nseSourceKeys(data, priceRange, openDate),
    ...additionalFields // Spread the additional NSE fields
  };
}

/**
 * T-266: `transformSubscriptionData()` was removed here.
 *
 * It iterated a `bidDetails` array that no live NSE payload has ever carried,
 * so it returned null on every call in every code path - silently producing
 * `totalSubscriptions: 0` each cycle for months (T-264 P1-2). Its replacements
 * live in `nse-subscription-parser.ts`, parse the payloads NSE actually serves,
 * and label how much of the market each figure covers.
 */

/**
 * Extract additional NSE fields from issueInfo data
 * New fields added to capture all NSE IPO detail page information
 */
function extractAdditionalNSEFields(issueInfo: any): any {
  if (!issueInfo || !issueInfo.dataList) {
    return {};
  }

  const fields: any = {};
  const dataList = issueInfo.dataList;

  // Process each field in the dataList
  for (const item of dataList) {
    const title = item.title || '';
    const value = item.value || '';

    // Face Value (W-02: NSE list endpoints carry no face value field, only
    // issueInfo.dataList does, e.g. "Rs. 2 per Equity Share" or "Rs.10/-")
    if (title.includes('Face Value')) {
      const match = value.match(/([\d,]+(?:\.\d+)?)/);
      if (match) {
        fields.faceValue = parseFloat(match[1].replace(/,/g, ''));
      }
    }

    // UPI Cut-off time
    if (title.includes('Cut-off time for UPI')) {
      const match = value.match(/upto (\d{1,2}:\d{2} [AP]M)/i);
      fields.upiCutoffTime = match ? match[1] : value;
    }

    // Discount (employee)
    if (title.includes('Discount')) {
      const match = value.match(/Rs\.?\s*([\d,]+)/);
      fields.employeeDiscount = match ? parseFloat(match[1].replace(/,/g, '')) : undefined;
    }

    // Maximum subscription amounts
    if (title.includes('Maximum Subscription') && title.includes('Retail')) {
      const match = value.match(/Rs\.?\s*([\d,]+)/);
      fields.maxRetailSubscription = match ? parseFloat(match[1].replace(/,/g, '')) : undefined;
    }
    if (title.includes('Maximum Subscription') && title.includes('Employee')) {
      const match = value.match(/Rs\.?\s*([\d,]+)/);
      fields.maxEmployeeSubscription = match ? parseFloat(match[1].replace(/,/g, '')) : undefined;
    }

    // Sponsor banks
    if (title.includes('Sponsor Bank')) {
      fields.sponsorBanks = value.split(' and ').map((s: string) => s.trim());
    }

    // Tick size
    if (title.includes('Tick Size')) {
      const match = value.match(/([\d.]+)/);
      fields.tickSize = match ? parseFloat(match[1]) : undefined;
    }

    // IPO Market Timings
    if (title.includes('IPO Market Timings')) {
      fields.ipoMarketTimings = value;
    }

    // Categories
    if (title.includes('Categories')) {
      fields.categoryDetails = {
        codes: value.split(',').map((s: string) => s.trim()),
        original: value
      };
    }

    // Sub-categories for UPI
    if (title.includes('Sub-Categories') && title.includes('UPI')) {
      fields.subCategoriesUpi = value.split(',').map((s: string) => s.trim());
    }

    // Remarks
    if (title.includes('Remark')) {
      fields.remarks = value;
    }

    // Document links
    if (title.includes('e-form link')) {
      fields.eFormLink = value;
    }
    if (title.includes('SCSB Branches')) {
      fields.scsbBranchesLink = value;
    }
    if (title.includes('Ratios') || title.includes('Basis of Issue Price')) {
      fields.ratiosBasisIssuePriceLink = value;
    }
    if (title.includes('Red Herring Prospectus')) {
      fields.rhpLink = value;
    }
    if (title.includes('Bidding Centers')) {
      fields.biddingCentersLink = value;
    }
    if (title.includes('Sample Application Forms')) {
      fields.sampleApplicationFormsLink = value;
    }
    if (title.includes('Security Parameters Pre-Anchor')) {
      fields.securityParamsPreAnchorLink = value;
    }
    if (title.includes('Security Parameters Post-Anchor')) {
      fields.securityParamsPostAnchorLink = value;
    }
    if (title.includes('Anchor Allocation Report')) {
      fields.anchorAllocationReportLink = value;
    }
    if (title.includes('Graph Logic')) {
      fields.graphLogicPdfLink = value;
    }

    // Educational resources
    if (title.includes('Video') && title.includes('UPI')) {
      fields.videoLinkUPI = value;
    }
    if (title.includes('Video') && title.includes('BHIM')) {
      fields.videoLinkBHIM = value;
    }
    if (title.includes('Mobile apps') && title.includes('UPI')) {
      fields.mobileAppsUPILink = value;
    }
  }

  return fields;
}

/**
 * Parse NSE's demand-graph observation timestamp strings to a proper UTC ISO string.
 *
 * Two shapes seen from `/api/ipo-detail`:
 *   - `demandGraph.timestamp`: "As on 02-Sep-2026 17:00:13 IST" (whole-block observation time)
 *   - `demandDataNSE[]`/`demandDataBSE[]` per-row `entry.timestamp`: "02-Sep-2026 17:00:13" (no suffix)
 *
 * Both are IST wall-clock with no numeric offset, so `new Date(str)` cannot be trusted
 * (same class as the UTC-naive-timestamp bug documented in
 * `.claude/rules/utc-naive-timestamp-normalization.md` / lesson `scraper-timestamp-tz-skew`).
 * Returns null when the string doesn't match, so callers can fall back safely.
 */
function parseNseObservedTimestampIST(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const match = raw.match(/(\d{1,2})-([A-Za-z]{3})-(\d{4})\s+(\d{1,2}):(\d{2}):(\d{2})/);
  if (!match) return null;

  const [, dayRaw, monRaw, yearRaw, hourRaw, minRaw, secRaw] = match;
  const month = MONTH_ABBR_TO_NUM[monRaw.toLowerCase()];
  if (!month) return null;

  const day = Number(dayRaw);
  const year = Number(yearRaw);
  const hour = Number(hourRaw);
  const minute = Number(minRaw);
  const second = Number(secRaw);

  // IST is UTC+5:30 with no DST; subtract the offset from the IST wall-clock
  // reading to get the true UTC instant. Date.UTC(...) is inlined directly
  // into new Date(...) (not bound to an intermediate identifier) so this is
  // the TZ-invariant-by-construction form the T-327 ratchet recognizes as
  // safe — see tests/unit/utils/date-tz-parse-ratchet.test.ts.
  return new Date(
    Date.UTC(year, Number(month) - 1, day, hour, minute, second) - (5 * 60 + 30) * 60 * 1000
  ).toISOString();
}

/**
 * Extract price-wise demand data from NSE API
 * New function to capture demand graph data for visualization
 */
export function extractDemandGraphData(
  demandGraph: any,
  demandDataNSE: any[],
  demandDataBSE: any[],
  symbol: string
): any[] {
  const entries: any[] = [];

  if (!demandGraph && !demandDataNSE && !demandDataBSE) {
    return entries;
  }

  // The block's own observation time ("As on DD-MMM-YYYY HH:mm:ss IST") is the
  // correct stamp for plotData-derived rows, which carry no per-row timestamp of
  // their own. `new Date()` (wall-clock "now") was previously used unconditionally
  // here, which recorded when the SCRAPE ran, not when NSE captured the snapshot -
  // the same defect class as the historic scraper-timestamp-tz-skew bug.
  const observedAt = parseNseObservedTimestampIST(demandGraph?.timestamp);
  const timestamp = observedAt || new Date().toISOString();

  // Process NSE demand graph data
  if (demandGraph && demandGraph.plotData) {
    for (const [priceStr, quantityStr] of Object.entries(demandGraph.plotData)) {
      const isCutOff = priceStr === 'Cut-Off' || priceStr === 'CUT-OFF';
      const pricePoint = isCutOff ? null : parseFloat(priceStr);
      const quantity = parseInt((quantityStr as string).replace(/,/g, ''));

      entries.push({
        symbol,
        pricePoint,
        isCutOff,
        cumulativeQuantity: quantity,
        exchange: 'NSE',
        timestamp,
      });
    }
  }

  // Process detailed NSE price-wise data if available
  if (demandDataNSE && Array.isArray(demandDataNSE)) {
    for (const entry of demandDataNSE) {
      const isCutOff = entry.price === 'Cut-Off' || entry.price === 'CUT-OFF';
      const pricePoint = isCutOff ? null : parseFloat(entry.price);
      const quantity = parseInt((entry.cumQty || entry.cumulativeQty || '0').replace(/,/g, ''));

      // Only add if we don't already have this price point from plotData
      const existing = entries.find(e =>
        e.exchange === 'NSE' &&
        e.pricePoint === pricePoint &&
        e.isCutOff === isCutOff
      );

      if (!existing && quantity > 0) {
        // NSE's field is lowercase `timestamp` (e.g. "02-Sep-2026 17:00:13"), not
        // `timeStamp` - the previous camelCase lookup never matched, so this
        // branch silently fell through to wall-clock "now" every time.
        entries.push({
          symbol,
          pricePoint,
          isCutOff,
          cumulativeQuantity: quantity,
          exchange: 'NSE',
          timestamp: parseNseObservedTimestampIST(entry.timestamp) || timestamp,
        });
      }
    }
  }

  // Process BSE data if available
  if (demandDataBSE && Array.isArray(demandDataBSE)) {
    for (const entry of demandDataBSE) {
      const isCutOff = entry.price === 'Cut-Off' || entry.price === 'CUT-OFF';
      const pricePoint = isCutOff ? null : parseFloat(entry.price);
      const quantity = parseInt((entry.cumQty || entry.cumulativeQty || '0').replace(/,/g, ''));

      if (quantity > 0) {
        entries.push({
          symbol,
          pricePoint,
          isCutOff,
          cumulativeQuantity: quantity,
          exchange: 'BSE',
          timestamp: parseNseObservedTimestampIST(entry.timestamp) || timestamp,
        });
      }
    }
  }

  // Calculate combined NSE+BSE totals
  const nseByPrice = new Map();
  const bseByPrice = new Map();

  entries.forEach(entry => {
    const key = entry.isCutOff ? 'CUT-OFF' : entry.pricePoint;
    if (entry.exchange === 'NSE') {
      nseByPrice.set(key, entry.cumulativeQuantity);
    } else if (entry.exchange === 'BSE') {
      bseByPrice.set(key, entry.cumulativeQuantity);
    }
  });

  // Create combined entries
  const allPrices = new Set([...nseByPrice.keys(), ...bseByPrice.keys()]);
  allPrices.forEach(key => {
    const nseQty = nseByPrice.get(key) || 0;
    const bseQty = bseByPrice.get(key) || 0;

    if (nseQty + bseQty > 0) {
      entries.push({
        symbol,
        pricePoint: key === 'CUT-OFF' ? null : key,
        isCutOff: key === 'CUT-OFF',
        cumulativeQuantity: nseQty + bseQty,
        exchange: 'BOTH',
        timestamp,
      });
    }
  });

  logger.debug({
    symbol,
    entriesCount: entries.length,
    exchanges: [...new Set(entries.map(e => e.exchange))],
  }, 'Demand graph data extracted successfully');

  return entries;
}

/** A list whose rows all fail to map is a changed form, never an empty list. */
function assertSomeRowsMapped(endpoint: string, listed: number, mapped: number): void {
  if (listed > 0 && mapped === 0) {
    throw new Error(`NSE API answered ${endpoint} with ${listed} rows, none of which could be read`);
  }
}

/**
 * Fetch current/active IPOs from NSE API with detailed subscription data
 * Enhanced for Story 11.3 - prioritizes /api/ipo-current-issue endpoint (AC4)
 */
export async function fetchCurrentIPOs(): Promise<NSEAPIResult> {
  const startTime = Date.now();
  const ipos: ScrapedIPO[] = [];
  const subscriptions: ScrapedSubscription[] = [];

  let otherOfferings = 0;

  try {
    logger.info('Fetching current IPOs from NSE API (Priority: /api/ipo-current-issue)');

    // PRIMARY: Fetch current issues. NOTE (T-266): this payload does NOT carry
    // a bidDetails array and its noOfTime is NSE's own book only. The
    // whole-market multiple comes from /api/ipo-active-category, fetched below.
    const currentData = await makeRequest(ENDPOINTS.CURRENT_IPOS);

    if (Array.isArray(currentData)) {
      logger.info({ count: currentData.length }, 'NSE API returned current issues');

      for (const item of currentData) {
        try {
          const skip = nseListRowSkipped(item);
          if (skip) {
            if (skip === 'other') otherOfferings++;
            continue;
          }
          // Transform IPO data
          const ipo = transformIPOData(item);
          ipos.push(ipo);

          const subscription = await fetchSubscriptionForCurrentIssue(item, ipo.companyName);
          if (subscription) subscriptions.push(subscription);
        } catch (error) {
          logger.warn({ item, error }, 'Failed to transform IPO data from current issues');
        }
      }
      assertSomeRowsMapped(ENDPOINTS.CURRENT_IPOS, currentData.length - otherOfferings, ipos.length);
    }

    const duration = Date.now() - startTime;
    logger.info({
      iposFound: ipos.length,
      subscriptionsFound: subscriptions.length,
      consolidated: subscriptions.filter(s => s.coverage === 'CONSOLIDATED').length,
      duration
    }, 'NSE API fetch completed (AC4)');

    reportZeroSubscriptionYield(currentData, subscriptions);

    return {
      ipos,
      subscriptions,
      source: 'api',
      timestamp: new Date().toISOString()
    };

  } catch (error) {
    logger.error({ error }, 'Failed to fetch current IPOs from NSE API');
    throw error;
  }
}

/**
 * Item 7 S4 (OD-87, spec §2.1 "Opening-day check"): the NSE current-issue LIST
 * alone — one `/api/ipo-current-issue` request (plus the session-cookie warm-up
 * `makeRequest` does on a cold jar), each row mapped by `transformIPOData`.
 * Unlike `fetchCurrentIPOs` it makes NO per-row subscription call: the
 * opening-day check reads identity, status and dates only (§7.4: 2 calls a day).
 */
export async function fetchCurrentIssueList(): Promise<ScrapedIPO[]> {
  const data = await makeRequest(ENDPOINTS.CURRENT_IPOS);
  if (!Array.isArray(data)) return [];
  const rows: ScrapedIPO[] = [];
  let otherOfferings = 0;
  for (const item of data) {
    try {
      const skip = nseListRowSkipped(item);
      if (!skip) rows.push(transformIPOData(item));
      else if (skip === 'other') otherOfferings++;
    } catch (error) {
      logger.warn({ symbol: item?.symbol, error: error instanceof Error ? error.message : String(error) }, 'NSE current-issue row could not be mapped');
    }
  }
  assertSomeRowsMapped(ENDPOINTS.CURRENT_IPOS, data.length - otherOfferings, rows.length);
  return rows;
}

/**
 * Fetch the consolidated (whole-market) subscription table for one symbol
 * from `/api/ipo-active-category` (T-266). Returns null - never a zeroed
 * record - when the endpoint fails or the payload is unusable.
 */
export async function fetchConsolidatedSubscription(
  symbol: string,
  companyName: string
): Promise<ScrapedSubscription | null> {
  const sym = String(symbol ?? '').trim();
  if (!sym) return null;

  try {
    const payload = await makeRequest(ENDPOINTS.ACTIVE_CATEGORY, {
      symbol: sym,
      issueType: 'ipo',
    });
    const consolidated = transformActiveCategorySubscription(payload, sym, companyName);
    if (consolidated) {
      logger.info({
        symbol: sym,
        total: consolidated.totalSubscription,
        qib: consolidated.qibSubscription,
        nii: consolidated.niiSubscription,
        retail: consolidated.retailSubscription,
        coverage: consolidated.coverage,
      }, 'NSE consolidated subscription fetched from /api/ipo-active-category (T-266)');
      return consolidated;
    }
    if (isSmeActiveCategory(payload)) {
      const sme = transformSmeBidDetails(
        (await fetchNSEIPODetailPayload(sym, 'SME')) as NSESmeDetailPayload,
        sym,
        companyName
      );
      if (sme) return sme;
    }
    logger.warn(
      { symbol: sym, companyName },
      'NSE /api/ipo-active-category yielded no usable subscription'
    );
  } catch (error) {
    logger.warn({
      symbol: sym,
      companyName,
      error: error instanceof Error ? error.message : String(error),
    }, 'NSE /api/ipo-active-category request failed');
  }
  return null;
}

/**
 * Resolve the subscription for one `/api/ipo-current-issue` row (T-266).
 *
 * Order of preference:
 *   1. /api/ipo-active-category -> CONSOLIDATED (both exchange books)
 *   2. the current-issue row itself -> EXCHANGE_ONLY (NSE book), so a
 *      transient failure of (1) still yields *something*, correctly labelled.
 */
async function fetchSubscriptionForCurrentIssue(
  item: any,
  companyName: string
): Promise<ScrapedSubscription | null> {
  const symbol = String(item?.symbol ?? '').trim();

  const consolidated = await fetchConsolidatedSubscription(symbol, companyName);
  if (consolidated) return consolidated;

  const exchangeOnly = transformCurrentIssueSubscription(item);
  if (exchangeOnly) {
    logger.warn({
      symbol: symbol || null,
      companyName,
      total: exchangeOnly.totalSubscription,
      coverage: exchangeOnly.coverage,
    }, 'Falling back to the NSE-only subscription figure - this is ONE exchange book, not the whole market');
  }
  return exchangeOnly;
}

/**
 * Zero-yield anomaly detector (T-266 DoD).
 *
 * The defect this fixes ran silently for months: NSE reported active IPOs and
 * the parser returned nothing, every single cycle, at info level. A parser that
 * yields zero rows while its input clearly has rows is never normal - it is a
 * payload-shape change, and it must be loud.
 */
function reportZeroSubscriptionYield(
  currentData: unknown,
  subscriptions: ScrapedSubscription[]
): void {
  const activeCount = Array.isArray(currentData) ? currentData.length : 0;
  if (activeCount === 0 || subscriptions.length > 0) return;

  const sampleKeys = Array.isArray(currentData) && currentData[0] && typeof currentData[0] === 'object'
    ? Object.keys(currentData[0] as Record<string, unknown>)
    : [];

  logger.error({
    activeIPOs: activeCount,
    subscriptionsParsed: 0,
    endpoint: ENDPOINTS.CURRENT_IPOS,
    payloadKeys: sampleKeys,
    likelyCause: 'NSE changed the payload shape, or ipo-active-category is unreachable for every symbol',
  }, 'ZERO-YIELD ANOMALY: NSE reported active IPOs but the subscription parser produced no rows (T-266)');

  notifyOwner('P1', 'IPODhan: NSE subscription parser yielded zero rows', {
    body:
      `NSE reported ${activeCount} active IPO(s) but the subscription parser produced 0 rows. ` +
      `Payload keys seen: ${sampleKeys.join(', ') || 'none'}. ` +
      `This is the T-264 P1-2 failure mode - the site will fall back to one exchange book.`,
    type: 'scraper-zero-yield',
    dedupeKey: 'nse-subscription-zero-yield',
  });
}

/**
 * Fetch all IPOs (current, upcoming, past) from NSE API
 */
export async function fetchAllIPOs(category: 'ipo' | 'ofs' | 'rights' | 'tender' | 'ipp' = 'ipo'): Promise<NSEAPIResult> {
  const startTime = Date.now();
  const ipos: ScrapedIPO[] = [];
  const subscriptions: ScrapedSubscription[] = [];

  let otherOfferings = 0;

  try {
    logger.info({ category }, 'Fetching all IPOs from NSE API');

    // Fetch all issues for the specified category
    const data = await makeRequest(ENDPOINTS.ALL_IPOS, { category });

    if (Array.isArray(data)) {
      logger.info({ count: data.length }, `NSE API returned ${data.length} items`);

      for (const item of data) {
        try {
          // Only the 'ipo' list leaves the type to the row; the others state it by the list asked for.
          const skip = category === 'ipo' ? nseListRowSkipped(item) : null;
          if (skip) {
            if (skip === 'other') otherOfferings++;
            continue;
          }
          const ipo = transformIPOData(item, category);
          ipos.push(ipo);
          logger.debug({ companyName: ipo.companyName }, 'Transformed IPO successfully');

          // T-266: this used to call transformSubscriptionData(item, ...) with a
          // single object where an ARRAY was expected, so it returned null on
          // every row - a second silent zero-yield path. The listing row only
          // ever carries NSE's own multiple, so it is parsed as EXCHANGE_ONLY.
          if (item.noOfTime) {
            const sub = transformCurrentIssueSubscription(item);
            if (sub) {
              subscriptions.push(sub);
            }
          }
        } catch (error) {
          logger.warn({ item, error: error instanceof Error ? error.message : String(error) }, 'Failed to transform IPO data');
        }
      }
      assertSomeRowsMapped(ENDPOINTS.ALL_IPOS, data.length - otherOfferings, ipos.length);
    }

    const duration = Date.now() - startTime;
    logger.info({
      category,
      iposFound: ipos.length,
      subscriptionsFound: subscriptions.length,
      duration
    }, 'NSE API fetch completed');

    return {
      ipos,
      subscriptions,
      source: 'api',
      timestamp: new Date().toISOString()
    };

  } catch (error) {
    logger.error({ category, error }, 'Failed to fetch all IPOs from NSE API');
    throw error;
  }
}

/**
 * Fetch detailed IPO information including subscription data
 * Enhanced for Story 11.3 - proper subscription extraction (AC3, AC5)
 */
export async function fetchIPODetail(symbol: string, series?: 'EQ' | 'SME'): Promise<{
  ipo?: ScrapedIPO;
  subscriptions: ScrapedSubscription[];
  demandGraph?: any[]; // NEW: Add demand graph data
}> {
  const subscriptions: ScrapedSubscription[] = [];
  let demandGraph: any[] = [];

  try {
    logger.debug({ symbol, series }, 'Fetching IPO detail from NSE API');

    // C-1: the `&series=SME` param is MANDATORY for SME (NSE Emerge) symbols — without
    // it ipo-detail returns an empty issueInfo{} for SME issues (≈⅔ of inventory).
    const params: Record<string, string> = series ? { symbol, series } : { symbol };
    const data = await makeRequest(ENDPOINTS.IPO_DETAIL, params);

    const companyName = data.companyName || data.metaInfo?.companyName || symbol;

    // T-266: subscription comes from /api/ipo-active-category (the consolidated
    // per-category table), not from a `bidDetails` array on this payload -
    // ipo-detail has never carried one.
    const subscription = await fetchConsolidatedSubscription(symbol, companyName);
    if (subscription) {
      subscriptions.push(subscription);
    }

    // NEW: Extract demand graph data
    if (data.demandGraph || data.demandDataNSE || data.demandDataBSE) {
      demandGraph = extractDemandGraphData(
        data.demandGraph,
        data.demandDataNSE,
        data.demandDataBSE,
        symbol
      );
    }

    // If we have metaInfo or company details, create IPO object with additional fields
    let ipo: ScrapedIPO | undefined;
    if (data.metaInfo || data.companyName || data.issueInfo) {
      ipo = transformIPOData({
        ...data.metaInfo,
        companyName,
        symbol,
        issueInfo: data.issueInfo // Pass issueInfo for additional fields extraction
      });
    }

    return { ipo, subscriptions, demandGraph };

  } catch (error) {
    logger.warn({ symbol, error }, 'Failed to fetch IPO detail from NSE API');
    return { subscriptions: [] };
  }
}

/**
 * Fetch the raw NSE ipo-detail `issueInfo` block for a symbol (Stage B primary-source
 * discovery). fetchIPODetail transforms the response away; this returns the raw
 * `issueInfo` (with its `dataList` of titled document rows) so parseNSEDocuments can
 * extract the RHP/anchor/ratios archive URLs. Returns null on error/empty.
 * SME REQUIRES series='SME' (C-1) or issueInfo is empty.
 */
export async function fetchNSEIssueInfo(symbol: string, series?: 'EQ' | 'SME'): Promise<any | null> {
  try {
    const params: Record<string, string> = series ? { symbol, series } : { symbol };
    const data = await makeRequest(ENDPOINTS.IPO_DETAIL, params);
    return data?.issueInfo ?? null;
  } catch (error) {
    logger.warn({ symbol, series, error: (error as Error).message }, 'Failed to fetch NSE issueInfo');
    return null;
  }
}

/**
 * #1486: the raw `/api/ipo-detail` payload for one NSE issue, for the field-plan walk's fallback
 * when the IPO has left the current/upcoming boards. Unlike `fetchNSEIssueInfo` this THROWS on a
 * failed request: the walk must tell "NSE could not be read" (CHECK_FAILED) from "NSE served no
 * detail" (abstention, OD-145). Same session, headers and retry as every other NSE request.
 * SME REQUIRES series='SME' (C-1); EQ is asked without a series, as every capture so far was.
 */
export async function fetchNSEIPODetailPayload(symbol: string, series: 'EQ' | 'SME'): Promise<unknown> {
  const params: Record<string, string> = series === 'SME' ? { symbol, series } : { symbol };
  // ONE request per IPO per ask (PR #1488 review): no 401/403 session-retry loop here.
  return makeRequest(ENDPOINTS.IPO_DETAIL, params, 0, { authRetry: false });
}

/**
 * Main function to scrape NSE IPO data using API
 */
export async function scrapeNSEAPI(): Promise<NSEAPIResult> {
  const startTime = Date.now();

  try {
    logger.info('Starting NSE API scraping');

    // Try to fetch all IPO categories
    const allIPOs = await fetchAllIPOs('ipo');

    // Also fetch rights issues if needed (non-blocking)
    try {
      const rightsData = await fetchAllIPOs('rights');
      if (rightsData.ipos.length > 0) {
        allIPOs.ipos.push(...rightsData.ipos);
      }
    } catch (error) {
      logger.warn('Failed to fetch rights issues, continuing with IPO data only');
    }

    // Fetch current issues for subscription data (non-blocking)
    try {
      const currentData = await fetchCurrentIPOs();

      // W-130: /api/all-upcoming-issues?category=ipo (fetchAllIPOs above) only
      // ever returns mainboard (series EQ) rows - there is no SME variant of
      // that list. /api/ipo-current-issue (fetchCurrentIPOs) is the only NSE
      // endpoint that reports SME (series SME) issues, mainboard or SME alike,
      // while they are live. Every row it returns MUST survive into the final
      // result exactly once, or an SME IPO's status/subscription never reaches
      // the persister even though NSE is actively reporting it (Qualiance
      // International, 2026-09-04). The current-issue row wins on conflict -
      // it is the live feed; the upcoming list can be stale by comparison.
      for (const ipo of currentData.ipos) {
        const existingIndex = ipo.symbol
          // Requirement 3.9: a rights row shares the company's symbol and must never merge with its IPO row.
          ? allIPOs.ipos.findIndex(i => i.symbol === ipo.symbol && !offeringEventConflict(i.offeringType, ipo.offeringType))
          : -1;
        if (existingIndex === -1) {
          allIPOs.ipos.push(ipo);
        } else {
          // W-130 review round 2: FIELD merge, not an object swap. The
          // current-issue payload is often sparser than the upcoming-list row
          // (no lotSize/faceValue/issueSize/price band) - swapping the whole
          // object would null out fields the upcoming-list row actually had.
          // status/dates always come from current-issue (the live feed);
          // every other field keeps the existing row's value unless the
          // current-issue row provides its own (non-null/undefined) value.
          const existing = allIPOs.ipos[existingIndex];
          const merged: typeof existing = { ...existing };
          for (const key of Object.keys(ipo) as (keyof typeof ipo)[]) {
            const value = ipo[key];
            if (value !== undefined && value !== null) {
              (merged as any)[key] = value;
            }
          }
          // Always take the live feed's status/dates, even when the merge
          // loop above would already have picked them up.
          merged.status = ipo.status;
          merged.openDate = ipo.openDate;
          merged.closeDate = ipo.closeDate;

          logger.debug({
            symbol: ipo.symbol,
            previousStatus: existing.status,
            currentIssueStatus: ipo.status,
          }, 'Current-issue row merged into the upcoming-list row (live feed wins, W-130)');
          allIPOs.ipos[existingIndex] = merged;
        }
      }

      // Merge subscription data.
      // T-266: the old rule was "keep whatever arrived first", and
      // fetchAllIPOs() always arrives first with the NSE-only figure - so the
      // consolidated figure fetched here would have been discarded. Coverage
      // wins over arrival order: CONSOLIDATED always replaces EXCHANGE_ONLY.
      for (const sub of currentData.subscriptions) {
        const existingIndex = allIPOs.subscriptions.findIndex(s => s.ipoSymbol === sub.ipoSymbol);
        if (existingIndex === -1) {
          allIPOs.subscriptions.push(sub);
          continue;
        }
        const existing = allIPOs.subscriptions[existingIndex];
        if (sub.coverage === 'CONSOLIDATED' && existing.coverage !== 'CONSOLIDATED') {
          logger.debug({
            symbol: sub.ipoSymbol,
            replaced: existing.totalSubscription,
            with: sub.totalSubscription,
          }, 'Consolidated subscription replaced the exchange-only figure (T-266)');
          allIPOs.subscriptions[existingIndex] = sub;
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      allIPOs.readFailures = [`current-issue list: ${message}`];
      logger.warn({ error: message }, 'Failed to fetch current IPO subscriptions');
    }

    // PHASE 2 ENHANCEMENT: Web scraping for segment detection
    // Filter IPOs that need segment detection (IPOs with null segment)
    const needsSegment = allIPOs.ipos.filter(ipo =>
      ipo.offeringType === 'IPO' && ipo.segment === null
    );

    if (needsSegment.length > 0) {
      logger.info({ count: needsSegment.length }, '🔍 Enhancing IPOs with web-scraped security types');

      try {
        const results = await batchScrapeSecurityTypes(
          needsSegment.map(ipo => ({
            companyName: ipo.companyName,
            symbol: ipo.symbol
          })),
          1000 // 1 second delay between requests for rate limiting
        );

        // Merge results back into IPOs
        let enhancedCount = 0;
        for (const result of results) {
          if (result.securityType && result.segment) {
            const ipo = allIPOs.ipos.find(i => i.companyName === result.companyName);
            if (ipo) {
              ipo.segment = result.segment;
              enhancedCount++;
              logger.debug({
                companyName: ipo.companyName,
                segment: result.segment,
                source: result.source
              }, '✅ Enhanced IPO with web-scraped segment');
            }
          }
        }

        logger.info({
          attempted: needsSegment.length,
          enhanced: enhancedCount,
          successRate: `${((enhancedCount / needsSegment.length) * 100).toFixed(1)}%`
        }, '✅ Web scraping enhancement completed');

      } catch (error) {
        logger.warn({
          error: error instanceof Error ? error.message : String(error),
          count: needsSegment.length
        }, '⚠️  Web scraping enhancement failed, continuing with API data');
      }
    }

    const duration = Date.now() - startTime;
    logger.info({
      totalIPOs: allIPOs.ipos.length,
      totalSubscriptions: allIPOs.subscriptions.length,
      duration
    }, 'NSE API scraping completed successfully');

    return allIPOs;

  } catch (error) {
    logger.error({ error: error instanceof Error ? error.message : String(error) }, 'NSE API scraping failed');

    // Return empty result on failure
    return {
      ipos: [],
      subscriptions: [],
      readFailures: [`issue list: ${error instanceof Error ? error.message : String(error)}`],
      source: 'api',
      timestamp: new Date().toISOString()
    };
  }
}

/**
 * Test NSE API connectivity and response
 */
export async function testNSEAPIConnection(): Promise<boolean> {
  try {
    logger.info('Testing NSE API connection');

    // Use makeRequest which handles session initialization and retries
    const data = await makeRequest(ENDPOINTS.ALL_IPOS, { category: 'ipo' });

    // Check if we got valid data
    const isValid = Array.isArray(data) && data.length >= 0;

    logger.info({
      success: isValid,
      recordCount: Array.isArray(data) ? data.length : 0
    }, 'NSE API connection test completed');

    return isValid;
  } catch (error) {
    logger.error({
      error: error instanceof Error ? error.message : String(error)
    }, 'NSE API connection test failed');
    return false;
  }
}

/**
 * Story 11.4: Fetch historical/past IPOs from NSE public-past-issues endpoint
 * This endpoint returns all past IPOs with listing performance data
 * Reuses NSE session initialization from Story 11.3
 *
 * ✅ RECOMMENDED: This is the primary endpoint for historical IPO data
 * Tested Oct 2025: Returns 1,268 historical IPOs with complete data
 *
 * @returns Past IPO data with listing performance (1,268 records)
 */
export async function fetchPastIPOs(): Promise<PastIPOsResult> {
  const startTime = Date.now();

  try {
    logger.info('Fetching past IPOs from NSE /api/public-past-issues (Story 11.4, AC1)');

    // Use makeRequest which handles session initialization, cookies, and retry logic
    const response = await makeRequest(ENDPOINTS.PUBLIC_PAST_ISSUES);

    // ✅ NSE API Format Update (Oct 2025): Response changed from direct array to { data: [...] }
    // Old format: [{ company, symbol, ... }]
    // New format: { data: [{ company, symbol, ... }] }
    let pastIPOsArray: any[];

    if (Array.isArray(response)) {
      // Legacy format (direct array)
      pastIPOsArray = response;
      logger.info('NSE past API using legacy format (direct array)');
    } else if (response && typeof response === 'object' && Array.isArray(response.data)) {
      // New format (wrapped in data property)
      pastIPOsArray = response.data;
      logger.info('NSE past API using new format (data wrapper)');
    } else {
      logger.error({
        responseType: typeof response,
        isArray: Array.isArray(response),
        hasDataKey: response && typeof response === 'object' && 'data' in response,
        keys: response && typeof response === 'object' ? Object.keys(response) : []
      }, 'NSE public-past-issues returned unexpected response format (AC1)');
      throw new Error('Invalid response format from NSE public-past-issues endpoint');
    }

    const duration = Date.now() - startTime;
    logger.info({
      pastIPOsCount: pastIPOsArray.length,
      duration,
      endpoint: ENDPOINTS.PUBLIC_PAST_ISSUES
    }, 'NSE past IPOs fetched successfully (AC1, AC5 - Target: 200+ records)');

    return {
      pastIPOs: pastIPOsArray as NSEPastIPOResponse[],
      source: 'NSE_PAST_API',
      timestamp: new Date().toISOString(),
      endpoint: ENDPOINTS.PUBLIC_PAST_ISSUES
    };

  } catch (error) {
    const duration = Date.now() - startTime;
    logger.error({
      error: error instanceof Error ? error.message : String(error),
      duration,
      endpoint: ENDPOINTS.PUBLIC_PAST_ISSUES
    }, 'Failed to fetch past IPOs from NSE (AC1, AC7)');
    throw error;
  }
}

/**
 * Story 11.4: Fetch past IPOs by security type (Equity, Debt, etc.)
 * Secondary endpoint for cross-validation
 *
 * ⚠️ DEPRECATED: This endpoint returns 401 Unauthorized (tested Oct 2025)
 * Use fetchPastIPOs() instead which uses /api/public-past-issues (1,268 records)
 *
 * @deprecated Use fetchPastIPOs() - this endpoint no longer works
 * @param securityType - Security type to filter (e.g., 'Equity')
 * @returns Past IPO data for specified security type
 */
export async function fetchPastIPOsByType(securityType: string = 'Equity'): Promise<PastIPOsResult> {
  logger.warn({
    endpoint: ENDPOINTS.IPO_PAST_SECURITY_TYPE,
    securityType
  }, '⚠️ DEPRECATED: fetchPastIPOsByType() uses a deprecated endpoint that returns 401. Use fetchPastIPOs() instead.');
  const startTime = Date.now();

  try {
    logger.info({
      securityType,
      endpoint: ENDPOINTS.IPO_PAST_SECURITY_TYPE
    }, 'Fetching past IPOs by security type from NSE (Story 11.4, AC1)');

    // Use makeRequest with query parameter
    const data = await makeRequest(ENDPOINTS.IPO_PAST_SECURITY_TYPE, { securityType });

    // Validate response
    if (!Array.isArray(data)) {
      logger.error({
        dataType: typeof data,
        hasData: !!data,
        securityType
      }, 'NSE ipo-past-security-type returned non-array response (AC1)');
      throw new Error(`Invalid response format from NSE ipo-past-security-type endpoint for ${securityType}`);
    }

    const duration = Date.now() - startTime;
    logger.info({
      pastIPOsCount: data.length,
      securityType,
      duration,
      endpoint: ENDPOINTS.IPO_PAST_SECURITY_TYPE
    }, 'NSE past IPOs by type fetched successfully (AC1 - Secondary endpoint)');

    return {
      pastIPOs: data as NSEPastIPOResponse[],
      source: 'NSE_PAST_API',
      timestamp: new Date().toISOString(),
      endpoint: `${ENDPOINTS.IPO_PAST_SECURITY_TYPE}?securityType=${securityType}`
    };

  } catch (error) {
    const duration = Date.now() - startTime;
    logger.error({
      error: error instanceof Error ? error.message : String(error),
      securityType,
      duration,
      endpoint: ENDPOINTS.IPO_PAST_SECURITY_TYPE
    }, 'Failed to fetch past IPOs by type from NSE (AC1, AC7)');
    throw error;
  }
}

/**
 * ═══════════════════════════════════════════════════════════════════════════
 * NSE API ENDPOINT TESTING SUMMARY (Oct 2025)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * ✅ WORKING ENDPOINTS (Stories 11.3 & 11.4):
 *
 * 1. /api/ipo-current-issue
 *    - Status: 200 OK
 *    - Data: 1 active IPO (includes subscription data)
 *    - Auth: 2-page cookie collection (homepage + market-data)
 *    - Use: Live subscription tracking
 *
 * 2. /api/all-upcoming-issues?category=ipo
 *    - Status: 200 OK
 *    - Data: 2 IPOs (active + recently closed)
 *    - Auth: 2-page cookie collection
 *    - Use: Broader upcoming IPO coverage
 *
 * 3. /api/public-past-issues
 *    - Status: 200 OK
 *    - Data: 1,268 historical IPOs with listing performance
 *    - Auth: 3-page cookie collection (homepage + market-data + past-issues page)
 *    - Use: Historical data analysis (RECOMMENDED for Story 11.4)
 *    - Types: EQ (Equity), SME, DEBT, IV (InvIT), BE
 *
 * ❌ DEPRECATED ENDPOINTS:
 *
 * 4. /api/ipo-past-security-type?securityType=Equity
 *    - Status: 401 Unauthorized (all retry attempts failed)
 *    - Reason: Endpoint deprecated or requires additional authentication
 *    - Alternative: Use /api/public-past-issues instead
 *
 * 5. /json/liveMarket/public-issues-current.json
 *    - Status: 200 OK
 *    - Data: Column metadata only (UI table config, not IPO data)
 *    - Reason: Returns table structure, not actual IPO records
 *    - Alternative: Use /api/ipo-current-issue for actual data
 *
 * 📝 AUTHENTICATION NOTES:
 * - Multi-page cookie collection is REQUIRED (not just referer header)
 * - Minimum 5 cookies needed for current/upcoming endpoints
 * - Minimum 8 cookies needed for historical endpoints
 * - Cookie names: AKA_A2, nsit, nseappid, _abck, ak_bmsc, bm_mi, bm_sz, bm_sv
 * - Human-like delays (1.5s) improve success rate
 *
 * 🎯 RECOMMENDATIONS:
 * - Story 11.3: Use /api/ipo-current-issue + /api/all-upcoming-issues
 * - Story 11.4: Use /api/public-past-issues (avoid ipo-past-security-type)
 * - Remove LIVE_MARKET endpoint from active use
 * - Consider removing fetchPastIPOsByType() in future cleanup
 *
 * ═══════════════════════════════════════════════════════════════════════════
 */
/** OD-85: the NSE_ISSUE key (SYMBOL|SERIES) with the share count and band NSE sent. No series, no key. */
export function nseSourceKeys(
  data: { symbol?: unknown; series?: unknown; noOfSharesOffered?: unknown; issueSize?: unknown },
  priceRange: { min?: number; max?: number },
  openDate: string | null | undefined
): { source: string; keyType: 'NSE_ISSUE'; keyValue: string; attrs: Record<string, unknown>; recordOpenDate: string | null }[] {
  const value = nseIssueKeyValue(data.symbol, data.series);
  if (!value) return [];
  const shares = Number(String(data.noOfSharesOffered ?? data.issueSize ?? '').replace(/[,\s]/g, ''));
  return [{
    source: 'NSE',
    keyType: 'NSE_ISSUE',
    keyValue: value,
    attrs: {
      shares: Number.isFinite(shares) && shares > 0 ? Math.round(shares) : null,
      priceMin: priceRange.min && priceRange.min > 0 ? priceRange.min : null,
      priceMax: priceRange.max && priceRange.max > 0 ? priceRange.max : null,
      series: String(data.series).trim().toUpperCase(),
    },
    recordOpenDate: openDate ?? null,
  }];
}

/**
 * Item 7 S5 (OD-29, OD-54, F-150): one NSE `GetQuoteApi` `getSymbolData` read for
 * one symbol in one trading series. `/api/quote-equity` answers 403 even with a
 * session (F-150), so the post-listing price job reads this endpoint with the same
 * session warm-up `makeRequest` uses (two page loads on a cold cookie jar).
 *
 * Returns the raw status and body rather than throwing on a non-2xx: a 404 here
 * means "wrong series or no such symbol" (F-150), which the caller must tell apart
 * from a refusal (401/403, Akamai) — `makeRequest` would collapse both into an
 * error and retry a 404-free auth refusal three times, which the call budget
 * (§7.4) cannot absorb every 15 minutes. One 401/403 triggers ONE session refresh
 * and ONE retry, no more.
 *
 * Round 2 (Tier A MAJOR 2): every request carries a per-request timeout
 * (`timeoutMs`, default 15 s) and the session warm-up is bounded too, so one hung
 * request cannot hold the shared `live` lock past its 4-minute TTL. A timeout
 * throws, and the caller reads a throw as REFUSED, never as no-such-symbol.
 */
export async function fetchNseSymbolQuoteRaw(
  symbol: string,
  series: string,
  timeoutMs = 15_000,
): Promise<{ status: number; body: string }> {
  const warmUp = async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        initNSESession(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`NSE session warm-up timed out after ${2 * timeoutMs} ms`)), 2 * timeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
  if (nseSessionCookies.length === 0) {
    await warmUp();
  }
  const url = new URL(BASE_URL + '/api/NextApi/apiClient/GetQuoteApi');
  url.searchParams.set('functionName', 'getSymbolData');
  url.searchParams.set('marketType', 'N');
  url.searchParams.set('series', series);
  url.searchParams.set('symbol', symbol);
  const once = async () => {
    const response = await nseFetch(url.toString(), {
      method: 'GET',
      headers: {
        ...DEFAULT_HEADERS,
        Referer: `${BASE_URL}/get-quotes/equity?symbol=${encodeURIComponent(symbol)}`,
        ...(nseSessionCookies.length > 0 && { Cookie: nseSessionCookies.join('; ') }),
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    return { status: response.status, body: await response.text() };
  };
  let result = await once();
  if (result.status === 401 || result.status === 403) {
    nseSessionCookies = [];
    await warmUp();
    result = await once();
  }
  return result;
}

/** Tests only: start the next NSE read on a cold cookie jar, so its warm-up calls are counted. */
export function resetNseSessionForTests(): void {
  nseSessionCookies = [];
}
