import { and, desc, eq, gte, lte, ne } from 'drizzle-orm';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { servedListingDay } from '@ipodhan/shared/utils/listing-day';
import { servedCurrentQuotes } from '@ipodhan/shared/utils/current-quote';
import { db, ipos, listingPerformance } from '@/lib/db';
import { PUBLIC_IPO_COLUMNS } from '@/lib/db/public-ipo-columns';
import { logger } from '@/lib/logger';
import { publicIpoVisible } from '@/lib/repositories/public-ipo-visibility';
import { loadListingNotConfirmedIds } from './listing-not-confirmed-rows';
import { readTimeValuationFor } from './read-time-valuation';
import { issuePriceOf, type IndustryPeer } from './industry-peers-summary';

const WINDOW_DAYS = 365;

const numberOrNull = (v: unknown): number | null => (v === null || v === undefined || v === '' ? null : Number(v));

/**
 * IPOs of the same industry listed in the past 12 months, without this one. A failed read returns no peers,
 * which hides the block.
 */
export async function loadIndustryPeers(
  self: { id: string; sector: string | null },
  now: Date = new Date()
): Promise<IndustryPeer[]> {
  if (!self.sector) return [];
  try {
    const today = istDayIso(now);
    const since = istDayIso(new Date(now.getTime() - WINDOW_DAYS * 24 * 60 * 60 * 1000));
    const [rows, notConfirmed] = await Promise.all([
      db
        .select({ ipo: PUBLIC_IPO_COLUMNS, listing: listingPerformance })
        .from(ipos)
        .leftJoin(listingPerformance, eq(listingPerformance.ipoId, ipos.id))
        .where(
          and(
            eq(ipos.sector, self.sector),
            eq(ipos.status, 'LISTED'),
            eq(ipos.offeringType, 'IPO'),
            ne(ipos.id, self.id),
            gte(ipos.listingDate, since),
            lte(ipos.listingDate, today),
            publicIpoVisible()
          )
        )
        .orderBy(desc(ipos.listingDate)),
      loadListingNotConfirmedIds(db, now),
    ]);
    return await Promise.all(
      rows
        .filter(({ ipo }) => !notConfirmed.has(ipo.id))
        .map(async ({ ipo, listing }): Promise<IndustryPeer> => {
          const { peRatio } = await readTimeValuationFor(ipo);
          return {
            id: ipo.id,
            slug: ipo.slug,
            companyName: ipo.companyName,
            issueSize: ipo.issueSize,
            issuePrice: issuePriceOf(listing?.issuePrice, ipo.priceRangeMin, ipo.priceRangeMax),
            listingDate: ipo.listingDate as string,
            peRatio,
            listingDayGain: numberOrNull(servedListingDay(listing)?.listingGainPercent),
            currentGain: numberOrNull(servedCurrentQuotes(listing, now).gainPercent),
          };
        })
    );
  } catch (error) {
    logger.warn(
      { ipoId: self.id, err: error instanceof Error ? error.message : String(error) },
      '[industry-peers] read failed'
    );
    return [];
  }
}
