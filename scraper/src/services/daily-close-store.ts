/** Database side of the daily history: the listed IPOs to read and the write of their new days. */
import { sql } from 'drizzle-orm';
import type Redis from 'ioredis';
import { db } from '@ipodhan/shared/db';
import { IPORepository } from '@ipodhan/shared';
import { ListingPerformanceRepository } from '@ipodhan/shared/repositories/listing-performance-repository';
import { priceSinceListing, type DailyClose } from '@ipodhan/shared/utils/price-since-listing';
import { HISTORY_WINDOW_DAYS, type DailyCloseCandidate } from '../scrapers/daily-close-step.js';
import { sqlRows } from './identity-db.js';

export async function loadDailyCloseCandidates(today: string): Promise<DailyCloseCandidate[]> {
  const rows = sqlRows<Record<string, unknown>>(await db.execute(sql`
    SELECT i.id::text AS id, i.slug, i.listing_date::text AS "listingDate", NULLIF(i.isin, '') AS isin,
           NULLIF(i.bse_scrip_code, '') AS "bseScripCode", i.listing_exchanges AS "listingExchanges",
           d.designated_exchange AS "designatedExchange",
           p.share_action_ex_date::text AS "shareActionExDate", p.share_action_note AS "shareActionNote",
           COALESCE(p.issue_price, CASE WHEN i.price_range_min = i.price_range_max THEN i.price_range_max END)::float8 AS "issuePrice",
           c.last_date::text AS "lastDate"
      FROM ipos i
      LEFT JOIN ipo_details d ON d.ipo_id = i.id
      LEFT JOIN listing_performance p ON p.ipo_id = i.id
      LEFT JOIN LATERAL (SELECT max(trade_date) AS last_date FROM listing_daily_closes WHERE ipo_id = i.id) c ON TRUE
     WHERE i.offering_type = 'IPO' AND i.status = 'LISTED' AND i.listing_date <= ${today}::date
       AND (COALESCE(i.isin, '') <> '' OR COALESCE(i.bse_scrip_code, '') <> '')
       AND (c.last_date IS NOT NULL OR i.listing_date >= ${today}::date - ${HISTORY_WINDOW_DAYS}::int)`));
  return rows as unknown as DailyCloseCandidate[];
}

export interface DayPriceSubject {
  id: string;
  listingDate: string;
  issuePrice: number | null;
  shareActionExDate: string | null;
  shareActionNote: string | null;
}

/** Works the stored end-of-day block again from the daily rows, with the bonus or split that applies to them. */
export async function reworkDayPrices(repository: ListingPerformanceRepository, c: DayPriceSubject, today: string): Promise<void> {
  const shareAction = c.shareActionExDate ? { exDate: c.shareActionExDate, note: c.shareActionNote ?? 'Bonus or share split' } : null;
  const view = priceSinceListing(await repository.findDailyCloses(c.id), {
    listingDate: c.listingDate, issuePrice: c.issuePrice, today, shareAction,
  });
  if (view) await repository.writeDayPrices(c.id, view);
}

export function dailyCloseWriter(redis: Redis, today: string) {
  return async (c: DailyCloseCandidate, rows: DailyClose[]): Promise<void> => {
    const repository = new ListingPerformanceRepository(db, redis);
    await repository.saveDailyCloses(c.id, rows);
    await reworkDayPrices(repository, c, today);
    await new IPORepository(db, redis).invalidateIpoCache(c.id, c.slug);
    await redis.del(`ipo:detail:${c.slug}`).catch(() => undefined);
  };
}
