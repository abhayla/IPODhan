/** 10.6: the exchange each listing-day price came from, as its field_sources row names it. */
import { and, eq, inArray } from 'drizzle-orm';
import { fieldSources } from '@ipodhan/shared/db/schema';

export async function loadListingExchanges(
  db: { select: (fields: any) => any },
  ipoIds: string[]
): Promise<(ipoId: string, field: 'listingPrice' | 'listingClosePrice') => string | null> {
  const rows: { ipoId: string; fieldName: string; source: string }[] = ipoIds.length === 0 ? [] : await db
    .select({ ipoId: fieldSources.ipoId, fieldName: fieldSources.fieldName, source: fieldSources.source })
    .from(fieldSources)
    .where(and(
      inArray(fieldSources.ipoId, ipoIds),
      eq(fieldSources.tableName, 'listing_performance'),
      inArray(fieldSources.fieldName, ['listingPrice', 'listingClosePrice']),
      inArray(fieldSources.source, ['NSE', 'BSE'])
    ));
  const found = new Map(rows.map((r) => [`${r.ipoId}|${r.fieldName}`, r.source]));
  return (ipoId, field) => found.get(`${ipoId}|${field}`) ?? null;
}
