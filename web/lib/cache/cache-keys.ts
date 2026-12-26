/**
 * Cache Key Generation Utilities
 *
 * Centralized cache key generation for consistency across the application.
 * Follows the pattern: {entity}:{operation}:{identifier}
 */

import crypto from 'crypto';
import { ADMIN_QUEUE_SETUP_KEY, ADMIN_QUEUE_COUNTS_KEY } from '@ipodhan/shared/utils/admin-queue-cache-keys';

/**
 * Cache TTL constants (in seconds)
 */
export const CacheTTL = {
  IPO_LIST: 900, // 15 minutes
  IPO_LISTINGS: 300, // 5 minutes - matches page ISR revalidation
  IPO_DETAIL: 900, // 15 minutes (Story 4.1 requirement)
  IPO_SCORE: 900, // 15 minutes (Story 4.7 requirement)
  SUBSCRIPTION_LATEST: 300, // 5 minutes
  HISTORICAL_DATA: 3600, // 1 hour
  HISTORICAL_IPOS: 86400, // 24 hours (Story 6.1 requirement)
  FINANCIAL_DATA: 1800, // 30 minutes
  IPO_FINANCIALS: 1800, // 30 minutes (Story 4.10 requirement)
  IPO_DETAILS: 1800, // 30 minutes (Story 4.11 requirement)
  DOCUMENTS: 3600, // 1 hour
  LISTING_PERFORMANCE: 600, // 10 minutes
  BROKER_AFFILIATES: 1800, // 30 minutes (Story 5.7 requirement)
  CALENDAR: 86400, // 24 hours - calendar data doesn't change frequently
  REFERENCE: 604800, // 7 days - registrars, holidays, sectors (static data)
  ANCHOR_INVESTOR: 86400, // 24 hours (Story 11.10 requirement)
  REVIEW_SUMMARY: 900, // 15 minutes (Story 11.16 requirement)
  PIPELINE_STEPS: 60, // 1 minute - S-01 per-IPO step ledger / admin grid
  ADMIN_QUEUE: 120, // 2 min - admin queue setup data + counts (OD-136); every admin save drops them at once
  SLUG_REDIRECT: 604800, // 7 days — retired slugs are immutable once written (P3-1, T-278)
  SLUG_REDIRECT_MISS: 120, // 2 min — a miss can flip to a redirect at any time (#170); short-lived to absorb bot slug-scans without a 7-day stale-404 window
} as const;

/** Admin queue (OD-136): the JS-side setup data (rule classes, holds, flagged values, IPO rows). */
export function getAdminQueueSetupKey(): string {
  return ADMIN_QUEUE_SETUP_KEY;
}

/** Admin queue (OD-136): the whole-queue group and reason counts. */
export function getAdminQueueCountsKey(): string {
  return ADMIN_QUEUE_COUNTS_KEY;
}

/** Every admin-queue key; an admin save drops all of them (admin-field-save.ts tableCacheKeys). */
export function adminQueueCacheKeys(): string[] {
  return [getAdminQueueSetupKey(), getAdminQueueCountsKey()];
}

/**
 * Generate cache key for IPO by slug
 */
export function getIPOBySlugKey(slug: string): string {
  return `ipo:slug:${slug}`;
}

/**
 * Item 21 (OD-39, OD-40): the per-IPO provenance map the detail page's
 * "From ..., read ..." lines are built from. Keyed by SLUG, not ipo id, so
 * the end-of-cycle revalidate call -- which carries slugs only -- can drop it
 * in the same step as the page's own key (page-revalidation-service.ts).
 */
export function getIPOProvenanceKey(slug: string): string {
  return `ipo:fieldplan:provenance:${slug}`;
}

/**
 * Generate cache key for IPO detail endpoint (with all relations)
 */
export function getIPODetailKey(slug: string): string {
  return `ipo:detail:${slug}`;
}

/** Retired-slug redirect lookup key: one definition, shared with the writers that must delete it (OD-253). */
export { getSlugRedirectKey } from '@ipodhan/shared/cache/cache-keys';

