/** Database and cursor side of the bonus/split read. */
import { sql } from 'drizzle-orm';
import type Redis from 'ioredis';
import { db } from '@ipodhan/shared/db';
import { IPORepository } from '@ipodhan/shared';
import { ListingPerformanceRepository } from '@ipodhan/shared/repositories/listing-performance-repository';
import { getShareActionCursorKey, getShareActionFailedDayKey } from '@ipodhan/shared/cache/cache-keys';
import { fetchBseActions, fetchNseActions } from '../scrapers/share-action-source.js';
import { needsShareActions, type ShareActionCandidate, type ShareActionDeps } from '../scrapers/share-action-step.js';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { reworkDayPrices } from './daily-close-store.js';
import { sqlRows } from './identity-db.js';

const FAILED_DAY_KEPT_SECONDS = 90 * 24 * 60 * 60;

export async function loadShareActionCandidates(today: string): Promise<ShareActionCandidate[]> {
  const rows = sqlRows<Record<string, unknown>>(await db.execute(sql`
    SELECT i.id::text AS id, i.slug, i.listing_date::text AS "listingDate", NULLIF(i.symbol, '') AS symbol,
           NULLIF(i.bse_scrip_code, '') AS "bseScripCode", i.listing_exchanges AS "listingExchanges",
           p.share_action_ex_date::text AS "storedExDate", p.share_action_note AS "storedNote",
           COALESCE(p.issue_price, CASE WHEN i.price_range_min = i.price_range_max THEN i.price_range_max END)::float8 AS "issuePrice",
           EXISTS (SELECT 1 FROM listing_daily_closes c WHERE c.ipo_id = i.id) AS "hasDailyCloses"
      FROM ipos i
      JOIN listing_performance p ON p.ipo_id = i.id
     WHERE i.offering_type = 'IPO' AND i.status = 'LISTED' AND i.listing_date <= ${today}::date`));
  return (rows as unknown as ShareActionCandidate[]).filter((c) => needsShareActions(c, today));
}

export function shareActionDeps(redis: Redis): ShareActionDeps {
  const cursor = getShareActionCursorKey();
  return {
    bse: fetchBseActions,
    nse: fetchNseActions,
    // Without Redis the walk starts over, which only costs downloads.
    readCursor: () => redis.get(cursor).catch(() => null),
    writeCursor: async (day) => {
      await redis.set(cursor, day).catch(() => undefined);
    },
    save: async (c, action) => {
      const repository = new ListingPerformanceRepository(db, redis);
      // Decided before the rework, so a held action never reshapes the day-price figures.
      if (await repository.isShareActionHeld(c.id)) return false;
      // The end-of-day block may already hold figures worked without this action. Worked first: once the action is
      // stored no later run comes back to it, so a failed rework must leave it unstored.
      await reworkDayPrices(repository, { ...c, shareActionExDate: action?.exDate ?? null, shareActionNote: action?.note ?? null }, istDayIso());
      if (!(await repository.writeShareAction(c.id, action))) return false;
      await new IPORepository(db, redis).invalidateIpoCache(c.id, c.slug);
      await redis.del(`ipo:detail:${c.slug}`).catch(() => undefined);
      return true;
    },
    // Without Redis the count stays at one, so a day is never passed unread.
    noteFailedDay: async (day, today) => {
      const key = getShareActionFailedDayKey(day);
      try {
        await redis.sadd(key, today);
        await redis.expire(key, FAILED_DAY_KEPT_SECONDS);
        return await redis.scard(key);
      } catch {
        return 1;
      }
    },
  };
}
