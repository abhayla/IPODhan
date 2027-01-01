/**
 * IPO Repository
 *
 * Handles all data access operations for IPO entities.
 * Implements cache-aside pattern with Redis for optimized performance.
 */

import { loadListingExchanges } from './listing-price-exchanges';
import { hideNotApplicableFields } from '@/lib/ipo-field-applicability';
import { withServedPrice, withServedPrices } from './served-ipo-price';
import { omitRetiredIpoColumns } from '@/lib/db/retired-ipo-columns';
import { PUBLIC_IPO_COLUMNS } from '@/lib/db/public-ipo-columns';
import { toPublicIpo, toPublicIpoDetails } from '@/lib/db/public-ipo-view';
import { eq, and, or, not, isNotNull, gte, lte, sql, desc, asc, inArray, like, notInArray } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { readerVisibleSubscription } from '@ipodhan/shared/utils/subscription-book';
import type Redis from 'ioredis';
import Fuse from 'fuse.js';
import { SLUG_FALLBACK_MIN_SIMILARITY } from '../config/search';
import { BaseRepository } from './base-repository';
import { withEffectiveAllotmentCheckUrl } from '@ipodhan/shared/utils/registrar-display';
import { servedCurrentQuotes } from '@ipodhan/shared/utils/current-quote';
import { attachHeldCurrentPrices } from '@ipodhan/shared/services/held-current-price';
import { isSecondSiteAnchor } from '@ipodhan/shared/utils/chittorgarh-fill';
import { servedListingDay } from '@ipodhan/shared/utils/listing-day';
import { lastEndedCloseDay, readerStatus } from '@/lib/utils/reader-status';
import { servedGainSql, servedListingGainSql } from './served-gain-sql';
import {
  ipos,
  financialData,
  ipoFinancials,
  ipoDetails,
  documents,
  subscriptions,
  listingPerformance,
  peerCompanies,
  registrars,
  anchorInvestors,
  ipoDemandGraph,
  type ipoStatusEnum,
  type segmentEnum,
  type offeringTypeEnum,
} from '../db';
import * as schema from '@ipodhan/shared/db/schema';
import { REAL_IPO_OFFERING_TYPES } from '@ipodhan/shared/utils/offering-type';
import { IPO_LIST_CACHE_PATTERNS } from '@ipodhan/shared/cache/cache-keys';
import {
  CacheTTL,
  getIPOBySlugKey,
  getIPOByIdKey,
  getIPOListKey,
  getIPOSearchKey,
  getHistoricalIPOsKey,
  historyCacheDay,
  getFuzzySearchKey,
  getSlugRedirectKey,
  getSlugFallbackMissKey,
  getReferenceKey,
} from '../cache/cache-keys';
import { parseNaiveTimestampAsUtc } from '../../../packages/shared/src/db/timezone-config';
import {
  mergeLiveMetrics,
  type LiveMetricsSnapshot,
} from './live-metrics-merge';
import { EntityNotFoundError, DatabaseError } from '../errors/repository-errors';
import { logger } from '../logger';
import { withRetry, trackRetry } from '../db/connection-retry';
import { publicIpoVisible, isIpoHidden } from './public-ipo-visibility';
import type {
  IPO,
  IPOInsert,
  IPOWithRelations,
  IPOFilters,
  PaginatedResponse,
  IIPORepository,
  FinancialData,
  HistoricalIPO,
  HistoricalIPOQueryParams,
} from './types';
import { loadCurrentScores } from '@/lib/services/ipo-current-score';
import { parseScoreRange } from '@/lib/utils/score-utils';
import { loadListingNotConfirmedIds } from '@/lib/services/listing-not-confirmed-rows';

/** Cache-key part for the rows a Listed list leaves out, so a new witness answer is not hidden by the cache. */
const notConfirmedKey = (ids: string[]): string => (ids.length ? `:nc=${ids.join(',')}` : '');

// De-pollution (#6/#8): IPO surfaces show only genuine IPOs. The shared
// REAL_IPO_OFFERING_TYPES predicate is the SSOT; cast once to the column's enum
// tuple type for drizzle's inArray. Non-IPO offerings (OFS/NCD/RIGHTS/…) are
// reached via an EXPLICIT offeringType filter and so bypass this default.
const REAL_IPO_TYPE_FILTER = REAL_IPO_OFFERING_TYPES as unknown as (typeof offeringTypeEnum.enumValues)[number][];

/**
 * Normalize a company name / slug-derived search term for EXACT comparison
 * (#350) — lowercase, collapse anything that isn't a letter or digit to a
 * single space, and trim. Used only for an exact-equality check (rule 2 of
 * findBySlugWithFallback's resolution order), never for scoring — it is
 * deliberately NOT fuzzy, so two different companies with similar words
 * never collide here the way they can in the fuzzy step.
 */
