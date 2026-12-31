/** Our own record of issues that could be on NSE's current or upcoming list today or later. */
import { and, eq, gte, isNull, or } from 'drizzle-orm';
import { db, ipos, fieldSources } from '@ipodhan/shared';
import type { NseIssueRecord } from './nse-quiet-list.js';

export async function readNseIssueRecords(today: string): Promise<NseIssueRecord[]> {
  const rows = await db
    .select({
      companyName: ipos.companyName,
      offeringType: ipos.offeringType,
      status: ipos.status,
      listingExchanges: ipos.listingExchanges,
      openDate: ipos.openDate,
      closeDate: ipos.closeDate,
      nseOpenDateSource: fieldSources.id,
    })
    .from(ipos)
    .leftJoin(
      fieldSources,
      and(
        eq(fieldSources.ipoId, ipos.id),
        eq(fieldSources.tableName, 'ipos'),
        eq(fieldSources.fieldName, 'openDate'),
        eq(fieldSources.source, 'NSE'),
      ),
    )
    .where(or(
      gte(ipos.closeDate, today),
      and(isNull(ipos.closeDate), or(gte(ipos.openDate, today), eq(ipos.status, 'OPEN'))),
    ));
  return rows.map(({ nseOpenDateSource, ...row }) => ({ ...row, nseGaveOpenDate: nseOpenDateSource !== null }));
}
