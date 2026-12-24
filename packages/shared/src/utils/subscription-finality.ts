/**
 * What makes a stored subscription reading final (row E-final-subscription-early). The exchanges send no
 * "final" mark, so the fact is recorded on the reading's provenance row (field_sources:
 * subscriptions.totalSubscription) and holds only for the one snapshot it names.
 */
export const SUBSCRIPTION_CONFIRMED_METHOD = 'final-subscription-confirmed';

export type SubscriptionFinality =
  /** `agreedWithChittorgarh` SAME: the two totals match as printed; MARKET_MAKER: they match once it is taken out; SAME_BIDS: same bids, different shares offered. */
  | { state: 'confirmed'; agreedWithChittorgarh?: 'SAME' | 'MARKET_MAKER' | 'SAME_BIDS' }
  | { state: 'chittorgarh'; asOn: string | null }
  | { state: 'unconfirmed' };

export function subscriptionFinality(
  marker: { source?: string | null; dataLineage?: unknown } | null | undefined,
  snapshotId: string | null | undefined,
): SubscriptionFinality {
  const lineage = marker?.dataLineage as { method?: string; snapshotId?: string; asOn?: string; basis?: 'SAME' | 'MARKET_MAKER' | 'SAME_BIDS' } | null | undefined;
  if (!snapshotId || !lineage || lineage.snapshotId !== snapshotId) return { state: 'unconfirmed' };
  if (lineage.method === SUBSCRIPTION_CONFIRMED_METHOD) {
    return lineage.basis ? { state: 'confirmed', agreedWithChittorgarh: lineage.basis } : { state: 'confirmed' };
  }
  return marker?.source === 'CHITTORGARH' ? { state: 'chittorgarh', asOn: lineage.asOn ?? null } : { state: 'unconfirmed' };
}
