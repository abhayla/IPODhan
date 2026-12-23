/** Read side of ipo_selling_shareholders (written by the scraper from the offer document's cover). */
import { desc, eq } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { BaseRepository } from './base-repository';
import { CacheTTL, getSellingShareholdersKey } from '../cache/cache-keys';
import { DatabaseError } from '../errors/repository-errors';

export type SellingShareholder = typeof schema.ipoSellingShareholders.$inferSelect;

export class SellingShareholderRepository extends BaseRepository {
  async listByIpo(ipoId: string): Promise<SellingShareholder[]> {
    // The scraper does not clear web keys, so the short detail TTL is the refresh.
    return this.getFromCache(
      getSellingShareholdersKey(ipoId),
      async () => {
        try {
          return await this.db
            .select()
            .from(schema.ipoSellingShareholders)
            .where(eq(schema.ipoSellingShareholders.ipoId, ipoId))
            .orderBy(desc(schema.ipoSellingShareholders.sharesOffered));
        } catch (error) {
          throw new DatabaseError(`Failed to fetch selling shareholders for IPO: ${ipoId}`, undefined, error);
        }
      },
      CacheTTL.IPO_DETAIL
    );
  }
}
