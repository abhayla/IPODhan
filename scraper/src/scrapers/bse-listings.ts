/**
 * BSE's scheduled listings (`Listing/w`, the home page "Listing" tab): the only BSE API seen to state a
 * listing date (checked 23 Dec 2026; `GetMkt_ISSUE_BBS_IPO/w` carries none, and no BSE or NSE issue API
 * carries allotment, refund or share-credit dates). It holds the coming listings only, so an absent row
 * says nothing about an IPO.
 */
import { normalizeCompanyNameForMatching } from '@ipodhan/shared/utils/company-name-normalizer';
import { fetchBSEJson } from './bse-api-scraper.js';
import { retryWithExponentialBackoff } from '../utils/scraper-utils.js';

export interface BSEListingRow {
  scrip_cd: number;
  ScripName: string;
  LISTING_DATE: string; // "23/12/2026"
  issueprice: number | null;
  URL?: string;
}

export async function fetchBSEListings(): Promise<BSEListingRow[]> {
  const body = await retryWithExponentialBackoff(() => fetchBSEJson<{ Table?: unknown }>('Listing/w'), 3, 1000);
  if (!Array.isArray(body?.Table)) throw new Error('BSE Listing/w reply has no Table array');
  return body.Table as BSEListingRow[];
}

/** Rows that no longer carry a readable date and quote URL mean BSE changed the reply: fail, never "none". */
export function assertListingShape(rows: BSEListingRow[]): void {
  if (rows.length > 0 && !rows.some((r) => parseBseListingDay(r.LISTING_DATE) && r.URL)) {
    throw new Error(`BSE Listing/w shape changed: none of ${rows.length} rows has a DD/MM/YYYY LISTING_DATE and a URL`);
  }
}

export function parseBseListingDay(raw: string | null | undefined): string | null {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(raw ?? '').trim());
  if (!m) return null;
  const iso = `${m[3]}-${m[2]}-${m[1]}`;
  const check = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(check.getTime()) && check.toISOString().slice(0, 10) === iso ? iso : null;
}

export interface ListingSubject {
  companyName?: string | null;
  bseScripCode?: string | null;
  priceRangeMin?: unknown;
  priceRangeMax?: unknown;
}

/**
 * The row for this IPO, or null. A stored scrip code decides alone. Without one, the company name in the
 * row's quote URL (`ScripName` is a short code) must match AND the issue price must sit in the stored band.
 */
export function findBseListing(rows: BSEListingRow[], ipo: ListingSubject): BSEListingRow | null {
  const code = ipo.bseScripCode?.trim();
  if (code) {
    const hits = rows.filter((r) => String(r.scrip_cd) === code);
    return hits.length === 1 ? hits[0] : null;
  }
  const wanted = normalizeCompanyNameForMatching(ipo.companyName ?? '');
  const low = Number(ipo.priceRangeMin);
  const high = Number(ipo.priceRangeMax);
  if (!wanted || !(low > 0) || !(high > 0)) return null;
  const hits = rows.filter((r) => {
    const slug = /\/stock-share-price\/([^/]+)\//.exec(r.URL ?? '')?.[1];
    const price = Number(r.issueprice);
    return !!slug && normalizeCompanyNameForMatching(slug.replace(/-/g, ' ')) === wanted && price >= low && price <= high;
  });
  return hits.length === 1 ? hits[0] : null;
}
