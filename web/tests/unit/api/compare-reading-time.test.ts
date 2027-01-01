/**
 * W10-06: the compare tool's reading time sits only under a total that the reading itself holds.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const findLatest = vi.fn();
const findBySlug = vi.fn();

vi.mock('@/lib/db/index', () => ({ db: {} }));
vi.mock('@/lib/cache/redis-client', () => ({ getRedisClient: () => ({}) }));
vi.mock('@/lib/services/subscription-finality', () => ({ getSubscriptionFinality: async () => ({ state: 'unconfirmed' }) }));
vi.mock('@/lib/repositories/ipo-repository', () => ({ IPORepository: class { findBySlug = findBySlug; } }));
vi.mock('@/lib/repositories/subscription-repository', () => ({ SubscriptionRepository: class { findLatest = findLatest; } }));
vi.mock('@/lib/repositories/financial-data-repository', () => ({ FinancialDataRepository: class { findByIPO = async () => null; } }));
vi.mock('@/lib/repositories/ipo-financials-repository', () => ({ IpoFinancialsRepository: class { findByIPO = async () => null; } }));
vi.mock('@/lib/services/financial-statements-read', () => ({ statementsOf: async () => [] }));
vi.mock('@/lib/services/final-figures-read', () => ({ figureEvidenceOf: async () => ({ documentTypes: [], receipts: [], adminHeld: new Set() }) }));
vi.mock('@/lib/services/read-time-valuation', () => ({ readTimeValuationFor: async () => ({ peRatio: null, peFiscalYear: undefined }) }));

import { POST } from '@/app/api/tools/compare/route';

const READ_AT = '2027-01-01T03:00:00.000Z';

const compare = async (stored: string, reading: Record<string, unknown>) => {
  findBySlug.mockImplementation(async (slug: string) => ({
    id: slug, slug, companyName: slug, status: 'OPEN', offeringType: 'IPO', closeDate: '2099-01-01', subscriptionTotal: stored,
  }));
  findLatest.mockResolvedValue({ id: 'r1', timestamp: READ_AT, ...reading });
  const res = await POST(new NextRequest('http://localhost/api/tools/compare', {
    method: 'POST',
    body: JSON.stringify({ ipoSlugs: ['one', 'two'] }),
    headers: { 'content-type': 'application/json' },
  }));
  return (await res.json()).comparisons[0].subscription;
};

const categories = { qibSubscription: '1.20', niiSubscription: '3.40', retailSubscription: '5.60' };

describe('POST /api/tools/compare: reading time belongs to the total shown', () => {
  beforeEach(() => {
    findBySlug.mockReset();
    findLatest.mockReset();
  });

  it.each([
    ['empty', null, '7.77'],
    ['0.00', '0.00', '8.88'],
  ])('gives no time when the reading total is %s and the IPO column supplies the total', async (_n, total, stored) => {
    const s = await compare(stored, { ...categories, totalSubscription: total });
    expect(s.total).toBe(Number(stored));
    expect(s.asAt).toBeNull();
  });

  it('gives the time when the total shown is the reading total', async () => {
    const s = await compare('7.77', { ...categories, totalSubscription: '2.50' });
    expect(s).toMatchObject({ total: 2.5, asAt: READ_AT });
  });
});
