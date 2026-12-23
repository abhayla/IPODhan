/** A subscription snapshot as the category rows the `subscription` new-field check reads (D55). */
import type { NewFieldContext } from '@ipodhan/shared/write-path';
import type { ScrapedSubscription } from '../utils/validators.js';

const CATEGORIES = [
  ['QIB', 'qibSubscription', 'qibShares'],
  ['NII', 'niiSubscription', 'niiShares'],
  ['BNII', 'bNIISubscription', 'bNiiShares'],
  ['SNII', 'sNIISubscription', 'sNiiShares'],
  ['RETAIL', 'retailSubscription', 'retailShares'],
  ['EMPLOYEE', 'employeeSubscription', 'employeeShares'],
  ['TOTAL', 'totalSubscription', null],
] as const;

export function subscriptionRows(snapshot: ScrapedSubscription): Record<string, unknown>[] {
  const s = snapshot as unknown as Record<string, unknown>;
  return CATEGORIES.flatMap(([category, times, shares]) =>
    s[times] === null || s[times] === undefined
      ? []
      : [{ category, times: s[times], sharesBid: s[shares ? `${shares}Bid` : 'totalSharesBid'] ?? null, sharesOffered: s[shares ? `${shares}Offered` : 'sharesOffered'] ?? null }],
  );
}

const TIMES_COLUMNS = CATEGORIES.map(([category, times]) => [category, times] as const);

/** D59 anti-flicker compares a figure only with the last stored reading of the same exchange scope. */
export function subscriptionContext(last: object | null | undefined, scope: string | null): NewFieldContext {
  const stored = last as Record<string, unknown> | null | undefined;
  if (!stored || (stored.scope ?? null) !== scope) return {};
  const previousTimes: Record<string, number> = {};
  for (const [category, column] of TIMES_COLUMNS) {
    const value = Number(stored[column] ?? NaN);
    if (Number.isFinite(value)) previousTimes[category] = value;
  }
  return { previousTimes };
}
