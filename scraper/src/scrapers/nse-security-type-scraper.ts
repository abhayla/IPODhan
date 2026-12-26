/**
 * NSE Security Type Web Scraper
 *
 * Scrapes security type (EQ vs SME) from NSE website when API doesn't provide it.
 * Used as fallback when API response doesn't include segment information.
 *
 * @module scraper/src/scrapers/nse-security-type-scraper
 */

import logger from '../utils/logger.js';
import * as cheerio from 'cheerio';

import { nseFetch } from './nse-host-guard.js';

const BASE_URL = 'https://www.nseindia.com';

// Required headers to bypass NSE's bot detection
const DEFAULT_HEADERS = {
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
  'Accept-Encoding': 'gzip, deflate, br',
  'Connection': 'keep-alive',
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  'Referer': 'https://www.nseindia.com/',
  'Sec-Fetch-Dest': 'document',
  'Sec-Fetch-Mode': 'navigate',
  'Sec-Fetch-Site': 'same-origin',
  'Cache-Control': 'no-cache'
};

// Cookie storage
let nseSessionCookies: string[] = [];

/** Hard cap per request: the host answers in seconds when it answers (E-nse-segment-scrape-cost). */
export const SECURITY_TYPE_FETCH_TIMEOUT_MS = 15_000;

export interface SecurityTypeFetchOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/** What one read of the upcoming-issues page answered. A transport or HTTP failure is not a "not found". */
export type SecurityTypePageRead =
  | { outcome: 'ok'; html: string }
  | { outcome: 'http_error'; status: number }
  | { outcome: 'transport_error'; cause: string };

function causeOf(error: unknown): string {
  const e = error as { name?: string; message?: string; cause?: { message?: string; code?: string } };
  const inner = e?.cause ? ` (${e.cause.code ?? ''} ${e.cause.message ?? ''})`.replace('( ', '(') : '';
  return `${e?.name ?? 'Error'}: ${e?.message ?? String(error)}${inner}`;
}

/**
 * Initialize NSE session by visiting homepage to collect cookies
 */
async function initNSEWebSession(opts: Required<SecurityTypeFetchOptions>): Promise<string | null> {
  try {
    logger.debug('Initializing NSE web session for security type scraping');

    const response = await opts.fetchImpl(BASE_URL, {
      method: 'GET',
      headers: DEFAULT_HEADERS,
      signal: AbortSignal.timeout(opts.timeoutMs),
    });

    const cookies = response.headers.getSetCookie?.() || [];
    if (cookies.length > 0) {
      nseSessionCookies = cookies.map(cookie => cookie.split(';')[0]);
      logger.debug({ cookieCount: nseSessionCookies.length }, 'NSE web session cookies obtained');
    }

    await new Promise(resolve => setTimeout(resolve, 1000));
    return null;
  } catch (error) {
    const cause = causeOf(error);
    logger.error({ cause }, 'Failed to initialize NSE web session');
    return cause;
  }
}

/**
 * Security type mapping for an IPO
 */
export interface SecurityTypeResult {
  companyName: string;
  securityType: 'EQ' | 'SME' | null;
  segment: 'MAINBOARD' | 'SME' | null;
  source: 'website-html';
  /** found / not_found on a page that was read; http_error and transport_error mean the page was not read. */
  outcome: 'found' | 'not_found' | SecurityTypePageRead['outcome'];
}

/** Read the NSE upcoming-issues page ONCE: every IPO of a batch is matched against the same HTML. */
export async function readUpcomingIssuesPage(options: SecurityTypeFetchOptions = {}): Promise<SecurityTypePageRead> {
  const opts = { fetchImpl: options.fetchImpl ?? (nseFetch as typeof fetch), timeoutMs: options.timeoutMs ?? SECURITY_TYPE_FETCH_TIMEOUT_MS };
  if (nseSessionCookies.length === 0) {
    // A host that did not answer the home page will not answer the page either: one capped attempt, not two.
    const initFailure = await initNSEWebSession(opts);
    if (initFailure) return { outcome: 'transport_error', cause: `session start: ${initFailure}` };
  }
  try {
    const response = await opts.fetchImpl(`${BASE_URL}/market-data/all-upcoming-issues-ipo`, {
      method: 'GET',
      headers: {
        ...DEFAULT_HEADERS,
        ...(nseSessionCookies.length > 0 && { 'Cookie': nseSessionCookies.join('; ') })
      },
      signal: AbortSignal.timeout(opts.timeoutMs),
    });
    if (!response.ok) return { outcome: 'http_error', status: response.status };
    return { outcome: 'ok', html: await response.text() };
  } catch (error) {
    return { outcome: 'transport_error', cause: causeOf(error) };
  }
}

