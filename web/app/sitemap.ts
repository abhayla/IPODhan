import { isRetiredSlug } from '@/lib/seo/retired-slug';
import path from 'path';
import { MetadataRoute } from 'next';
import { IPORepository } from '@/lib/repositories/ipo-repository';
import { discoverStaticRoutes } from '@/lib/seo/route-discovery';
import * as schema from '@ipodhan/shared/db/schema';
import { GUIDES } from '@/lib/guides/guides-registry';

// Built on request, never at build time: the deploy runs `next build` BEFORE the database migrations, so
// a prerendered copy read the old schema, failed, and was served with no IPO page (C34, C37). Built on
// request it also drops a retired slug without a redeploy (F2); the IPO list itself stays cached in Redis
// for CacheTTL.IPO_LIST by the repository. A failed or empty read throws: a 500 makes a crawler come
// back, while a valid XML without IPO pages tells it they are gone.
export const dynamic = 'force-dynamic';

/**
 * Dynamic sitemap generation for SEO
 *
 * Generates XML sitemap with all public pages:
 * - Every static public page (discovered by walking `app/`, not a
 *   hand-maintained list — P2-4, round-2 review: `/mainboard-ipos`,
 *   `/sme-ipos`, `/ncd`, `/ofs` were live 200s a hardcoded array had
 *   silently dropped)
 * - All IPO detail pages (dynamic from database)
 *
 * Next.js automatically serves this at /sitemap.xml
 */

// Per-route SEO weighting overrides. A route NOT listed here still appears in
// the sitemap (discovered from the filesystem) with the DEFAULT weighting —
// this map only tunes priority/frequency for pages that need it; it does not
// gate inclusion.
const ROUTE_OVERRIDES: Record<string, { changeFrequency: MetadataRoute.Sitemap[number]['changeFrequency']; priority: number }> = {
  '/': { changeFrequency: 'daily', priority: 1.0 },
  '/dashboard': { changeFrequency: 'hourly', priority: 0.9 },
  '/mainboard-ipos': { changeFrequency: 'hourly', priority: 0.9 },
  '/sme-ipos': { changeFrequency: 'hourly', priority: 0.9 },
  '/history': { changeFrequency: 'weekly', priority: 0.8 },
  '/ncd': { changeFrequency: 'daily', priority: 0.7 },
  '/ofs': { changeFrequency: 'daily', priority: 0.7 },
  '/tools/lot-calculator': { changeFrequency: 'weekly', priority: 0.7 },
  '/tools/compare': { changeFrequency: 'weekly', priority: 0.7 },
  '/registrars': { changeFrequency: 'monthly', priority: 0.6 },
  '/market-holidays': { changeFrequency: 'monthly', priority: 0.6 },
};
const DEFAULT_WEIGHT: { changeFrequency: MetadataRoute.Sitemap[number]['changeFrequency']; priority: number } = {
  changeFrequency: 'weekly',
  priority: 0.6,
};

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const baseUrl = process.env.NEXT_PUBLIC_BASE_URL || 'https://ipodhan.com';

  // Fetch all IPOs for dynamic routes
  const { db } = await import('@/lib/db');
  const { getRedisClient } = await import('@/lib/redis-client');
  const redis = getRedisClient();
  const ipoRepository = new IPORepository(db, redis);
  const response = await ipoRepository.findAll({ limit: 1000 });
  let allIPOs = response.data.map((ipo) => ({
    id: ipo.id,
    slug: ipo.slug,
    updatedAt: ipo.updatedAt,
  }));

  // P3-14: a retired/redirected old slug (e.g. `ic-electricals-co-ltd` -> 308)
  // must never appear as a sitemap URL — crawling it just bounces through a
  // redirect. `ipos.slug` is always the CURRENT canonical slug, so this only
  // guards against a slug value that coincides with a recorded `old_slug`
  // held by ANOTHER row (e.g. a not-yet-cleaned-up duplicate row).
  // A redirect row that points at the row itself (its old_slug is that row's
  // own current slug, left behind when a merged row took the dropped slug
  // back) retires nothing: the page answers 200 and stays in the sitemap.
  let redirectTargetByOldSlug = new Map<string, string>();
  try {
    const redirectRows = await db
      .select({ oldSlug: schema.ipoSlugRedirects.oldSlug, ipoId: schema.ipoSlugRedirects.ipoId })
      .from(schema.ipoSlugRedirects);
    redirectTargetByOldSlug = new Map(redirectRows.map((r) => [r.oldSlug, r.ipoId]));
  } catch (error) {
    console.error('Error fetching IPO slug redirects for sitemap:', error);
    // Continue with an empty exclusion set if the redirects table can't be read
  }
  allIPOs = allIPOs.filter((ipo) => !isRetiredSlug(ipo, redirectTargetByOldSlug));
  if (allIPOs.length === 0) {
    throw new Error('Sitemap: the IPO read gave no IPO pages; refusing to publish a sitemap without them');
  }

  const now = new Date();
  const staticRoutes = discoverStaticRoutes(path.join(process.cwd(), 'app'));
  const staticPages: MetadataRoute.Sitemap = staticRoutes.map((route) => {
    const weight = ROUTE_OVERRIDES[route] ?? DEFAULT_WEIGHT;
    return {
      url: route === '/' ? baseUrl : `${baseUrl}${route}`,
      lastModified: now,
      changeFrequency: weight.changeFrequency,
      priority: weight.priority,
    };
  });

  // Dynamic IPO detail pages
  const ipoPages: MetadataRoute.Sitemap = allIPOs.map((ipo) => ({
    url: `${baseUrl}/ipos/${ipo.slug}`,
    lastModified: ipo.updatedAt || new Date(),
    changeFrequency: 'hourly' as const, // IPO data updates frequently
    priority: 0.8,
  }));

  // Guide pages are dynamic routes, so the filesystem walk above cannot see them.
  const guidePages: MetadataRoute.Sitemap = GUIDES.map((guide) => ({
    url: `${baseUrl}/guides/${guide.slug}`,
    lastModified: new Date(`${guide.reviewed}T00:00:00+05:30`),
    changeFrequency: 'monthly' as const,
    priority: 0.7,
  }));

  return [...staticPages, ...guidePages, ...ipoPages];
}
