/**
 * Row E-final-subscription-early: replaces a subscription figure proven to be from before the close.
 * The exchange is asked again first and wins; Chittorgarh's subscription report (21) is used only where
 * the exchange gives no usable answer. One source writes the whole snapshot, categories never mixed.
 */
import { biddingCutoffMs } from '@ipodhan/shared/utils/bidding-cutoff';
import { exchangeAnswerDoubt } from '../scheduler/final-subscription-pass.js';
import type { ScrapedSubscription } from '../utils/validators.js';

/** The same figure, allowing for the report's extra decimals. */
const AGREE_WITHIN = 0.01;
/** A replacement this far below the stored pre-close figure is not the same basis; a person looks. */
const LOWEST_REPLACEMENT_RATIO = 0.9;

const CATEGORY_COLUMNS = [
  ['qibSubscription', 'QIB (x)'],
  ['niiSubscription', 'NII (x)'],
  ['sNIISubscription', 'sNII (x)'],
  ['bNIISubscription', 'bNII (x)'],
  ['retailSubscription', 'Retail (x)'],
  ['employeeSubscription', 'Employee (x)'],
] as const;

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

const times = (raw: unknown): number | undefined => {
  if (raw === '' || raw === null || raw === undefined) return undefined;
  const n = Number(String(raw).replace(/,/g, ''));
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : undefined;
};

/** "05-Oct-2026 17:54", printed in IST. */
function istStamp(raw: unknown): string | null {
  const m = String(raw ?? '').match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4}) (\d{1,2}):(\d{2})$/);
  const month = m ? MONTHS.indexOf(m[2].toLowerCase()) : -1;
  if (!m || month < 0) return null;
  return new Date(Date.UTC(Number(m[3]), month, Number(m[1]), Number(m[4]), Number(m[5])) - 330 * 60_000).toISOString();
}

export interface CgSubscription {
  pageId: string;
  url: string;
  closeDate: string | null;
  reading: ScrapedSubscription;
}

/** One row of report 21; null when it lacks a page, a total or an "as on" time. */
export function parseReport21Row(row: Record<string, unknown>, companyName = ''): CgSubscription | null {
  const link = String(row.Company ?? '').match(/https:\/\/www\.chittorgarh\.com\/ipo\/[^/"]+\/(\d+)\//);
  const total = times(row['Total (x)']);
  const timestamp = istStamp(row['Subscription as on']);
  if (!link || !total || !timestamp) return null;
  const reading: Record<string, unknown> = { ipoCompanyName: companyName, totalSubscription: total, timestamp }; // app-clock-ok: Chittorgarh's own "as on" time from the report, not the app clock
  for (const [field, column] of CATEGORY_COLUMNS) {
    const value = times(row[column]);
    if (value !== undefined) reading[field] = value;
  }
  const close = String(row['~Issue_Close_Date'] ?? '').slice(0, 10);
  return { pageId: link[1], url: link[0], closeDate: close || null, reading: reading as unknown as ScrapedSubscription };
}

export interface EarlyReading {
  closeDate: string;
  /** The stored total, and when it was read. */
  total: number;
  at: Date | string;
}

export function isReadBeforeClose(r: EarlyReading): boolean {
  return (r.at instanceof Date ? r.at.getTime() : Date.parse(r.at)) < biddingCutoffMs(r.closeDate);
}

export type RepairDecision =
  | { action: 'EXCHANGE'; reading: ScrapedSubscription; confirmed: boolean; note: string }
  | { action: 'CHITTORGARH'; reading: ScrapedSubscription; url: string; note: string }
  | { action: 'KEEP'; note: string };

export function decideEarlyReadingRepair(stored: EarlyReading, exchange: ScrapedSubscription | null, cg: CgSubscription | null): RepairDecision {
  if (!isReadBeforeClose(stored)) return { action: 'KEEP', note: 'the stored reading is from after the close' };
  const doubt = exchange ? exchangeAnswerDoubt(exchange, stored.closeDate, stored.total, true) : 'the exchange gave no answer';
  if (exchange && !doubt) {
    // A second, independent after-close reading that agrees makes it confirmed.
    const confirmed = !!cg && Math.abs(cg.reading.totalSubscription - exchange.totalSubscription) <= Math.max(0.01, exchange.totalSubscription * AGREE_WITHIN);
    return { action: 'EXCHANGE', reading: exchange, confirmed, note: confirmed ? 'Chittorgarh agrees' : 'Chittorgarh does not agree or has no figure' };
  }
  if (!cg) return { action: 'KEEP', note: `${doubt}; Chittorgarh has no figure for this page` };
  if (cg.closeDate && cg.closeDate !== stored.closeDate) return { action: 'KEEP', note: `${doubt}; Chittorgarh close date ${cg.closeDate} is not ours` };
  if (Date.parse(cg.reading.timestamp) < biddingCutoffMs(stored.closeDate)) return { action: 'KEEP', note: `${doubt}; Chittorgarh figure is from before the close` };
  if (cg.reading.totalSubscription < stored.total * LOWEST_REPLACEMENT_RATIO) {
    return { action: 'KEEP', note: `${doubt}; Chittorgarh ${cg.reading.totalSubscription} is well below the stored ${stored.total}, check by hand` };
  }
  return { action: 'CHITTORGARH', reading: cg.reading, url: cg.url, note: doubt as string };
}