/**
 * Generate cache key for a slug-fallback negative result (#350) — a slug
 * that resolved via neither exact match, redirect table, normalized-name
 * match, nor a strict fuzzy match. Short-lived (SLUG_REDIRECT_MISS) so a bot
 * scanning random slugs does not repeat the redirect+all-IPOs work on every
 * request, mirroring the #170/#344 miss-caching pattern on getSlugRedirectKey.
 */
export function getSlugFallbackMissKey(slug: string): string {
  return `ipo:slug-fallback-miss:${slug}`;
}

/**
 * Generate cache key for IPO by ID
 */
export function getIPOByIdKey(id: string): string {
  return `ipo:id:${id}`;
}

/**
 * Generate cache key for IPO list with filters
 * Uses MD5 hash of filter object to create unique key
 */
export function getIPOListKey(filters: unknown): string {
  const filterHash = crypto
    .createHash('md5')
    .update(JSON.stringify(filters))
    .digest('hex');
  return `ipo:list:${filterHash}`;
}

/**
 * Generate cache key for IPO search results
 */
export function getIPOSearchKey(query: string): string {
  const queryHash = crypto.createHash('md5').update(query).digest('hex');
  return `ipo:search:${queryHash}`;
}

/**
 * Generate cache key for fuzzy search results
 * ISS-027: Fuzzy matching for IPO lookups
 */
export function getFuzzySearchKey(
  query: string,
  limit: number,
  threshold: number
): string {
  const searchParams = `${query}:${limit}:${threshold}`;
  const queryHash = crypto.createHash('md5').update(searchParams).digest('hex');
  return `ipo:fuzzy:${queryHash}`;
}

/**
 * Generate cache key for latest subscription snapshot
 */
export function getLatestSubscriptionKey(ipoId: string): string {
  return `subscription:latest:${ipoId}`;
}

/**
 * Generate cache key for subscription history
 */
export function getSubscriptionHistoryKey(
  ipoId: string,
  days?: number
): string {
  return `subscription:history:${ipoId}:${days || 'all'}`;
}

/**
 * Generate cache key for financial data
 */
export function getFinancialDataKey(ipoId: string): string {
  return `financial:${ipoId}`;
}

/**
 * Generate cache key for IPO financials (enhanced - Story 4.10)
 */
export function getIpoFinancialsKey(ipoId: string): string {
  return `financials:enhanced:${ipoId}`;
}

/**
 * Generate cache key for IPO details (Story 4.11)
 */
export function getIpoDetailsKey(ipoId: string): string {
  return `details:${ipoId}`;
}

/**
 * Generate cache key for documents
 */
export function getDocumentsKey(ipoId: string): string {
  return `documents:${ipoId}`;
}

/**
 * Generate cache key for listing performance
 */
export function getListingPerformanceKey(ipoId: string): string {
  return `listing:${ipoId}`;
}

/**
 * Generate cache key for IPO score (Story 4.7)
 */
export function getIPOScoreKey(ipoId: string): string {
  return `score:${ipoId}`;
}

/**
 * Get all cache key patterns for IPO invalidation
 *
 * #551: the exact keys are `ipo:id:<id>` and, when a slug is known,
 * `ipo:slug:<slug>` (`getIPOBySlugKey`/`getIPOByIdKey` — what
 * `IPORepository.findBySlug()`/`findById()` actually cache under) PLUS
 * `ipo:detail:<slug>` (`getIPODetailKey`). Nothing populates the last one
 * today, but the admin write path (`web/app/api/admin/ipos/[id]/route.ts`)
 * and `page-revalidation-service.ts` both clear it defensively so a future
 * reader that starts caching under it is never left stale by a helper that
 * forgot about it. Clearing an unpopulated key is a harmless no-op DEL.
 */
