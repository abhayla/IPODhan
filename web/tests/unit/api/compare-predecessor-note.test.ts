/**
 * E-predecessor-figures-note: the compare tool says beside P/E and EPS that their earnings include an earlier business.
 */
import { describe, it, expect, vi } from 'vitest';
import { NextRequest } from 'next/server';

const basis = { predecessorYears: [2024, 2025], combinedYears: [2026], predecessor: 'proprietorship', page: 135 };
const valuation = vi.fn();

vi.mock('@/lib/db/index', () => ({ db: {} }));
vi.mock('@/lib/cache/redis-client', () => ({ getRedisClient: () => ({}) }));
vi.mock('@/lib/repositories/ipo-repository', () => ({
  IPORepository: class {
    findBySlug = async (slug: string) => ({ id: slug, slug, companyName: slug, status: 'UPCOMING', offeringType: 'IPO' });
  },
}));
vi.mock('@/lib/repositories/subscription-repository', () => ({ SubscriptionRepository: class { findLatest = async () => null; } }));
vi.mock('@/lib/repositories/financial-data-repository', () => ({
  FinancialDataRepository: class {
    findByIPO = async (id: string) => (id === 'combined' ? { ipoId: id, kpiPeriods: { entityBasis: basis } } : null);
  },
}));
vi.mock('@/lib/repositories/ipo-financials-repository', () => ({ IpoFinancialsRepository: class { findByIPO = async () => null; } }));
vi.mock('@/lib/services/financial-statements-read', () => ({ statementsOf: async () => [] }));
vi.mock('@/lib/services/final-figures-read', () => ({ figureEvidenceOf: async () => ({ documentTypes: [], receipts: [], adminHeld: new Set() }) }));
vi.mock('@/lib/services/read-time-valuation', () => ({ readTimeValuationFor: () => valuation() }));

import { POST } from '@/app/api/tools/compare/route';

const compare = async () => {
  const res = await POST(new NextRequest('http://localhost/api/tools/compare', {
    method: 'POST',
    body: JSON.stringify({ ipoSlugs: ['combined', 'plain'] }),
    headers: { 'content-type': 'application/json' },
  }));
  return (await res.json()).comparisons as Array<{ entityNote: string | null }>;
};

describe('POST /api/tools/compare: predecessor note', () => {
  it('is sent with a P/E of a combined year, and only for that IPO', async () => {
    valuation.mockResolvedValue({ peRatio: 10.71, peFiscalYear: 2026 });
    const [combined, plain] = await compare();
    expect(combined.entityNote).toContain('FY2026 profit and loss figures combine an earlier proprietorship');
    expect(combined.entityNote).not.toContain('FY2024');
    expect(plain.entityNote).toBeNull();
  });

  it('is not sent when no such figure is shown', async () => {
    valuation.mockResolvedValue({ peRatio: null, peFiscalYear: undefined });
    expect((await compare())[0].entityNote).toBeNull();
  });
});
