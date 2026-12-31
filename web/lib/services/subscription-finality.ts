import { and, eq } from 'drizzle-orm';
import { db, fieldSources } from '@/lib/db';
import { SUBSCRIPTION_CATEGORY_FILL_METHOD, subscriptionFinality, type SubscriptionFinality } from '@ipodhan/shared/utils/subscription-finality';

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

const CATEGORY_LABELS: Record<string, string> = {
  qibSubscription: 'QIB', niiSubscription: 'NII', bNIISubscription: 'bNII', sNIISubscription: 'sNII',
  retailSubscription: 'Retail', employeeSubscription: 'Employee',
};

/** Categories of the snapshot on the page that came from the second site (OD-319), in the table's order. */
export async function getPublicCategories(ipoId: string, snapshotId: string | null | undefined): Promise<string[]> {
  if (!snapshotId) return [];
  try {
    const rows = await db
      .select({ fieldName: fieldSources.fieldName, dataLineage: fieldSources.dataLineage })
      .from(fieldSources)
      .where(and(eq(fieldSources.ipoId, ipoId), eq(fieldSources.tableName, 'subscriptions'), eq(fieldSources.rowKey, ''), eq(fieldSources.source, 'CHITTORGARH')));
    const filled = new Set(
      rows
        .filter((r) => {
          const lineage = r.dataLineage as { method?: string; snapshotId?: string } | null;
          return lineage?.method === SUBSCRIPTION_CATEGORY_FILL_METHOD && lineage.snapshotId === snapshotId;
        })
        .map((r) => r.fieldName)
    );
    return Object.keys(CATEGORY_LABELS).filter((f) => filled.has(f)).map((f) => CATEGORY_LABELS[f]);
  } catch (error) {
    console.error('subscription category source read failed', { ipoId, cause: (error as { cause?: { message?: string } }).cause?.message });
    return [];
  }
}

/** The stored source of the reading on the page: its own mark, else the one exchange its scope names. */
export async function getSubscriptionSource(
  ipoId: string,
  snapshotId: string | null | undefined,
  scope: string | null | undefined
): Promise<string | null> {
  const byScope = scope === 'NSE_ONLY' ? 'NSE' : scope === 'BSE_ONLY' ? 'BSE' : null;
  if (!snapshotId) return byScope;
  try {
    const rows = await db
      .select({ source: fieldSources.source, dataLineage: fieldSources.dataLineage })
      .from(fieldSources)
      .where(and(eq(fieldSources.ipoId, ipoId), eq(fieldSources.tableName, 'subscriptions'), eq(fieldSources.rowKey, ''), eq(fieldSources.fieldName, 'totalSubscription')));
    const own = rows.find((r) => (r.dataLineage as { snapshotId?: string } | null)?.snapshotId === snapshotId);
    return own?.source ?? byScope;
  } catch (error) {
    console.error('subscription source read failed', { ipoId, cause: (error as { cause?: { message?: string } }).cause?.message });
    return null;
  }
}