/** Find the security type of one company (by name, then by symbol) in the page HTML. Pure. */
export function matchSecurityType(html: string, companyName: string, symbol?: string): 'EQ' | 'SME' | null {
  const $ = cheerio.load(html);
  let securityType: 'EQ' | 'SME' | null = null;

  // Strategy 1: Search by company name (case-insensitive)
  $('table tbody tr').each((_, row) => {
    const cells = $(row).find('td');
    let foundCompany = false;
    cells.each((_, cell) => {
      if ($(cell).text().trim().toLowerCase().includes(companyName.toLowerCase())) foundCompany = true;
    });
    if (foundCompany) {
      cells.each((_, cell) => {
        const cellText = $(cell).text().trim().toUpperCase();
        if (cellText === 'EQ' || cellText === 'SME') {
          securityType = cellText as 'EQ' | 'SME';
          return false;
        }
      });
    }
    if (securityType) return false;
  });

  // Strategy 2: Search by symbol if provided
  if (!securityType && symbol) {
    $('table tbody tr').each((_, row) => {
      const cells = $(row).find('td');
      let foundSymbol = false;
      cells.each((_, cell) => {
        if ($(cell).text().trim().toUpperCase() === symbol.toUpperCase()) foundSymbol = true;
      });
      if (foundSymbol) {
        cells.each((_, cell) => {
          const cellText = $(cell).text().trim().toUpperCase();
          if (cellText === 'EQ' || cellText === 'SME') {
            securityType = cellText as 'EQ' | 'SME';
            return false;
          }
        });
      }
      if (securityType) return false;
    });
  }
  return securityType;
}

function resultFor(companyName: string, securityType: 'EQ' | 'SME' | null, outcome: SecurityTypeResult['outcome']): SecurityTypeResult {
  const segment = securityType === 'EQ' ? 'MAINBOARD' : securityType === 'SME' ? 'SME' : null;
  return { companyName, securityType, segment, source: 'website-html', outcome };
}

/**
 * Scrape security type from NSE upcoming IPOs page (one IPO: reads the page once).
 *
 * @returns Security type result (EQ -> MAINBOARD, SME -> SME, null if not found or the page was not read)
 */
export async function scrapeSecurityTypeFromWebsite(
  companyName: string,
  symbol?: string,
  options: SecurityTypeFetchOptions = {}
): Promise<SecurityTypeResult> {
  return (await batchScrapeSecurityTypes([{ companyName, symbol }], 0, options))[0];
}

/**
 * Batch scrape security types for multiple IPOs: the page is read ONCE and every IPO is matched against it
 * (E-nse-segment-scrape-cost: it used to be fetched per IPO with no timeout, 74 s each when the host did not answer).
 * A page that was not read leaves every result null with the outcome saying why.
 *
 * @param ipos - Array of { companyName, symbol? }
 * @param _delayMs - kept for the caller's signature; there is no per-IPO request left to space out
 */
export async function batchScrapeSecurityTypes(
  ipos: Array<{ companyName: string; symbol?: string }>,
  _delayMs: number = 1000,
  options: SecurityTypeFetchOptions = {}
): Promise<SecurityTypeResult[]> {
  logger.info({ count: ipos.length }, 'Starting batch security type scraping');
  const page = await readUpcomingIssuesPage(options);

  if (page.outcome !== 'ok') {
    logger.warn(
      { outcome: page.outcome, ...(page.outcome === 'http_error' ? { status: page.status } : { cause: page.cause }), skipped: ipos.length },
      'Failed to read the NSE upcoming-issues page for security types; segments stay unset this read'
    );
    return ipos.map((ipo) => resultFor(ipo.companyName, null, page.outcome));
  }

  const results = ipos.map((ipo) => {
    const type = matchSecurityType(page.html, ipo.companyName, ipo.symbol);
    if (type) logger.info({ companyName: ipo.companyName, symbol: ipo.symbol, securityType: type }, 'Security type scraped successfully from website');
    else logger.warn({ companyName: ipo.companyName, symbol: ipo.symbol }, 'Security type not found on NSE website');
    return resultFor(ipo.companyName, type, type ? 'found' : 'not_found');
  });

  const successCount = results.filter(r => r.securityType !== null).length;
  logger.info({
    total: results.length,
    success: successCount,
    failed: results.length - successCount,
    successRate: results.length ? `${((successCount / results.length) * 100).toFixed(1)}%` : 'n/a'
  }, 'Batch security type scraping completed');

  return results;
}

/**
 * Clear session cookies (call when scraper is done)
 */
export function clearWebSession(): void {
  nseSessionCookies = [];
  logger.debug('NSE web session cookies cleared');
}
