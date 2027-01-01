import { and, desc, eq, gte, lte } from 'drizzle-orm';
import { BaseRepository } from '@ipodhan/shared/repositories';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { servedListingDay } from '@ipodhan/shared/utils/listing-day';
import { servedCurrentQuotes } from '@ipodhan/shared/utils/current-quote';
import { attachHeldCurrentPrices } from '@ipodhan/shared/services/held-current-price';
import { db, ipos, listingPerformance } from '@/lib/db';
import { PUBLIC_IPO_COLUMNS } from '@/lib/db/public-ipo-columns';
import { logger } from '@/lib/logger';
import { CacheTTL, getIndustryPeersKey } from '@/lib/cache/cache-keys';
import { getRedisClient } from '@/lib/cache/redis-client';
import { figureEvidenceFor } from './final-figures-read';
import { publicIpoVisible } from '@/lib/repositories/public-ipo-visibility';
import { loadListingNotConfirmedIds } from './listing-not-confirmed-rows';
import { readTimeValuationFor } from './read-time-valuation';
import { issuePriceOf, type IndustryPeer } from './industry-peers-summary';

const WINDOW_DAYS = 365;

const numberOrNull = (v: unknown): number | null => (v === null || v === undefined || v === '' ? null : Number(v));

/** One list per industry, kept as long as the page itself is (5 minutes). Redis errors fall through to the database. */
class IndustryPeersCache extends BaseRepository {
  read(sector: string, load: () => Promise<IndustryPeer[]>): Promise<IndustryPeer[]> {
    return this.getFromCache(getIndustryPeersKey(sector), load, CacheTTL.IPO_LISTINGS);
  }
}

async function queryIndustryPeers(sector: string, now: Date): Promise<IndustryPeer[]> {
  const today = istDayIso(now);
  const since = istDayIso(new Date(now.getTime() - WINDOW_DAYS * 24 * 60 * 60 * 1000));
  const [all, notConfirmed] = await Promise.all([
    db
      .select({ ipo: PUBLIC_IPO_COLUMNS, listing: listingPerformance })
      .from(ipos)
      .leftJoin(listingPerformance, eq(listingPerformance.ipoId, ipos.id))
      .where(
        and(
          eq(ipos.sector, sector),
          eq(ipos.status, 'LISTED'),
          eq(ipos.offeringType, 'IPO'),
          gte(ipos.listingDate, since),
          lte(ipos.listingDate, today),
          publicIpoVisible()
        )
      )
      .orderBy(desc(ipos.listingDate)),
    loadListingNotConfirmedIds(db, now, true),
  ]);
  const listed = all.filter(({ ipo }) => !notConfirmed.has(ipo.id));
  const rows = await attachHeldCurrentPrices(db, listed, ({ ipo }) => ipo.id);
  // One evidence read for all of them: per peer it is four queries in a row.
  const evidence = await figureEvidenceFor(db, rows.map(({ ipo }) => ipo.id));
  // Throwing keeps a list with blanked figures out of the cache.
  if ([...evidence.values()].some((e) => e.unreadable)) throw new Error('figure evidence unreadable');
  return Promise.all(
    rows.map(async ({ ipo, listing, heldPrice }): Promise<IndustryPeer> => {
      const { peRatio } = await readTimeValuationFor(ipo, evidence.get(ipo.id), true);
      return {
        id: ipo.id,
        slug: ipo.slug,
        companyName: ipo.companyName,
        issueSize: ipo.issueSize,
        issuePrice: issuePriceOf(listing?.issuePrice, ipo.priceRangeMin, ipo.priceRangeMax),
        listingDate: ipo.listingDate as string,
        peRatio,
        listingDayGain: numberOrNull(servedListingDay(listing)?.listingGainPercent),
        currentGain: numberOrNull(servedCurrentQuotes(listing && { ...listing, heldPrice, listingDate: ipo.listingDate }, now).gainPercent),
      };
    })
  );
}

/**
 * IPOs of the same industry listed in the past 12 months, without this one. A failed read returns no peers,
 * which hides the block.
 */
export async function loadIndustryPeers(
  self: { id: string; sector: string | null },
  now: Date = new Date()
): Promise<IndustryPeer[]> {
  const sector = self.sector;
  if (!sector) return [];
  try {
    const peers = await new IndustryPeersCache(db, getRedisClient()).read(sector, () => queryIndustryPeers(sector, now));
    return peers.filter((p) => p.id !== self.id);
  } catch (error) {
    const cause = (error as { cause?: { message?: string; code?: string } } | null)?.cause;
    logger.warn(
      {
        ipoId: self.id,
        err: error instanceof Error ? error.message : String(error),
        cause: cause?.message,
        code: cause?.code,
      },
      '[industry-peers] read failed'
    );
    return [];
  }
}
