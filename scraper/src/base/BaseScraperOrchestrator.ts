/**
 * Base Scraper Orchestrator - Phase 1 + Phase 2: Data Consolidation + Manual Protection
 *
 * Abstract base class that enforces:
 * - Phase 1: Intelligent multi-source data consolidation with conflict detection
 * - Phase 2: Manual data protection checks for scrapers
 *
 * Uses Template Method pattern to ensure neither protection nor consolidation can be bypassed.
 *
 * @module scraper/src/base/BaseScraperOrchestrator
 * @see docs/08-scraping/PHASE_1_COMPLETION_FINAL.md - Phase 1
 * @see docs/00-admin/MANUAL_DATA_MANAGEMENT_PLAN.md - Phase 2
 * @see web/lib/admin/field-protection-checker.ts - Protection logic
 */

import type {
  IPORepository,
  SubscriptionRepository,
  ScraperLogRepository,
  IPOInsert,
  IPO,
  FieldSourcesRepository,
  DataConflictsRepository
} from '@ipodhan/shared';
// W-145 round 2: the package root re-exports only the INTERFACE; the class has
// its own subpath entry.
import { ListingPerformanceRepository as ListingPerformanceRepositoryClass } from '@ipodhan/shared/repositories/listing-performance-repository';
import {
  db,
  getRedisClient,
  IPORepository as IPORepositoryClass,
  SubscriptionRepository as SubscriptionRepositoryClass,
  ScraperLogRepository as ScraperLogRepositoryClass,
  FieldSourcesRepository as FieldSourcesRepositoryClass,
  DataConflictsRepository as DataConflictsRepositoryClass,
  createFieldProtectionService,
  resolveIpoRow,
  inferBoundVia,
  releaseEndedSourceKeys,
  SOURCE_KEY_NO_WRITE_ERROR_NAMES,
  type FieldProtectionService
} from '@ipodhan/shared';
// Own subpath on purpose: a record scope is plumbing, not a collaborator, so unit tests that
// vi.mock('@ipodhan/shared') still run each record inside a real (empty) lineage scope.
import { withSourceKeyLineage } from '@ipodhan/shared/repositories';
import { statedOfferingType } from '@ipodhan/shared/repositories/ipo-identity-conflicts';
import logger from '../utils/logger.js';
import { upsertIPO, createSubscriptionSnapshot, normalizeCompanyNameForMatching, computeIpoIdentitySlug } from '../services/data-persister.js';
import { ROW_REREAD_FAILED, freshIpoRow } from '../services/fresh-ipo-row.js';
import { refusesOneDayWindow, reportRefusedWindow, withoutRefusedWindow } from '../services/one-day-exchange-window.js';
import { recordDocumentSourceHints } from '../services/data-persister.js';
import { CacheInvalidator } from '../scheduler/cache-invalidator.js';
import { scraperFailureTracker } from '../services/scraper-failure-tracker.js';
import { ScraperMetricsTracker } from '../services/scraper-metrics-tracker.js';
import { AlertingService } from '../services/alerting-service.js';
import type { ScraperSource } from '../services/types.js';
import type { DataConsolidationOrchestrator } from '../services/data-consolidation-orchestrator.js';
import { createConsolidationOrchestrator, createTradingCalendar } from '../services/consolidation-factory.js';
import { FieldExtractionFailuresRepository } from '@ipodhan/shared/repositories';
import { FEATURE_FLAGS } from '../config/feature-flags.js';
import { computeBlankFieldStats, evaluateAndRecordDegradation } from '../services/selector-degradation-monitor.js';
import { isHealthyEmptyRead } from '../services/healthy-empty-read.js';
import { count, inArray } from 'drizzle-orm';
import { ipos } from '@ipodhan/shared/db/schema';
import type Redis from 'ioredis';
import { withFetchProvenance } from '@ipodhan/shared/write-path';
import { defaultSourceUrl } from './source-urls.js';
import { recordScrapedRefusal } from '../services/source-answers.js';

/**
 * Result interface for scraper execution
 */
export interface ScraperResult {
  success: boolean;
  iposProcessed: number;
  /** Rows the source returned, before any skip or rejection. */
  rowsReturned?: number;
  iposInserted: number;
  iposUpdated: number;
  iposFailed: number;
  iposSkipped: number;          // Phase 2: IPOs skipped due to IPO-level lock
  subscriptionsCreated: number;
  subscriptionsSkipped: number;  // Phase 2: Subscriptions skipped
  fieldsProtected: number;       // Phase 2: Individual fields protected
  errors: string[];
  // Phase 1: Data consolidation metrics
  consolidationEnabled?: boolean;
  conflictsDetected?: number;
  fieldsConsolidated?: number;
  avgConsolidationTimeMs?: number;
  /** A run with nothing to do that is not a dead source: no row in scope (E-aggregator-quiet-week) or a confirmed empty list. */
  healthyEmptyRead?: boolean;
}

/**
 * Scraped data structure (generic)
 * Subclasses define their own scraped data shape
 */
export interface ScrapedData<TIPO, TSubscription = any> {
  ipos: TIPO[];
  subscriptions: TSubscription[];
  /** Source reads that failed this run. Rows that arrived are still written. */
  readFailures?: string[];
  /** The source answered with an empty list and our record agrees there is nothing to list. */
  confirmedEmpty?: boolean;
}

/**
 * Abstract Base Scraper Orchestrator
 *
 * **Template Method Pattern:**
 * - `run()` is the template method (orchestrates entire flow)
 * - Subclasses implement abstract methods for scraper-specific logic
 * - Protection checks are final methods (cannot be overridden)
 *
 * **Protection Architecture:**
 * 1. Check IPO-level lock first → Skip entire IPO if locked
 * 2. Check field-level protection → Filter protected fields from update data
 * 3. Log all blocked updates to Redis (7-day retention)
 * 4. Continue with non-protected fields
 *
 * **Usage:**
 * ```typescript
 * class NSEScraperOrchestrator extends BaseScraperOrchestrator<ScrapedIPO> {
 *   getScraperName() { return 'NSE'; }
 *   async scrapeData() { return await scrapeNSEIPOs(); }
 *   validateIPO(ipo) { return validateIPOData(ipo); }
 * }
 *
 * const orchestrator = new NSEScraperOrchestrator();
 * const result = await orchestrator.run();
 * ```
 */
