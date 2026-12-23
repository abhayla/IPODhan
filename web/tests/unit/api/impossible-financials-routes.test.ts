/**
 * PR 2037 review B1/B2: no public route returns a figure that fails the shared check.
 * Numbers are what production served for atomberg-technologies-ltd and anjali-labtech.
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
// The figure record is read and holds no final document: these cases are about the sanity check, not the gate.
vi.mock('@ipodhan/shared/repositories/final-figure-evidence', () => {
  const none = () => ({ documentTypes: [], receipts: [], adminHeld: new Set() });
  return {
    loadFigureEvidence: async () => none(),
    loadFigureEvidenceFor: async (_db: unknown, ids: string[]) => new Map(ids.map((id) => [id, none()])),
  };
});

const ipo = {
  id: '00000000-0000-4000-8000-000000002037', slug: 'atomberg-technologies-ltd', companyName: 'Atomberg',
  status: 'LISTED', listingDate: '2025-01-06', segment: 'MAINBOARD', listingExchanges: ['NSE'], offeringType: 'IPO', priceRangeMax: 127,
};
const stored = { id: 'f1', ipoId: ipo.id, eps: '-6756.84', netWorth: '21.60', profitFy2024: '90.06', totalIncomeFy2024: '227.86' };

vi.mock('@/lib/repositories/ipo-repository', () => ({
  IPORepository: vi.fn().mockImplementation(() => ({ findBySlug: vi.fn(async () => ({ ...ipo })) })),
}));
vi.mock('@/lib/repositories/financial-data-repository', () => ({
  FinancialDataRepository: vi.fn().mockImplementation(() => ({ findByIPO: vi.fn(async () => ({ ...stored })) })),
}));
vi.mock('@ipodhan/shared/repositories/financial-statements-repository', () => ({
  FinancialStatementsRepository: vi.fn().mockImplementation(() => ({ listByIpo: vi.fn(async () => []) })),
}));

describe('/api/ipos/[slug]/financials', () => {
  it('blanks an impossible EPS and a contradicting net worth', async () => {
    const { GET } = await import('@/app/api/ipos/[slug]/financials/route');
    const res = await GET(new NextRequest(`http://localhost/api/ipos/${ipo.slug}/financials`), { params: Promise.resolve({ slug: ipo.slug }) } as never);
    const body = await res.json();
    expect(body.data).toMatchObject({ eps: null, netWorth: null, profitFy2024: '90.06' });
  });
});
