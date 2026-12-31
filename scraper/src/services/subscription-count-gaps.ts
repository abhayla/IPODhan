/**
 * Does a subscription reading still owe share counts per category? Totals alone do not answer it:
 * rows stored before the category count columns carry both totals and no category counts, and an
 * equal total then looked like nothing new (26 of 56 current IPOs, 26 Dec 2026).
 */
import { SUBSCRIPTION_CATEGORY_KEYS } from './subscription-reading-rules.js';

export type SubscriptionCounts = Record<string, unknown>;

const SUB_CATEGORIES = new Set<string>(['bNIISubscription', 'sNIISubscription']);

const absent = (v: unknown): boolean => v === null || v === undefined || v === '';

/** A category that states a multiple but not the shares bid behind it. */
export function hasMissingCategoryCounts(row: object): boolean {
  const r = row as SubscriptionCounts;
  return SUBSCRIPTION_CATEGORY_KEYS.some(([times, , bid]) => !absent(r[times]) && absent(r[bid]));
}

/** How long after the close an IPO is asked again for an NII the reader left out (requirement 1.31). */
const SME_NII_REASK_DAYS = 7;

/**
 * True for a recent NSE SME reading whose bid book was read (sNII is there) with NII left out: the
 * current reader may now state it (OD-397), so the figures are not yet complete.
 */
export function owesSmeNii(row: object, closeDate: string, today: string): boolean {
  const r = row as SubscriptionCounts & { scope?: string | null };
  const days = (Date.parse(today) - Date.parse(closeDate)) / 86_400_000;
  return r.scope === 'NSE_ONLY' && days <= SME_NII_REASK_DAYS && absent(r.niiSubscription) && absent(r.niiSharesBid) && !absent(r.sNiiSharesBid);
}

const COUNT_KEYS = ['sharesOffered', 'totalSharesBid', ...SUBSCRIPTION_CATEGORY_KEYS.flatMap(([, offered, bid]) => [offered, bid])];

const positive = (v: unknown): boolean => Number(v ?? 0) > 0;

/*
 * A category is stated by its multiple, its shares bid, or both: NSE SME sends shares bid and no multiple.
 * The three tests below are the one meaning of "blank", "lacking" and "changed" for both forms.
 */

/** The reading states shares bid for a category the stored row states in neither form. */
export const fillsBidOnlyCategory = (next: SubscriptionCounts, last: SubscriptionCounts, times: string, bid: string): boolean =>
  !positive(last[times]) && !positive(last[bid]) && positive(next[bid]);

/** A multiple or shares bid the stored row shows that the reading does not state. */
export const lacksStoredFigure = (next: SubscriptionCounts, last: SubscriptionCounts, times: string, bid: string): boolean =>
  (positive(last[times]) && absent(next[times])) || (positive(last[bid]) && absent(next[bid]));

/** Shares bid stated by both with another count. */
export const changesSharesBid = (next: SubscriptionCounts, last: SubscriptionCounts, bid: string): boolean =>
  positive(last[bid]) && !absent(next[bid]) && Number(next[bid]) !== Number(last[bid]);

const dropsCategory = (next: SubscriptionCounts, last: SubscriptionCounts): boolean =>
  SUBSCRIPTION_CATEGORY_KEYS.some(([times, , bid]) => !SUB_CATEGORIES.has(times) && lacksStoredFigure(next, last, times, bid));

/**
 * A figure in hundredths as the two-decimal column stores it: half up on the decimal digits.
 * `Math.round(1.005 * 100)` gives 100, the column gives 1.01, and the two never settled.
 */
export const storedHundredths = (v: unknown): number => Math.round(Number(`${Number(v).toFixed(10)}e2`));

/** Every category multiple and shares bid a reading states, bNII and sNII too; equal strings mean two readings agree. */
export function categoryFigures(reading: object): string {
  const r = reading as SubscriptionCounts;
  return SUBSCRIPTION_CATEGORY_KEYS.map(([times, , bid]) => `${absent(r[times]) ? '' : storedHundredths(r[times])}:${absent(r[bid]) ? '' : Number(r[bid])}`).join(',');
}

/**
 * True when `reading` states another multiple or shares bid for a category the stored row also states, and
 * takes no category off the page. An equal total does not make the categories equal (row
 * E-nii-includes-market-maker-stored: a stored NII with the market maker inside).
 */
export function readingCorrectsCategory(reading: object, stored: object): boolean {
  const next = reading as SubscriptionCounts;
  const last = stored as SubscriptionCounts;
  if (dropsCategory(next, last)) return false;
  return SUBSCRIPTION_CATEGORY_KEYS.some(
    ([times, , bid]) =>
      !SUB_CATEGORIES.has(times) &&
      ((!absent(last[times]) && !absent(next[times]) && storedHundredths(last[times]) !== storedHundredths(next[times])) || changesSharesBid(next, last, bid))
  );
}

/**
 * True when storing `reading` over `stored` adds a share count and takes no category figure off the
 * page. A stored 0.00 is a category never read, so losing it takes nothing away, and bNII and sNII are
 * not held: the write rules blank them for a BSE SME (OD-277).
 */
export function readingGainsCounts(reading: object, stored: object): boolean {
  const next = reading as SubscriptionCounts;
  const last = stored as SubscriptionCounts;
  if (dropsCategory(next, last)) return false;
  return COUNT_KEYS.some((key) => !absent(next[key]) && absent(last[key]));
}
