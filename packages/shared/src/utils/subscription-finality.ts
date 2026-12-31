/**
 * What makes a stored subscription reading final (row E-final-subscription-early). The exchanges send no
 * "final" mark, so the fact is recorded on the reading's provenance row (field_sources:
 * subscriptions.totalSubscription) and holds only for the one snapshot it names.
 */
export const SUBSCRIPTION_CONFIRMED_METHOD = 'final-subscription-confirmed';

/** An exchange reading that replaced an early one and no second source has confirmed yet. */
export const SUBSCRIPTION_REPLACED_METHOD = 'final-subscription-replaced';

/** A category cell filled from Chittorgarh's bid book (OD-319); the total stays the exchange's. */
export const SUBSCRIPTION_CATEGORY_FILL_METHOD = 'chittorgarh-sme-category';

/** `readAt`: the source's "as on" time, when the row was stored later than that to be the one shown. */
export type SubscriptionFinality = { readAt?: string } & (
  /** `agreedWithChittorgarh` SAME: the two totals match as printed; MARKET_MAKER: they match once it is taken out; SAME_BIDS: same bids, different shares offered. */
  | { state: 'confirmed'; agreedWithChittorgarh?: 'SAME' | 'MARKET_MAKER' | 'SAME_BIDS' }
  | { state: 'chittorgarh'; asOn: string | null; exchangeAgreed?: boolean }
  | { state: 'unconfirmed' }
);

export function subscriptionFinality(
  marker: { source?: string | null; dataLineage?: unknown } | null | undefined,
  snapshotId: string | null | undefined,
): SubscriptionFinality {
  const lineage = marker?.dataLineage as { method?: string; snapshotId?: string; asOn?: string; basis?: 'SAME' | 'MARKET_MAKER' | 'SAME_BIDS'; readAt?: string; exchangeAgreed?: string } | null | undefined;
  if (!snapshotId || !lineage || lineage.snapshotId !== snapshotId) return { state: 'unconfirmed' };
  const at = lineage.readAt ? { readAt: lineage.readAt } : {};
  if (lineage.method === SUBSCRIPTION_CONFIRMED_METHOD) {
    return { state: 'confirmed', ...(lineage.basis ? { agreedWithChittorgarh: lineage.basis } : {}), ...at };
  }
  return marker?.source === 'CHITTORGARH'
    ? { state: 'chittorgarh', asOn: lineage.asOn ?? null, ...(lineage.exchangeAgreed ? { exchangeAgreed: true } : {}), ...at }
    : { state: 'unconfirmed', ...at };
}

/**
 * A second site's table is final only when timed 19:00 IST on the close day or later (OD-176, 31 Dec 2026):
 * bidding ends at 17:00 but the exchange's figure can still move until then.
 */
export const isTimedAfterExchangeClose = (closeDate: string | Date, readAt: string | Date): boolean => {
  const day = (closeDate instanceof Date ? closeDate.toISOString() : closeDate).slice(0, 10);
  return (readAt instanceof Date ? readAt.getTime() : Date.parse(readAt)) >= Date.parse(`${day}T19:00:00+05:30`);
};

/** Whether a page may call the figure final. A figure only Chittorgarh gave needs a table of its own that late. */
export function isShownAsFinal(finality: SubscriptionFinality, closeDate: string | Date | null | undefined): boolean {
  if (finality.state === 'confirmed') return true;
  if (finality.state !== 'chittorgarh') return false;
  return !!finality.exchangeAgreed || (!!finality.asOn && !!closeDate && isTimedAfterExchangeClose(closeDate, finality.asOn));
}

/** What a mark says about one reading. */
const READING_KEYS = ['method', 'readAt', 'asOn', 'basis', 'agreedWith', 'exchangeAgreed', 'computedFromBids', 'url', 'fetchedAt', 'untimed'];

/**
 * The repository merges a new lineage into the stored one, so a mark for another reading must blank what it does
 * not say itself; otherwise the new reading inherits the old one's agreement with Chittorgarh and its time.
 */
export function ownReadingLineage(prior: { dataLineage?: unknown } | null | undefined, snapshotId: string, lineage: object): object {
  const held = prior?.dataLineage as Record<string, unknown> | null | undefined;
  if (!held || held.snapshotId === snapshotId) return lineage;
  return { ...Object.fromEntries(READING_KEYS.filter((k) => held[k] != null).map((k) => [k, null])), ...lineage };
}