export function getIPOInvalidationKeys(ipoId: string, slug?: string): string[] {
  const keys = [
    `ipo:id:${ipoId}`,
    `ipo:list:*`,
    `ipo:search:*`,
    // §9.2 item 23: every other reader cache that holds IPO rows (history 24 h, listings,
    // the fuzzy slug fallback), so a hide or an edit reaches every list at once.
    `ipos:history:*`,
    `ipo:listings:*`,
    `ipo:fuzzy:*`,
    // The scraper's lock cache (FieldProtectionService.isIPOLocked, 1 h): a hidden row is locked.
    `protection:ipo_locked:${ipoId}`,
  ];

  if (slug) {
    keys.push(getIPOBySlugKey(slug));
    keys.push(getIPODetailKey(slug));
  }

  return keys;
}

/**
 * Get all cache key patterns for subscription invalidation
 */
export function getSubscriptionInvalidationKeys(ipoId: string): string[] {
  return [
    `subscription:latest:${ipoId}`,
    `subscription:history:${ipoId}:*`,
  ];
}

/**
 * Get all cache key patterns for IPO score invalidation (Story 4.7)
 */
export function getIPOScoreInvalidationKeys(ipoId: string): string[] {
  return [
    `score:${ipoId}`,
    `ipo:detail:*`, // Invalidate detail pages that include score
  ];
}

