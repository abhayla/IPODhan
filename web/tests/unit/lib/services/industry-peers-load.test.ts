import { describe, it, expect, vi, beforeEach } from 'vitest';

/** Review W1 and W4 of PR 2191: one evidence read for all peers, a cached peer list, and a logged cause. */
const h = vi.hoisted(() => ({
  store: new Map<string, string>(),
  select: vi.fn(),
  evidenceFor: vi.fn(),
  valuation: vi.fn(),
  notConfirmed: vi.fn(),
  warn: vi.fn(),
}));

vi.mock('@/lib/db', () => ({ db: { select: h.select, execute: async () => ({ rows: [] }) }, ipos: {}, listingPerformance: {} }));
vi.mock('@/lib/db/public-ipo-columns', () => ({ PUBLIC_IPO_COLUMNS: {} }));
vi.mock('@/lib/cache/redis-client', () => ({
  getRedisClient: () => ({
    get: async (k: string) => h.store.get(k) ?? null,
    setex: async (k: string, _ttl: number, v: string) => void h.store.set(k, v),
    set: async (k: string, v: string) => void h.store.set(k, v),
  }),
}));
vi.mock('@/lib/logger', () => ({ logger: { warn: h.warn } }));
vi.mock('@/lib/repositories/public-ipo-visibility', () => ({ publicIpoVisible: () => undefined }));
vi.mock('@/lib/services/listing-not-confirmed-rows', () => ({ loadListingNotConfirmedIds: h.notConfirmed }));
vi.mock('@/lib/services/final-figures-read', () => ({ figureEvidenceFor: h.evidenceFor }));
vi.mock('@/lib/services/read-time-valuation', () => ({ readTimeValuationFor: h.valuation }));

import { loadIndustryPeers } from '@/lib/services/industry-peers';

const row = (id: string) => ({
  ipo: { id, slug: id, companyName: id, issueSize: null, priceRangeMin: 53, priceRangeMax: 53, listingDate: '2026-11-05' },
  listing: null,
});
const rowsAre = (rows: unknown[]) =>
  h.select.mockReturnValue({ from: () => ({ leftJoin: () => ({ where: () => ({ orderBy: async () => rows }) }) }) });
const NOW = new Date('2026-12-24T09:00:00Z');

beforeEach(() => {
  h.store.clear();
  vi.clearAllMocks();
  rowsAre([row('self'), row('a'), row('b'), row('c')]);
  h.evidenceFor.mockImplementation(async (_db: unknown, ids: string[]) => new Map(ids.map((id) => [id, `evidence-${id}`])));
  h.valuation.mockResolvedValue({ peRatio: 12 });
  h.notConfirmed.mockResolvedValue(new Set());
});

describe('loadIndustryPeers', () => {
  it('reads the evidence once for all peers and hands each its own', async () => {
    await loadIndustryPeers({ id: 'self', sector: 'Coal' }, NOW);
    expect(h.evidenceFor).toHaveBeenCalledTimes(1);
    expect(h.valuation.mock.calls.map((c) => c[1])).toContain('evidence-b');
  });

  it('serves a second page of the same industry from the cache, each without itself', async () => {
    const first = await loadIndustryPeers({ id: 'self', sector: 'Coal' }, NOW);
    const second = await loadIndustryPeers({ id: 'a', sector: 'Coal' }, NOW);
    expect(h.select).toHaveBeenCalledTimes(1);
    expect(first.map((p) => p.id)).toEqual(['a', 'b', 'c']);
    expect(second.map((p) => p.id)).toEqual(['self', 'b', 'c']);
    expect(second[0].listingDate).toBe('2026-11-05');
  });

  it('logs the cause of a failed read and does not cache it', async () => {
    h.select.mockImplementation(() => {
      throw new Error('query failed', { cause: Object.assign(new Error('too many clients'), { code: '53300' }) });
    });
    expect(await loadIndustryPeers({ id: 'self', sector: 'Coal' }, NOW)).toEqual([]);
    expect(h.warn.mock.calls[0][0]).toMatchObject({ cause: 'too many clients', code: '53300' });
    expect(h.store.size).toBe(0);
  });

  it('neither shows nor caches a list when the figure evidence is unreadable', async () => {
    h.evidenceFor.mockImplementation(async (_db: unknown, ids: string[]) => new Map(ids.map((id) => [id, { unreadable: true }])));
    expect(await loadIndustryPeers({ id: 'self', sector: 'Coal' }, NOW)).toEqual([]);
    expect(h.store.size).toBe(0);
  });

  it('asks the other two reads to fail loudly, so a partial list is never cached', async () => {
    await loadIndustryPeers({ id: 'self', sector: 'Coal' }, NOW);
    expect(h.notConfirmed.mock.calls[0][2]).toBe(true);
    expect(h.valuation.mock.calls[0][2]).toBe(true);
  });
});
