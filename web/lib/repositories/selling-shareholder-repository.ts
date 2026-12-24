/** Read side of ipo_selling_shareholders (written by the scraper from the offer document's cover). */
import { and, desc, eq } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { CHITTORGARH_FILL_METHOD } from '@ipodhan/shared/utils/chittorgarh-fill';
import { BaseRepository } from './base-repository';
import { CacheTTL, getSellingShareholdersKey } from '../cache/cache-keys';
import { DatabaseError } from '../errors/repository-errors';
import { holdsFilledRows } from '../ipo-detail/sellers-shown';

export type SellingShareholder = typeof schema.ipoSellingShareholders.$inferSelect;

export interface SellingShareholderList {
  rows: SellingShareholder[];
  /** True only while the list is exactly the one the Chittorgarh fill wrote (D94). */
  fromChittorgarh: boolean;
  /** True when at least one row is the fill's (OD-333: such a list stays off an SME page). */
  hasChittorgarhRows: boolean;
}

export class SellingShareholderRepository extends BaseRepository {
  async listByIpo(ipoId: string): Promise<SellingShareholderList> {
    // The scraper does not clear web keys, so the short detail TTL is the refresh.
    return this.getFromCache(
      getSellingShareholdersKey(ipoId),
      async () => {
        try {
          const rows = await this.db
            .select()
            .from(schema.ipoSellingShareholders)
            .where(eq(schema.ipoSellingShareholders.ipoId, ipoId))
            .orderBy(desc(schema.ipoSellingShareholders.sharesOffered));
          if (rows.length === 0) return { rows, fromChittorgarh: false, hasChittorgarhRows: false };
          const marks = await this.db
            .select({ source: schema.fieldSources.source, dataLineage: schema.fieldSources.dataLineage })
            .from(schema.fieldSources)
            .where(and(eq(schema.fieldSources.ipoId, ipoId), eq(schema.fieldSources.tableName, 'ipo_selling_shareholders')));
          const fillMarks = marks.flatMap((mark) => {
            const lineage = mark.dataLineage as { method?: string; value?: string } | undefined;
            return mark.source === 'CHITTORGARH' && lineage?.method === CHITTORGARH_FILL_METHOD ? [lineage.value ?? ''] : [];
          });
          // The mark names the rows it covers, so a later document read ends the claim.
          const ids = rows.map((r) => r.id);
          const fromChittorgarh = fillMarks.includes([...ids].sort().join(','));
          return { rows, fromChittorgarh, hasChittorgarhRows: holdsFilledRows(ids, fillMarks) };
        } catch (error) {
          throw new DatabaseError(`Failed to fetch selling shareholders for IPO: ${ipoId}`, undefined, error);
        }
      },
      CacheTTL.IPO_DETAIL
    );
  }
}
