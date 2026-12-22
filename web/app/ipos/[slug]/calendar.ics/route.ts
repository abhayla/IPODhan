import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db/index';
import { getRedisClient } from '@/lib/cache/redis-client';
import { IPORepository } from '@/lib/repositories/ipo-repository';
import { isRealIPO } from '@ipodhan/shared/utils/offering-type';
import { buildIpoEvents, renderIcs } from '@/lib/calendar/ipo-ics';
import { loadListingNotConfirmedIds } from '@/lib/services/listing-not-confirmed-rows';

const BASE_URL = process.env.NEXT_PUBLIC_BASE_URL || 'https://ipodhan.com';

export async function GET(_req: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  try {
    const repository = new IPORepository(db, getRedisClient());
    const ipo = await repository.findBySlug(slug);
    if (!ipo) {
      // A retired slug (rename, dedup merge) keeps working for calendars that already subscribed to it.
      const currentSlug = await repository.findRedirectSlug(slug);
      if (currentSlug && currentSlug !== slug) {
        return NextResponse.redirect(new URL(`/ipos/${currentSlug}/calendar.ics`, BASE_URL), 308);
      }
      return new NextResponse('Not found', { status: 404 });
    }
    if (!isRealIPO(ipo.offeringType)) return new NextResponse('Not found', { status: 404 });

    const unconfirmed = (await loadListingNotConfirmedIds(db)).has(ipo.id);
    const events = buildIpoEvents({
      slug: ipo.slug,
      companyName: ipo.companyName,
      status: ipo.status,
      openDate: ipo.openDate,
      closeDate: ipo.closeDate,
      allotmentDate: ipo.allotmentDate,
      refundDate: ipo.ipoDetails?.initiationOfRefundsDate,
      creditOfSharesDate: ipo.ipoDetails?.creditOfSharesDate,
      listingDate: unconfirmed ? null : ipo.listingDate,
      upiCutoffTime: ipo.ipoDetails?.upiCutoffTime ?? null,
    });
    // Every existing IPO answers 200, because a subscribed calendar keeps its last copy when a fetch fails:
    // withdrawn and postponed IPOs send their stored dates as CANCELLED, a date-less one sends one placeholder.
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
