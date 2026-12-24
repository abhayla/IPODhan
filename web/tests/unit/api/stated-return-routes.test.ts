/**
 * E-listing-date-readers W4: the IPO APIs and the compare API serve the ROE the IPO page tile shows,
 * the one the offer document states for its latest full year, not the refreshed financial_data figure.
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
// The final-document gate has its own tests; here every figure is past it.
vi.mock('@ipodhan/shared/utils/final-figures', () => ({ gateFinancialData: (_i: unknown, d: unknown) => d, gateStatements: (_i: unknown, r: unknown) => r }));
vi.mock('@/lib/services/listing-not-confirmed-rows', () => ({ loadListingNotConfirmedIds: vi.fn(async () => new Set()), markListingNotConfirmed: (rows: unknown[]) => rows }));

const h = vi.hoisted(() => {
  const ipo = {
    id: '00000000-0000-4000-8000-000000002160', slug: 'stated-roe-ltd', companyName: 'Stated ROE',
    status: 'OPEN', segment: 'MAINBOARD', listingExchanges: ['NSE'], offeringType: 'IPO', priceRangeMax: 127, priceRangeMin: 120,
  };
  const financial = {
    id: 'f1', ipoId: ipo.id, roe: '4.45', eps: '5.00', promoterHoldingPreIssue: '28.79', profitFy2024: '90.06', totalIncomeFy2024: '227.86',
    revenueFy2024: '220.00',
  };
  const statement = {
    fiscalYear: 2025, basis: 'RESTATED', periodEnd: '2025-03-31', unit: 'CRORE', isConsolidated: true,
    revenue: '250.00', pat: '95.00', roe: '5.35', ronw: null,
  };
  return { ipo, financial, statement };
});

vi.mock('@/lib/repositories/ipo-repository', () => ({
  IPORepository: vi.fn().mockImplementation(() => ({
    findBySlug: vi.fn(async () => ({ ...h.ipo })),
    findBySlugWithFallback: vi.fn(async () => ({ ...h.ipo, financialData: { ...h.financial } })),
  })),
}));
vi.mock('@/lib/repositories/financial-data-repository', () => ({
  FinancialDataRepository: vi.fn().mockImplementation(() => ({ findByIPO: vi.fn(async () => ({ ...h.financial })) })),
}));
vi.mock('@/lib/repositories/subscription-repository', () => ({
  SubscriptionRepository: vi.fn().mockImplementation(() => ({ findLatest: vi.fn(async () => null) })),
}));
vi.mock('@/lib/repositories/ipo-financials-repository', () => ({
  IpoFinancialsRepository: vi.fn().mockImplementation(() => ({ findByIPO: vi.fn(async () => null) })),
}));
vi.mock('@ipodhan/shared/repositories/financial-statements-repository', () => ({
  FinancialStatementsRepository: vi.fn().mockImplementation(() => ({
    listByIpo: vi.fn(async () => [{ ...h.statement }]),
    listReturnProofs: vi.fn(async () => [{ rowKey: '2025:RESTATED', fieldName: 'roe', value: '5.35' }]),
  })),
}));

vi.mock('@/lib/repositories/field-sources-repository', () => ({
  FieldSourcesRepository: vi.fn().mockImplementation(() => ({
    findByTable: vi.fn(async () => [{
      fieldName: 'promoterHoldingPreIssue', source: 'DRHP',
      dataLineage: { holdingCheck: { verdict: 'DIFFERS', value: '28.79', tries: 1 } },
    }]),
  })),
}));

const context = { params: Promise.resolve({ slug: h.ipo.slug }) } as never;

describe('the served ROE is the one the offer document states', () => {
  it('/api/ipos/[slug]/financials', async () => {
    const { GET } = await import('@/app/api/ipos/[slug]/financials/route');
    const body = await (await GET(new NextRequest(`http://localhost/api/ipos/${h.ipo.slug}/financials`), context)).json();
    expect(body.data).toMatchObject({ roe: '5.35', periodYears: { roe: 2025 } });
  });

  it('/api/ipos/[slug]', async () => {
    const { GET } = await import('@/app/api/ipos/[slug]/route');
    const body = await (await GET(new NextRequest(`http://localhost/api/ipos/${h.ipo.slug}`), context)).json();
    expect(body.financialData).toMatchObject({ roe: '5.35', periodYears: { roe: 2025 } });
  });

  it('/api/tools/compare', async () => {
    const { POST } = await import('@/app/api/tools/compare/route');
    const res = await POST(new NextRequest('http://localhost/api/tools/compare', {
      method: 'POST', body: JSON.stringify({ ipoSlugs: [h.ipo.slug, 'other-ltd'] }),
    }));
    const body = await res.json();
    expect(body.comparisons[0].financials).toMatchObject({ roe: 5.35, periodYears: { roe: 2025 } });
  });

  it('neither IPO route serves a promoter holding its own comparison refused (OD-299)', async () => {
    for (const [path, mod] of [
      ['/financials', await import('@/app/api/ipos/[slug]/financials/route')],
      ['', await import('@/app/api/ipos/[slug]/route')],
    ] as const) {
      const body = await (await mod.GET(new NextRequest(`http://localhost/api/ipos/${h.ipo.slug}${path}`), context)).json();
      expect((body.data ?? body.financialData).promoterHoldingPreIssue).toBeNull();
    }
  });
});