function normalizeCompanyIdentifier(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Requirement 9.3: the row as a reader is told it. The stored status is not changed. */
function asReaderRow<T extends { status: string; closeDate: string | null }>(row: T, upiCutoffTime?: string | null): T {
  const status = readerStatus(row.status, row.closeDate, Date.now(), upiCutoffTime);
  return status === row.status ? row : { ...row, status };
}

/** The SQL form of the same rule with the 17:00 default, which every list uses (OD-220). */
function readerStatusFilter(wanted: string[], endedDay: string) {
  const ended = and(eq(ipos.status, 'OPEN'), isNotNull(ipos.closeDate), lte(ipos.closeDate, endedDay))!;
  const stored = and(
    inArray(ipos.status, wanted as (typeof ipoStatusEnum.enumValues)[number][]),
    not(ended),
  )!;
  return wanted.includes('CLOSED') ? or(stored, ended)! : stored;
}

export class IPORepository extends BaseRepository implements IIPORepository {
  constructor(db: NodePgDatabase<typeof schema>, redis: Redis) {
    super(db, redis);
  }

  /**
   * Newest subscription snapshot per IPO, for the given ids.
   *
   * The live pipeline writes the `subscriptions` time-series; the current-value
   * columns on `ipos` are never written by it. List surfaces have to bridge that
   * themselves — this is the batched, index-backed bridge (one `DISTINCT ON`,
   * covered by idx_subscriptions_ipo_timestamp).
   *
   * Best-effort by design: if either query fails the list still renders, just
   * without the live figures — a missing number is shown as missing, never guessed.
   */
  private async fetchLiveMetricsFor(
    ipoIds: string[]
  ): Promise<Map<string, LiveMetricsSnapshot>> {
    const byIpo = new Map<string, LiveMetricsSnapshot>();
    if (ipoIds.length === 0) return byIpo;

    const idList = sql.join(
      ipoIds.map((id) => sql`${id}::uuid`),
      sql`, `
    );

    // The naive `timestamp` columns are UTC-naive by contract (#28), but a raw
    // `db.execute()` does NOT go through drizzle's column mapper and, in the web
    // runtime, was observed NOT to hit the process-wide pg type-parser either —
    // it came back shifted by the box's +05:30. Read the value as TEXT and parse
    // it with the shared UTC parser so the freshness we publish is the real one.
    const num = (v: unknown): number | null => {
      if (v === null || v === undefined) return null;
      const n = typeof v === 'number' ? v : parseFloat(String(v));
      return Number.isFinite(n) ? n : null;
    };

    const blank = (): LiveMetricsSnapshot => ({
      subscriptionTotal: null,
      subscriptionRetail: null,
      subscriptionQib: null,
      subscriptionHni: null,
      subscriptionTimestamp: null,
    });

    // The whole lookup is advisory: any failure (including a driver that cannot
    // run raw SQL) degrades to "no live figures", never to a broken list.
    let subRows: { rows?: Record<string, unknown>[] };
    try {
      subRows = await this.db
        .execute(
          sql`SELECT DISTINCT ON (ipo_id) ipo_id, total_subscription, retail_subscription,
                     qib_subscription, nii_subscription, "timestamp"::text AS ts_text
              FROM subscriptions WHERE ipo_id IN (${idList}) AND ${readerVisibleSubscription()}
              ORDER BY ipo_id, "timestamp" DESC`
        )
        .catch((error) => {
          logger.warn({ error }, '[IPORepository] live subscription lookup failed (non-fatal)');
          return { rows: [] as Record<string, unknown>[] };
        });
    } catch (error) {
      logger.warn({ error }, '[IPORepository] live metrics lookup unavailable (non-fatal)');
      return byIpo;
    }

    for (const row of (subRows.rows ?? []) as Record<string, unknown>[]) {
      const id = String(row.ipo_id);
      const entry = byIpo.get(id) ?? blank();
      entry.subscriptionTotal = num(row.total_subscription);
      entry.subscriptionRetail = num(row.retail_subscription);
      entry.subscriptionQib = num(row.qib_subscription);
      // `nii_subscription` (non-institutional) is what the `ipos.subscription_hni`
      // column has always meant — HNI is the retail-facing name for the NII book.
      entry.subscriptionHni = num(row.nii_subscription);
      entry.subscriptionTimestamp = parseNaiveTimestampAsUtc((row.ts_text as string | null) ?? null);
      byIpo.set(id, entry);
    }

    return byIpo;
  }

  /**
   * Find all IPOs with optional filters and pagination
   */
  async findAll(filters: IPOFilters = {}): Promise<PaginatedResponse<IPO>> {
    const {
      status,
      segment,
      offeringType,
      sector,
      search,
      scoreRange,
      minIssueSize,
      maxIssueSize,
      openDateFrom,
      openDateTo,
      closeDateFrom,
      closeDateTo,
      listingDateFrom,
      listingDateTo,
      page = 1,
      limit = 20,
      sortBy = 'createdAt',
      sortOrder = 'desc',
      includeHidden = false,
    } = filters;

    // OD-234: the Listed filter holds no row whose listing is not confirmed, in its rows or its counts.
    const listedFilter = Array.isArray(status) ? status.includes('LISTED') : status === 'LISTED';
    const unconfirmed = listedFilter ? [...(await loadListingNotConfirmedIds(this.db))].sort() : [];
    // Requirement 9.3: a status filter matches the status a reader is told, so the key changes with the cut-off.
    // An admin read (includeHidden) filters and shows the stored status.
    const endedDay = status && !includeHidden ? lastEndedCloseDay(Date.now()) : null;
    const cacheKey = getIPOListKey(filters) + notConfirmedKey(unconfirmed) + (endedDay ? `:ended=${endedDay}` : '');

    const result = await this.getFromCache<PaginatedResponse<IPO>>(
      cacheKey,
      async () => {
        try {
          // Build where conditions
          const conditions = [];
          // §9.2 item 23: readers never see a hidden row; only an admin list opts in.
          if (!includeHidden) conditions.push(publicIpoVisible());

          if (unconfirmed.length > 0) conditions.push(notInArray(ipos.id, unconfirmed));

          if (status) {
            const wanted = Array.isArray(status) ? status : [status];
            conditions.push(
              endedDay
                ? readerStatusFilter(wanted, endedDay)
                : inArray(ipos.status, wanted as (typeof ipoStatusEnum.enumValues)[number][]),
            );
          }

          if (segment) {
            if (Array.isArray(segment)) {
              conditions.push(inArray(ipos.segment, segment as (typeof segmentEnum.enumValues)[number][]));
            } else {
              conditions.push(eq(ipos.segment, segment as (typeof segmentEnum.enumValues)[number]));
            }
          }

          if (offeringType) {
            if (Array.isArray(offeringType)) {
              conditions.push(inArray(ipos.offeringType, offeringType as (typeof offeringTypeEnum.enumValues)[number][]));
            } else {
              conditions.push(eq(ipos.offeringType, offeringType as (typeof offeringTypeEnum.enumValues)[number]));
            }
          } else {
            // No explicit offeringType → IPO surfaces default to genuine IPOs only.
            conditions.push(inArray(ipos.offeringType, REAL_IPO_TYPE_FILTER));
          }

          if (sector) {
            conditions.push(eq(ipos.sector, sector));
          }

          if (search) {
            // Search by company name OR sector (case-insensitive, partial match)
            conditions.push(
              sql`(${ipos.companyName} ILIKE ${`%${search}%`} OR ${ipos.sector} ILIKE ${`%${search}%`})`
            );
          }

          if (minIssueSize) {
            conditions.push(gte(ipos.issueSize, minIssueSize.toString()));
          }

          if (maxIssueSize) {
            conditions.push(lte(ipos.issueSize, maxIssueSize.toString()));
          }

          if (openDateFrom) {
            conditions.push(gte(ipos.openDate, openDateFrom.toISOString()));
          }

          if (openDateTo) {
            conditions.push(lte(ipos.openDate, openDateTo.toISOString()));
          }

          if (closeDateFrom) {
            conditions.push(gte(ipos.closeDate, closeDateFrom.toISOString()));
          }

          if (closeDateTo) {
            conditions.push(lte(ipos.closeDate, closeDateTo.toISOString()));
          }

          if (listingDateFrom) {
            conditions.push(gte(ipos.listingDate, listingDateFrom.toISOString()));
          }

          if (listingDateTo) {
            conditions.push(lte(ipos.listingDate, listingDateTo.toISOString()));
          }

          // Story 4.7: Score range filter. The score is worked out from current inputs, never
          // read from a stored row, so the match is made here and passed to SQL as ids.
          const scoreBounds = parseScoreRange(scoreRange);
          if (scoreBounds) {
            const [minScore, maxScore] = scoreBounds;
            const candidates = await this.db
              .select({ id: ipos.id })
              .from(ipos)
              .where(conditions.length > 0 ? and(...conditions) : undefined);
            const inRange = await this.idsWithScoreBetween(candidates.map((c) => c.id), minScore, maxScore);
            conditions.push(inRange.length > 0 ? inArray(ipos.id, inRange) : sql`false`);
          }

          const whereClause =
            conditions.length > 0 ? and(...conditions) : undefined;

          // Get total count
          const [{ count }] = await this.db
            .select({ count: sql<number>`count(*)::int` })
            .from(ipos)
            .where(whereClause);

          // Get paginated data
          const offset = (page - 1) * limit;
          const sortColumn = ipos[sortBy] || ipos.createdAt;
          const orderBy = sortOrder === 'asc' ? asc(sortColumn) : desc(sortColumn);
          // #358: sortColumn is rarely unique (createdAt/listingDate ties are
          // common), so without a secondary key rows sharing the sort value
          // reshuffle between identical requests and across page boundaries.
          // ipos.id is the unique tiebreaker; direction pinned (not tied to
          // sortOrder) so the tiebreak order itself never flips.
          const tiebreakOrder = [orderBy, asc(ipos.id)] as const;

          const results = await this.db
            .select({
              ipo: PUBLIC_IPO_COLUMNS,
            })
            .from(ipos)
            .where(whereClause)
            .orderBy(...tiebreakOrder)
            .limit(limit)
            .offset(offset);

          // Fill the never-written current-value columns (subscription_*) from the live time-series so this list — and the
          // public /api/ipos it backs — stops reporting "no data" for IPOs that
          // demonstrably have data (#89 / T-261). Stored values still win.
          const liveMetrics = await this.fetchLiveMetricsFor(results.map(row => row.ipo.id));

          const currentScores = await loadCurrentScores(this.db, results.map(row => row.ipo.id));

          // Transform results to include ipoScore as a property
          // §9.2 item 18 / §1.11: the list shows each row's applicable fields only, like the detail.
          const data = results.map(row =>
            hideNotApplicableFields(
              mergeLiveMetrics(
                {
                  ...omitRetiredIpoColumns(row.ipo),
                  ipoScore: currentScores.get(row.ipo.id) ?? null,
                },
                liveMetrics.get(row.ipo.id)
              )
            )
          );

          const totalPages = Math.ceil(count / limit);

          return {
            data,
            meta: {
              total: count,
              page,
              limit,
              totalPages,
              hasNext: page < totalPages,
              hasPrev: page > 1,
            },
          };
        } catch (error) {
          throw new DatabaseError('Failed to fetch IPO list', undefined, error);
        }
      },
      CacheTTL.IPO_LIST
    );
    // Mapped after the cache, so a list cached before the cut-off never says open after it.
    if (includeHidden) return result;
    return { ...result, data: await withServedPrices(this.db, this.redis, result.data.map((row) => asReaderRow(row))) };
  }

  /**
   * Find IPO by slug with all relations
   */
  async findBySlug(slug: string, options: { includeHidden?: boolean } = {}): Promise<IPOWithRelations | null> {
    // §9.2 item 23: the cached row is shared by readers and admins; hiding is applied on the way
    // out, so a reader call never returns a hidden row and an admin call (includeHidden) does.
    const row = await this.findBySlugIncludingHidden(slug);
    if (!row || (!options.includeHidden && isIpoHidden(row))) return null;
    const served = toPublicIpo(row);
    // An admin read (includeHidden) keeps the stored status and prices.
    if (options.includeHidden) return served;
    return withServedPrice(asReaderRow(served, row.ipoDetails?.upiCutoffTime), served.listingPerformance, new Date());
  }

  private async findBySlugIncludingHidden(slug: string): Promise<IPOWithRelations | null> {
    const cacheKey = getIPOBySlugKey(slug);

    return this.getFromCache(
      cacheKey,
      async () => {
        try {
          const [ipo] = await this.db
            .select(PUBLIC_IPO_COLUMNS)
            // visibility: raw fetch for the cache, findBySlug drops a hidden row after the cache
            .from(ipos)
            .where(eq(ipos.slug, slug))
            .limit(1);

          if (!ipo) {
            return null;
          }

          // Fetch related data (Story 4.7: added ipoScore, Story 4.10: added ipoFinancials, Story 4.11: added ipoDetails, Story 11.10: added anchorInvestor, Phase 3B: added demandGraph)
          const [
            financials,
            enhancedFinancials,
            details,
            docs,
            subs,
            listing,
            peers,
            registrarData,
            ipoScore,
            anchorInvestor,
            demandGraph,
          ] = await Promise.all([
            this.db
              .select()
              .from(financialData)
              .where(eq(financialData.ipoId, ipo.id))
              .limit(1)
              .then((r) => r[0] || null),
            this.db
              .select()
              .from(ipoFinancials)
              .where(eq(ipoFinancials.ipoId, ipo.id))
              .limit(1)
              .then((r) => r[0] || null),
            this.db
              .select()
              .from(ipoDetails)
              .where(eq(ipoDetails.ipoId, ipo.id))
              .limit(1)
              .then((r) => r[0] || null),
            this.db
              .select()
              .from(documents)
              .where(eq(documents.ipoId, ipo.id))
              // #1395: heap order flips after an UPDATE; keep in step with DocumentRepository.findByIPO.
              .orderBy(
                documents.type,
                documents.sequenceNumber,
                documents.partNumber,
                documents.createdAt,
                documents.id
              ),
            this.db
              .select()
              .from(subscriptions)
              .where(and(eq(subscriptions.ipoId, ipo.id), readerVisibleSubscription()))
              // #358: timestamp ties (bulk-scraped rows at the same instant)
              // reshuffled which 10 rows this "latest" limit returned; id breaks ties.
              .orderBy(desc(subscriptions.timestamp), desc(subscriptions.totalSubscription), desc(subscriptions.id))
              .limit(10),
            this.db
              .select()
              .from(listingPerformance)
              .where(eq(listingPerformance.ipoId, ipo.id))
              .limit(1)
              .then((r) => r[0] || null),
            this.db
              .select()
              .from(peerCompanies)
              .where(eq(peerCompanies.ipoId, ipo.id)),
            ipo.registrarId
              ? this.db
                  .select()
                  .from(registrars)
                  .where(eq(registrars.id, ipo.registrarId))
                  .limit(1)
                  .then((r) => r[0] || null)
              : Promise.resolve(null),
            loadCurrentScores(this.db, [ipo.id]).then((m) => m.get(ipo.id) ?? null),
            this.db
              .select()
              .from(anchorInvestors)
              .where(eq(anchorInvestors.ipoId, ipo.id))
              .limit(1)
              .then((r) => r[0] || null),
            this.db
              .select()
              .from(ipoDemandGraph)
              .where(eq(ipoDemandGraph.ipoId, ipo.id))
              .orderBy(asc(ipoDemandGraph.exchange), asc(ipoDemandGraph.pricePoint)),
          ]);

          // §9.2 item 18 / §1.11: a field the IPO's (possibly corrected) type makes not applicable
          // never reaches a reader; its stored value stays in the column and the audit row.
          return hideNotApplicableFields({
            ...omitRetiredIpoColumns(ipo),
            financialData: financials,
            ipoFinancials: enhancedFinancials, // Story 4.10
            ipoDetails: details, // Story 4.11
            documents: docs,
            subscriptions: subs,
            listingPerformance: listing && (await attachHeldCurrentPrices(this.db, [listing], (r) => r.ipoId))[0],
            peerCompanies: peers,
            // Graceful degrade (T-300): hide the allotment-check CTA when the
            // registrar is inactive or its URL is currently known-dead —
            // never render a link the standing health check has confirmed broken.
            registrarRelation: registrarData ? withEffectiveAllotmentCheckUrl(registrarData) : registrarData,
            ipoScore: ipoScore, // Story 4.7
            anchorInvestor: anchorInvestor && { ...anchorInvestor, fromSecondSite: await this.anchorFromSecondSite(anchorInvestor) }, // Story 11.10
            ipoDemandGraph: demandGraph, // Phase 3B: DemandGraph component
          });
        } catch (error) {
          throw new DatabaseError(
            `Failed to fetch IPO by slug: ${slug}`,
            undefined,
            error
          );
        }
      },
      CacheTTL.IPO_DETAIL
    );
  }

  /** Whether the stored anchor figures are still the second site's (field_sources mark of the checked fill). */
  private async anchorFromSecondSite(row: typeof anchorInvestors.$inferSelect): Promise<boolean> {
    const [prior] = await this.db
      .select({ lineage: schema.fieldSources.dataLineage })
      .from(schema.fieldSources)
      .where(and(
        eq(schema.fieldSources.ipoId, row.ipoId),
        eq(schema.fieldSources.tableName, 'anchor_investors'),
        eq(schema.fieldSources.fieldName, 'row'),
        eq(schema.fieldSources.source, 'CHITTORGARH')
      ))
      .limit(1);
    return isSecondSiteAnchor(row, (prior?.lineage as { value?: string } | null | undefined)?.value);
  }

  /**
   * Find IPO by ID with cache-aside pattern
   */
  async findById(id: string, options: { includeHidden?: boolean } = {}): Promise<IPO | null> {
    // §9.2 item 23: same post-cache rule as findBySlug.
    const row = await this.findByIdIncludingHidden(id);
    if (!row || options.includeHidden) return row;
    if (isIpoHidden(row)) return null;
    return (await withServedPrices(this.db, this.redis, [asReaderRow(row)]))[0];
  }

  private async findByIdIncludingHidden(id: string): Promise<IPO | null> {
    const cacheKey = getIPOByIdKey(id);

    return this.getFromCache(
      cacheKey,
      async () => {
        try {
          const [ipo] = await this.db
            .select(PUBLIC_IPO_COLUMNS)
            // visibility: raw fetch for the cache, findById drops a hidden row after the cache
            .from(ipos)
            .where(eq(ipos.id, id))
            .limit(1);

          return ipo || null;
        } catch (error) {
          throw new DatabaseError(
            `Failed to fetch IPO by ID: ${id}`,
            undefined,
            error
          );
        }
      },
      CacheTTL.IPO_DETAIL
    );
  }

  /**
   * Search IPOs by company name using trigram fuzzy search
   */
  async search(query: string, limit = 10): Promise<IPO[]> {
    const cacheKey = getIPOSearchKey(query);

    const rows = await this.getFromCache<IPO[]>(
      cacheKey,
      async () => {
        try {
          // Use trigram similarity search
          const results = await this.db
            .select(PUBLIC_IPO_COLUMNS)
            .from(ipos)
            .where(and(sql`${ipos.companyName} % ${query}`, publicIpoVisible()))
            // #358: similarity() ties (e.g. two exact-companyName matches)
            // reshuffled the limited result set between requests; id breaks the tie.
            .orderBy(sql`similarity(${ipos.companyName}, ${query}) DESC`, asc(ipos.id))
            .limit(limit);

          return results;
        } catch (error) {
          // Fallback to ILIKE search if trigram fails
          console.warn(
            'Trigram search failed, falling back to ILIKE:',
            error instanceof Error ? error.message : error
          );

          try {
            const results = await this.db
              .select(PUBLIC_IPO_COLUMNS)
              .from(ipos)
              .where(and(like(ipos.companyName, `%${query}%`), publicIpoVisible()))
              .limit(limit);

            return results;
          } catch (fallbackError) {
            throw new DatabaseError(
              `Failed to search IPOs: ${query}`,
              undefined,
              fallbackError
            );
          }
        }
      },
      CacheTTL.IPO_LIST
    );
    return withServedPrices(this.db, this.redis, rows.map((row) => asReaderRow(row)));
  }

  /**
   * Create new IPO
   */
  async create(data: IPOInsert): Promise<IPO> {
    try {
      const [ipo] = await this.db
        .insert(ipos)
        .values(data)
        .returning(PUBLIC_IPO_COLUMNS);

      // Invalidate list cache (including listings cache for new LISTED IPOs)
      for (const pattern of IPO_LIST_CACHE_PATTERNS) await this.deleteCachePattern(pattern);

      return ipo;
    } catch (error) {
      throw new DatabaseError('Failed to create IPO', undefined, error);
    }
  }

  /**
   * Update IPO by ID
   */
  async update(id: string, data: Partial<IPOInsert>): Promise<IPO> {
    try {
      const [ipo] = await this.db
        .update(ipos)
        .set({ ...data, updatedAt: new Date() })
        .where(eq(ipos.id, id))
        .returning(PUBLIC_IPO_COLUMNS);

      if (!ipo) {
        throw new EntityNotFoundError('IPO', id);
      }

      // Invalidate cache (including listings cache for LISTED IPOs)
      await this.invalidateCache(
        [getIPOByIdKey(id), getIPOBySlugKey(ipo.slug)],
        [...IPO_LIST_CACHE_PATTERNS]
      );

      return ipo;
    } catch (error) {
      if (error instanceof EntityNotFoundError) {
        throw error;
      }
      throw new DatabaseError(
        `Failed to update IPO: ${id}`,
        undefined,
        error
      );
    }
  }

  /**
   * Delete IPO by ID
   */
  async delete(id: string): Promise<void> {
    try {
      const [ipo] = await this.db
        .delete(ipos)
        .where(eq(ipos.id, id))
        .returning(PUBLIC_IPO_COLUMNS);

      if (!ipo) {
        throw new EntityNotFoundError('IPO', id);
      }

      // Invalidate cache (including listings cache for LISTED IPOs)
      await this.invalidateCache(
        [getIPOByIdKey(id), getIPOBySlugKey(ipo.slug)],
        [...IPO_LIST_CACHE_PATTERNS]
      );
    } catch (error) {
      if (error instanceof EntityNotFoundError) {
        throw error;
      }
      throw new DatabaseError(
        `Failed to delete IPO: ${id}`,
        undefined,
        error
      );
    }
  }

  /**
   * Find peer IPOs in the same sector with financial data
   * Used for peer comparison on IPO detail page
   */
  async findPeers(
    ipoId: string,
    sector: string | null,
    limit = 8
  ): Promise<Array<IPO & { financialData: FinancialData | null }>> {
    try {
      // If no sector specified, return empty array
      if (!sector) {
        return [];
      }

      // Query IPOs in the same sector, excluding the current IPO
      const peerIpos = await this.db
        .select(PUBLIC_IPO_COLUMNS)
        .from(ipos)
        .where(and(eq(ipos.sector, sector), sql`${ipos.id} != ${ipoId}`, publicIpoVisible()))
        .limit(limit);

      // Fetch financial data for each peer IPO
      const peersWithFinancials = await Promise.all(
        peerIpos.map(async (peer) => {
          const [financial] = await this.db
            .select()
            .from(financialData)
            .where(eq(financialData.ipoId, peer.id))
            .limit(1);

          return {
            ...peer,
            financialData: financial || null,
          };
        })
      );

      return withServedPrices(this.db, this.redis, peersWithFinancials);
    } catch (error) {
      throw new DatabaseError(
        `Failed to fetch peer IPOs for sector: ${sector}`,
        undefined,
        error
      );
    }
  }

  /**
   * Update IPO rating and rationale
   * Used by the rating calculation script to store calculated ratings
   *
   * @param ipoId - IPO ID
   * @param rating - Calculated rating (1-5 stars, 0.5 increments)
   * @param rationale - Human-readable explanation of the rating
   */
  async updateRating(
    ipoId: string,
    rating: number | null,
    rationale: string
  ): Promise<IPO> {
    try {
      const [ipo] = await this.db
        .update(ipos)
        .set({
          rating,
          ratingRationale: rationale,
          updatedAt: new Date(),
        })
        .where(eq(ipos.id, ipoId))
        .returning(PUBLIC_IPO_COLUMNS);

      if (!ipo) {
        throw new EntityNotFoundError('IPO', ipoId);
      }

      // Invalidate cache for this IPO
      await this.invalidateCache(
        [getIPOByIdKey(ipoId), getIPOBySlugKey(ipo.slug)],
        [...IPO_LIST_CACHE_PATTERNS, `ipo:detail:${ipo.slug}`]
      );

      return ipo;
    } catch (error) {
      if (error instanceof EntityNotFoundError) {
        throw error;
      }
      throw new DatabaseError(
        `Failed to update rating for IPO: ${ipoId}`,
        undefined,
        error
      );
    }
  }

  /**
   * Find all IPOs with ipoDetails for calendar view
   * Story 4.12: Extended timeline dates need ipoDetails relation
   * Performance: Added date range filtering to avoid fetching all IPOs
   *
   * @param filters - Category, year, and optional date range filters
   * @returns All IPOs with ipoDetails (no pagination)
   */
  async findAllWithDetails(filters: {
    category: string[];
    year?: number;
    dateFrom?: Date;
    dateTo?: Date;
  }): Promise<Array<IPO & { ipoDetails: typeof ipoDetails.$inferSelect | null }>> {
    try {
      // Build where conditions
      const conditions = [];

      // Calendar views are IPO-only (the route accepts MAINBOARD/SME segments,
      // both offering_type=IPO) — exclude any non-IPO offering that shares a segment.
      conditions.push(inArray(ipos.offeringType, REAL_IPO_TYPE_FILTER));
      conditions.push(publicIpoVisible());

      if (filters.category && filters.category.length > 0) {
        // Map old category to segment
        const segments = filters.category.filter(c => c === 'MAINBOARD' || c === 'SME');
        if (segments.length > 0) {
          conditions.push(inArray(ipos.segment, segments as (typeof segmentEnum.enumValues)[number][]));
        }
      }

      if (filters.year) {
        // Filter by year based on openDate
        conditions.push(
          sql`EXTRACT(YEAR FROM ${ipos.openDate}) = ${filters.year}`
        );
      }

      // Performance optimization: Filter by date range
      // Only include IPOs where ANY of the 7 date fields fall within the target month
      if (filters.dateFrom && filters.dateTo) {
        const dateRangeConditions = [
          and(gte(ipos.openDate, filters.dateFrom.toISOString()), lte(ipos.openDate, filters.dateTo.toISOString())),
          and(gte(ipos.closeDate, filters.dateFrom.toISOString()), lte(ipos.closeDate, filters.dateTo.toISOString())),
          and(gte(ipos.allotmentDate, filters.dateFrom.toISOString()), lte(ipos.allotmentDate, filters.dateTo.toISOString())),
          and(gte(ipos.listingDate, filters.dateFrom.toISOString()), lte(ipos.listingDate, filters.dateTo.toISOString())),
          and(gte(ipoDetails.basisOfAllotmentDate, filters.dateFrom.toISOString()), lte(ipoDetails.basisOfAllotmentDate, filters.dateTo.toISOString())),
          and(gte(ipoDetails.initiationOfRefundsDate, filters.dateFrom.toISOString()), lte(ipoDetails.initiationOfRefundsDate, filters.dateTo.toISOString())),
          and(gte(ipoDetails.creditOfSharesDate, filters.dateFrom.toISOString()), lte(ipoDetails.creditOfSharesDate, filters.dateTo.toISOString())),
        ];
        conditions.push(or(...dateRangeConditions));
      }

      const whereClause =
        conditions.length > 0 ? and(...conditions) : undefined;

      // Fetch IPOs with ipoDetails relation
      const results = await this.db
        .select({
          ipo: PUBLIC_IPO_COLUMNS,
          ipoDetails: ipoDetails,
        })
        .from(ipos)
        .leftJoin(ipoDetails, eq(ipos.id, ipoDetails.ipoId))
        .where(whereClause)
        .orderBy(asc(ipos.openDate));

      // Transform results to include ipoDetails as property
      return withServedPrices(this.db, this.redis, results.map(row => asReaderRow({
        ...row.ipo,
        ipoDetails: row.ipoDetails ? toPublicIpoDetails(row.ipo.segment, row.ipoDetails) : null,
      }, row.ipoDetails?.upiCutoffTime)));
    } catch (error) {
      throw new DatabaseError(
        'Failed to fetch IPOs with details for calendar',
        undefined,
        error
      );
    }
  }

  /** Filter bounds are on the 0-10 scale a reader sees; the current score is held as 0-100. */
  private async idsWithScoreBetween(ids: string[], min: number, max: number): Promise<string[]> {
    const scores = await loadCurrentScores(this.db, ids);
    return [...scores].filter(([, s]) => s.totalScore / 10 >= min && s.totalScore / 10 <= max).map(([id]) => id);
  }

  /**
   * Count IPOs with optional filters
   * Used for getting total count without fetching all data
   *
   * @param filters - Optional filters (same as findAll)
   * @returns Total count of IPOs matching the filters
   */
  async count(filters: Partial<IPOFilters> = {}): Promise<number> {
    try {
      const {
        status,
        segment,
        offeringType,
        sector,
        search,
        scoreRange,
        minIssueSize,
        maxIssueSize,
        openDateFrom,
        openDateTo,
        closeDateFrom,
        closeDateTo,
        listingDateFrom,
        listingDateTo,
        includeHidden = false,
      } = filters;

      // Build where conditions (same logic as findAll)
      const conditions = [];
      if (!includeHidden) conditions.push(publicIpoVisible());

      if (status) {
        if (Array.isArray(status)) {
          conditions.push(inArray(ipos.status, status as (typeof ipoStatusEnum.enumValues)[number][]));
        } else {
          conditions.push(eq(ipos.status, status as (typeof ipoStatusEnum.enumValues)[number]));
        }
      }

      if (segment) {
        if (Array.isArray(segment)) {
          conditions.push(inArray(ipos.segment, segment as (typeof segmentEnum.enumValues)[number][]));
        } else {
          conditions.push(eq(ipos.segment, segment as (typeof segmentEnum.enumValues)[number]));
        }
      }

      if (offeringType) {
        if (Array.isArray(offeringType)) {
          conditions.push(inArray(ipos.offeringType, offeringType as (typeof offeringTypeEnum.enumValues)[number][]));
        } else {
          conditions.push(eq(ipos.offeringType, offeringType as (typeof offeringTypeEnum.enumValues)[number]));
        }
      } else {
        // Mirror findAll's default so pagination totals match the rows returned.
        conditions.push(inArray(ipos.offeringType, REAL_IPO_TYPE_FILTER));
      }

      if (sector) {
        conditions.push(eq(ipos.sector, sector));
      }

      if (search) {
        conditions.push(
          sql`(${ipos.companyName} ILIKE ${`%${search}%`} OR ${ipos.sector} ILIKE ${`%${search}%`})`
        );
      }

      if (minIssueSize) {
        conditions.push(gte(ipos.issueSize, minIssueSize.toString()));
      }

      if (maxIssueSize) {
        conditions.push(lte(ipos.issueSize, maxIssueSize.toString()));
      }

      if (openDateFrom) {
        conditions.push(gte(ipos.openDate, openDateFrom.toISOString()));
      }

      if (openDateTo) {
        conditions.push(lte(ipos.openDate, openDateTo.toISOString()));
      }

      if (closeDateFrom) {
        conditions.push(gte(ipos.closeDate, closeDateFrom.toISOString()));
      }

      if (closeDateTo) {
        conditions.push(lte(ipos.closeDate, closeDateTo.toISOString()));
      }

      if (listingDateFrom) {
        conditions.push(gte(ipos.listingDate, listingDateFrom.toISOString()));
      }

      if (listingDateTo) {
        conditions.push(lte(ipos.listingDate, listingDateTo.toISOString()));
      }

      // Score range filter
      const scoreBounds = parseScoreRange(scoreRange);
      if (scoreBounds) {
        const [minScore, maxScore] = scoreBounds;
        const candidates = await this.db
          .select({ id: ipos.id })
          .from(ipos)
          .where(conditions.length > 0 ? and(...conditions) : undefined);
        const inRange = await this.idsWithScoreBetween(candidates.map((c) => c.id), minScore, maxScore);
        conditions.push(inRange.length > 0 ? inArray(ipos.id, inRange) : sql`false`);
      }

      const whereClause =
        conditions.length > 0 ? and(...conditions) : undefined;

      // Get total count
      const [{ count }] = await this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(ipos)
        .where(whereClause);

      return count;
    } catch (error) {
      throw new DatabaseError('Failed to count IPOs', undefined, error);
    }
  }

  /**
   * Find every distinct, non-empty sector across all IPOs, sorted alphabetically.
   * Backs the dashboard sector filter's option list. Server components call
   * this directly (no HTTP) so the filter's options render in the initial
   * HTML instead of arriving via a client-side fetch after mount.
   *
   * Cached separately from `/api/sectors` (which keeps its own 1h Redis
   * cache at key 'sectors' — untouched here) under CacheTTL.REFERENCE (7d),
   * matching how registrars/holidays are cached as static reference data.
   */
  async findDistinctSectors(): Promise<string[]> {
    return this.getFromCache(
      getReferenceKey('sectors'),
      async () => {
        const result = await this.db
          .selectDistinct({ sector: ipos.sector })
          .from(ipos)
          .where(and(sql`${ipos.sector} IS NOT NULL AND ${ipos.sector} != ''`, publicIpoVisible()))
          .orderBy(ipos.sector);

        return result
          .map((row) => row.sector)
          .filter((sector): sector is string => sector !== null && sector !== '');
      },
      CacheTTL.REFERENCE
    );
  }

  /**
   * Find historical IPOs with filtering, sorting, and computed fields
   * Used for /api/ipos/history endpoint (Story 6.1)
   *
   * Filters:
   * - status: LISTED (fixed)
   * - listing_date: NOT NULL (fixed)
   * - year: Extracted from listing_date (2020-2025, All)
   * - sector: Optional sector filter
   * - performance: Positive/Negative/All based on listing gain
   *
   * Computed fields:
   * - listingGainPercent: ((listing_close - issue_price) / issue_price) * 100
   * - year: EXTRACT(YEAR FROM listing_date)
   *
   * Sorting:
   * - listing_date: Sort by listing date
   * - listing_gain: Sort by listing gain percentage
   * - subscription: Sort by total subscription (requires join)
   */
  async findHistorical(
    filters: HistoricalIPOQueryParams
  ): Promise<PaginatedResponse<HistoricalIPO>> {
    const {
      year,
      sector,
      performance,
      search,
      sort = 'listing_date',
      sortOrder = 'desc',
      page = 1,
      limit = 20,
    } = filters;

    // One clock for the key and the cutoff: the cached list can never belong to another day than its key.
    const now = new Date();
    const cutoffDay = historyCacheDay(now);

    const unconfirmed = [...(await loadListingNotConfirmedIds(this.db))].sort(); // OD-234

    const load = async (): Promise<PaginatedResponse<HistoricalIPO>> => {
        try {
          // Build base conditions: status='LISTED' AND listing_date IS NOT NULL AND listing_date < CURRENT_DATE
          // AND offeringType is a genuine IPO (T-277F checker finding #3). This
          // method drives the Mainboard/SME Performance Trackers; without the
          // REAL_IPO_TYPE_FILTER gate every other IPO surface in this file
          // already applies (lines ~235/768/881/1552), a row reclassified away
          // from 'IPO' (e.g. INVITS via the NON_IPO_TRUST_SHAPE guard) still
          // had status='LISTED' + a listing_date, so it stayed ranked here.
          const conditions = [
            eq(ipos.status, 'LISTED'),
            sql`${ipos.listingDate} IS NOT NULL`,
            sql`${ipos.listingDate} < ${cutoffDay}::date`, // Only past listings, not future dates
            inArray(ipos.offeringType, REAL_IPO_TYPE_FILTER),
            publicIpoVisible(),
          ];

          if (unconfirmed.length > 0) conditions.push(notInArray(ipos.id, unconfirmed));

          // Add year filter (extract year from listing_date)
          if (year && year !== 'All') {
            const yearNum = parseInt(year, 10);
            conditions.push(
              sql`EXTRACT(YEAR FROM ${ipos.listingDate}) = ${yearNum}`
            );
          }

          // Add sector filter
          if (sector) {
            conditions.push(eq(ipos.sector, sector));
          }

          // Add search filter (case-insensitive company name search)
          if (search && search.trim()) {
            conditions.push(
              sql`${ipos.companyName} ILIKE ${`%${search.trim()}%`}`
            );
          }

          // Gain/loss filters in SQL on the gain the page shows, so the total and every page are cut from the filtered list.
          // A blank gain compares as unknown, so it is in neither.
          if (performance === 'Positive') {
            conditions.push(sql`${servedListingGainSql()} > 0`);
          } else if (performance === 'Negative') {
            conditions.push(sql`${servedListingGainSql()} < 0`);
          }

          const whereClause = and(...conditions);

          // Get total count
          const [{ count }] = await this.db
            .select({ count: sql<number>`count(*)::int` })
            .from(ipos)
            .leftJoin(
              listingPerformance,
              eq(ipos.id, listingPerformance.ipoId)
            )
            .where(whereClause);

          // Build the query with computed fields
          const offset = (page - 1) * limit;

          // Determine sort column
          let orderByClause;
          if (sort === 'listing_date') {
            orderByClause =
              sortOrder === 'asc'
                ? asc(ipos.listingDate)
                : desc(ipos.listingDate);
          } else if (sort === 'listing_gain') {
            // Blank gains last both ways: Postgres puts NULLs first on DESC.
            orderByClause =
              sortOrder === 'asc'
                ? sql`${servedListingGainSql()} ASC NULLS LAST`
                : sql`${servedListingGainSql()} DESC NULLS LAST`;
          } else if (sort === 'subscription') {
            // Sort by max total subscription
            // This requires a subquery to get the latest subscription
            orderByClause =
              sortOrder === 'asc'
                ? sql`(SELECT MAX(total_subscription) FROM subscriptions WHERE ipo_id = ${ipos.id} AND ${readerVisibleSubscription()}) ASC NULLS LAST`
                : sql`(SELECT MAX(total_subscription) FROM subscriptions WHERE ipo_id = ${ipos.id} AND ${readerVisibleSubscription()}) DESC NULLS LAST`;
          } else {
            // Default to listing_date desc
            orderByClause = desc(ipos.listingDate);
          }

          // #358: listing_date / listing_gain / subscription all tie often
          // (same-day listings, equal gains, no subscription data). Without a
          // unique secondary key, tied rows reshuffle between identical
          // requests and across the N/N+1 page boundary — the /api/ipos/history
          // cache-poison bisect probe (#357). id is the unique tiebreaker.
          const tiebreakOrder = [orderByClause, asc(ipos.id)] as const;

          // Fetch data with joins
          const results = await this.db
            .select({
              ipo: PUBLIC_IPO_COLUMNS,
              // The listing price (the open) the gain is measured from.
              listingPrice: sql<string | null>`(CASE WHEN ${listingPerformance.listingOpenPrice} > 0 THEN ${listingPerformance.listingPrice} END)`,
              // The day's close (shown as such), only from a row an exchange file backs.
              listingClose: sql<string | null>`(CASE WHEN ${listingPerformance.listingOpenPrice} > 0 THEN ${listingPerformance.listingClosePrice} END)`,
              issuePrice: listingPerformance.issuePrice,
              listingGainPercent: sql<string | null>`${servedListingGainSql()}`,
              subscription: sql<number | null>`(SELECT MAX(total_subscription) FROM subscriptions WHERE ipo_id = ${ipos.id} AND ${readerVisibleSubscription()})`,
            })
            .from(ipos)
            .leftJoin(
              listingPerformance,
              eq(ipos.id, listingPerformance.ipoId)
            )
            .where(whereClause)
            .orderBy(...tiebreakOrder)
            .limit(limit)
            .offset(offset);

          // Transform results to include computed year
          const data = results.map((row) => {
            const year = row.ipo.listingDate
              ? new Date(row.ipo.listingDate).getFullYear()
              : 0;

            return {
              ...row.ipo,
              listingPrice: row.listingPrice === null ? null : Number(row.listingPrice),
              listingClose: row.listingClose === null ? null : Number(row.listingClose),
              issuePrice: row.issuePrice,
              listingGainPercent: row.listingGainPercent
                ? Number(row.listingGainPercent)
                : null,
              subscription: row.subscription ? Number(row.subscription) : null,
              year,
            };
          });

          const totalPages = Math.ceil(count / limit);

          return {
            data,
            meta: {
              total: count,
              page,
              limit,
              totalPages,
              hasNext: page < totalPages,
              hasPrev: page > 1,
            },
          };
        } catch (error) {
          throw new DatabaseError(
            'Failed to fetch historical IPO list',
            undefined,
            error
          );
        }
    };

    // The key has no search term, so a searched list is never stored under (or read from) it.
    // `:sql` keeps a deploy from serving the short pages cached by the old filter for up to a day.
    const list = await (search && search.trim() !== ''
      ? load()
      : this.getFromCache(`${getHistoricalIPOsKey(filters, now)}${notConfirmedKey(unconfirmed)}:sql`, load, CacheTTL.HISTORICAL_IPOS));
    // After the cache: a price ages and a split takes effect while a list sits in it.
    return { ...list, data: await withServedPrices(this.db, this.redis, list.data) };
  }

  /**
   * Look up a retired slug's live redirect target (P3-1, T-278). Returns the
   * CURRENT slug of the IPO it now belongs to, or null if `oldSlug` was never
   * retired. Reads `ipos.slug` fresh at request time so a redirect never goes
   * stale if the target is renamed again later.
   *
   * Guard (T-278F, checker finding #3 round 2): a stale scraper write path can
   * re-mint a NEW live IPO reusing an old, already-redirected slug (observed
   * in prod: 5 rows re-created under a retired slug by a cron cycle that
   * hadn't picked up the P3-1 name-pollution fix yet). A currently-live slug
   * MUST NEVER be shadowed by a redirect row.
   *
   * The live-row check runs UNCACHED and BEFORE the redirect cache is even
   * consulted — round 1 put it inside the `getFromCache` miss callback, which
   * a planted/poisoned `ipo:slug-redirect:*` cache key skips entirely (a
   * cache HIT returns the stored value without ever running the callback).
   * Checker reproduced this: plant the cache key -> 308 on a live slug ->
   * delete the key -> 200 again. Running the guard first makes it impossible
   * to bypass via cache state, by construction, regardless of TTL.
   *
   * The shared writers (merge, unmerge, rename) delete the `ipo:slug-redirect:*`
   * keys of every old slug of an IPO (OD-253), and the live check above runs
   * before the cache, so a cached mapping can never shadow a live slug.
   *
   * MISSES were caching under the 7-day `SLUG_REDIRECT` TTL (#170, T-278C3
   * checker finding): the redirect row is written by a separate process
   * (scraper's duplicate-sweep-job.ts) with no hook into this repo's Redis,
   * so a cached "no redirect yet" result had no invalidation path and could
   * keep 404ing a freshly-renamed IPO's old slug for up to 7 days. Round 2
   * (#170): a MISS is still cached — `findRedirectSlug` runs on EVERY
   * `/ipos/<slug>` request before the existence check
   * (web/app/ipos/[slug]/page.tsx), so never caching it lets a bot scanning
   * random slugs hit Postgres on every request — but under the SHORT
   * `CacheTTL.SLUG_REDIRECT_MISS` (120s), not the 7-day TTL. A FOUND
   * redirect still gets the long TTL — that mapping is genuinely immutable
   * once written. This bypasses `BaseRepository.getFromCache` (which has no
   * per-outcome TTL) and calls `this.redis`/`this.setCache` directly.
   */
  async findRedirectSlug(oldSlug: string): Promise<string | null> {
    const [live] = await withRetry(
      () =>
        this.db
          .select({ id: ipos.id })
          // visibility: slug-redirect holder lookup, a hidden row still owns its slug
          .from(ipos)
          .where(eq(ipos.slug, oldSlug))
          .limit(1),
      {
        maxRetries: 3,
        context: `live-slug guard for: ${oldSlug}`,
        onRetry: trackRetry,
      }
    );
    if (live) return null;

    const cacheKey = getSlugRedirectKey(oldSlug);

    let cached: string | null = null;
    try {
      cached = await this.redis.get(cacheKey);
    } catch (error) {
      console.error(
        `[Cache] Error getting key ${cacheKey}:`,
        error instanceof Error ? error.message : error
      );
    }
    if (cached) {
      // currentSlug is a plain string — no Date fields to revive here.
      return JSON.parse(cached) as string;
    }

    const currentSlug = await withRetry(
      async () => {
        const [row] = await this.db
          .select({ currentSlug: ipos.slug })
          .from(schema.ipoSlugRedirects)
          .innerJoin(ipos, eq(schema.ipoSlugRedirects.ipoId, ipos.id))
          // §9.2 item 23: an old slug never redirects a reader to a hidden row.
          .where(and(eq(schema.ipoSlugRedirects.oldSlug, oldSlug), publicIpoVisible()))
          .limit(1);

        return row?.currentSlug ?? null;
      },
      {
        maxRetries: 3,
        context: `cache-aside query for key: ${cacheKey}`,
        onRetry: trackRetry,
      }
    );

    // A found redirect is genuinely immutable once written -> long TTL. A
    // miss is cached too (round 2, #170), but SHORT-lived: findRedirectSlug
    // runs on every /ipos/<slug> request before the existence check
    // (web/app/ipos/[slug]/page.tsx), so never caching a miss lets a bot
    // scanning random slugs hit Postgres on every single request. 120s caps
    // that Postgres load while staying far short of the old 7-day stale-404
    // window a genuinely renamed IPO could otherwise sit in.
    const ttl = currentSlug ? CacheTTL.SLUG_REDIRECT : CacheTTL.SLUG_REDIRECT_MISS;
    this.setCache(cacheKey, currentSlug, ttl).catch((error) => {
      console.error(
        `[Cache] Error setting key ${cacheKey}:`,
        error instanceof Error ? error.message : error
      );
    });

    return currentSlug;
  }

  /**
   * Find IPO by slug with fallback to fuzzy matching
   * ISS-027: Provides better UX when exact slug match fails
   *
   * #350 (2026-09-07): the fallback used to accept ANY best fuzzy match
   * regardless of how weak the score was, so a slug with no row at all
   * (typo, retired, never-scraped, bot scan) could resolve to a completely
   * unrelated IPO that merely shared a common word ('engineering', 'ltd').
   * Resolution order now is: (1) exact match, (2) the slug-redirect table
   * (a real, admin-recorded rename), (3) an EXACT match on the normalized
   * company name (punctuation/case-only difference from a real row), (4) a
   * fuzzy match gated by a strict, evidence-based similarity floor. Anything
   * that clears none of these returns null (-> 404), and the null is
   * negative-cached (#344's SLUG_REDIRECT_MISS TTL) so a bot scanning
   * random slugs does not repeat the redirect+all-IPOs work on every hit.
   *
   * The API route and the page (`web/app/ipos/[slug]/page.tsx`) both call
   * this one method for their fallback resolution, so they can never diverge.
   *
   * @param slug - IPO slug to search for
   * @param options - Search options
   * @returns IPO with relations if found, null otherwise
   */
  async findBySlugWithFallback(
    slug: string,
    options: {
      enableFuzzy?: boolean;
      similarityThreshold?: number;
    } = {}
  ): Promise<IPOWithRelations | null> {
    const {
      enableFuzzy = true,
      // #350 round 2: SLUG_FALLBACK_MIN_SIMILARITY (search.ts), NOT
      // SEARCH_CONFIG.fuzzyMatch.similarityThreshold — that constant is
      // /api/search's raw Fuse `threshold` (opposite scale, lower=stricter)
      // and sharing it with this fallback's floor caused round 1's defect
      // (raising the slug-fallback floor silently loosened live search).
      similarityThreshold = SLUG_FALLBACK_MIN_SIMILARITY,
    } = options;

    // Try exact match first (uses cache). §9.2 item 23: a HIDDEN exact match stops here — the
    // address is gone (410 at the edge), and the fuzzy tiers below must never hand the reader a
    // neighbouring IPO for it.
    const exactMatch = await this.findBySlug(slug, { includeHidden: true });
    if (exactMatch) {
      if (isIpoHidden(exactMatch)) return null;
      return withServedPrice(asReaderRow(exactMatch, exactMatch.ipoDetails?.upiCutoffTime), exactMatch.listingPerformance, new Date());
    }

    // If exact match fails and fuzzy is disabled, return null
    if (!enableFuzzy) {
      return null;
    }

    // Negative-cache check (#344 pattern): a slug that resolved to nothing
    // in the last SLUG_REDIRECT_MISS window skips straight to null instead
    // of repeating the redirect lookup + all-IPOs fetch on every request.
    const missCacheKey = getSlugFallbackMissKey(slug);
    let cachedMiss: string | null = null;
    try {
      cachedMiss = await this.redis.get(missCacheKey);
    } catch (error) {
      console.error(
        `[Cache] Error getting key ${missCacheKey}:`,
        error instanceof Error ? error.message : error
      );
    }
    if (cachedMiss) {
      return null;
    }

    logger.info({ slug }, '[IPO Repository] Exact slug match failed, trying fallback resolution');

    // 1. The slug-redirect table: a real, admin-recorded rename/merge. This
    // also runs (and is served) on the page via findRedirectSlug for the
    // 308, but calling it again here is a cheap cache hit and is what keeps
    // the API route (which never calls findRedirectSlug on its own) in sync
    // with the page's resolution.
    const redirectSlug = await this.findRedirectSlug(slug);
    if (redirectSlug && redirectSlug !== slug) {
      const redirectTarget = await this.findBySlug(redirectSlug);
      if (redirectTarget) {
        return redirectTarget;
      }
    }

    // Convert slug to search term (remove -ipo suffix and replace hyphens)
    const searchTerm = slug
      .replace(/-ipo$/i, '')
      .replace(/-/g, ' ')
      .toLowerCase();

    // Fetch all IPOs for fuzzy/normalized-name matching (minimal fields)
    const allIPOs = await this.executeQuery(
      'findAllForFuzzyMatch',
      async () => {
        return await this.db.select({
          id: ipos.id,
          companyName: ipos.companyName,
          slug: ipos.slug,
        }).from(ipos).where(publicIpoVisible());
      }
    );

    // 2. Exact match on the normalized company name — catches a slug that
    // differs from the real one only by punctuation/casing, without any of
    // fuzzy matching's risk of a false positive on shared words.
    const normalizedSearchTerm = normalizeCompanyIdentifier(searchTerm);
    const normalizedNameMatch = allIPOs.find(
      (ipo) => normalizeCompanyIdentifier(ipo.companyName) === normalizedSearchTerm
    );
    if (normalizedNameMatch) {
      logger.info(
        { slug, matchedSlug: normalizedNameMatch.slug },
        '[IPO Repository] Resolved via exact normalized company-name match'
      );
      return await this.findBySlug(normalizedNameMatch.slug);
    }

    // 3. Fuzzy match, gated by a strict similarity floor applied to the
    // ACTUAL computed score (not Fuse's own `threshold` option, which can
    // let a weighted multi-key match through above its nominal cutoff —
    // see PR #350's evidence script). Real measured scores: the karamtara/
    // sumax false match (shared word 'engineering' only) scores 0.44 (56%
    // similarity); a genuine one-character-typo pair scores 0.15 (85%
    // similarity). similarityThreshold defaults to 0.85 (max allowed score
    // 0.15) so typo-grade matches pass and shared-word collisions do not.
    const fuse = new Fuse(allIPOs, {
      keys: [
        { name: 'companyName', weight: 0.7 },
        { name: 'slug', weight: 0.3 },
      ],
      threshold: 1, // no internal filtering — we filter explicitly below
      includeScore: true,
    });

    const results = fuse.search(searchTerm);
    const maxAllowedScore = 1 - similarityThreshold;
    const bestMatch = results.find((r) => (r.score ?? 1) <= maxAllowedScore);

    if (!bestMatch) {
      logger.warn(
        { slug, searchTerm, bestCandidateScore: results[0]?.score ?? null },
        '[IPO Repository] No fuzzy match cleared the strict similarity floor'
      );
      await this.cacheSlugFallbackMiss(missCacheKey);
      return null;
    }

    logger.info(
      {
        slug,
        matchedSlug: bestMatch.item.slug,
        companyName: bestMatch.item.companyName,
        score: bestMatch.score,
        similarity: Math.round((1 - (bestMatch.score || 0)) * 100),
      },
      '[IPO Repository] Fuzzy match found'
    );

    // Fetch full IPO details for best match (uses cache)
    const resolved = await this.findBySlug(bestMatch.item.slug);
    if (!resolved) {
      await this.cacheSlugFallbackMiss(missCacheKey);
    }
    return resolved;
  }

  /** Negative-cache a slug that resolved to nothing, per #344/#350 (non-blocking, best-effort). */
  private async cacheSlugFallbackMiss(missCacheKey: string): Promise<void> {
    try {
      await this.setCache(missCacheKey, true, CacheTTL.SLUG_REDIRECT_MISS);
    } catch (error) {
      console.error(
        `[Cache] Error setting key ${missCacheKey}:`,
        error instanceof Error ? error.message : error
      );
    }
  }

  /**
   * Search IPOs by company name using fuzzy matching
   * ISS-027: Returns multiple suggestions with similarity scores
   *
   * @param query - Search query
   * @param options - Search options
   * @returns Array of matching IPOs with similarity scores
   */
  async searchByName(
    query: string,
    options: {
      limit?: number;
      threshold?: number;
    } = {}
  ): Promise<Array<{ ipo: IPO; score: number; similarity: number }>> {
    const { limit = 10, threshold = 0.4 } = options;

    const cacheKey = getFuzzySearchKey(query, limit, threshold);

    const matches = await this.getFromCache<Array<{ ipo: IPO; score: number; similarity: number }>>(
      cacheKey,
      async () => {
        // Fetch all IPOs
        const allIPOs = await this.executeQuery(
          'searchByName',
          async () => {
            return await this.db.select(PUBLIC_IPO_COLUMNS).from(ipos).where(publicIpoVisible());
          }
        );

        // Configure Fuse.js
        const fuse = new Fuse(allIPOs, {
          keys: [
            { name: 'companyName', weight: 0.7 },
            { name: 'slug', weight: 0.3 },
          ],
          threshold: 1 - threshold,
          includeScore: true,
        });

        const results = fuse.search(query);

        return results
          .slice(0, limit)
          .map(result => ({
            ipo: result.item,
            score: result.score || 0,
            similarity: Math.round((1 - (result.score || 0)) * 100),
          }));
      },
      CacheTTL.IPO_LIST // 5 minutes
    );
    const served = await withServedPrices(this.db, this.redis, matches.map((match) => asReaderRow(match.ipo)));
    return matches.map((match, i) => ({ ...match, ipo: served[i] }));
  }

  /**
   * Save demand graph data for an IPO
   * Stores price-wise cumulative demand data from NSE/BSE
   */
  async saveDemandGraph(
    ipoId: string,
    demandData: Array<{
      pricePoint: number | null;
      isCutOff: boolean;
      cumulativeQuantity: number;
      exchange: 'NSE' | 'BSE' | 'BOTH';
      timestamp: string;
    }>
  ): Promise<void> {
    try {
      // Delete existing data for this IPO (keeping only latest snapshot)
      await this.db
        .delete(ipoDemandGraph)
        .where(eq(ipoDemandGraph.ipoId, ipoId));

      // Prepare records for insertion
      const records = demandData.map(entry => ({
        ipoId,
        timestamp: new Date(entry.timestamp),
        pricePoint: entry.pricePoint?.toString() || null,
        isCutOff: entry.isCutOff,
        cumulativeQuantity: entry.cumulativeQuantity,
        exchange: entry.exchange as (typeof schema.exchangeEnum.enumValues)[number],
      }));

      // Insert new data
      if (records.length > 0) {
        await this.db.insert(ipoDemandGraph).values(records);
      }

      // Invalidate related caches
      await this.deleteCache([
        `demand:graph:${ipoId}:all`,
        `demand:graph:${ipoId}:NSE`,
        `demand:graph:${ipoId}:BSE`,
        `demand:graph:${ipoId}:BOTH`,
      ]);

      logger.info({
        ipoId,
        recordCount: records.length,
      }, 'Demand graph data saved successfully');
    } catch (error) {
      throw new DatabaseError(
        `Failed to save demand graph for IPO: ${ipoId}`,
        undefined,
        error
      );
    }
  }

  /**
   * Fetch demand graph data for an IPO
   * Returns price-wise cumulative demand for charting
   */
  async getDemandGraph(
    ipoId: string,
    exchange?: 'NSE' | 'BSE' | 'BOTH'
  ): Promise<Array<{
    id: string;
    ipoId: string;
    timestamp: Date;
    pricePoint: string | null;
    isCutOff: boolean;
    cumulativeQuantity: number;
    exchange: 'NSE' | 'BSE' | 'BOTH';
  }>> {
    const cacheKey = `demand:graph:${ipoId}:${exchange || 'all'}`;

    return this.getFromCache(
      cacheKey,
      async () => {
        try {
          const conditions = [eq(ipoDemandGraph.ipoId, ipoId)];

          if (exchange) {
            conditions.push(eq(ipoDemandGraph.exchange, exchange));
          }

          const results = await this.db
            .select()
            .from(ipoDemandGraph)
            .where(and(...conditions))
            .orderBy(
              asc(ipoDemandGraph.exchange),
              asc(ipoDemandGraph.pricePoint)
            );

          return results;
        } catch (error) {
          throw new DatabaseError(
            `Failed to fetch demand graph for IPO: ${ipoId}`,
            undefined,
            error
          );
        }
      },
      CacheTTL.SUBSCRIPTION_LATEST // 3 minutes for real-time data
    );
  }

  /**
   * Get latest demand graph snapshot for an IPO
   * Returns the most recent demand data
   */
  async getLatestDemandSnapshot(ipoId: string): Promise<{
    timestamp: Date;
    totalCutOffBids: number;
    pricePoints: number;
  } | null> {
    const cacheKey = `demand:snapshot:${ipoId}`;

    return this.getFromCache(
      cacheKey,
      async () => {
        try {
          // Get the latest timestamp
          const latestResult = await this.db
            .select({
              // `MAX()` on a raw sql fragment is not a schema column, so drizzle
              // never runs PgTimestamp.mapFromDriverValue() on it — the driver
              // value comes back as the raw naive-timestamp TEXT (e.g.
              // '2026-09-17 04:42:34'), not a Date, despite the `sql<Date>` type
              // annotation (a compile-time lie only). Reusing that raw text
              // directly as an `eq()` parameter crashed every call (#954): drizzle's
              // PgTimestamp.mapToDriverValue() assumes a Date and calls
              // `.toISOString()` unconditionally, throwing `TypeError: value.toISOString
              // is not a function` for every IPO with demand data. Parse it as UTC
              // explicitly (ist-timezone.md) before reuse, same as the subscription
              // raw-sql timestamps above.
              timestamp: sql<string>`MAX(${ipoDemandGraph.timestamp})`,
            })
            .from(ipoDemandGraph)
            .where(eq(ipoDemandGraph.ipoId, ipoId));

          const rawLatestTimestamp = latestResult[0]?.timestamp ?? null;
          const latestTimestamp = parseNaiveTimestampAsUtc(
            rawLatestTimestamp as unknown as string | null
          );
          if (!latestTimestamp) {
            return null;
          }

          // Get stats for latest snapshot
          const stats = await this.db
            .select({
              totalCutOffBids: sql<number>`SUM(CASE WHEN ${ipoDemandGraph.isCutOff} = true THEN ${ipoDemandGraph.cumulativeQuantity} ELSE 0 END)`,
              pricePoints: sql<number>`COUNT(DISTINCT ${ipoDemandGraph.pricePoint})`,
            })
            .from(ipoDemandGraph)
            .where(
              and(
                eq(ipoDemandGraph.ipoId, ipoId),
                eq(ipoDemandGraph.timestamp, latestTimestamp)
              )
            );

          return {
            timestamp: latestTimestamp,
            totalCutOffBids: Number(stats[0]?.totalCutOffBids || 0),
            pricePoints: Number(stats[0]?.pricePoints || 0),
          };
        } catch (error) {
          throw new DatabaseError(
            `Failed to fetch demand snapshot for IPO: ${ipoId}`,
            undefined,
            error
          );
        }
      },
      CacheTTL.SUBSCRIPTION_LATEST // 3 minutes
    );
  }

  /**
   * Check if demand graph data exists for an IPO
   */
  async hasDemandGraphData(ipoId: string): Promise<boolean> {
    const cacheKey = `demand:exists:${ipoId}`;

    return this.getFromCache(
      cacheKey,
      async () => {
        try {
          const result = await this.db
            .select({ count: sql<number>`COUNT(*)` })
            .from(ipoDemandGraph)
            .where(eq(ipoDemandGraph.ipoId, ipoId));

          return Number(result[0]?.count || 0) > 0;
        } catch (error) {
          logger.error({ ipoId, error }, 'Failed to check demand graph existence');
          return false;
        }
      },
      CacheTTL.IPO_DETAIL // 15 minutes
    );
  }

  /**
   * Find IPO listings with comprehensive performance data
   * Used for /mainboard-ipo-listings, /sme-ipo-listings pages
   *
   * @param filters - Category, year, pagination, and sorting filters
   * @returns Paginated IPO listings with subscription and listing performance data
   */
  async findListings(filters: {
    category?: 'MAINBOARD' | 'SME' | 'FPO' | 'ALL';
    year?: string;
    page?: number;
    limit?: number;
    sortBy?: 'listingDate' | 'listingDayGain' | 'currentGain' | 'issueSize' | 'companyName';
    sortOrder?: 'asc' | 'desc';
  }): Promise<{
    data: Array<{
      id: string;
      companyName: string;
      slug: string;
      segment: string | null;
      offeringType: string | null;
      openDate: string | null;
      closeDate: string | null;
      listingDate: string | null;
      issuePrice: number | null;
      issueSize: number | null;
      lotSize: number | null;
      allotmentDate: string | null;
      subscriptionOverall: number | null;
      subscriptionQIB: number | null;
      subscriptionNII: number | null;
      subscriptionRetail: number | null;
      listingPrice: number | null;
      listingDayClosePrice: number | null;
      listingPriceExchange?: string | null;
      listingCloseExchange?: string | null;
      listingDayGainPercent: number | null;
      currentPriceBSE: number | null;
      currentPriceNSE: number | null;
      currentPriceAsOf: string | null;
      currentPriceBSEAsOf: string | null;
      currentPriceNSEAsOf: string | null;
      currentGainPercent: number | null;
      marketCap: number | null;
    }>;
    pagination: {
      page: number;
      limit: number;
      total: number;
      hasMore: boolean;
    };
    stats: {
      totalIPOs: number;
      avgListingGain: number | null;
      totalGainers: number;
      totalLosers: number;
    };
  }> {
    const {
      category,
      year,
      page = 1,
      limit = 50,
      sortBy = 'listingDate',
      sortOrder = 'desc',
    } = filters;

    const unconfirmed = [...(await loadListingNotConfirmedIds(this.db))].sort(); // OD-234
    const cacheKey = `ipo:listings:${category || 'ALL'}:${year || 'ALL'}:${page}:${limit}:${sortBy}:${sortOrder}${notConfirmedKey(unconfirmed)}`;

    return this.getFromCache(
      cacheKey,
      async () => {
        try {
          // Build where conditions
          const whereConditions = [publicIpoVisible()];

          // Filter by category - map to segment OR offeringType based on category
          if (category && category !== 'ALL') {
            if (category === 'MAINBOARD' || category === 'SME') {
              // MAINBOARD and SME are segments - filter by segment AND offeringType=IPO
              whereConditions.push(eq(ipos.segment, category));
              whereConditions.push(eq(ipos.offeringType, 'IPO'));
            } else {
              // FPO, RIGHTS, NCD are offering types - filter by offeringType
              whereConditions.push(eq(ipos.offeringType, category as (typeof offeringTypeEnum.enumValues)[number]));
            }
          } else {
            // ALL / unspecified → genuine IPOs only (non-IPO offerings have their own surfaces).
            whereConditions.push(inArray(ipos.offeringType, REAL_IPO_TYPE_FILTER));
          }

          // Filter by year
          if (year) {
            const yearNum = parseInt(year, 10);
            whereConditions.push(
              sql`EXTRACT(YEAR FROM ${ipos.listingDate}) = ${yearNum}`
            );
          }

          // Only include listed IPOs
          whereConditions.push(eq(ipos.status, 'LISTED'));

          if (unconfirmed.length > 0) whereConditions.push(notInArray(ipos.id, unconfirmed));

          // Combine conditions
          const whereClause =
            whereConditions.length > 0 ? and(...whereConditions) : undefined;

          // Determine sort order
          const sortOrderFn = sortOrder === 'asc' ? asc : desc;
          let orderByClause;

          switch (sortBy) {
            case 'listingDate':
              orderByClause = sortOrderFn(ipos.listingDate);
              break;
            case 'listingDayGain':
              orderByClause = sql`${servedListingGainSql()} ${sql.raw(sortOrder === 'asc' ? 'ASC' : 'DESC')} NULLS LAST`;
              break;
            case 'currentGain':
              // The gain a reader is served (blank without a fresh quote), blanks last.
              orderByClause = sql`${servedGainSql(new Date())} ${sql.raw(sortOrder === 'asc' ? 'ASC' : 'DESC')} NULLS LAST`;
              break;
            case 'issueSize':
              orderByClause = sortOrderFn(ipos.issueSize);
              break;
            case 'companyName':
              orderByClause = sortOrderFn(ipos.companyName);
              break;
            default:
              orderByClause = desc(ipos.listingDate);
          }

          // #358: listingDate/gain/issueSize/companyName all tie routinely
          // (same-day listings, equal gains, duplicate names); id is the
          // unique secondary key so paginated pages never reshuffle.
          const tiebreakOrder = [orderByClause, asc(ipos.id)] as const;

          // Calculate pagination
          const offset = (page - 1) * limit;

          // Fetch total count
          const countResult = await this.db
            .select({ count: sql<number>`count(*)` })
            .from(ipos)
            .where(whereClause);

          const total = Number(countResult[0]?.count || 0);

          // Fetch IPO listings with related data
          const ipoListings = await this.db
            .select({
              // IPO fields
              id: ipos.id,
              companyName: ipos.companyName,
              slug: ipos.slug,
              segment: ipos.segment,
              offeringType: ipos.offeringType,
              openDate: ipos.openDate,
              closeDate: ipos.closeDate,
              listingDate: ipos.listingDate,
              // #597: PUBLISH THE PRICE THE ISSUE ACTUALLY SOLD AT.
              // This projected `ipos.priceRangeMax` - the price BAND cap - while the
              // very same query already left-joins listing_performance below and takes
              // listingPrice / listingGainPercent / currentPrice from it. Measured on
              // production: MARUTI INTERIOR published 10 (its FACE VALUE) against an
              // issue_price of 55, while the same response's listingGainPercent of 30.73
              // was (71.9 - 55) / 55 - already computed from 55. So the right number was
              // present and ignored.
              //
              // The COALESCE is deliberate and is NOT the #515 trap. For DISPLAY the
              // fallback is correct: an IPO that never listed has no issue price, and its
              // band cap is the best figure available. The trap is about CHECKING - a
              // check comparing against COALESCE(lp.issue_price, i.price_range_max)
              // compares a degenerate row to itself and can never fire, which is why
              // audit-substance-plausibility.mjs keeps its own RAW
              // `lp.issue_price AS authoritative_issue_price` projection. Display
              // prefers; checks compare raw.
              issuePrice: sql<number | null>`coalesce(${listingPerformance.issuePrice}, ${ipos.priceRangeMax})`,
              issueSize: ipos.issueSize,
              lotSize: ipos.lotSize,
              allotmentDate: ipos.allotmentDate,

              // Listing performance fields
              listingPrice: listingPerformance.listingPrice,
              listingOpenPrice: listingPerformance.listingOpenPrice,
              listingClosePrice: listingPerformance.listingClosePrice,
              listingGainPercent: listingPerformance.listingGainPercent,
              currentPrice: listingPerformance.currentPrice,
              currentPriceBSE: listingPerformance.currentPriceBse,
              currentPriceNSE: listingPerformance.currentPriceNse,
              currentPriceBseAsOf: listingPerformance.currentPriceBseAsOf,
              currentPriceNseAsOf: listingPerformance.currentPriceNseAsOf,
              currentGainPercent: listingPerformance.currentGainPercent,
              shareActionExDate: listingPerformance.shareActionExDate,
            })
            .from(ipos)
            .leftJoin(listingPerformance, eq(ipos.id, listingPerformance.ipoId))
            .where(whereClause)
            .orderBy(...tiebreakOrder)
            .limit(limit)
            .offset(offset);

          // Fetch subscription data for these IPOs
          const ipoIds = ipoListings.map((ipo) => ipo.id);

          let subscriptionData: any[] = [];

          if (ipoIds.length > 0) {
            // Fetch latest subscription data for each IPO
            subscriptionData = await this.db
              .select({
                ipoId: subscriptions.ipoId,
                totalSubscription: subscriptions.totalSubscription,
                qibSubscription: subscriptions.qibSubscription,
                niiSubscription: subscriptions.niiSubscription,
                retailSubscription: subscriptions.retailSubscription,
              })
              .from(subscriptions)
              .where(and(inArray(subscriptions.ipoId, ipoIds), readerVisibleSubscription()))
              // #358: the map below keeps the first row per ipoId ("latest wins");
              // timestamp ties reshuffled which row was "first" between requests.
              .orderBy(desc(subscriptions.timestamp), desc(subscriptions.totalSubscription), desc(subscriptions.id));
          }

          // Create maps for quick lookup
          const subscriptionMap = new Map();
          subscriptionData.forEach((sub) => {
            if (!subscriptionMap.has(sub.ipoId)) {
              subscriptionMap.set(sub.ipoId, sub);
            }
          });
          const exchangeOf = await loadListingExchanges(
            this.db,
            ipoListings.filter((r) => r.listingPrice || r.listingClosePrice).map((r) => r.id)
          );

          // Combine data
          const now = new Date();
          const data = (await attachHeldCurrentPrices(this.db, ipoListings, (r) => r.id)).map((raw) => {
            const ipo = servedListingDay(raw);
            const subscription = subscriptionMap.get(ipo.id);
            const quotes = servedCurrentQuotes(
              {
                currentPriceBse: ipo.currentPriceBSE,
                currentPriceNse: ipo.currentPriceNSE,
                currentPriceBseAsOf: ipo.currentPriceBseAsOf,
                currentPriceNseAsOf: ipo.currentPriceNseAsOf,
                currentGainPercent: ipo.currentGainPercent,
                shareActionExDate: ipo.shareActionExDate,
                listingDate: ipo.listingDate,
                heldPrice: ipo.heldPrice,
              },
              now,
            );

            return {
              id: ipo.id,
              companyName: ipo.companyName,
              slug: ipo.slug,
              segment: ipo.segment,
              offeringType: ipo.offeringType,
              openDate: ipo.openDate,
              closeDate: ipo.closeDate,
              listingDate: ipo.listingDate,
              issuePrice: ipo.issuePrice ? Number(ipo.issuePrice) : null,
              issueSize: ipo.issueSize ? Number(ipo.issueSize) : null,
              lotSize: ipo.lotSize,
              allotmentDate: ipo.allotmentDate,

              // Subscription data
              subscriptionOverall: subscription?.totalSubscription
                ? Number(subscription.totalSubscription)
                : null,
              subscriptionQIB: subscription?.qibSubscription
                ? Number(subscription.qibSubscription)
                : null,
              subscriptionNII: subscription?.niiSubscription
                ? Number(subscription.niiSubscription)
                : null,
              subscriptionRetail: subscription?.retailSubscription
                ? Number(subscription.retailSubscription)
                : null,

              // Listing performance
              // Listing price = the opening price on listing day; the close is shown beside it.
              listingPrice: ipo.listingPrice ? Number(ipo.listingPrice) : null,
              listingDayClosePrice: ipo.listingClosePrice ? Number(ipo.listingClosePrice) : null,
              listingPriceExchange: ipo.listingPrice ? exchangeOf(ipo.id, 'listingPrice') : null,
              listingCloseExchange: ipo.listingClosePrice ? exchangeOf(ipo.id, 'listingClosePrice') : null,
              listingDayGainPercent: ipo.listingGainPercent
                ? Number(ipo.listingGainPercent)
                : null,
              currentPriceBSE: quotes.priceBse,
              currentPriceNSE: quotes.priceNse,
              currentPriceAsOf: quotes.asOf,
              currentPriceIsLast: quotes.isLast ?? false,
              currentPriceBSEIsHeld: quotes.priceBseIsHeld ?? false,
              currentPriceNSEIsHeld: quotes.priceNseIsHeld ?? false,
              currentPriceBSEAsOf: quotes.priceBseAsOf,
              currentPriceNSEAsOf: quotes.priceNseAsOf,
              currentGainPercent: quotes.gainPercent,
              // Blank until market cap is computed from shares after issue: issue size x price is not market cap.
              marketCap: null,
            };
          });

          // Calculate stats
          // An IPO with no exchange listing day is left out of the average, not counted as 0%.
          const gains = data
            .map((ipo) => ipo.listingDayGainPercent)
            .filter((gain): gain is number => gain !== null);
          const avgListingGain =
            gains.length > 0 ? gains.reduce((sum, gain) => sum + gain, 0) / gains.length : null;

          const totalGainers = data.filter(
            (ipo) => (ipo.listingDayGainPercent || 0) > 0
          ).length;
          const totalLosers = data.filter(
            (ipo) => (ipo.listingDayGainPercent || 0) < 0
          ).length;

          return {
            data,
            pagination: {
              page,
              limit,
              total,
              hasMore: offset + data.length < total,
            },
            stats: {
              totalIPOs: total,
              avgListingGain,
              totalGainers,
              totalLosers,
            },
          };
        } catch (error) {
          throw new DatabaseError(
            'Failed to fetch IPO listings',
            undefined,
            error
          );
        }
      },
      CacheTTL.IPO_LISTINGS // 5 minutes - matches page ISR revalidation
    );
  }
}