/** Item 7 S1 round 1: how many unmatched live-figure record names one summary line carries. */
const LIVE_UNMATCHED_LOG_CAP = 20;

export abstract class BaseScraperOrchestrator<TIPO, TSubscription = any> {

  // Repositories and services (initialized in run())
  protected ipoRepository!: IPORepository;
  protected subscriptionRepository!: SubscriptionRepository;
  protected scraperLogRepository!: ScraperLogRepository;
  protected cacheInvalidator!: CacheInvalidator;
  protected metricsTracker!: ScraperMetricsTracker;
  protected alertingService!: AlertingService;
  protected fieldProtectionService!: FieldProtectionService;

  // Phase 1: Data consolidation services
  protected fieldSourcesRepository!: FieldSourcesRepository;
  protected dataConflictsRepository!: DataConflictsRepository;
  protected consolidationOrchestrator!: DataConsolidationOrchestrator;

  // T-195: selector-degradation detection
  protected redis!: Redis;

  /**
   * S-02 §5 (due-step scheduler, `ENABLE_DUE_STEP_SCHEDULER`): when set, an
   * IPO is processed ONLY if it already exists with a status in this set —
   * a brand-new IPO (`existingIPO === null`) is also skipped. Lets a
   * status-scoped caller (aggregator refresh restricted to UPCOMING/OPEN,
   * live refresh restricted to OPEN) reuse the SAME orchestrator + the same
   * single write door instead of duplicating scrape logic, per
   * `plan-before-coding.md`'s "smallest existing entry point" guidance.
   * `undefined` (the default) means "no restriction" — today's unfiltered
   * behavior, unchanged.
   */
  protected allowedStatuses?: Set<string>;

  /**
   * OD-187 (tracker B5): statuses in which a brand-new row (no existing match) may be CREATED although
   * `allowedStatuses` would skip it. Existing rows are still judged by `allowedStatuses` alone, so a run with
   * `allowedStatuses = []` and `createMissingStatuses = ['CLOSED']` writes only IPOs the database has never seen.
   */
  protected createMissingStatuses?: Set<string>;

  public allowCreatingStatuses(statuses: readonly string[]): this {
    this.createMissingStatuses = new Set(statuses);
    return this;
  }

  /** Sets the status restriction described on `allowedStatuses` above. Chainable. */
  public restrictToStatuses(statuses: readonly string[]): this {
    this.allowedStatuses = new Set(statuses);
    return this;
  }

  /**
   * Item 7 S1 round 1 (spec docs/design/data-sourcing-pull-model.md §2.1 job
   * table, "Live-figures job": it must "never touch a document, a field plan
   * row, or any static field"). When set, each scraped record is used ONLY to
   * write the live figures (the subscription snapshot) onto an EXISTING row
   * whose stored status is OPEN. It never calls the `ipos` write door
   * (consolidatedUpsertIPO / upsertIPO), never records document-source hints,
   * and never creates a row: a record with no existing match is skipped and
   * named in the run's summary line (the data job owns discovery). `false`
   * (the default) leaves the data job's path exactly as it was.
   */
  protected liveFiguresOnly = false;

  /** Enables the subscription-only mode described on `liveFiguresOnly` above. Chainable. */
  public liveFiguresOnlyMode(): this {
    this.liveFiguresOnly = true;
    return this;
  }

  // Scraper name (e.g., 'NSE', 'BSE', 'MONEYCONTROL')
  protected abstract getScraperName(): ScraperSource;

  /** D48: the URL this source's values are fetched from; web/API writes carry it with the fetch time. A scraper with a more exact endpoint overrides it. */
  protected getSourceUrl(): string {
    return defaultSourceUrl(this.getScraperName());
  }

  // Scraper-specific data fetching logic
  protected abstract scrapeData(): Promise<ScrapedData<TIPO, TSubscription>>;

  // Scraper-specific validation logic (can be sync or async for backward compatibility)
  protected abstract validateIPO(ipo: TIPO): { success: boolean; data?: any; error?: any } | Promise<{ success: boolean; data?: any; error?: any }>;

  // Optional: Subscription validation (not all scrapers have subscriptions)
  protected validateSubscription?(sub: TSubscription): { success: boolean; data?: any; error?: any };

