import { withFetchProvenance } from '@ipodhan/shared/write-path';
import type { WriteClaim } from '@ipodhan/shared/repositories';

// D48: a value read from a web page or an API is claimed with the URL it came from and the time of the read.
// These helpers let a writer name its real source to the write gate instead of its own function name.
const EXCHANGE_SITE: Record<string, string> = { NSE: 'https://www.nseindia.com/', BSE: 'https://www.bseindia.com/' };

export const CHITTORGARH_LISTING_REPORT_URL = 'https://webnodejs.chittorgarh.com/cloud/report/data-read/';
export const CHITTORGARH_REPORT_82_URL = 'https://webnodejs.chittorgarh.com/cloud/report/data-read/82/';

export function exchangeSiteUrl(exchange: string): string {
  return EXCHANGE_SITE[exchange.toUpperCase()] ?? EXCHANGE_SITE.NSE;
}

/** A claim for a value read from a web page or API: the source's name, its URL and the instant it was read. */
export function webClaim(source: string, sourceUrl: string | null | undefined, fetchedAt: Date | string): WriteClaim {
  return { source, provenance: { sourceUrl, fetchedAt } };
}

/** Runs a script's direct `upsertIPO` with the URL and read time of the page or API it fetched the record from. */
export function withWebRead<T>(sourceUrl: string, fn: () => T): T {
  // app-clock-ok: gate-only read time of a one-off script run, never stored or ordered against a database time
  return withFetchProvenance({ sourceUrl, fetchedAt: new Date() }, fn);
}

/**
 * For a tool that stamps the ADMIN source on a value it read from a web page: the row keeps the ADMIN
 * stamp, and the write gate judges the value on the page's URL and read time (D48), not on a quote.
 */
export function withReadAttribution<T>(readFrom: string, sourceUrl: string, fn: () => T): T {
  // app-clock-ok: gate-only read time of a one-off tool run, never stored or ordered against a database time
  return withFetchProvenance({ sourceUrl, fetchedAt: new Date(), readFrom }, fn);
}
