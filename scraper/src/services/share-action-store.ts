/** Database and cursor side of the bonus/split read. */
import { sql } from 'drizzle-orm';
import type Redis from 'ioredis';
import { db } from '@ipodhan/shared/db';
import { IPORepository } from '@ipodhan/shared';
import { ListingPerformanceRepository } from '@ipodhan/shared/repositories/listing-performance-repository';
import { getShareActionCursorKey } from '@ipodhan/shared/cache/cache-keys';
import { fetchBseActions, fetchNseActions } from '../scrapers/share-action-source.js';
import type { ShareActionCandidate, ShareActionDeps } from '../scrapers/share-action-step.js';
import { HISTORY_WINDOW_DAYS } from '../scrapers/daily-close-step.js';
import { sqlRows } from './identity-db.js';

export async function loadShareActionCandidates(today: string): Promise<ShareActionCandidate[]> {
  const rows = sqlRows<Record<string, unknown>>(await db.execute(sql`
    SELECT i.id::text AS id, i.slug, i.listing_date::text AS "listingDate", NULLIF(i.symbol, '') AS symbol,
           NULLIF(i.bse_scrip_code, '') AS "bseScripCode", i.listing_exchanges AS "listingExchanges",
           p.share_action_ex_date::text AS "storedExDate"
      FROM ipos i
      JOIN listing_performance p ON p.ipo_id = i.id
     WHERE i.offering_type = 'IPO' AND i.status = 'LISTED' AND i.listing_date <= ${today}::date
       AND i.listing_date >= ${today}::date - ${HISTORY_WINDOW_DAYS}::int`));
  return rows as unknown as ShareActionCandidate[];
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
      await new ListingPerformanceRepository(db, redis).writeShareAction(c.id, action);
      await new IPORepository(db, redis).invalidateIpoCache(c.id, c.slug);
      await redis.del(`ipo:detail:${c.slug}`).catch(() => undefined);
    },
  };
}
