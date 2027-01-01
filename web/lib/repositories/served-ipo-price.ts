/**
 * Requirements 10.7 / 10.8: the current price on an `ipos` row a reader is handed. The stored
 * `ipos.current_*` columns are written without a split or age check, so they are never served: the row
 * carries what the pages serve (`servedCurrentQuotes` on the exchange quotes, admin holds included).
 */
import { servedCurrentQuotes, CURRENT_QUOTE_DELAY_MINUTES, type StoredCurrentQuotes } from '@ipodhan/shared/utils/current-quote';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type Redis from 'ioredis';
import type * as schema from '@ipodhan/shared/db/schema';
import { hideNotApplicableFields, hideNotApplicableRows } from '@/lib/ipo-field-applicability';
import { logger } from '@/lib/logger';
import { ListingPerformanceRepository } from './listing-performance-repository';

type PriceRow = {
  id: string;
  status: string;
  listingDate?: string | null;
  currentPrice?: unknown;
  currentGainPercentage?: unknown;
  currentGainAmount?: unknown;
  currentPriceUpdatedAt?: unknown;
};

const mayCarryPrice = (row: PriceRow) =>
  row.status === 'LISTED' ||
  [row.currentPrice, row.currentGainPercentage, row.currentGainAmount, row.currentPriceUpdatedAt].some((v) => v != null);

/** One row with the exchange quotes of the same IPO (null when it has none: the price is then blank). */
export function withServedPrice<T extends PriceRow>(row: T, quoteRow: object | null | undefined, now: Date): T {
  if (!mayCarryPrice(row)) return row;
  const lp = quoteRow ? (hideNotApplicableRows(row as never, 'listing_performance', quoteRow as never) as StoredCurrentQuotes | null) : null;
  const q = servedCurrentQuotes(lp && { ...lp, listingDate: row.listingDate }, now);
  return hideNotApplicableFields({
    ...row,
    currentPrice: q.price === null ? null : q.price.toFixed(2),
    currentPriceUpdatedAt: q.asOf,
    currentGainPercentage: q.gainPercent === null ? null : q.gainPercent.toFixed(2),
    // No page shows a rupee gain, so none is served.
    currentGainAmount: null,
    currentPriceDelayMinutes: q.price === null || q.isLast || q.isHeld ? null : CURRENT_QUOTE_DELAY_MINUTES,
    currentPriceIsLast: q.isLast === true,
    currentPriceIsHeld: q.isHeld === true,
  } as never) as T;
}

/** A list of rows, with one read of their quotes. A failed read blanks the price, never serves the stored one. */
export async function withServedPrices<T extends PriceRow>(
  db: NodePgDatabase<typeof schema>,
  redis: Redis,
  rows: T[]
): Promise<T[]> {
  const ids = rows.filter(mayCarryPrice).map((r) => r.id);
  if (ids.length === 0) return rows;
  const quotes = await new ListingPerformanceRepository(db, redis).findByIPOIds(ids).catch((error: unknown) => {
    logger.warn({ err: error instanceof Error ? error.message : String(error) }, 'Current prices blanked: quote read failed');
    return [];
  });
  const byIpo = new Map(quotes.map((q) => [q.ipoId, q]));
  const now = new Date();
  return rows.map((row) => withServedPrice(row, byIpo.get(row.id), now));
}
