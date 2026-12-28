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

const COUNT_KEYS = ['sharesOffered', 'totalSharesBid', ...SUBSCRIPTION_CATEGORY_KEYS.flatMap(([, offered, bid]) => [offered, bid])];

const dropsCategory = (next: SubscriptionCounts, last: SubscriptionCounts): boolean =>
  SUBSCRIPTION_CATEGORY_KEYS.some(([times]) => !SUB_CATEGORIES.has(times) && Number(last[times] ?? 0) > 0 && absent(next[times]));

const hundredths = (v: unknown): number => Math.round(Number(v) * 100);

/**
 * True when `reading` states another multiple for a category the stored row also states, and takes no
 * category off the page. An equal total does not make the categories equal (row
 * E-nii-includes-market-maker-stored: a stored NII with the market maker inside).
 */
export function readingCorrectsCategory(reading: object, stored: object): boolean {
  const next = reading as SubscriptionCounts;
  const last = stored as SubscriptionCounts;
  if (dropsCategory(next, last)) return false;
  return SUBSCRIPTION_CATEGORY_KEYS.some(
    ([times]) => !SUB_CATEGORIES.has(times) && !absent(last[times]) && !absent(next[times]) && hundredths(last[times]) !== hundredths(next[times])
  );
}

/**
 * True when storing `reading` over `stored` adds a share count and takes no category multiple off the
 * page. A stored 0.00 is a category never read, so losing it takes nothing away, and bNII and sNII are
 * not held: the write rules blank them for a BSE SME (OD-277).
 */
export function readingGainsCounts(reading: object, stored: object): boolean {
  const next = reading as SubscriptionCounts;
  const last = stored as SubscriptionCounts;
  if (dropsCategory(next, last)) return false;
  return COUNT_KEYS.some((key) => !absent(next[key]) && absent(last[key]));
}
