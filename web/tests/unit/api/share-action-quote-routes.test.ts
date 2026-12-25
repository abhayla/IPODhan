/**
 * OD-282: after a split or bonus the stored current price and gain are on another share basis than the
 * issue price, so no IPO API returns them (Waterways: -89% beside a 10-to-1 split).
 */
import { describe, it, expect, vi } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('@/lib/db', () => ({ db: {} }));
vi.mock('@/lib/db/index', () => ({ db: {} }));
vi.mock('@/lib/cache/redis-client', () => ({ getRedisClient: vi.fn(() => ({})) }));
vi.mock('@/lib/logger', () => {
  const methods = () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn(), trace: vi.fn() });
  const logger = { ...methods(), child: vi.fn(() => ({ ...methods(), child: vi.fn(() => methods()) })) };
  return { logger, default: logger, createLogger: vi.fn(() => logger) };
});
vi.mock('@sentry/nextjs', () => ({ captureException: vi.fn() }));
vi.mock('@/lib/services/listing-not-confirmed-rows', () => ({ loadListingNotConfirmedIds: vi.fn(async () => new Set()), markListingNotConfirmed: (rows: unknown[]) => rows }));

const h = vi.hoisted(() => {
  const ipo = {
    id: '00000000-0000-4000-8000-000000002292', slug: 'split-ltd', companyName: 'Split',
    status: 'LISTED', segment: 'MAINBOARD', listingExchanges: ['NSE'], offeringType: 'IPO', priceRangeMax: 808, priceRangeMin: 769,
  };
  const row = {
    ipoId: ipo.id, issuePrice: 808, listingOpenPrice: '690.00', listingPrice: 690, listingGainPercent: '-14.60',
    currentPrice: 87.07, currentPriceBse: 87.07, currentPriceNse: 86.96, currentGainPercent: '-89.22',
    currentPriceBseAsOf: new Date().toISOString(), currentPriceNseAsOf: new Date().toISOString(), shareActionExDate: '2026-08-25',
  };
  return { ipo, row };
});

vi.mock('@/lib/repositories/ipo-repository', () => ({
  IPORepository: vi.fn().mockImplementation(() => ({
    findBySlug: vi.fn(async () => ({ ...h.ipo })),
    findBySlugWithFallback: vi.fn(async () => ({ ...h.ipo, listingPerformance: { ...h.row } })),
  })),
}));
vi.mock('@/lib/repositories/listing-performance-repository', () => ({
  ListingPerformanceRepository: vi.fn().mockImplementation(() => ({ findByIPO: vi.fn(async () => ({ ...h.row })) })),
}));
vi.mock('@ipodhan/shared/repositories/financial-statements-repository', () => ({
  FinancialStatementsRepository: vi.fn().mockImplementation(() => ({ listByIpo: vi.fn(async () => []), listReturnProofs: vi.fn(async () => []) })),
}));
vi.mock('@/lib/repositories/field-sources-repository', () => ({
  FieldSourcesRepository: vi.fn().mockImplementation(() => ({ findByTable: vi.fn(async () => []) })),
}));

const context = { params: Promise.resolve({ slug: h.ipo.slug }) } as never;
const blank = { currentPrice: null, currentPriceBse: null, currentPriceNse: null, currentGainPercent: null, listingGainPercent: '-14.60' };

describe('no current price or gain is returned after a split', () => {
  it('/api/ipos/[slug]', async () => {
    const { GET } = await import('@/app/api/ipos/[slug]/route');
    const body = await (await GET(new NextRequest(`http://localhost/api/ipos/${h.ipo.slug}`), context)).json();
    expect(body.listingPerformance).toMatchObject(blank);
  });
  it('/api/ipos/[slug]/listing-performance', async () => {
    const { GET } = await import('@/app/api/ipos/[slug]/listing-performance/route');
    const body = await (await GET(new NextRequest(`http://localhost/api/ipos/${h.ipo.slug}/listing-performance`), context)).json();
    expect(body.data).toMatchObject(blank);
  });
});