/** The database's calendar day (pools run with timezone=UTC), as CURRENT_DATE reads it. */
export function historyCacheDay(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/**
 * Generate cache key for historical IPOs with filters
 * Pattern: ipos:history:{day}:{year}:{sector}:{performance}:{sort}:{sortOrder}:{page}:{limit}
 *
 * The day is part of the key because the list itself depends on it: an IPO enters history when
 * `listing_date < CURRENT_DATE` turns true, at midnight, with no write that could clear a cache.
 * Without the day, a page cached on listing day kept the old list for up to 24 hours (staging,
 * 2026-12-13: total 370 at limit=20, 371 at every other limit).
 */
export function getHistoricalIPOsKey(
  filters: {
    year?: string;
    sector?: string;
    performance?: string;
    sort?: string;
    sortOrder?: string;
    page?: number;
    limit?: number;
  },
  now: Date = new Date()
): string {
  const {
    year = 'All',
    sector = 'All',
    performance = 'All',
    sort = 'listing_date',
    sortOrder = 'desc',
    page = 1,
    limit = 20,
  } = filters;

  return `ipos:history:${historyCacheDay(now)}:${year}:${sector}:${performance}:${sort}:${sortOrder}:${page}:${limit}`;
}

/**
 * Get all cache key patterns for historical IPO invalidation
 * Should be called when scraper updates IPO data
 */
export function getHistoricalIPOInvalidationKeys(): string[] {
  return ['ipos:history:*'];
}

/**
 * Generate cache key for calendar data by category
 */
export function getCalendarKey(category: string): string {
  return `calendar:${category.toLowerCase()}:all`;
}

/**
 * Generate cache key for reference data (registrars, market holidays, sectors)
 */
export function getReferenceKey(type: string): string {
  return `reference:${type}`;
}

/**
 * Generate cache key for peer companies by IPO ID
 */
export function getPeerCompaniesKey(ipoId: string): string {
  return `peers:${ipoId}`;
}

/**
 * Get all cache key patterns for calendar invalidation
 */
export function getCalendarInvalidationKeys(): string[] {
  return ['calendar:*'];
}

/**
 * Get all cache key patterns for peer companies invalidation
 */
export function getPeerCompaniesInvalidationKeys(ipoId: string): string[] {
  return [`peers:${ipoId}`];
}

/**
 * Generate cache key for anchor investors by IPO ID (Story 11.10)
 */
export function getAnchorInvestorKey(ipoId: string): string {
  return `anchor:${ipoId}`;
}

/**
 * Get all cache key patterns for anchor investor invalidation (Story 11.10)
 */
export function getAnchorInvestorInvalidationKeys(ipoId: string): string[] {
  return [`anchor:${ipoId}`];
}

/**
 * Generate cache key for review summary by IPO ID (Story 11.16)
 * Caches the aggregated review summary (average rating, count, distribution)
 */
export function getReviewSummaryKey(ipoId: string): string {
  return `review:summary:${ipoId}`;
}

/**
 * Generate cache key for review list by IPO ID (Story 11.16)
 * Optional limit parameter for different page sizes
 */
export function getReviewListKey(ipoId: string, limit?: number): string {
  return limit ? `reviews:ipo:${ipoId}:${limit}` : `reviews:ipo:${ipoId}`;
}

/**
 * Get all cache key patterns for review invalidation (Story 11.16)
 * Should be called when new reviews are added or updated
 */
export function getReviewInvalidationKeys(ipoId: string): string[] {
  return [
    getReviewSummaryKey(ipoId), // Review summary
    `reviews:ipo:${ipoId}*`, // All review lists for this IPO (with any limit)
    `ipo:slug:*`, // IPO detail pages that include reviews
  ];
}

/**
 * Get all cache key patterns for IPO listings invalidation
 * Should be called when IPO status changes to LISTED or listing data is updated
 */
export function getIPOListingsInvalidationKeys(): string[] {
  return [
    'ipo:listings:*', // All listings caches (MAINBOARD, SME, FPO, all years/pages)
  ];
}

/**
 * The IPO page's "Recently listed in <industry>" rows. Under `ipo:listings:*`, so the listings
 * invalidation purges it too.
 */
export function getIndustryPeersKey(sector: string): string {
  return `ipo:listings:industry-peers:${crypto.createHash('md5').update(sector).digest('hex')}`;
}

/**
 * Generate cache key for a single registrar by id
 */
export function getRegistrarByIdKey(id: string): string {
  return `registrar:${id}`;
}

/**
 * Generate cache key for a single registrar by name
 */
export function getRegistrarByNameKey(name: string): string {
  return `registrar:name:${name}`;
}

/**
 * Generate cache key for the full registrar list
 * T-275: was previously inlined at the call site with no generator/invalidation
 * pair, which is how a poisoned key went undetected and un-invalidatable.
 */
export function getRegistrarAllKey(activeOnly: boolean): string {
  return `registrars:all:${activeOnly ? 'active' : 'all'}`;
}

/**
 * Generate cache key for registrar search results
 */
export function getRegistrarSearchKey(query: string, activeOnly: boolean): string {
  return `registrars:search:${query.toLowerCase()}:${activeOnly ? 'active' : 'all'}`;
}

/**
 * Get all cache key patterns for registrar invalidation (T-275)
 * Should be called whenever registrar rows are inserted, updated, or seeded.
 */
export function getRegistrarInvalidationKeys(id?: string): string[] {
  const keys = ['registrars:*']; // all-list + search-result caches
  if (id) {
    keys.push(getRegistrarByIdKey(id));
    keys.push('registrar:name:*');
  }
  return keys;
}

/**
 * S-01 per-IPO pipeline step ledger keys.
 *
 * Mirrors packages/shared/src/cache/cache-keys.ts, which the shared
 * IpoPipelineStepsRepository reads (this repo keeps two parallel cache-key
 * modules -- see .claude/rules/cache-key-and-ttl-ssot.md). The two MUST stay
 * byte-identical in the key shape they produce.
 */
export function getPipelineStepsByIpoKey(ipoId: string): string {
  return `pipeline:steps:${ipoId}`;
}

export function getPipelineGridKey(stage: string | undefined, limit: number): string {
  return `pipeline:grid:${stage ?? 'active'}:${limit}`;
}

/** Every grid page/stage combination - invalidated as a pattern on any write. */
export const PIPELINE_GRID_KEY_PATTERN = 'pipeline:grid:*';

/**
 * Exact keys to drop when one IPO's ledger changes. Pair with
 * PIPELINE_GRID_KEY_PATTERN, which covers the cross-IPO grid pages.
 */
export function getPipelineInvalidationKeys(ipoId: string): string[] {
  return [getPipelineStepsByIpoKey(ipoId)];
}

/** Selling shareholders by IPO ID. */
export function getSellingShareholdersKey(ipoId: string): string {
  return `ipo:sellers:${ipoId}:sourced`;
}