  /**
   * Main orchestration flow (Template Method)
   *
   * **CRITICAL:** This method is NOT overridable. All protection checks
   * are enforced here to prevent bypassing.
   *
   * @returns Promise<ScraperResult> - Execution summary
   */
  public async run(): Promise<ScraperResult> {
    const startTime = Date.now();
    const scraperName = this.getScraperName();

    const result: ScraperResult = {
      success: false,
      iposProcessed: 0,
      iposInserted: 0,
      iposUpdated: 0,
      iposFailed: 0,
      iposSkipped: 0,
      subscriptionsCreated: 0,
      subscriptionsSkipped: 0,
      fieldsProtected: 0,
      errors: [],
      // Phase 1: Consolidation metrics
      consolidationEnabled: FEATURE_FLAGS.ENABLE_DATA_CONSOLIDATION,
      conflictsDetected: 0,
      fieldsConsolidated: 0,
      avgConsolidationTimeMs: 0,
    };

    try {
      logger.info(`${scraperName} scraper orchestrator started (Phase 1 consolidation + Phase 2 protection)`);

      // Initialize repositories and services
      this.initializeServices();

      // Track updated IPO slugs for cache invalidation
      const updatedIPOSlugs: string[] = [];
      // Round-3 H1: rows dropped by the `allowedStatuses` restriction were only
      // visible as a per-row DEBUG line (off in production), so a mis-set
      // restriction silently scraped nothing and looked like a healthy run.
      // One INFO summary line per run makes the skip count visible without a
      // line per row.
      let statusRestrictedSkips = 0;
      // T-484 round 2 (#354): the proof number for #351 — how many brand-new
      // rows the in-scope-new-row path actually created this run.
      let createdUnderRestriction = 0;
      // Item 7 S1 round 1: records the live-figures job could not attach to an
      // existing OPEN row — named (capped), not only counted (signal-ownership R1).
      const liveUnmatched: string[] = [];
      let liveUnmatchedCount = 0;

      // Step 1: Scrape data (subclass-specific)
      const scrapedData = await this.scrapeData();
      result.rowsReturned = scrapedData.ipos.length;
      // D48: every web/API value written below was fetched by the call above, at this time, from this URL.
      const fetchProvenance = { sourceUrl: this.getSourceUrl(), fetchedAt: new Date() }; // app-clock-ok: the time the fetch returned, a provenance note for the log-only gate, never ordered against a database time

      logger.info({
        totalIPOs: scrapedData.ipos.length,
        totalSubscriptions: scrapedData.subscriptions.length
      }, `Scraped data received from ${scraperName}`);

      // OD-85 RELEASE, before any record is matched: keys of ended offerings (WITHDRAWN / DELISTED /
      // LAPSED) and NSE_ISSUE keys N days after listing (NSE_SOURCE_KEY_RELEASE_DAYS, default 30)
      // stop binding. Idempotent; a failure never blocks the run (the read rule also releases a hit
      // on an ended row by itself).
      try {
        const released = await releaseEndedSourceKeys(this.ipoRepository.sourceKeyDb() as never);
        if (released.endedReleased + released.nseReleased > 0) {
          logger.info({ scraperName, ...released }, '[OD-85] source keys released');
        }
      } catch (error) {
        logger.warn({ scraperName, error: (error as Error).message }, '[OD-85] source key release failed (non-fatal)');
      }

      // Step 2: Process each IPO with protection checks
      for (const scrapedIPO of scrapedData.ipos) {
        try {
          // OD-85: one record = one source-key lineage scope (field_sources.data_lineage.sourceKeyIds).
          const processResult = await withFetchProvenance(fetchProvenance, () => withSourceKeyLineage(() => this.processIPO(
            scrapedIPO,
            scrapedData.subscriptions,
            result
          )));

          if (processResult.slug) {
            updatedIPOSlugs.push(processResult.slug);
          }

          // Update result counters
          result.iposProcessed += processResult.processed ? 1 : 0;
          result.iposSkipped += processResult.skipped ? 1 : 0;
          statusRestrictedSkips += processResult.statusRestricted ? 1 : 0;
          createdUnderRestriction += processResult.createdUnderRestriction ? 1 : 0;
          if (processResult.liveUnmatched) {
            liveUnmatchedCount++;
            if (liveUnmatched.length < LIVE_UNMATCHED_LOG_CAP) liveUnmatched.push(processResult.liveUnmatched);
          }
          result.iposInserted += processResult.inserted ? 1 : 0;
          result.iposUpdated += processResult.updated ? 1 : 0;
          result.iposFailed += processResult.failed ? 1 : 0;
          result.fieldsProtected += processResult.fieldsProtected;
          result.subscriptionsCreated += processResult.subscriptionCreated ? 1 : 0;
          result.subscriptionsSkipped += processResult.subscriptionSkipped ? 1 : 0;

        } catch (error) {
          const errorMsg = error instanceof Error ? error.message : String(error);
          logger.error(
            { scraperName, error: errorMsg },
            'Failed to process IPO'
          );
          result.iposFailed++;
          result.errors.push(`Processing error: ${errorMsg}`);
        }
      }

      let inScopeDbCount: number | null = null;
      if (this.allowedStatuses && this.allowedStatuses.size > 0) {
        try {
          const [row] = await db.select({ c: count() }).from(ipos).where(inArray(ipos.status, [...this.allowedStatuses] as never));
          inScopeDbCount = row ? Number(row.c) : 0;
        } catch (error) {
          logger.warn({ scraperName, error: error instanceof Error ? error.message : String(error) }, 'In-scope IPO count failed (non-fatal): run is not counted as a healthy empty read');
        }
      }
      result.healthyEmptyRead = scrapedData.confirmedEmpty === true || isHealthyEmptyRead({
        statusRestricted: !!this.allowedStatuses,
        inScopeDbCount,
        scrapedRows: scrapedData.ipos.length,
        statusRestrictedSkips,
        iposProcessed: result.iposProcessed,
        iposFailed: result.iposFailed,
        errorCount: result.errors.length,
      });

      // Round-3 H1: one line per run, not per row.
      if (this.allowedStatuses) {
        logger.info(
          {
            scraperName,
            allowedStatuses: [...this.allowedStatuses],
            createMissingStatuses: [...(this.createMissingStatuses ?? [])],
            statusRestrictedSkips,
            healthyEmptyRead: result.healthyEmptyRead,
            inScopeDbCount,
            createdUnderRestriction,
            scrapedRows: scrapedData.ipos.length,
          },
          'Status restriction active (due-step scheduler) — rows outside the allowed statuses were skipped before the write door'
        );
      }

      if (this.liveFiguresOnly) {
        logger.info(
          {
            scraperName,
            liveFiguresOnly: true,
            scrapedRows: scrapedData.ipos.length,
            subscriptionsCreated: result.subscriptionsCreated,
            unmatchedCount: liveUnmatchedCount,
            unmatched: liveUnmatched,
            unmatchedTruncated: liveUnmatchedCount > liveUnmatched.length,
          },
          'Live-figures-only run — no ipos write, no document hint, no new row; records with no existing OPEN row were skipped (the data job owns discovery)'
        );
      }

      // Step 3: Comprehensive cache invalidation
      if (updatedIPOSlugs.length > 0) {
        await this.cacheInvalidator.invalidateAfterScrape(scraperName, updatedIPOSlugs);
      }

      // T-195: selector-degradation detection — compute this scrape's
      // row-count + blank-field-rate sample from the RAW scraped records
      // (before consolidation/protection filtering, so a source that starts
      // returning mostly-blank rows is caught even when field protection
      // would otherwise mask it downstream) and compare against the 7-day
      // rolling baseline. Best-effort, non-fatal — never allowed to fail the
      // scrape itself (non-fatal-side-effects.md).
      // A confirmed empty list is a quiet day, not a broken selector; it also stays
      // out of the baseline so quiet days do not teach it that zero rows is normal.
      try {
        if (!(scrapedData.confirmedEmpty && scrapedData.ipos.length === 0)) {
          const sample = computeBlankFieldStats(scrapedData.ipos as unknown as Array<Record<string, unknown>>);
          await evaluateAndRecordDegradation(this.redis, scraperName, sample);
        }
      } catch (error) {
        logger.warn(
          { scraperName, error: error instanceof Error ? error.message : String(error) },
          'Selector-degradation check failed (non-fatal)'
        );
      }

      const duration = Date.now() - startTime;
      // Honest success semantics (T-228). The old rule was
      // `iposFailed < iposProcessed`, which reported a source that scraped a
      // legitimately EMPTY list (0 processed, 0 failed, no errors) as a
      // FAILURE - the whole cycle then exited 1 with errorCount=0 and an empty
      // errors[], i.e. a failure nobody could diagnose. A run is successful
      // when nothing actually failed: no per-IPO failures and no recorded
      // errors. A partial failure (some IPOs failed) is now honestly a
      // failure rather than being masked by the majority succeeding.
      const readFailure = scrapedData.readFailures?.length
        ? new Error(`${scraperName} read failed: ${scrapedData.readFailures.join('; ')}`)
        : null;
      if (readFailure) result.errors.push(readFailure.message);
      result.success = result.iposFailed === 0 && result.errors.length === 0;

      if (readFailure) {
        await this.logFailure(readFailure, result, duration);
      } else {
        await this.logSuccess(result, duration);
      }

      // Log completion with Phase 1 + Phase 2 metrics
      const logData: any = {
        ...result,
        duration,
      };

      if (FEATURE_FLAGS.ENABLE_DATA_CONSOLIDATION) {
        logData.phase1Metrics = {
          consolidationEnabled: result.consolidationEnabled,
          conflictsDetected: result.conflictsDetected,
          fieldsConsolidated: result.fieldsConsolidated,
          avgConsolidationTimeMs: result.avgConsolidationTimeMs?.toFixed(2),
        };
      }

      logger.info(logData, `${scraperName} scraper orchestrator completed (Phase 1 + Phase 2 integrated)`);

      return result;

    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error);
      const errorStack = error instanceof Error ? error.stack : undefined;
      const duration = Date.now() - startTime;

      logger.error({ error: errorMsg, duration }, `${scraperName} scraper orchestrator failed`);

      result.success = false;
      result.errors.push(`Orchestrator error: ${errorMsg}`);

      // Record failure and handle fallback
      await this.logFailure(error, result, duration, errorStack);

      return result;
    }
  }

  /**
   * Process a single IPO with protection checks
   *
   * **Protection Flow:**
   * 1. Validate IPO data
   * 2. Check IPO-level lock (scraper_locked)
   * 3. Filter protected fields
   * 4. Upsert filtered data
   * 5. Process subscription if applicable
   *
   * @param scrapedIPO - Raw scraped IPO data
   * @param subscriptions - All scraped subscriptions
   * @param result - Result object to update
   * @returns Processing result with counters
   */
  /**
   * The single writer of the document-discovery source hints, called from EVERY
   * exit of `processIPO` that resolves an IPO id.
   *
   * Non-fatal by discipline (non-fatal-side-effects.md): bookkeeping must never
   * fail a scrape. Routed through data-persister, which validates the host —
   * nothing is written to `ipos` from here.
   */
  private async recordVerifierHint(
    ipoId: string | undefined | null,
    validatedIPO: unknown
  ): Promise<void> {
    const verifierUrl = (validatedIPO as { verifierUrl?: string } | null)?.verifierUrl;
    if (!ipoId || !verifierUrl) return;
    try {
      await recordDocumentSourceHints(this.ipoRepository, ipoId, { verifierUrl });
    } catch (error) {
      logger.warn(
        { ipoId, error: error instanceof Error ? error.message : String(error) },
        'Failed to record verifier URL (non-fatal)'
      );
    }
  }

  private async processIPO(
    scrapedIPO: TIPO,
    subscriptions: TSubscription[],
    result: ScraperResult
  ): Promise<{
    slug: string | null;
    processed: boolean;
    skipped: boolean;
    /** Round-3 H1: skipped specifically by the `allowedStatuses` restriction (counted per run). */
    statusRestricted: boolean;
    /** T-484 round 2 (#354): a brand-new row created by the in-scope-new-row path (counted per run — proof number for #351). */
    createdUnderRestriction: boolean;
    /** Item 7 S1 round 1: company name of a record the live-figures-only run could not attach to an existing OPEN row. */
    liveUnmatched: string | null;
    inserted: boolean;
    updated: boolean;
    failed: boolean;
    fieldsProtected: number;
    subscriptionCreated: boolean;
    subscriptionSkipped: boolean;
  }> {
    const scraperName = this.getScraperName();
    const processResult = {
      slug: null as string | null,
      processed: false,
      skipped: false,
      statusRestricted: false,
      createdUnderRestriction: false,
      liveUnmatched: null as string | null,
      inserted: false,
      updated: false,
      failed: false,
      fieldsProtected: 0,
      subscriptionCreated: false,
      subscriptionSkipped: false,
    };

    // Step 1: Validate IPO data (support both sync and async validators)
    const validationResult = this.validateIPO(scrapedIPO);
    const validation = validationResult instanceof Promise ? await validationResult : validationResult;

    if (!validation.success) {
      // P2-2 (T-287): an "expected" rejection (the Non-IPO Shape Guard doing
      // its job on a known InvIT/REIT/scrip-code row) is a skip, not a
      // failure — it must not flip `result.success` false or inflate
      // `result.errors`, which is what made every cycle's health signal
      // useless despite nothing actually being broken.
      const expected = (validation.error as any)?.expected === true;
      logger.warn(
        {
          scraperName,
          companyName: (scrapedIPO as any).companyName,
          errors: validation.error?.issues,
          expected,
        },
        expected ? 'IPO rejected by expected guard, skipping' : 'IPO validation failed, skipping'
      );
      if (expected) {
        processResult.skipped = true;
      } else {
        result.errors.push(`Validation failed for ${(scrapedIPO as any).companyName}`);
        processResult.failed = true;
      }
      return processResult;
    }

    const validatedIPO = validation.data!;
    // T-478 round 3 (item 3): the SAME suffixed-slug computation upsertIPO
    // uses for an explicit-OFS insert, so tier 4 (slug) can also find an
    // already-created OFS row on a repeat scrape.
    const slug = computeIpoIdentitySlug(validatedIPO as any);
    processResult.slug = slug;

    // Step 2: Resolve identity ONCE per request (T-307, write-path hardening
    // Phase 1). `resolveIpoRow` is the single source of truth for "which row
    // is this?" — key-first (isin -> symbol), then normalized-name -> slug ->
    // fuzzy (T-318, IDENT). The row resolved here is passed straight down to
    // the write (Step 5) so the guard and the write can no longer disagree
    // (docs/architecture/write-path-hardening.md §1.4, §2(a) step 1 — closes
    // the T-287F3 divergence that T-293 reopened by adding a fuzzy tier to
    // the write path only). T-318: this is the LIVE scraper write path (the
    // guard every real-time NSE/BSE/Chittorgarh scrape goes through) — it
    // MUST thread isin/symbol so the key-first tiers actually fire here, not
    // only in the secondary backfill scripts.
    const normalizedName = normalizeCompanyNameForMatching(validatedIPO.companyName);
    const sourceKeys = (validatedIPO as any).sourceKeys ?? null;
    let existingIPO: IPO | null;
    try {
    existingIPO = await resolveIpoRow(this.ipoRepository, {
      companyName: validatedIPO.companyName,
      normalizedName,
      slug,
      // OD-34 step 1 (§2.3.3.2): the CIN binds before every other identifier.
      cin: validatedIPO.cin ?? null,
      isin: validatedIPO.isin,
      symbol: validatedIPO.symbol,
      openDate: validatedIPO.openDate ?? null,
      closeDate: validatedIPO.closeDate ?? null,
      priceRangeMin: validatedIPO.priceRangeMin ?? null,
      priceRangeMax: validatedIPO.priceRangeMax ?? null,
      segment: validatedIPO.segment ?? null,
      // T-478 round 3: the OFS/IPO identity guard applies ONLY when the
      // source explicitly classified this row (offeringTypeExplicit) — a
      // defaulted 'IPO' (every non-OFS-endpoint source) must pass undefined
      // here so a re-scrape of a legacy OFS row still resolves to it
      // (legacy behavior), instead of declining every tier and colliding on
      // create.
      offeringType: statedOfferingType(validatedIPO as any),
      detectedOfferingType: validatedIPO.offeringType ?? null,
      // OD-85 (§2.3.3.2): the record's own source numbers, tried before every other step.
      sourceKeys,
    }) as IPO | null;
    // OD-85 write rule: a record that bound to an existing row records its keys now, in one
    // transaction, BEFORE the row is written — the bind is what the key records.
    if (existingIPO && sourceKeys && sourceKeys.length > 0) {
      // OD-83 + OD-120: a bind that supersedes an older key is a relaunch; it clears admin values.
      const { bindSourceKeysClearingOnRelaunch } = await import('../services/relaunch-clear.js');
      await bindSourceKeysClearingOnRelaunch(this.ipoRepository as never, existingIPO.id, sourceKeys, {
        boundVia: inferBoundVia(validatedIPO as any, existingIPO as any),
        boundBy: `scraper:${scraperName}`,
      });
    }
    } catch (error) {
      // OD-85 / OD-68: a held record, a duplicate-key report and a SUPERSEDED key all mean
      // "write nothing for this record this cycle" — a decision, not a failure.
      if (SOURCE_KEY_NO_WRITE_ERROR_NAMES.has((error as { name?: string })?.name ?? '')) {
        logger.warn(
          { scraperName, companyName: validatedIPO.companyName, reason: (error as Error).name, detail: (error as Error).message },
          '[OD-85] record writes nothing this cycle'
        );
        processResult.skipped = true;
        return processResult;
      }
      throw error;
    }
    const ipoId = existingIPO?.id;

    // Item 7 S1 round 1: the live-figures job writes the subscription snapshot
    // and nothing else — it returns here, before the status gate that may
    // create a row and before every `ipos` write and document hint below.
    if (this.liveFiguresOnly) {
      if (!existingIPO) {
        processResult.skipped = true;
        processResult.liveUnmatched = String(validatedIPO.companyName);
        return processResult;
      }
      if (existingIPO.status !== 'OPEN' || (this.allowedStatuses && !this.allowedStatuses.has(existingIPO.status))) {
        processResult.skipped = true;
        processResult.statusRestricted = true;
        return processResult;
      }
      if (await this.fieldProtectionService.isIPOLocked(existingIPO.id)) {
        logger.warn(
          { scraperName, companyName: validatedIPO.companyName, ipoId: existingIPO.id },
          'IPO is locked - skipping live figures'
        );
        processResult.skipped = true;
        return processResult;
      }
      processResult.slug = existingIPO.slug ?? slug;
      processResult.processed = true;
      await this.writeSubscriptionSnapshot(existingIPO.id, existingIPO.id, 'OPEN', validatedIPO, subscriptions, processResult);
      return processResult;
    }

    // S-02 §5 (T-484, #351 — see docs/reviews/failure-classes.md row
    // "status-restricted aggregator run drops a name discovery hasn't
    // reached yet" for the full RCA): an EXISTING row still skips on its own
    // stored status; a brand-new row (no existing match) is in-scope exactly
    // when its OWN validated status (the value the write path would
    // persist) falls inside allowedStatuses — the S-02 intent is "never
    // touch out-of-scope rows", not "never discover new rows".
    if (this.allowedStatuses) {
      if (existingIPO) {
        if (!this.allowedStatuses.has(existingIPO.status)) {
          logger.debug(
            { scraperName, companyName: validatedIPO.companyName, status: existingIPO.status },
            'IPO outside allowedStatuses restriction - skipping (due-step scheduler)'
          );
          processResult.skipped = true;
          processResult.statusRestricted = true;
          return processResult;
        }
      } else {
        const incomingStatus = (validatedIPO as any).status as string | undefined;
        if (!incomingStatus || !(this.allowedStatuses.has(incomingStatus) || this.createMissingStatuses?.has(incomingStatus))) {
          logger.debug(
            { scraperName, companyName: validatedIPO.companyName, status: incomingStatus ?? 'NEW' },
            'IPO outside allowedStatuses restriction - skipping (due-step scheduler)'
          );
          processResult.skipped = true;
          processResult.statusRestricted = true;
          return processResult;
        }
        processResult.createdUnderRestriction = true;
      }
    }

    // Step 3: PROTECTION CHECK - IPO-level lock
    if (ipoId && await this.fieldProtectionService.isIPOLocked(ipoId)) {
      logger.warn(
        { scraperName, companyName: validatedIPO.companyName, ipoId },
        'IPO is locked - skipping entire IPO update'
      );
      processResult.skipped = true;
      return processResult;
    }

    // Step 4: PROTECTION CHECK - Field-level filtering
    let filteredIPOData = validatedIPO;

    if (ipoId) {
      // E-utazzo-dates-conflict: judged before the filter below, which drops admin-held dates and would
      // leave the status read off a refused one-day window to be written on its own.
      let judgedIPO = validatedIPO;
      const judgedSource = scraperName === 'NSE' || scraperName === 'BSE' || scraperName === 'CHITTORGARH';
      const storedRow = judgedSource ? await freshIpoRow(this.ipoRepository, existingIPO) : null;
      if (refusesOneDayWindow(scraperName, validatedIPO, storedRow)) {
        reportRefusedWindow(scraperName, validatedIPO, storedRow!);
        judgedIPO = withoutRefusedWindow(validatedIPO);
        filteredIPOData = judgedIPO;
      }

      // Filter protected fields from the update data
      const originalFieldCount = Object.keys(judgedIPO).length;

      // FIX: Access .filtered property from the result
      const filterResult = await this.fieldProtectionService.filterProtectedFields(
        ipoId,
        'ipos',
        judgedIPO,
        scraperName
      );
      filteredIPOData = filterResult.filtered as typeof validatedIPO;

      const filteredFieldCount = Object.keys(filteredIPOData).length;
      const protectedCount = originalFieldCount - filteredFieldCount;

      if (protectedCount > 0) {
        logger.info(
          {
            scraperName,
            companyName: validatedIPO.companyName,
            ipoId,
            protectedCount,
            originalCount: originalFieldCount,
            filteredCount: filteredFieldCount
          },
          `Filtered ${protectedCount} protected fields from IPO update`
        );
        processResult.fieldsProtected += protectedCount;
      }

      // If all fields are protected, skip the update
      if (Object.keys(filteredIPOData).length === 0) {
        logger.warn(
          { scraperName, companyName: validatedIPO.companyName, ipoId },
          'All fields are protected - skipping IPO update'
        );
        // T-403 r5: this exit returns BEFORE the upsert, and the hint is not
        // part of the protected payload — it records WHERE this IPO's documents
        // live. Protecting the IPO's fields must not also suppress the only
        // writer of `ipos.verifier_url`.
        await this.recordVerifierHint(ipoId, validatedIPO);
        processResult.skipped = true;
        return processResult;
      }
    }

    // Step 5: Upsert filtered IPO data with Phase 1 consolidation (if enabled)
    let upsertedIPOId: string;

    if (FEATURE_FLAGS.ENABLE_DATA_CONSOLIDATION) {
      // Phase 1: Use consolidation orchestrator
      const confidenceScore = this.getConfidenceScore(scraperName);
      const consolidationResult = await this.consolidationOrchestrator.consolidatedUpsertIPO(
        filteredIPOData,
        scraperName,
        confidenceScore,
        // T-307: pass the row already resolved at Step 2 — guard and write
        // now share ONE resolution instead of resolving independently.
        existingIPO
      );

      if (consolidationResult.skipped) {
        // E-kept-fields-write-back: the row could not be re-read, so nothing is written and the record
        // counts as failed. No fallback write: it would be the same write this door just refused.
        if (consolidationResult.skipReason?.includes(ROW_REREAD_FAILED)) {
          processResult.failed = true;
          result.errors.push(`${slug}: ${consolidationResult.skipReason}`);
          return processResult;
        }
        logger.warn(
          { slug, isNew: !existingIPO, reason: consolidationResult.skipReason, skipReason: consolidationResult.skipReason },
          '[Phase 1] IPO consolidation skipped'
        );
        if (!existingIPO) {
          // E-A36c: a NEW IPO the consolidation door skipped is NOT created here. The persister
          // create runs only guardLotEconomics, not the OD-21 gate the main door runs
          // (runPreRankChecks), so this fallback was a second create door with weaker checks.
          // Skipped for this cycle: ERROR fails the step (slot retry, then the slot-cap alert);
          // HELD_FOR_REVIEW and LOCK_NOT_ACQUIRED stay skipped until the next data slot (or 24 h
          // for the Chittorgarh aggregator). Returns before the verifier hint and the snapshot,
          // which need an IPO id.
          processResult.createdUnderRestriction = false;
          processResult.skipped = true;
          if (String(consolidationResult.skipReason ?? '').startsWith('ERROR')) {
            processResult.skipped = false;
            processResult.failed = true;
            result.errors.push(`${slug}: consolidation create skipped (${consolidationResult.skipReason})`);
          }
          return processResult;
        }
        // Existing row: fall back to traditional upsert, same pre-resolved row.
        upsertedIPOId = await upsertIPO(this.ipoRepository, filteredIPOData, scraperName, existingIPO);
        processResult.updated = true;
      } else {
        upsertedIPOId = consolidationResult.ipoId;

        // Track consolidation metrics in parent result
        if (consolidationResult.consolidation) {
          result.conflictsDetected = (result.conflictsDetected || 0) +
            consolidationResult.consolidation.conflictsDetected;
          result.fieldsConsolidated = (result.fieldsConsolidated || 0) +
            consolidationResult.consolidation.fieldsUpdated;

          // Update average consolidation time
          const totalTime = (result.avgConsolidationTimeMs || 0) * result.iposProcessed;
          result.avgConsolidationTimeMs =
            (totalTime + consolidationResult.consolidation.performanceMs) / (result.iposProcessed + 1);
        }

        if (consolidationResult.isNew) {
          processResult.inserted = true;
        } else {
          processResult.updated = true;
        }

        if (FEATURE_FLAGS.DEBUG_DATA_FLOW) {
          logger.debug({
            slug,
            ipoId: upsertedIPOId,
            isNew: consolidationResult.isNew,
            conflictsDetected: consolidationResult.consolidation?.conflictsDetected,
            fieldsUpdated: consolidationResult.consolidation?.fieldsUpdated,
          }, '[Phase 1] IPO consolidated successfully');
        }
      }
    } else {
      // Traditional upsert (no consolidation) — pass the row already
      // resolved at Step 2 (T-307).
      upsertedIPOId = await upsertIPO(this.ipoRepository, filteredIPOData, scraperName, existingIPO);

      if (existingIPO) {
        processResult.updated = true;
      } else {
        processResult.inserted = true;
      }
    }

    // T-403 M-6, hoisted in r5: record the source's own IPO page as a link
    // VERIFIER for document discovery. This sat inside the `else` branch of the
    // consolidation flag above, under a comment claiming "one choke point" —
    // with the flag ON in production, `ipos.verifier_url` stayed NULL for every
    // IPO and the verifier rung logged `skipped:no_verifier_url` forever. A
    // choke point that lives in one branch of an if/else is not a choke point.
    await this.recordVerifierHint(upsertedIPOId, validatedIPO);
    await recordScrapedRefusal(this.ipoRepository, upsertedIPOId, scrapedIPO);

    if (processResult.createdUnderRestriction) {
      logger.info(
        { scraperName, slug, companyName: validatedIPO.companyName, status: (validatedIPO as any).status },
        'created new live IPO under a status-restricted run'
      );
    }

    processResult.processed = true;

    // Step 6: Process subscription data for OPEN (live) and CLOSED (final) IPOs.
    await this.writeSubscriptionSnapshot(upsertedIPOId, ipoId, validatedIPO.status, validatedIPO, subscriptions, processResult);

    return processResult;
  }

  /**
   * Step 6 of processIPO, shared with the live-figures-only path (item 7 S1
   * round 1): the subscription snapshot for an OPEN (live) or CLOSED (final)
   * IPO. `snapshotIpoId` is the row the snapshot attaches to; `protectionIpoId`
   * is the pre-existing row whose subscription protection is checked (absent
   * for a row created this run); `status` gates the write.
   */
  private async writeSubscriptionSnapshot(
    snapshotIpoId: string,
    protectionIpoId: string | undefined,
    status: string | null | undefined,
    validatedIPO: any,
    subscriptions: TSubscription[],
    processResult: { subscriptionCreated: boolean; subscriptionSkipped: boolean }
  ): Promise<void> {
    const scraperName = this.getScraperName();
    // NSE/BSE only supply subscriptions for OPEN IPOs, so they are unaffected;
    // this lets name-addressable sources (Moneycontrol) persist final subscription
    // multiples for CLOSED IPOs too (#8 — "subscribed X times" on closed IPOs).
    if (
      (status === 'OPEN' || status === 'CLOSED') &&
      this.validateSubscription
    ) {
      // Match by normalized company name (keystone) so source name-variants
      // (case/suffix/junk tokens) still resolve to the right IPO — not just exact equality.
      const targetName = normalizeCompanyNameForMatching(validatedIPO.companyName);
      const relatedSubscription = subscriptions.find(
        (sub: any) =>
          sub.ipoCompanyName === validatedIPO.companyName ||
          normalizeCompanyNameForMatching(sub.ipoCompanyName) === targetName
      );

      if (relatedSubscription) {
        // Check if subscription data is protected
        const subscriptionProtected = protectionIpoId && await this.isSubscriptionProtected(protectionIpoId);

        if (subscriptionProtected) {
          logger.info(
            { scraperName, companyName: validatedIPO.companyName, ipoId: protectionIpoId },
            'Subscription data is protected - skipping subscription update'
          );
          processResult.subscriptionSkipped = true;
        } else {
          const subscriptionValidation = this.validateSubscription(relatedSubscription);

          if (subscriptionValidation.success) {
            const snapshotId = await createSubscriptionSnapshot(
              this.subscriptionRepository,
              snapshotIpoId,
              subscriptionValidation.data!,
              { source: scraperName, redis: this.redis }
            );
            // null = suppressed because a consolidated snapshot already landed
            // this run (T-266); that is a correct outcome, not a failure.
            processResult.subscriptionCreated = snapshotId !== null;
          } else {
            logger.warn(
              {
                scraperName,
                companyName: validatedIPO.companyName,
                errors: subscriptionValidation.error?.issues
              },
              'Subscription validation failed, skipping'
            );
          }
        }
      }
    }
  }

  /**
   * Get confidence score for a scraper source
   * Used by Phase 1 consolidation to weight data from different sources
   *
   * @param source - Scraper source name
   * @returns Confidence score (0-100)
   */
  private getConfidenceScore(source: ScraperSource): number {
    // Confidence scores based on source reliability
    const confidenceScores: Record<ScraperSource, number> = {
      'ADMIN': 100,           // Manual admin overrides are always trusted (highest)
      'DRHP': 100,            // Official regulatory document (when implemented)
      'NSE': 95,              // Official exchange, most reliable
      'BSE': 90,              // Official exchange, slightly less complete than NSE
      'CHITTORGARH': 80,      // Third-party aggregator
      'MONEYCONTROL': 75,     // Reliable third-party aggregator
      'INVESTORGAIN_GMP': 75, // retired by OD-172; the Record type still names the label
      'API_FALLBACK': 70,     // Fallback API, less reliable
      'REG': 90,              // registrar: official allotment/basis data; no fetcher yet (stage 3 S6 NO_FETCHER)
    };

    return confidenceScores[source] || 50; // Default to medium confidence
  }

  /**
   * Check if subscription data is protected
   * Helper method to check key subscription fields
   *
   * @param ipoId - IPO ID
   * @returns True if any critical subscription field is protected
   */
  private async isSubscriptionProtected(ipoId: string): Promise<boolean> {
    const criticalFields = [
      'totalSubscription',
      'qibSubscription',
      'niiSubscription',
      'retailSubscription'
    ];

    for (const field of criticalFields) {
      const protected_ = await this.fieldProtectionService.isFieldProtected(ipoId, 'subscriptions', field);
      // FIX: Check isProtected property (not protected)
      if (protected_.isProtected) {
        return true;
      }
    }

    return false;
  }

  /**
   * Initialize repositories and services
   * Called at the start of run()
   */
  private initializeServices(): void {
    const redis = getRedisClient();
    this.redis = redis;

    // Phase 2: Manual protection services
    this.ipoRepository = new IPORepositoryClass(db, redis);
    this.subscriptionRepository = new SubscriptionRepositoryClass(db, redis);
    this.scraperLogRepository = new ScraperLogRepositoryClass(db, redis);
    this.cacheInvalidator = new CacheInvalidator(redis);
    this.metricsTracker = new ScraperMetricsTracker(redis);
    this.alertingService = new AlertingService();
    this.fieldProtectionService = createFieldProtectionService(db, redis);

    // Phase 1: Data consolidation services
    this.fieldSourcesRepository = new FieldSourcesRepositoryClass(db, redis);
    this.dataConflictsRepository = new DataConflictsRepositoryClass(db, redis);
    // #1370 (OD-21, spec §5.3): built through the factory, which requires the failures repository.
    this.consolidationOrchestrator = createConsolidationOrchestrator(
      this.ipoRepository,
      {
        fieldSourcesRepository: this.fieldSourcesRepository,
        dataConflictsRepository: this.dataConflictsRepository,
        // W-145 round 2: listing-record evidence for the SME single-exchange collapse.
        listingPerformanceRepository: new ListingPerformanceRepositoryClass(db, redis),
        fieldExtractionFailuresRepository: new FieldExtractionFailuresRepository(db, redis),
        // #1380 / F-220: the working-day rules need the holiday calendar.
        tradingHolidays: createTradingCalendar(db, redis),
      },
      redis
    );
  }

  /**
   * Log successful scraper execution
   */
  private async logSuccess(result: ScraperResult, duration: number): Promise<void> {
    const scraperName = this.getScraperName();

    // Record success in failure tracker
    scraperFailureTracker.recordSuccess(scraperName);

    // T-309 (T-305 round-6 P3): a run that throws nothing but yields 0 rows for
    // several consecutive cycles (e.g. API_FALLBACK) is logged 'SUCCESS' below
    // by default — invisible to the freshness/health monitors, which only look
    // for FAILURE. Track the zero-yield streak and downgrade the logged status
    // to 'DEGRADED' once it crosses the threshold, WITHOUT touching the actual
    // scrape outcome (result/errors are unchanged — this only affects observability).
    // Non-fatal per non-fatal-side-effects.md: this is pure observability: a
    // failure here (e.g. a Redis hiccup inside the metrics tracker) MUST NOT
    // crash an otherwise-successful scrape run or corrupt its recorded status.
    let isZeroYieldDegraded = false;
    try {
      const zeroYieldStreak = await this.metricsTracker.recordZeroYieldCycle(scraperName, result.iposProcessed, {
        healthyEmptyRead: result.healthyEmptyRead === true,
      });
      isZeroYieldDegraded = this.metricsTracker.isZeroYieldDegraded(zeroYieldStreak);
      if (isZeroYieldDegraded) {
        logger.warn(
          { scraperName, iposProcessed: result.iposProcessed, zeroYieldStreak },
          `Scraper ${scraperName} returned 0 IPOs for ${zeroYieldStreak} consecutive cycles — logging DEGRADED, not SUCCESS`
        );
      }
    } catch (error) {
      logger.warn(
        { scraperName, error: error instanceof Error ? error.message : String(error) },
        'Zero-yield streak tracking failed (non-fatal) - logging SUCCESS as usual'
      );
    }

    // Log to database
    await this.scraperLogRepository.create({
      source: scraperName,
      status: isZeroYieldDegraded ? 'DEGRADED' : 'SUCCESS',
      recordsProcessed: result.iposProcessed,
      recordsReturned: result.rowsReturned ?? null,
      recordsFailed: result.iposFailed,
      durationMs: duration,
      errorMessage: null,
      errorStack: null,
    });

    // Record metrics
    await this.metricsTracker.recordSuccess(scraperName);
  }

  /**
   * Log scraper failure and handle fallback
   */
  private async logFailure(
    error: unknown,
    result: ScraperResult,
    duration: number,
    errorStack?: string
  ): Promise<void> {
    const scraperName = this.getScraperName();
    const errorMsg = error instanceof Error ? error.message : String(error);

    // Record failure in failure tracker
    scraperFailureTracker.recordFailure(scraperName, error instanceof Error ? error : new Error(errorMsg));

    // Log to database
    await this.scraperLogRepository.create({
      source: scraperName,
      status: 'FAILURE',
      recordsProcessed: result.iposProcessed,
      recordsReturned: result.rowsReturned ?? null,
      recordsFailed: result.iposFailed,
      durationMs: duration,
      errorMessage: errorMsg,
      errorStack: errorStack || null,
    });

    // Record metrics
    await this.metricsTracker.recordFailure(scraperName);

    // Check if alert should be sent
    const { sendAlert, reason } = await this.metricsTracker.shouldSendAlert(scraperName);
    if (sendAlert && reason) {
      const metrics = await this.metricsTracker.getMetrics(scraperName);
      const consecutiveFailures = await this.metricsTracker.getConsecutiveFailures(scraperName);
      const recentLogs = await this.scraperLogRepository.getRecentLogs(scraperName, 24);
      const recentErrors = this.alertingService.getRecentErrors(recentLogs);

      await this.alertingService.sendAlert({
        source: scraperName,
        severity: consecutiveFailures >= 3 ? 'ERROR' : 'WARN',
        reason,
        consecutiveFailures,
        successRate: metrics.rate,
        recentErrors,
        timestamp: new Date(),
      });

      // Mark alert as sent
      await this.metricsTracker.markAlertSent(scraperName);
    }
  }
}
