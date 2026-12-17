/**
 * E-listed-no-price: the listing-day price read from an IPO's own Chittorgarh detail page.
 *
 * Report 25 (chittorgarh-listing-scraper.ts) is the main source of the listing price, but for calendar
 * year 2025 it answers only the 10 rows listed 17-31 Dec 2025 (measured 2026-12-16, every range value),
 * and it never carried some SME rows at all. The detail page carries a "Listing Day Trading Information"
 * table (BSE and NSE columns, or one SME column). Its "Last Trade" is the listing-day close: it equals
 * report 25's "Close Price on Listing" taking the BSE column first, for 5 of 5 mainboard and 5 of 5 SME
 * IPOs checked. This module only reads the page; the decision goes through planListingPerformanceUpdates.
 */
import type { ChittorgarhListingRow } from './chittorgarh-listing-scraper.js';
import { normalizeNameForMatch } from '../services/listing-reconciliation.js';

export interface ListingDayPage {
  /** Company as the page's own title states it, without the " IPO Date, Price..." tail. */
  pageCompany: string | null;
  /** The page's "Listed on" date as Chittorgarh prints it in report rows: DD-Mon-YYYY. */
  listedOn: string | null;
  issuePrice: number | null;
  /** Listing-day last trade, BSE column first, then NSE. */
  listingClose: number | null;
  closeExchange: 'BSE' | 'NSE' | null;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH_LABELS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const stripTags = (s: string): string =>
  s.replace(/<!--.*?-->/g, '').replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&#8377;/g, '₹').trim();

function priceOf(cell: string | undefined): number | null {
  if (!cell) return null;
  const n = parseFloat(stripTags(cell).replace(/[^0-9.]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * "Fri, Nov 14, 2025" (table layout), "Fri, 14 Nov 2025" (timeline layout) or "2025-11-14" -> "14-Nov-2025",
 * built from the matched parts so no timezone enters.
 */
export function listedOnToReportFormat(text: string | null | undefined): string | null {
  const t = text ?? '';
  const iso = /(\d{4})-(\d{2})-(\d{2})/.exec(t);
  const parts = iso
    ? { day: iso[3], mon: Number(iso[2]) - 1, year: iso[1] }
    : (() => {
        const us = /([A-Za-z]{3})[a-z]*\s+(\d{1,2}),\s*(\d{4})/.exec(t);
        if (us) return { day: us[2], mon: MONTHS.indexOf(us[1].toLowerCase()), year: us[3] };
        const uk = /(\d{1,2})\s+([A-Za-z]{3})[a-z]*\s+(\d{4})/.exec(t);
        return uk ? { day: uk[1], mon: MONTHS.indexOf(uk[2].toLowerCase()), year: uk[3] } : null;
      })();
  if (!parts || parts.mon < 0 || parts.mon > 11) return null;
  return `${parts.day.padStart(2, '0')}-${MONTH_LABELS[parts.mon]}-${parts.year}`;
}

/**
 * The page states its listing date in one of two layouts: the older "Listed on" table row, or (since
 * 17 Dec 2026) a timeline item `data-key="listing"` whose <time dateTime="YYYY-MM-DD"> holds it.
 * A missing date made every page-read IPO skip as page-no-listing-date (A38: Pine Labs, Groww).
 */
function listedOnFrom(html: string): string | null {
  const table = />Listed on<\/a><\/span><\/td><td[^>]*>([^<]*)</.exec(html);
  if (table) return listedOnToReportFormat(table[1]);
  const item = /data-key="listing"[^>]*>(.*?)<\/li>/s.exec(html);
  if (!item) return null;
  const time = /<time[^>]*>([^<]*)</.exec(item[1]);
  const attr = /<time[^>]*dateTime="([^"]*)"/i.exec(item[1]);
  return listedOnToReportFormat(attr?.[1]) ?? listedOnToReportFormat(time?.[1]);
}

/** Null when the page has no listing-day table at all (not yet published, or a different page type). */
export function parseListingDayTrading(html: string): ListingDayPage | null {
  const h2 = html.indexOf('Listing Day Trading Information');
  if (h2 < 0) return null;
  const end = html.indexOf('</table>', h2);
  if (end < 0) return null;
  const table = html.slice(h2, end);

  const headers = [...table.matchAll(/<th[^>]*>(.*?)<\/th>/gs)].map((m) => stripTags(m[1]).toUpperCase());
  const rowCells = (label: string): string[] | null => {
    for (const tr of table.matchAll(/<tr[^>]*>(.*?)<\/tr>/gs)) {
      const cells = [...tr[1].matchAll(/<td[^>]*>(.*?)<\/td>/gs)].map((c) => c[1]);
      if (cells.length > 1 && stripTags(cells[0]).toLowerCase() === label) return cells.slice(1);
    }
    return null;
  };
  const last = rowCells('last trade');
  const issue = rowCells('final issue price');
  const cols = headers.slice(1); // first header is "Price Details"

  let listingClose: number | null = null;
  let closeExchange: 'BSE' | 'NSE' | null = null;
  let issuePrice: number | null = null;
  for (const ex of ['BSE', 'NSE'] as const) {
    const i = cols.findIndex((c) => c.startsWith(ex));
    if (i < 0) continue;
    const v = priceOf(last?.[i]);
    if (v != null) {
      listingClose = v;
      closeExchange = ex;
      issuePrice = priceOf(issue?.[i]);
      break;
    }
  }

  const title = /<title>(.*?)<\/title>/s.exec(html);
  const titleText = title ? stripTags(title[1]) : '';
  const company = /^(.*?)\s+IPO\b/.exec(titleText);

  return {
    pageCompany: company ? company[1].trim() : null,
    listedOn: listedOnFrom(html),
    issuePrice,
    listingClose,
    closeExchange,
  };
}

const withoutBrand = (n: string): string => n.replace(/\s*\([^)]*\)\s*$/, '').trim();
const brandOf = (n: string): string | null => /\(([^)]*)\)\s*$/.exec(n)?.[1]?.trim() ?? null;

/**
 * Secondary identity guard (the stored link is the primary one, OD-85). Prod stores names such as
 * "Pine Labs (Pine Labs One)" and "Billionbrains Garage Ventures (Groww)"; the page title may carry the
 * whole name, the name without the brand, or only the brand.
 */
export function pageNameMatchesIpo(pageCompany: string | null | undefined, storedName: string): boolean {
  if (!pageCompany) return false;
  const norm = normalizeNameForMatch;
  const page = new Set([norm(pageCompany), norm(withoutBrand(pageCompany)), norm(brandOf(pageCompany) ?? '')].filter(Boolean));
  const stored = [storedName, withoutBrand(storedName), brandOf(storedName) ?? ''].map(norm).filter(Boolean);
  const squash = (s: string) => s.replace(/ /g, '');
  return stored.some((s) => page.has(s) || [...page].some((p) => squash(p) === squash(s)));
}

/**
 * The row the planner reads. ISIN, symbol and slug stay empty on purpose: the planner then matches by
 * name and its listing-date guard (45 days) applies. The company is the stored name, set only after
 * the caller has checked the page title against it.
 */
export function listingRowFromPage(storedName: string, page: ListingDayPage): ChittorgarhListingRow | null {
  if (page.listingClose == null) return null;
  return {
    companyName: storedName,
    slug: null,
    isin: null,
    bseScripCode: null,
    nseSymbol: null,
    listingDate: page.listedOn,
    issuePrice: page.issuePrice,
    listingClose: page.listingClose,
    listingGainPct: null,
    currentBse: null,
    currentNse: null,
    currentGainPct: null,
  };
}
