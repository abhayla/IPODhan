/**
 * Unit tests for the dynamic sitemap generator (T-302 / P3-14, P3-16, F2 rework)
 *
 * P3-14: a retired/redirected slug (an `ipo_slug_redirects.old_slug`) must
 * never be published in the sitemap — crawling it just bounces through a 308.
 * F2 (T-302C checker finding): the `old_slug` filter alone is a no-op against
 * the reported bug if a build-time snapshot is served, because it was taken
 * BEFORE the retirement. The route is therefore built on request.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockFindAll = vi.fn();
const mockSelect = vi.fn();

vi.mock('@/lib/db', () => ({
  db: {
    select: (...args: unknown[]) => mockSelect(...args),
  },
}));

vi.mock('@/lib/redis-client', () => ({
  getRedisClient: () => ({}),
}));

vi.mock('@/lib/repositories/ipo-repository', () => ({
  IPORepository: vi.fn().mockImplementation(() => ({
    findAll: mockFindAll,
  })),
}));

vi.mock('@/lib/seo/route-discovery', () => ({
  discoverStaticRoutes: () => [
    '/',
    '/mainboard-ipos',
    '/sme-ipos',
    '/market-holidays',
  ],
}));

describe('sitemap', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFindAll.mockResolvedValue({
      data: [
        { id: 'ipo-good', slug: 'good-company-ltd', updatedAt: new Date('2025-01-01') },
        { id: 'ipo-stale', slug: 'ic-electricals-co-ltd', updatedAt: new Date('2024-01-01') }, // stale/duplicate row sharing a retired slug
      ],
    });
    mockSelect.mockReturnValue({
      from: vi.fn().mockResolvedValue([{ oldSlug: 'ic-electricals-co-ltd', ipoId: 'ipo-canonical' }]),
    });
  });

  it('P3-14: never publishes a URL for a slug recorded in ipo_slug_redirects.old_slug', async () => {
    const sitemap = (await import('@/app/sitemap')).default;
    const entries = await sitemap();

    const urls = entries.map((e) => e.url);
    expect(urls.some((u) => u.includes('/ipos/ic-electricals-co-ltd'))).toBe(false);
    expect(urls.some((u) => u.includes('/ipos/good-company-ltd'))).toBe(true);
  });

  it('A29: keeps a live page whose own redirect row names its current slug', async () => {
    // Staging 2026-12-14: gulf-lloyds-india-ltd and h-r-hygiene-products-ltd each had a
    // DUPLICATE_MERGE redirect whose old_slug was the surviving row's own slug.
    mockFindAll.mockResolvedValue({
      data: [
        { id: 'ipo-gulf', slug: 'gulf-lloyds-india-ltd', updatedAt: new Date('2026-12-01') },
        { id: 'ipo-stale', slug: 'ic-electricals-co-ltd', updatedAt: new Date('2024-01-01') },
      ],
    });
    mockSelect.mockReturnValue({
      from: vi.fn().mockResolvedValue([
        { oldSlug: 'gulf-lloyds-india-ltd', ipoId: 'ipo-gulf' },
        { oldSlug: 'ic-electricals-co-ltd', ipoId: 'ipo-canonical' },
      ]),
    });

    const sitemap = (await import('@/app/sitemap')).default;
    const urls = (await sitemap()).map((e) => e.url);
    expect(urls.some((u) => u.endsWith('/ipos/gulf-lloyds-india-ltd'))).toBe(true);
    expect(urls.some((u) => u.includes('/ipos/ic-electricals-co-ltd'))).toBe(false);
  });

  it('A29: a slug is retired only when its redirect targets another row', async () => {
    const { isRetiredSlug } = await import('@/lib/seo/retired-slug');
    expect(isRetiredSlug({ id: 'a', slug: 's' }, new Map([['s', 'b']]))).toBe(true);
    expect(isRetiredSlug({ id: 'a', slug: 's' }, new Map([['s', 'a']]))).toBe(false);
    expect(isRetiredSlug({ id: 'a', slug: 's' }, new Map())).toBe(false);
  });

  it('F2: is built on request, never prerendered by `next build` (which runs before migrations)', async () => {
    // C37, 25 Dec 2026: the build-time copy was generated against the pre-migration schema
    // ("column backup_pe does not exist") and served 39 static URLs and no IPO page.
    const sitemapModule = await import('@/app/sitemap');
    expect(sitemapModule.dynamic).toBe('force-dynamic');
  });

  it('a failed IPO read is an error, never a sitemap without IPO pages', async () => {
    mockFindAll.mockRejectedValue(new Error('column "backup_pe" does not exist'));
    const sitemap = (await import('@/app/sitemap')).default;
    await expect(sitemap()).rejects.toThrow('backup_pe');
  });

  it('an empty IPO read is an error, never a sitemap without IPO pages', async () => {
    mockFindAll.mockResolvedValue({ data: [] });
    const sitemap = (await import('@/app/sitemap')).default;
    await expect(sitemap()).rejects.toThrow(/no IPO pages/);
  });

  it('degrades to an empty exclusion set (fails open, not closed) if the redirects table read fails', async () => {
    mockSelect.mockReturnValue({
      from: vi.fn().mockRejectedValue(new Error('db down')),
    });

    const sitemap = (await import('@/app/sitemap')).default;
    const entries = await sitemap();

    const urls = entries.map((e) => e.url);
    // Both known IPOs still appear — a redirects-table outage must not crash
    // sitemap generation, it should just skip the redirect-exclusion pass.
    expect(urls.some((u) => u.includes('/ipos/good-company-ltd'))).toBe(true);
  });
});
