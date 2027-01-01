/**
 * Listing Performance Repository
 *
 * Handles listing performance data access with upsert operations.
 * Implements caching for frequently accessed listing metrics.
 */

import { gateNewFieldWrite, withoutRefused } from '../write-path/new-field-write';
import { filterPatchUnderHold } from '../services/field-hold';
import { servedCurrentQuotes, withoutJobOwnedQuotes } from '../utils/current-quote';
import { eq, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type Redis from 'ioredis';
import { BaseRepository } from './base-repository';
import { listingDailyCloses, listingPerformance } from '../db/schema';
import type { DailyClose, PriceSinceListing } from '../utils/price-since-listing';
import type * as schema from '../db/schema';
import { CacheTTL, getDailyClosesKey, getListingPerformanceKey } from '../cache/cache-keys';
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

  /** Every stored end-of-day row of an IPO, oldest first. */
  async findDailyCloses(ipoId: string): Promise<DailyClose[]> {
    return this.getFromCache(
      getDailyClosesKey(ipoId),
      async () => {
        const rows = await this.db
          .select()
          .from(listingDailyCloses)
          .where(eq(listingDailyCloses.ipoId, ipoId))
          .orderBy(listingDailyCloses.tradeDate);
        return rows.map((r) => ({
          date: r.tradeDate, exchange: r.exchange, high: r.highPrice, low: r.lowPrice, close: r.closePrice,
          prevClose: r.previousClosePrice, volume: r.volume,
        }));
      },
      CacheTTL.LISTING_PERFORMANCE
    );
  }

  /** Adds or replaces the rows of the given days. */
  async saveDailyCloses(ipoId: string, rows: DailyClose[]): Promise<void> {
    if (rows.length === 0) return;
    await this.db
      .insert(listingDailyCloses)
      .values(rows.map((r) => ({
        ipoId, tradeDate: r.date, exchange: r.exchange, highPrice: r.high, lowPrice: r.low, closePrice: r.close,
        previousClosePrice: r.prevClose, volume: r.volume,
      })))
      .onConflictDoUpdate({
        target: [listingDailyCloses.ipoId, listingDailyCloses.tradeDate],
        set: {
          exchange: sql`excluded.exchange`, highPrice: sql`excluded.high_price`, lowPrice: sql`excluded.low_price`,
          closePrice: sql`excluded.close_price`, previousClosePrice: sql`excluded.previous_close_price`, volume: sql`excluded.volume`,
        },
      });
    await this.deleteCache(getDailyClosesKey(ipoId));
  }

  /**
   * The end-of-day block of `listing_performance`, a copy of the newest daily row. UPDATE-only; admin-held fields and
   * hidden IPOs are left as stored.
   */
  async writeDayPrices(ipoId: string, view: PriceSinceListing): Promise<void> {
    // D56/D62: the end-of-day block is one new page field; a block that fails its check is left out whole.
    const block = {
      previousClosePrice: view.previousClose, dayLowPrice: view.dayLow, dayHighPrice: view.dayHigh, dayVolume: view.volume,
      sinceListingLowPrice: view.sinceListing?.low ?? null, sinceListingHighPrice: view.sinceListing?.high ?? null,
    };
    const { refused } = gateNewFieldWrite({ door: 'listing-performance.writeDayPrices', source: view.exchange, ipoId, values: { priceBlock: block } });
    await this.db.transaction(async (tx) => {
      const { patch, hold } = await filterPatchUnderHold(tx as never, ipoId, 'listing_performance', withoutRefused({
        lastTradedPrice: view.close.toFixed(2),
        previousClosePrice: view.previousClose?.toFixed(2) ?? null,
        dayLowPrice: view.dayLow.toFixed(2),
        dayHighPrice: view.dayHigh.toFixed(2),
        dayVolume: view.volume,
        sinceListingLowPrice: view.sinceListing?.low.toFixed(2) ?? null,
        sinceListingHighPrice: view.sinceListing?.high.toFixed(2) ?? null,
      }, refused.length > 0 ? Object.keys(block) : []), { honourScraperLock: true });
      if (hold?.hidden || Object.keys(patch).length === 0) return;
      await tx
        .update(listingPerformance)
        .set({ ...(patch as Partial<ListingPerformanceInsert>), updatedAt: sql`now()` })
        .where(eq(listingPerformance.ipoId, ipoId));
    });
    await this.deleteCache(getListingPerformanceKey(ipoId));
  }

  /** True when an admin holds either half of the share action (or the IPO is hidden). */
  async isShareActionHeld(ipoId: string): Promise<boolean> {
    return this.db.transaction(async (tx) => this.shareActionHeldIn(tx, ipoId));
  }

  /** The date and the note describe one bonus or split, so a hold on either keeps both. */
  private async shareActionHeldIn(tx: unknown, ipoId: string): Promise<boolean> {
    const { dropped } = await filterPatchUnderHold(tx as never, ipoId, 'listing_performance', {
      shareActionExDate: null,
      shareActionNote: null,
    });
    return dropped.length > 0;
  }

  /**
   * The bonus or split since listing, or null once withdrawn. UPDATE-only: the listing step creates the row.
   * False when an admin hold kept the stored pair.
   */
  async writeShareAction(ipoId: string, action: { exDate: string; note: string } | null): Promise<boolean> {
    const written = await this.db.transaction(async (tx) => {
      if (await this.shareActionHeldIn(tx, ipoId)) return false;
      await tx
        .update(listingPerformance)
        .set({ shareActionExDate: action?.exDate ?? null, shareActionNote: action?.note ?? null, updatedAt: sql`now()` })
        .where(eq(listingPerformance.ipoId, ipoId));
      return true;
    });
    if (written) await this.deleteCache(getListingPerformanceKey(ipoId));
    return written;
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
        const { patch, hold } = await filterPatchUnderHold(tx as never, data.ipoId!, 'listing_performance', data as Record<string, unknown>);
        // §9.2 item 23 (OD-151): a hidden IPO's row is left as stored (no insert, no update).
        if (hold?.hidden) {
          const [cur] = await tx.select().from(listingPerformance).where(eq(listingPerformance.ipoId, data.ipoId!)).limit(1);
          return cur as ListingPerformance;
        }
        const [stored] = await tx.select().from(listingPerformance).where(eq(listingPerformance.ipoId, data.ipoId!)).limit(1);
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
      await this.deleteCache(getListingPerformanceKey(data.ipoId!));

      return result;
    } catch (error) {
      // #139: name the IPO and inline the driver's diagnostics. The old message
      // was a bare constant, so 243 identical log lines said nothing about which
      // column or constraint Postgres actually rejected.
      throw new DatabaseError(
        `Failed to upsert listing performance for IPO ${data.ipoId!}: ${formatDbCause(error)}`,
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
        // Requirement 1.29: a locked IPO gets no new price, and a hold on a price or on its time keeps both.
        const quotes = await filterPatchUnderHold(tx as never, ipoId, 'listing_performance', patch, { honourScraperLock: true });
        const taken = quotes.patch as Record<string, unknown>;
        for (const [price, asOf] of [['currentPriceNse', 'currentPriceNseAsOf'], ['currentPriceBse', 'currentPriceBseAsOf']]) {
          if (quotes.dropped.includes(price) || quotes.dropped.includes(asOf)) {
            delete taken[price];
            delete taken[asOf];
          }
        }
        if (Object.keys(taken).length === 0) return [] as string[];
        // The headline is worked from what is really stored, never from a refused quote.
        // The job writes only inside its window (chosen from ipos.listing_date), so no window applies here.
        const served = servedCurrentQuotes({ ...cur, ...taken, listingDate: null }, now);
        const issue = cur.issuePrice === null ? null : Number(cur.issuePrice);
        const headline = await filterPatchUnderHold(tx as never, ipoId, 'listing_performance', {
          currentPrice: served.price,
          currentGainPercent:
            served.price !== null && issue !== null && issue > 0 ? (((served.price - issue) / issue) * 100).toFixed(2) : null,
        }, { honourScraperLock: true });
        const kept = { ...taken, ...headline.patch };
        const keys = Object.keys(kept);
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
