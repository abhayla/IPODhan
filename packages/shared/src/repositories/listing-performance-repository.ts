/**
 * Listing Performance Repository
 *
 * Handles listing performance data access with upsert operations.
 * Implements caching for frequently accessed listing metrics.
 */

import { filterPatchUnderHold } from '../services/field-hold';
import { servedCurrentQuotes, withoutJobOwnedQuotes } from '../utils/current-quote';
import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type Redis from 'ioredis';
import { BaseRepository } from './base-repository';
import { listingPerformance } from '../db/schema';
import type * as schema from '../db/schema';
import { CacheTTL, getListingPerformanceKey } from '../cache/cache-keys';
import { keepExchangeListingDay } from '../utils/listing-day';
import { DatabaseError } from '../errors/repository-errors';
import { formatDbCause } from '../errors/db-cause';
import type {
  ListingPerformance,
  ListingPerformanceInsert,
  IListingPerformanceRepository,
} from './types';

export class ListingPerformanceRepository
  extends BaseRepository
  implements IListingPerformanceRepository
{
  constructor(db: NodePgDatabase<typeof schema>, redis: Redis) {
    super(db, redis);
  }

  /**
   * Find listing performance for an IPO
   */
  async findByIPO(ipoId: string): Promise<ListingPerformance | null> {
    const cacheKey = getListingPerformanceKey(ipoId);

    return this.getFromCache(
      cacheKey,
      async () => {
        try {
          const [performance] = await this.db
            .select()
            .from(listingPerformance)
            .where(eq(listingPerformance.ipoId, ipoId))
            .limit(1);

          return performance || null;
        } catch (error) {
          throw new DatabaseError(
            `Failed to fetch listing performance for IPO: ${ipoId}`,
            undefined,
            error
          );
        }
      },
      CacheTTL.LISTING_PERFORMANCE
    );
  }

  /**
   * Create or update listing performance for an IPO
   */
  async upsert(input: ListingPerformanceInsert): Promise<ListingPerformance> {
    // OD-246: the six quote columns belong to the post-listing price job (`writeCurrentQuotes`).
    const data = withoutJobOwnedQuotes(input);
    try {
      // §9.2 item 19: the conflict-update never replaces an admin-held listing_performance field;
      // the hold is re-read under the ipos row lock inside this transaction (field-hold.ts).
      const result = await this.db.transaction(async (tx) => {
        const { patch, hold } = await filterPatchUnderHold(tx as never, data.ipoId, 'listing_performance', data as Record<string, unknown>);
        // §9.2 item 23 (OD-151): a hidden IPO's row is left as stored (no insert, no update).
        if (hold?.hidden) {
          const [cur] = await tx.select().from(listingPerformance).where(eq(listingPerformance.ipoId, data.ipoId)).limit(1);
          return cur as ListingPerformance;
        }
        const [stored] = await tx.select().from(listingPerformance).where(eq(listingPerformance.ipoId, data.ipoId)).limit(1);
        const [row] = await tx
          .insert(listingPerformance)
          .values(data)
          .onConflictDoUpdate({
            target: listingPerformance.ipoId,
            set: {
              ...(keepExchangeListingDay(stored, patch) as Partial<ListingPerformanceInsert>),
              lastUpdated: new Date(),
            },
          })
          .returning();
        return row;
      });

      // Invalidate cache
      await this.deleteCache(getListingPerformanceKey(data.ipoId));

      return result;
    } catch (error) {
      // #139: name the IPO and inline the driver's diagnostics. The old message
      // was a bare constant, so 243 identical log lines said nothing about which
      // column or constraint Postgres actually rejected.
      throw new DatabaseError(
        `Failed to upsert listing performance for IPO ${data.ipoId}: ${formatDbCause(error)}`,
        undefined,
        error
      );
    }
  }

  /**
   * OD-246: the post-listing price job's door to the per-exchange quote columns. UPDATE-only: the
   * listing step creates the row (day-1 price is NOT NULL), this never does. Each exchange's quote
   * and as-of move only forward. `currentPrice` and `currentGainPercent` are then derived from the
   * merged row by the same `servedCurrentQuotes` rule the readers use, so the stored headline and
   * the served one cannot disagree. Admin-held fields and hidden IPOs are left as stored.
   */
  async writeCurrentQuotes(params: {
    ipoId: string;
    now: Date;
    nse?: { price: number; asOf: Date };
    bse?: { price: number; asOf: Date };
  }): Promise<{ written: string[] }> {
    const { ipoId, now } = params;
    try {
      const written = await this.db.transaction(async (tx) => {
        const [cur] = await tx.select().from(listingPerformance).where(eq(listingPerformance.ipoId, ipoId)).limit(1);
        if (!cur) return [] as string[];
        const moves = (stored: Date | null, next: { price: number; asOf: Date } | undefined) =>
          next !== undefined && (stored === null || next.asOf.getTime() >= stored.getTime());
        const patch: Record<string, unknown> = {};
        if (params.nse && moves(cur.currentPriceNseAsOf, params.nse)) {
          patch.currentPriceNse = params.nse.price;
          patch.currentPriceNseAsOf = params.nse.asOf;
        }
        if (params.bse && moves(cur.currentPriceBseAsOf, params.bse)) {
          patch.currentPriceBse = params.bse.price;
          patch.currentPriceBseAsOf = params.bse.asOf;
        }
        if (Object.keys(patch).length === 0) return [] as string[];
        const served = servedCurrentQuotes({ ...cur, ...patch }, now);
        patch.currentPrice = served.price;
        const issue = cur.issuePrice === null ? null : Number(cur.issuePrice);
        patch.currentGainPercent =
          served.price !== null && issue !== null && issue > 0 ? (((served.price - issue) / issue) * 100).toFixed(2) : null;
        const { patch: kept, dropped } = await filterPatchUnderHold(tx as never, ipoId, 'listing_performance', patch);
        // A held price keeps its as-of too: a stored price must never wear a newer exchange time.
        if (dropped.includes('currentPriceNse')) delete (kept as Record<string, unknown>).currentPriceNseAsOf;
        if (dropped.includes('currentPriceBse')) delete (kept as Record<string, unknown>).currentPriceBseAsOf;
        const keys = Object.keys(kept);
        if (keys.length === 0 || dropped.length === Object.keys(patch).length) return [] as string[];
        await tx
          .update(listingPerformance)
          .set({ ...(kept as Partial<ListingPerformanceInsert>), lastUpdated: now })
          .where(eq(listingPerformance.ipoId, ipoId));
        return keys;
      });
      if (written.length > 0) await this.deleteCache(getListingPerformanceKey(ipoId));
      return { written };
    } catch (error) {
      throw new DatabaseError(
        `Failed to write current quotes for IPO ${ipoId}: ${formatDbCause(error)}`,
        undefined,
        error
      );
    }
  }

  /**
   * Delete listing performance for an IPO
   */
  async delete(ipoId: string): Promise<void> {
    try {
      await this.db
        .delete(listingPerformance)
        .where(eq(listingPerformance.ipoId, ipoId));

      // Invalidate cache
      await this.deleteCache(getListingPerformanceKey(ipoId));
    } catch (error) {
      throw new DatabaseError(
        `Failed to delete listing performance for IPO: ${ipoId}`,
        undefined,
        error
      );
    }
  }
}
