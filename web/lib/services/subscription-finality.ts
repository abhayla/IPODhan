import { and, eq } from 'drizzle-orm';
import { db, fieldSources } from '@/lib/db';
import { subscriptionFinality, type SubscriptionFinality } from '@ipodhan/shared/utils/subscription-finality';

/** Whether the snapshot on the page is recorded as final. An unreadable mark says "not confirmed". */
export async function getSubscriptionFinality(ipoId: string, snapshotId: string | null | undefined): Promise<SubscriptionFinality> {
  if (!snapshotId) return { state: 'unconfirmed' };
  try {
    const [marker] = await db
      .select({ source: fieldSources.source, dataLineage: fieldSources.dataLineage })
      .from(fieldSources)
      .where(and(eq(fieldSources.ipoId, ipoId), eq(fieldSources.tableName, 'subscriptions'), eq(fieldSources.rowKey, ''), eq(fieldSources.fieldName, 'totalSubscription')))
      .limit(1);
    return subscriptionFinality(marker, snapshotId);
  } catch (error) {
    console.error('subscription finality read failed', { ipoId, cause: (error as { cause?: { message?: string } }).cause?.message });
    return { state: 'unconfirmed' };
  }
}
