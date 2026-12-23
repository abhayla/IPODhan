/**
 * Cache Key Generation Utilities
 *
 * Centralized cache key generation for consistency across the application.
 * Follows the pattern: {entity}:{operation}:{identifier}
 */

import crypto from 'crypto';

/**
 * Cache TTL constants (in seconds)
 */
export const CacheTTL = {
  IPO_LIST: 900, // 15 minutes
  IPO_DETAIL: 900, // 15 minutes (Story 4.1 requirement)
  SUBSCRIPTION_LATEST: 300, // 5 minutes
  GMP_LATEST: 600, // 10 minutes
  HISTORICAL_DATA: 3600, // 1 hour
  HISTORICAL_IPOS: 86400, // 24 hours (Story 6.1 requirement)
  FINANCIAL_DATA: 1800, // 30 minutes
  DOCUMENTS: 3600, // 1 hour
  LISTING_PERFORMANCE: 600, // 10 minutes
  // T-428 WP C-1: filing-field tables. Same 30-minute TTL as FINANCIAL_DATA --
  // these are read on the IPO detail page and written by an infrequent
  // (per-filing) scraper cycle, not a hot real-time path.
  FILING_SCHEMA: 1800, // 30 minutes
  // S-01: per-IPO pipeline step ledger. Short TTL -- the admin grid is a
  // live operational view and every write invalidates it anyway.
  PIPELINE_STEPS: 60, // 1 minute
} as const;

/**
 * Generate cache key for IPO by slug
 */
export function getIPOBySlugKey(slug: string): string {
  return `ipo:slug:${slug}`;
}

/**
 * Generate cache key for IPO detail endpoint (with all relations)
 */
export function getIPODetailKey(slug: string): string {
  return `ipo:detail:${slug}`;
}

/**
 * Cache key for a retired-slug redirect lookup (web `findRedirectSlug`). It stores the target slug, so every
 * write that changes an IPO's slug or redirects must delete it for all of that IPO's old slugs (OD-253).
 */
export function getSlugRedirectKey(oldSlug: string): string {
  return `ipo:slug-redirect:${oldSlug}`;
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
 * Generate cache key for latest GMP record
 */
export function getLatestGMPKey(ipoId: string): string {
  return `gmp:latest:${ipoId}`;
}

/**
 * Generate cache key for GMP history
 */
export function getGMPHistoryKey(ipoId: string, days?: number): string {
  return `gmp:history:${ipoId}:${days || 'all'}`;
}

/**
 * Generate cache key for financial data
 */
export function getFinancialDataKey(ipoId: string): string {
  return `financial:${ipoId}`;
}

/**
 * Generate cache key for documents
 */
export function getDocumentsKey(ipoId: string): string {
  return `documents:${ipoId}`;
}

/** Last day whose NSE corporate action file has been read. */
export function getShareActionCursorKey(): string {
  // :2 walks the files once more: capital reductions before the first walk's end were not read then.
  return 'listing:share-actions:nse-read-through:2';
}

/** The days on which one NSE day file failed to read. */
export function getShareActionFailedDayKey(isoDay: string): string {
  return `listing:share-actions:nse-failed:${isoDay}`;
}

/** End-of-day price history of a listed IPO. */
export function getDailyClosesKey(ipoId: string): string {
  return `listing:closes:${ipoId}`;
}

/**
 * Generate cache key for listing performance
 */
export function getListingPerformanceKey(ipoId: string): string {
  return `listing:${ipoId}`;
}

/**
 * Cache key for an IPO's peer companies. Mirror of `getPeerCompaniesKey` in
 * `web/lib/cache/cache-keys.ts` (the web reader caches under it for 7 days); the scraper's
 * peer writer drops it after every write so a corrected row is not served stale (row A33).
 */
export function getPeerCompaniesKey(ipoId: string): string {
  return `peers:${ipoId}`;
}

/**
 * Get all cache key patterns for IPO invalidation
 *
 * #551: mirrors `web/lib/cache/cache-keys.ts`'s `getIPOInvalidationKeys` byte
 * for byte. Exact keys are `ipo:id:<id>` and, when a slug is known,
 * `ipo:slug:<slug>` (what `IPORepository.findBySlug()`/`findById()` actually
 * cache under) PLUS `ipo:detail:<slug>`, kept for parity with the web admin
 * write path even though nothing populates it today — clearing an
 * unpopulated key is a harmless no-op DEL.
 */
export function getIPOInvalidationKeys(ipoId: string, slug?: string): string[] {
  const keys = [
    `ipo:id:${ipoId}`,
    `ipo:list:*`,
    `ipo:search:*`,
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
 * Get all cache key patterns for GMP invalidation
 */
export function getGMPInvalidationKeys(ipoId: string): string[] {
  return [
    `gmp:latest:${ipoId}`,
    `gmp:history:${ipoId}:*`,
  ];
}

/**
 * Every reader cache that holds a LIST of IPO rows. A write to an `ipos` row can change the
 * membership or the values of all of them, so they are cleared together. Before 2026-12-13 only the
 * first two were cleared here, and a listing date written by the daily closed-row job left the
 * history list (24 h) and the listings cache stale.
 */
export const IPO_LIST_CACHE_PATTERNS: readonly string[] = [
  'ipo:list:*',
  'ipo:search:*',
  'ipos:history:*',
  'ipo:listings:*',
];

/**
 * Generate cache key for historical IPOs with filters
 * Pattern: ipos:history:{day}:{year}:{sector}:{performance}:{sort}:{sortOrder}:{page}:{limit}
 *
 * The UTC day is in the key because the list changes at midnight with no write (an IPO enters
 * history when `listing_date < CURRENT_DATE` turns true). Same shape as web/lib/cache/cache-keys.ts.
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

  return `ipos:history:${now.toISOString().slice(0, 10)}:${year}:${sector}:${performance}:${sort}:${sortOrder}:${page}:${limit}`;
}

/**
 * Get all cache key patterns for historical IPO invalidation
 * Should be called when scraper updates IPO data
 */
export function getHistoricalIPOInvalidationKeys(): string[] {
  return ['ipos:history:*'];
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
 * T-279: mirrors web/lib/cache/cache-keys.ts's registrar generators (T-275)
 * so packages/shared's RegistrarRepository stops inlining these key strings
 * (GitHub #164).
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
 * Get all cache key patterns for registrar invalidation (T-279)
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
 * Pattern: {entity}:{operation}:{identifier}
 */
export function getPipelineStepsByIpoKey(ipoId: string): string {
  return `pipeline:steps:${ipoId}`;
}

export function getPipelineGridKey(stage: string | undefined, limit: number): string {
  return `pipeline:grid:${stage ?? 'active'}:${limit}`;
}

/** Every grid page/stage combination — invalidated as a pattern on any write. */
export const PIPELINE_GRID_KEY_PATTERN = 'pipeline:grid:*';

/**
 * Exact keys to drop when one IPO's ledger changes. Pair with
 * PIPELINE_GRID_KEY_PATTERN, which covers the cross-IPO grid pages.
 */
export function getPipelineInvalidationKeys(ipoId: string): string[] {
  return [getPipelineStepsByIpoKey(ipoId)];
}
