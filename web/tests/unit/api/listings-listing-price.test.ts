/**
 * Row E-listing-price-open: the listings table shows the exchange's opening price as the listing price, the day's close
 * beside it, and nothing for a price no exchange file backs. Its "Market Cap (Cr)" column held rupees that were not
 * market cap. Fibe, listed 17 Dec 2026: issue 179, BSE open 175.10, close 193.00.
 */
import { describe, it, expect, vi } from 'vitest';
import { NextRequest } from 'next/server';

const results: unknown[][] = [];
function chain(): unknown {
  const c: Record<string, unknown> = {};
  for (const m of ['select', 'from', 'leftJoin', 'where', 'orderBy', 'limit', 'offset']) c[m] = () => c;
  c.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
    Promise.resolve(results.shift() ?? []).then(resolve, reject);
  return c;
}

vi.mock('@/lib/db/index', () => ({ db: { select: () => chain(), execute: async () => ({ rows: [] }) } }));
vi.mock('@/lib/db', async () => {
  const schema = await import('@ipodhan/shared/db/schema');
  return { ipos: schema.ipos, listingPerformance: schema.listingPerformance, subscriptions: schema.subscriptions, fieldSources: schema.fieldSources };
});
vi.mock('@/lib/services/listing-not-confirmed-rows', () => ({ loadListingNotConfirmedIds: async () => new Set() }));

const base = {
  segment: 'MAINBOARD', offeringType: 'IPO', listingExchanges: ['NSE', 'BSE'], openDate: '2026-12-09', closeDate: '2026-12-11',
  listingDate: '2026-12-17', allotmentDate: '2026-12-14', issuePrice: '179', issueSize: '5000000000', lotSize: 83,
  currentPriceBSE: 190, currentPriceNSE: 190, currentPriceBseAsOf: new Date(), currentPriceNseAsOf: new Date(), currentGainPercent: '6.15',
};

describe('/api/ipos/listings listing price', () => {
  it('is the open with the close beside it, blank without an exchange row, and there is no market cap', async () => {
    results.push(
      [{ count: 2 }],
      [
        { ...base, id: 'a', companyName: 'Exchange', slug: 'a', listingPrice: 175.1, listingOpenPrice: '175.10', listingClosePrice: '193.00', listingGainPercent: '-2.18' },
        { ...base, id: 'b', companyName: 'Aggregator', slug: 'b', listingPrice: 193, listingOpenPrice: null, listingClosePrice: null, listingGainPercent: '7.82' },
      ],
      [],
      // field_sources: which exchange each listing-day price came from
      [{ ipoId: 'a', fieldName: 'listingPrice', source: 'BSE' }, { ipoId: 'a', fieldName: 'listingClosePrice', source: 'BSE' }]
    );
    const { GET } = await import('@/app/api/ipos/listings/route');
    const res = await GET(new NextRequest('http://localhost/api/ipos/listings'));
    const body = await res.json();
    expect(res.status, JSON.stringify(body)).toBe(200);
    const [exchange, aggregator] = body.data;
    expect(exchange).toMatchObject({ listingPrice: 175.1, listingDayClosePrice: 193, listingDayGainPercent: -2.18, marketCap: null });
    expect(aggregator).toMatchObject({ listingPrice: null, listingDayClosePrice: null, listingDayGainPercent: null, marketCap: null });
    expect(exchange).toMatchObject({ listingPriceExchange: 'BSE', listingCloseExchange: 'BSE' });
    expect(aggregator).toMatchObject({ listingPriceExchange: null, listingCloseExchange: null });
    // A blank row is not a 0% listing.
    expect(body.stats).toMatchObject({ avgListingGain: -2.18, totalGainers: 0, totalLosers: 1 });
  });
});
