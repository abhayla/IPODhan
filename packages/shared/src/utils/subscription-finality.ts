/**
 * What makes a stored subscription reading final (row E-final-subscription-early). The exchanges send no
 * "final" mark, so the fact is recorded on the reading's provenance row (field_sources:
 * subscriptions.totalSubscription) and holds only for the one snapshot it names.
 */
export const SUBSCRIPTION_CONFIRMED_METHOD = 'final-subscription-confirmed';

export type SubscriptionFinality =
  | { state: 'confirmed' }
  | { state: 'chittorgarh'; asOn: string | null }
  | { state: 'unconfirmed' };

export function subscriptionFinality(
  marker: { source?: string | null; dataLineage?: unknown } | null | undefined,
  snapshotId: string | null | undefined,
): SubscriptionFinality {
  const lineage = marker?.dataLineage as { method?: string; snapshotId?: string; asOn?: string } | null | undefined;
  if (!snapshotId || !lineage || lineage.snapshotId !== snapshotId) return { state: 'unconfirmed' };
  if (marker?.source === 'CHITTORGARH') return { state: 'chittorgarh', asOn: lineage.asOn ?? null };
  return lineage.method === SUBSCRIPTION_CONFIRMED_METHOD ? { state: 'confirmed' } : { state: 'unconfirmed' };
}
