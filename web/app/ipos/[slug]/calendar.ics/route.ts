import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db/index';
import { getRedisClient } from '@/lib/cache/redis-client';
import { IPORepository } from '@/lib/repositories/ipo-repository';
import { isRealIPO } from '@ipodhan/shared/utils/offering-type';
import { buildIpoEvents, renderIcs } from '@/lib/calendar/ipo-ics';

const BASE_URL = process.env.NEXT_PUBLIC_BASE_URL || 'https://ipodhan.com';

export async function GET(_req: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  try {
    const ipo = await new IPORepository(db, getRedisClient()).findBySlug(slug);
    if (!ipo || !isRealIPO(ipo.offeringType)) return new NextResponse('Not found', { status: 404 });

    const events = buildIpoEvents({
      slug: ipo.slug,
      companyName: ipo.companyName,
      status: ipo.status,
      openDate: ipo.openDate,
      closeDate: ipo.closeDate,
      allotmentDate: ipo.allotmentDate,
      refundDate: ipo.ipoDetails?.initiationOfRefundsDate,
      creditOfSharesDate: ipo.ipoDetails?.creditOfSharesDate,
      listingDate: ipo.listingDate,
      upiCutoffTime: ipo.ipoDetails?.upiCutoffTime ?? null,
    });
    // A withdrawn, delisted or date-less IPO still answers 200 with an empty calendar: a subscribed
    // calendar keeps its last copy when a fetch fails, but removes events that are absent from a valid feed.
    const body = renderIcs(events, { companyName: ipo.companyName, url: `${BASE_URL}/ipos/${ipo.slug}` });
    return new NextResponse(body, {
      headers: {
        'Content-Type': 'text/calendar; charset=utf-8',
        'Content-Disposition': `inline; filename="${ipo.slug}.ics"`,
        'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600',
      },
    });
  } catch (error) {
    console.error(`[calendar.ics] ${slug}:`, error);
    return new NextResponse('Internal server error', { status: 500 });
  }
}
