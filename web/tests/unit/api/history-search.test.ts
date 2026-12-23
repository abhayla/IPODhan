/** /api/ipos/history must hand `search` to the repository: page 2 of a searched list stays searched. */
import { describe, it, expect, vi } from 'vitest';
import { NextRequest } from 'next/server';

const findHistorical = vi.fn().mockResolvedValue({
  data: [],
  meta: { page: 2, limit: 20, total: 0, totalPages: 0, hasNext: false, hasPrev: true },
});

vi.mock('@/lib/db/index', () => ({ db: {} }));
vi.mock('@/lib/cache/redis-client', () => ({ getRedisClient: () => ({}) }));
vi.mock('@/lib/repositories/ipo-repository', () => ({
  IPORepository: vi.fn(function () {
    return { findHistorical };
  }),
}));
vi.mock('@/lib/repositories/listing-performance-repository', () => ({
  ListingPerformanceRepository: vi.fn(function () {
    return { findByIPOIds: async () => [] };
  }),
}));

import { GET } from '@/app/api/ipos/history/route';

describe('GET /api/ipos/history', () => {
  it('passes search together with filter, sort and page', async () => {
    const res = await GET(
      new NextRequest('http://localhost/api/ipos/history?search=tech&performance=Negative&sort=listing_gain&sortOrder=DESC&page=2&limit=20')
    );
    expect(res.status).toBe(200);
    expect(findHistorical).toHaveBeenCalledWith(
      expect.objectContaining({ search: 'tech', performance: 'Negative', sort: 'listing_gain', sortOrder: 'desc', page: 2 })
    );
  });
});
