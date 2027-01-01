import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db/index';
import { getRedisClient } from '@/lib/cache/redis-client';
import { IPORepository } from '@/lib/repositories/ipo-repository';
import { isRealIPO } from '@ipodhan/shared/utils/offering-type';
import { searchRateLimiter } from '@/lib/middleware/rate-limiter';
import { parseWatchlist, WATCHLIST_MAX } from '@/lib/watchlist/watchlist-storage';
import { subscriptionReadingAsAt } from '@/lib/services/live-metrics-service';
import { loadListingNotConfirmedIds, markListingNotConfirmed } from '@/lib/services/listing-not-confirmed-rows';

/**
 * GET /api/ipos/watchlist?slugs=a,b: the slim card data for a reader's saved IPOs, including ones that
 * the home page no longer lists (listed or closed long ago). Unknown, hidden and non-IPO slugs are left out.
 */
export async function GET(request: NextRequest) {
  // One call can run up to 20 lookups, so it shares the search limit (50 a minute per IP).
  const limited = await searchRateLimiter(request);
  if (limited) return limited;

  const raw = request.nextUrl.searchParams.get('slugs') ?? '';
  const slugs = parseWatchlist(JSON.stringify(raw.split(',').slice(0, WATCHLIST_MAX)));
  if (slugs.length === 0) return NextResponse.json({ success: true, data: [] });

  try {
    const repository = new IPORepository(db, getRedisClient());
    const rows = await Promise.all(slugs.map((slug) => repository.findBySlug(slug)));
    const found = rows.filter((ipo): ipo is NonNullable<typeof ipo> => Boolean(ipo) && isRealIPO(ipo!.offeringType));
    const marked = markListingNotConfirmed(found, await loadListingNotConfirmedIds(db));
    const data = await Promise.all(
      marked.map(async (ipo) => ({
        slug: ipo.slug,
        companyName: ipo.companyName,
        status: ipo.status,
        openDate: ipo.openDate,
        closeDate: ipo.closeDate,
        listingDate: ipo.listingDate,
        ...('listingNotConfirmed' in ipo && { listingNotConfirmed: true }),
        totalSubscription: ipo.subscriptions?.[0]?.totalSubscription != null ? Number(ipo.subscriptions[0].totalSubscription) : null,
        // Only an open card prints the figure.
        totalSubscriptionAsAt:
          ipo.status === 'OPEN' ? await subscriptionReadingAsAt(ipo.id, ipo.subscriptions?.[0], ipo.closeDate) : null,
      }))
    );
    return NextResponse.json(
      { success: true, data },
      { headers: { 'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=120' } },
    );
  } catch (error) {
    console.error('[api/ipos/watchlist]', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
