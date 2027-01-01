/**
 * Data Consolidation Orchestrator
 * Wraps the data persister with intelligent consolidation logic
 *
 * This module acts as a bridge between scrapers and the database,
 * integrating the consolidation service to enable smart multi-source merging.
 *
 * Flow:
 * 1. Scraper provides new data
 * 2. Acquire distributed lock for the IPO
 * 3. Fetch existing data from database
 * 4. Use consolidation service to merge
 * 5. Persist consolidated data
 * 6. Track field sources
 * 7. Log conflicts
 * 8. Release lock
 */

import { readDocumentFilingDates } from './document-filing-dates.js';
import { websiteCloseBeforeStoredOpen } from './website-status-guard.js';
import { refusesOneDayWindow, reportRefusedWindow, withoutRefusedWindow } from './one-day-exchange-window.js';
import { recordDeferredFailures, logUndeliveredFailures } from './new-ipo-failure-records.js';
import type {
  IPORepository,
  SubscriptionRepository,
  IPOInsert,
  IPO,
} from '@ipodhan/shared';
import { resolveIpoRow } from '@ipodhan/shared/repositories';
import { statedOfferingType } from '@ipodhan/shared/repositories/ipo-identity-conflicts';
import { freshIpoRow, keptValuesOmitter } from './fresh-ipo-row.js';
import { doorMode, evaluateWrite, fieldsToDrop, isDocumentClaim, shadowGate, gateNewFieldWrite, gateStoredNewFields, gateStoredChildColumns, newFieldContext, withoutRefused, winnerCompareFromRow, type FieldEvidence } from '@ipodhan/shared/write-path';
import { clearRefusedValuation } from './refused-valuation-clear.js';
import { IpoValuationRepository } from '@ipodhan/shared/repositories/ipo-valuation-repository';
import logger from '../utils/logger.js';
import type { FieldDocumentRef } from '../../config/document-field-order.mjs';
import type { ScrapedIPO } from '../utils/validators.js';
import { incomingDatesRefusedOnMergedRecord } from '../utils/validators.js';
import { computeIpoIdentitySlug, isProvenanceValueStoredAsDecided } from './data-persister.js';
import { normalizeCompanyNameForMatching } from '@ipodhan/shared/utils/company-name-normalizer';
import { resolveOfferingTypeKeepingClassification, guardSmeOfferingTypeAgainstFpo } from '../utils/detect-offering-type.js';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { hardDatesToKeepOnCreate } from '../utils/hard-date-source-trust.js';
import type { ScraperSource } from '../config/field-priority-matrix';
import { createProvenanceFields } from './create-provenance.js';
import { DataConsolidationService } from './data-consolidation-service.js';
import type { ConsolidationResult, FieldConsolidationResult } from './data-consolidation-service.js';
import {
  DistributedLock,
  LOCK_DEFAULTS,
} from '../utils/distributed-lock.js';
import { FEATURE_FLAGS } from '../config/feature-flags.js';
import { SINGLETON_ROW_CHILD_TABLES } from './consolidated-writer-capability.js';
import { isDocumentOnlyField } from './document-only-fields.js';
import type { ChildRowProbe, ChildRowRefusal, ChildRowWrite, ChildRowTable } from '@ipodhan/shared/repositories/child-row-field-writer';
import {
  toListingExchangesForSource,
  violatesSmeSingleExchange,
} from './listing-exchange-resolution.js';
import { initStepLedger } from './step-ledger.js';
import { guardLotEconomics } from './lot-economics-guard.js';
import { recordDiscoverySteps } from './step-ledger-recorders.js';
import { IDENTIFIER_HELD_RULE } from './identifier-refusal.js';
import { recordTouchedIfChanged } from './touched-ipos-tracker.js';
import type { Redis } from 'ioredis';
import type { TradingCalendar } from './trading-calendar.js';

/**
 * Result of consolidated upsert operation
 */
export interface ConsolidatedUpsertResult {
  ipoId: string;
  isNew: boolean;
  consolidation?: ConsolidationResult;
  locked: boolean;
  skipped: boolean;
  skipReason?: string;
  /** #1229: date fields this write carried that the merged-record date rule refused (never written). */
  refusedDateFields?: string[];
  /** #721: lot fields this write carried that the spec §1.2 row 4 lot rule refused (never written, no provenance). */
  refusedLotFields?: string[];
  /** D50: fields the write gate refused on the enforced main merge door: not consolidated, not written. */
  refusedGateFields?: string[];
  /** Fields an admin hold dropped inside the write transaction (never written, no provenance). */
  heldFields?: string[];
  /** #1376 (OD-62/OD-99): CIN / ISIN / symbol this write carried that another row of the same offering holds (never written). */
  refusedIdentifierFields?: string[];
}

/**
 * The eight child tables item 1 brings onto the consolidated write path.
 * Slice s5b wires `financial_statements` only; the rest are listed so the
 * type is the card's contract rather than this slice's subset.
 */
export type ChildConsolidationTable =
  | 'ipo_details'
  | 'financial_statements'
  | 'ipo_valuation'
  | 'ipo_risk_factors'
  | 'promoters'
  | 'anchor_investors'
  | 'ipo_intermediaries'
  | 'peer_companies'
  | 'financial_data'
  | 'listing_performance';

// #1419: the row writer must serve every member of this set, and nothing outside it.
type _SameChildTables = [ChildConsolidationTable] extends [ChildRowTable]
  ? [ChildRowTable] extends [ChildConsolidationTable]
    ? true
    : never
  : never;
const _childTablesMatch: _SameChildTables = true;
void _childTablesMatch;

/** One incoming child row, already keyed by the caller. */
export interface ChildRowInput {
  /**
   * The row's natural key, matching that table's own unique constraint (see
   * `child-row-keys.ts`). `''` ONLY for a singleton table.
   */
  rowKey: string;
  /** The row's primary-key id when it already exists (undefined = new row). */
  existingRowId?: string;
  /** The fields THIS source supplies for this row — not the merged row. */
  data: Record<string, any>;
  /** The stored values for this row, when the caller has already read them. */
  existingData?: Record<string, any>;
  /** The incoming document, filed on the row's provenance (see `ConsolidateIPODataInput.incomingLineage`). */
  lineage?: Record<string, unknown>;
  /** See `ConsolidateIPODataInput.storedDocumentRefs`. */
  storedDocuments?: Record<string, FieldDocumentRef>;
}

/** Per-row outcome of `consolidatedUpsertChildRows`. */
export interface ChildRowConsolidationResult {
  rowKey: string;
  existingRowId?: string;
  /** Resolved values, field by field. Empty when the row was skipped. */
  consolidatedData: Record<string, any>;
  /**
   * Review round 5, item A: per-field attribution (`chosenSource`,
   * `finalValue`) — `consolidateIPOData` already computes this (the SAME
   * call the singleton path uses for `ConsolidatedUpsertResult.consolidation`);
   * this per-row result used to discard it, keeping only the merged
   * `consolidatedData`, which has no way to tell "my value won" from "a
   * higher-priority source's value is what's actually stored here" — the
   * field-plan walk needs the FIRST fact, not the second, to decide SUPPLIED.
   */
  fieldResults?: FieldConsolidationResult[];
  fieldsProcessed: number;
  fieldsUpdated: number;
  conflictsDetected: number;
  skipped: boolean;
  skipReason?: 'MISSING_ROW_KEY' | 'CHILD_TABLE_CONSOLIDATION_DISABLED' | 'DOCUMENT_ONLY_FIELD' | ChildRowRefusal;
  /**
   * #1419: present only when the caller asked this writer to land the row (`writeRow`). Says whether
   * the decided values reached the child table, so provenance is never reported without its row.
   */
  rowWrite?: ChildRowWrite;
  /** D56: fields of this row the new-field check refused (switch on only). */
  refusedGateFields?: string[];
}

/**
 * Aggregate result. A superset of the item-1 card's
 * `{ rowsProcessed, rowsUpdated, conflictsDetected }`: `rows` carries the
 * resolved values the caller needs in order to write the row, and
 * `rowsSkipped` makes a refused row a counted outcome rather than silence.
 */
export interface ConsolidatedChildRowsResult {
  rowsProcessed: number;
  rowsUpdated: number;
  rowsSkipped: number;
  conflictsDetected: number;
  rows: ChildRowConsolidationResult[];
}

/**
 * Data Consolidation Orchestrator
 * Manages the complete consolidation workflow
 */
/** The values a claim actually states: a null never hides a stored fact from a cross-check. */
const stated = (values: Record<string, unknown>) => Object.fromEntries(Object.entries(values).filter(([, v]) => v !== null && v !== undefined));

export class DataConsolidationOrchestrator {
  private consolidationService: DataConsolidationService;
  // E-A36b: where a gate refusal held for a brand-new IPO is recorded once its row exists.
  private failureRecorder?: { recordFailure(input: Record<string, any>): Promise<any> };
  private distributedLock: DistributedLock;

  constructor(
    private ipoRepository: IPORepository,
    private fieldSourcesRepository: any, // from web
    private dataConflictsRepository: any, // from web
    private redis: Redis | null,
    // W-145 round 2: OPTIONAL. Supplies the strongest evidence tier for the SME
    // single-exchange collapse (`listing_performance.exchange`). Omitted =>
    // that tier is simply unavailable, the weaker tiers still apply.
    listingPerformanceRepository?: { findByIPO(ipoId: string): Promise<any> },
    // #1370 (OD-21, spec §5.3): passed straight to the inner service. Production builds this class
    // only through consolidation-factory.ts, which always supplies it; omitted (tests) = gate inert.
    fieldExtractionFailuresRepository?: {
      recordFailure(input: Record<string, any>): Promise<any>;
      markResolved(ipoId: string, tableName: string, fieldName: string, rowKey?: string): Promise<number>;
    },
    tradingHolidays?: ReadonlySet<string> | TradingCalendar
  ) {
    this.consolidationService = new DataConsolidationService(
      fieldSourcesRepository,
      dataConflictsRepository,
      listingPerformanceRepository,
      fieldExtractionFailuresRepository,
      tradingHolidays
    );
    this.distributedLock = new DistributedLock(redis);
    this.failureRecorder = fieldExtractionFailuresRepository;
  }

  /**
   * Consolidated upsert for IPO data
   * Integrates distributed locking and data consolidation
   */
  async consolidatedUpsertIPO(
    scrapedIPO: ScrapedIPO,
    source: ScraperSource,
    confidence: number = 100,
    // T-307 (write-path hardening Phase 1, §2(a) step 1): when the caller
    // (BaseScraperOrchestrator's guard) has already resolved identity once
    // for this request, pass that SAME resolved row so this write never
    // re-resolves independently. `undefined` (the default) means "no
    // pre-resolution supplied" — resolve it here, as before, for callers
    // that invoke this method directly.
    preResolvedIPO?: IPO | null,
    // Review round 3 (MAJOR, fabricated provenance): a caller with a
    // narrower claim than "the whole scrapedIPO shape" — the field-plan
    // walk spreads the pre-resolved row's OWN identity fields into its
    // payload so computeIpoIdentitySlug (below) and resolveIpoRow have a
    // real companyName even when only ONE field was actually fetched (review
    // round 2, RCA1). Without this filter, every one of those identity
    // fields also entered consolidation as THIS write's claim under
    // `source`/`confidence` — up to 7 spurious trackFieldSource confirmation
    // calls (data-consolidation-service.ts Case 2) plus a fresh field_sources
    // row for any untracked identity value, for a write that supplied ONE
    // field. `undefined` (every existing caller) is BYTE-IDENTICAL to
    // today's unfiltered behaviour — the filter is applied only when present,
    // camelCase keys matching mapScrapedIPOToConsolidationInput's output.
    onlyFields?: string[],
    // OD-144: see ConsolidateIPODataInput.planRankWinnerFields. Only the field-plan walk passes it.
    // `evidence` (D36): quote and page per claimed field, which the repository's write check reads.
    // `incomingLineage` (W11-02): the document the claim was read from, filed on its provenance.
    options?: { planRankWinnerFields?: readonly string[]; evidence?: Record<string, FieldEvidence | undefined>; incomingLineage?: Record<string, unknown> }
  ): Promise<ConsolidatedUpsertResult> {
    const startTime = Date.now();
    // T-478 round 3 (item 3): OFS-aware slug (see computeIpoIdentitySlug's
    // doc comment) — both the identity-resolution lookup key below AND the
    // create-branch insert slug (line ~237) use this SAME value, so a
    // repeat explicit-OFS scrape can find its own row via tier 4 too.
    const slug = computeIpoIdentitySlug(scrapedIPO as any);

    // Check if consolidation is enabled
    if (!FEATURE_FLAGS.ENABLE_DATA_CONSOLIDATION) {
      // Fallback: Use traditional upsert (will be called by orchestrator)
      return {
        ipoId: '',
        isNew: false,
        skipped: true,
        locked: false,
        skipReason: 'CONSOLIDATION_DISABLED',
      };
    }

    // Acquire distributed lock for this IPO
    const lockResult = await this.distributedLock.acquire(slug, {
      ttl: LOCK_DEFAULTS.CONSOLIDATION_TTL,
      retryAttempts: LOCK_DEFAULTS.RETRY_ATTEMPTS,
      retryDelay: LOCK_DEFAULTS.RETRY_DELAY,
      debug: FEATURE_FLAGS.DEBUG_DATA_FLOW,
    });

    if (!lockResult.acquired) {
      logger.warn(
        { slug, source },
        '[DataConsolidation] Could not acquire lock, skipping consolidation'
      );
      return {
        ipoId: '',
        isNew: false,
        skipped: true,
        locked: false,
        skipReason: 'LOCK_NOT_ACQUIRED',
      };
    }

    try {
      // T-307: single source of truth for "which row is this?" — resolveIpoRow
      // runs the same tiered lookup shared with the protection guard and
      // data-persister.upsertIPO, so this path can no longer diverge from
      // either of them. T-318 (IDENT): key-first (isin -> symbol) before
      // name/slug/fuzzy — this is the main consolidated-write path every
      // real-time scrape goes through, so isin/symbol MUST be threaded here
      // (not just in the secondary backfill scripts) for the key-first tiers
      // to actually fire on production writes.
      const normalizedName = normalizeCompanyNameForMatching(scrapedIPO.companyName);
      const resolvedIPO: IPO | null = preResolvedIPO !== undefined
        ? preResolvedIPO
        : await resolveIpoRow(this.ipoRepository, {
            companyName: scrapedIPO.companyName,
            normalizedName,
            slug,
            // OD-34 step 1 (§2.3.3.2): the CIN binds before every other identifier.
            cin: scrapedIPO.cin ?? null,
            isin: scrapedIPO.isin,
            symbol: scrapedIPO.symbol,
            openDate: scrapedIPO.openDate ?? null,
            closeDate: scrapedIPO.closeDate ?? null,
            priceRangeMin: scrapedIPO.priceRangeMin ?? null,
            priceRangeMax: scrapedIPO.priceRangeMax ?? null,
            segment: scrapedIPO.segment ?? null,
            // T-478 round 3: only an EXPLICITLY classified offeringType
            // guards identity — see BaseScraperOrchestrator.ts for the
            // full rationale.
            offeringType: statedOfferingType(scrapedIPO as any),
            detectedOfferingType: scrapedIPO.offeringType ?? null,
            // OD-85: the record's own source numbers, tried before every other step.
            sourceKeys: (scrapedIPO as any).sourceKeys ?? null,
          }) as IPO | null;
      // The update is built on the row as stored now, never on the cached copy identity resolution gave.
      const existingIPO = await freshIpoRow(this.ipoRepository, resolvedIPO);
      const isNew = !existingIPO;
      if (refusesOneDayWindow(source, scrapedIPO, existingIPO)) {
        reportRefusedWindow(source, scrapedIPO, existingIPO);
        scrapedIPO = withoutRefusedWindow(scrapedIPO, existingIPO);
      }

      if (FEATURE_FLAGS.DEBUG_DATA_FLOW) {
        logger.debug({
          slug,
          source,
          isNew,
          existingIPO: existingIPO ? existingIPO.id : null,
        }, '[DataConsolidation] Starting consolidation');
      }

      // Prepare incoming data for consolidation
      let incomingData = this.mapScrapedIPOToConsolidationInput(scrapedIPO, source);
      // Review round 3: filter to exactly the caller's claim, AFTER slug
      // computation and identity resolution above — the full scrapedIPO
      // shape (identity fields included) is still what resolved `existingIPO`
      // and computed `slug`; only what reaches consolidateIPOData as THIS
      // write's claim is narrowed. An empty array is a real claim of
      // "nothing" (filters to {}), not "unfiltered" — only `undefined`
      // (the parameter omitted) is unfiltered.
      if (onlyFields !== undefined) {
        const allowed = new Set(onlyFields);
        incomingData = Object.fromEntries(
          Object.entries(incomingData).filter(([key]) => allowed.has(key))
        );
      }

      // #1229: the cross-field date rules (open<close<allotment<listing) run on
      // the MERGED record (stored row + this write) BEFORE consolidation, so a
      // refused date never reaches consolidation and gets no provenance row
      // (OD-131). This door ran no date rule at all, and the field walk writes
      // single dates through it (a listing-only CHITTORGARH write, #1228). An
      // ADMIN write is exempt, as in W-14: a manual override is never dropped.
      // A CREATE (no stored row) is judged on the incoming record alone (review r1).
      let refusedDateFields: string[] = [];
      if (source !== 'ADMIN') {
        const refused = incomingDatesRefusedOnMergedRecord(incomingData, (existingIPO as any) ?? null);
        if (refused.length > 0) {
          logger.warn(
            {
              slug,
              ipoId: existingIPO?.id ?? null,
              source,
              refusedFields: refused,
              refusedValues: Object.fromEntries(refused.map((k) => [k, (incomingData as any)[k]])),
              stored: existingIPO
                ? {
                    openDate: existingIPO.openDate ?? null,
                    closeDate: existingIPO.closeDate ?? null,
                    allotmentDate: (existingIPO as any).allotmentDate ?? null,
                    listingDate: existingIPO.listingDate ?? null,
                  }
                : null,
            },
            '[DataConsolidation] #1229 date refused on the merged record (stored row + this write) - not written, no provenance'
          );
          for (const key of refused) delete (incomingData as any)[key];
          refusedDateFields = [...refused];
        }
      }

      // E-one-day-window-sets-closed: judged on the STORED open date, since this record's own open date
      // may not be written (a higher source holds it) while its earlier close date fills a blank.
      if (websiteCloseBeforeStoredOpen(source, incomingData.closeDate, existingIPO?.openDate)) {
        logger.warn(
          { counter: 'website_close_before_stored_open', slug, ipoId: existingIPO?.id ?? null, source, refusedClose: incomingData.closeDate, storedOpen: existingIPO?.openDate },
          'website close date refused: before the stored open date'
        );
        delete (incomingData as any).closeDate;
        refusedDateFields = [...refusedDateFields, 'closeDate'];
      }

      // #721 (OD-131, review r2): spec §1.2 row 4 lot economics (Rule 9) on the MERGED view of the
      // stored row and this write, BEFORE consolidation, the same as the #1229 date refusal above: a
      // refused lot never reaches consolidation, so it is never written AND gets no provenance row.
      // The stored segment / offering type / exchanges govern; with no segment anywhere, the §2.8
      // inference decides. This door does not run the persister's merged-record pass.
      const lotRefusals: { field: string; rule: string }[] = [];
      {
        const lotGuard = guardLotEconomics(incomingData as Record<string, any>, (existingIPO as Record<string, any>) ?? null, {
          source,
          door: isNew ? 'orchestrator-create' : 'orchestrator-update',
          ipoId: existingIPO?.id ?? null,
          companyName: scrapedIPO.companyName,
        });
        if (lotGuard.violation && 'lotSize' in incomingData && !('lotSize' in lotGuard.payload)) {
          delete (incomingData as Record<string, any>).lotSize;
          lotRefusals.push({ field: 'lotSize', rule: lotGuard.violation.rule });
        }
      }

      // D50: with the main merge door in enforce, a refused web claim never reaches consolidation, so it
      // gets no write and no provenance; the stored value stays and another source can supply it.
      let refusedGateFields: string[] = [];
      if (existingIPO && !isDocumentClaim(source) && doorMode('ipo-repository.update:merge') === 'enforce') {
        const verdict = evaluateWrite({ door: 'ipo-repository.update:merge', source, fields: incomingData as Record<string, unknown> });
        if (verdict.wouldRefuse) {
          const bad = fieldsToDrop(incomingData as Record<string, unknown>, verdict.issues);
          refusedGateFields = bad ?? Object.keys(incomingData).filter((k) => (incomingData as Record<string, unknown>)[k] !== undefined);
          for (const key of refusedGateFields) delete (incomingData as Record<string, unknown>)[key];
          logger.warn({ slug, source, ipoId: existingIPO.id, fields: refusedGateFields, issues: verdict.issues }, '[write-gate enforce] field refused, stored value kept');
          // Nothing of the claim is left (the walk claims exactly one field): no consolidation, no provenance, no write.
          if (!bad) {
            return {
              ipoId: existingIPO.id, isNew: false, locked: true, skipped: false, refusedGateFields,
              consolidation: {
                ipoId: existingIPO.id, fieldsProcessed: 0, fieldsUpdated: 0, conflictsDetected: 0,
                conflictsBySeverity: { INFO: 0, WARNING: 0, CRITICAL: 0 }, fieldResults: [], errors: [], performanceMs: 0,
              },
              ...(refusedDateFields.length > 0 ? { refusedDateFields } : {}),
              ...(lotRefusals.length > 0 ? { refusedLotFields: lotRefusals.map((r) => r.field) } : {}),
            };
          }
        }
      }

      // D56: under the new-field switch a bad new page field never reaches consolidation either, so no
      // provenance is filed for it, on a new row as on a stored one.
      const claim = { door: 'consolidation', source, values: incomingData as Record<string, unknown>, context: stated(newFieldContext(incomingData as Record<string, unknown>) as Record<string, unknown>) };
      const newFieldGate = existingIPO
        ? await gateStoredNewFields((this.ipoRepository as unknown as { db: unknown }).db, { ...claim, ipoId: existingIPO.id })
        : gateNewFieldWrite(claim);
      for (const key of newFieldGate.refused) delete (incomingData as Record<string, unknown>)[key];
      // Reported like a D50 refusal, so the walk asks the next source for this field.
      refusedGateFields = [...refusedGateFields, ...newFieldGate.refused];

      // Consolidate IPO main table data
      const consolidationResult =
        await this.consolidationService.consolidateIPOData({
          ipoId: existingIPO?.id || 'new',
          tableName: 'ipos',
          incomingData,
          source,
          existingData: existingIPO ? this.mapIPOToRecord(existingIPO) : undefined,
          confidence,
          planRankWinnerFields: options?.planRankWinnerFields,
          ...(options?.incomingLineage
            ? {
                incomingLineage: options.incomingLineage,
                documentFilingDates: (ids: string[]) => readDocumentFilingDates((this.ipoRepository as unknown as { db: never }).db, ids),
              }
            : {}),
          // OD-131: the repository can still refuse a field inside the write, so provenance waits for it.
          deferProvenance: true,
        });

      if (FEATURE_FLAGS.DEBUG_DATA_FLOW) {
        logger.debug({
          slug,
          fieldsProcessed: consolidationResult.fieldsProcessed,
          fieldsUpdated: consolidationResult.fieldsUpdated,
          conflictsDetected: consolidationResult.conflictsDetected,
          performanceMs: consolidationResult.performanceMs,
        }, '[DataConsolidation] Consolidation complete');
      }

      // Extract consolidated values for database insert/update
      // #951: the keys of `incomingData` (after the `onlyFields` filter) ARE
      // this write's claim. An update writes only those, so a field the caller
      // never claimed stays `undefined` and the stored column is left alone.
      const consolidatedIPOData = this.extractConsolidatedData(
        consolidationResult,
        scrapedIPO,
        source,
        existingIPO,
        new Set(Object.keys(incomingData))
      );

      // Protect an authoritative corporate-action classification from being downgraded to a
      // generic 'IPO' by a scraper that defaults to it (the */30 cron otherwise re-pollutes
      // the IPO listings every run). A specific classification MUST win over a generic IPO.
      const keptType = resolveOfferingTypeKeepingClassification(
        existingIPO?.offeringType,
        consolidatedIPOData.offeringType as string
      );
      if (existingIPO && keptType !== consolidatedIPOData.offeringType) {
        logger.info(
          { slug, source, kept: keptType },
          '[DataConsolidation] Preserved corporate-action classification — scraper IPO downgrade blocked'
        );
        consolidatedIPOData.offeringType = keptType as any;
      }

      // #180 Tier-A round (T-459): this is `consolidatedUpsertIPO` — the LIVE
      // Phase-1 door every scraper actually goes through (BaseScraperOrchestrator
      // Step 5), distinct from `upsertIPO` in data-persister.ts (only reached on
      // a consolidation skip/fallback). It never applied the SME/FPO guard or the
      // hard-date create guard at all — this is Mopshop Distribution's actual
      // write path. Corroboration-gated the same way as data-persister.ts: only
      // flip when the CURRENT stored value's provenance is not the exchange
      // itself (NSE/BSE).
      if (consolidatedIPOData.offeringType) {
        const effectiveSegment = 'segment' in consolidatedIPOData
          ? (consolidatedIPOData as any).segment
          : (existingIPO?.segment ?? null);
        let offeringTypeSource: string | null = null;
        if (existingIPO && this.fieldSourcesRepository?.findByField) {
          try {
            const prov = await this.fieldSourcesRepository.findByField(existingIPO.id, 'ipos', 'offeringType');
            offeringTypeSource = prov?.source ?? null;
          } catch (e) {
            logger.warn({ slug, error: e instanceof Error ? e.message : String(e) }, '[DataConsolidation] #180 F1 provenance lookup failed - guarding without corroboration signal');
          }
        }
        // #180 Tier-A round 5: trust EITHER this scrape's own `source` (the
        // bootstrap shape — no stored provenance yet, exchange asserting now)
        // OR the stored value's provenance (checked above).
        (consolidatedIPOData as any).offeringType = guardSmeOfferingTypeAgainstFpo(
          effectiveSegment,
          consolidatedIPOData.offeringType as string,
          source,
          offeringTypeSource
        );
      }

      // #180 Tier-A round (T-459): same create-only hard-date trust guard as
      // data-persister.ts's upsertIPO — a brand-new row here had NO equivalent
      // protection at all.
      // OD-202: a CHITTORGARH row with a whole, plausible date window keeps its open and close date.
      const keep = isNew ? hardDatesToKeepOnCreate(source, consolidatedIPOData as any, istDayIso(new Date())) : null;
      if (keep) {
        if (!keep.openDate) delete (consolidatedIPOData as any).openDate;
        if (!keep.closeDate) delete (consolidatedIPOData as any).closeDate;
        if (!keep.listingDate) delete (consolidatedIPOData as any).listingDate;
      }

      let ipoId: string;
      let repositoryDropped: string[] = [];
      let heldFields: string[] = [];
      // #1376 round 2: identifiers the repository dropped because another row of the same offering
      // holds them, recorded here (B5 `refused`, `refusedIdentifierFields`), not only logged.
      const identifierRefusals: { field: string; rule: string }[] = [];
      const onIdentifierRefused = (refused: { fieldName: string }[]) => {
        for (const r of refused) identifierRefusals.push({ field: r.fieldName, rule: IDENTIFIER_HELD_RULE });
      };

      // W-104: `slug` MUST be written only on the create branch below.
      // `consolidatedIPOData` (from `extractConsolidatedData`) never carries a
      // `slug` key — `mapScrapedIPOToConsolidationInput` never puts one into
      // `incomingData` — so the update branch's `ipoRepository.update()` call
      // structurally cannot touch the stored slug. Keep it that way: never add
      // `slug` to `mapScrapedIPOToConsolidationInput`/`extractConsolidatedData`,
      // or a companyName correction from any non-ADMIN source will silently
      // re-slug an existing row (see the parallel guard + incident note in
      // `data-persister.ts` `upsertIPO`).
      if (isNew) {
        // Create new IPO
        // #1196 (OD-88): consolidation ran with ipoId 'new', where provenance is skipped, so the create
        // writes a field_sources row for every column it set - INSIDE the create's own transaction. A
        // failed provenance write rolls the row back and fails the call (cause logged by the caller),
        // so a row with no provenance can never be committed by this door.
        const provenanceFields = FEATURE_FLAGS.ENABLE_SOURCE_TRACKING
          ? createProvenanceFields(consolidatedIPOData as Record<string, unknown>, source)
          : [];
        // D50: a new row is not gated yet; count what the gate would say so the gap is measured. Never blocks.
        const createDb = (this.ipoRepository as unknown as { db: never }).db;
        shadowGate({ door: 'ipo-repository.create', source, fields: consolidatedIPOData as Record<string, unknown>, winnerCompare: winnerCompareFromRow(null, 'NEW_IPO', createDb), skipWinnerCompare: true });
        let newIPO: { id: string };
        try {
          newIPO = await this.ipoRepository.create({
          ...consolidatedIPOData,
          slug,
          createdAt: new Date(),
          updatedAt: new Date(),
        } as IPOInsert, {
          sourceKeys: (scrapedIPO as any).sourceKeys ?? null,
          boundBy: `scraper:${source}`,
          onIdentifierRefused,
          ...(provenanceFields.length > 0
            ? {
                inTx: async (tx: unknown, created: { id: string }) => {
                  await this.fieldSourcesRepository.withDb(tx).bulkTrackFieldUpdates(created.id, 'ipos', provenanceFields);
                },
              }
            : {}),
        });
        } catch (error) {
          logUndeliveredFailures(consolidationResult.deferredFailures, 'the IPO create failed');
          throw error;
        }

        ipoId = newIPO.id;
        await recordDeferredFailures(this.failureRecorder, newIPO.id, consolidationResult.deferredFailures);

        logger.info(
          { slug, source, ipoId },
          '[DataConsolidation] Created new IPO with consolidated data'
        );
      } else {
        const isDocument = isDocumentClaim(source);
        // Update existing IPO. §9.2 item 19: the protection re-check runs INSIDE the write
        // transaction (IPORepository.updateHonouringProtection), so an admin save that lands after
        // the orchestrator's filterProtectedFields read is never overwritten by this cycle.
        const { dropped, gateDropped } = await this.ipoRepository.updateReportingHolds(
          existingIPO.id,
          {
            ...consolidatedIPOData,
            updatedAt: new Date(),
          },
          { honourProtection: { source }, onIdentifierRefused, door: isDocument ? 'ipo-repository.update:merge-document' : 'ipo-repository.update:merge', omitKept: keptValuesOmitter(existingIPO as unknown as Record<string, unknown>), writeTogether: consolidationResult.writeTogether, ...(options?.evidence ? { claim: { source, evidence: options.evidence } } : {}) }
        );
        repositoryDropped = dropped;
        refusedGateFields = [...refusedGateFields, ...gateDropped];
        const identifierFields = new Set(identifierRefusals.map((r) => r.field));
        heldFields = dropped.filter((f) => !gateDropped.includes(f) && !identifierFields.has(f));
        const { refused } = await this.consolidationService.commitDeferredProvenance(
          consolidationResult.deferredProvenance,
          // A guard above can keep the stored offeringType; a source is filed only for the value it gave.
          (write) => !dropped.includes(write.fieldName) && isProvenanceValueStoredAsDecided(write, consolidatedIPOData as Record<string, unknown>)
        );
        if (refused.length > 0) {
          logger.info(
            { slug, source, ipoId: existingIPO.id, fields: refused.map((w) => w.fieldName) },
            '[DataConsolidation] OD-131 - decided value not written, so no field_sources row'
          );
        }

        ipoId = existingIPO.id;

        logger.info(
          {
            slug,
            source,
            ipoId,
            fieldsUpdated: consolidationResult.fieldsUpdated,
            conflictsDetected: consolidationResult.conflictsDetected,
          },
          '[DataConsolidation] Updated IPO with consolidated data'
        );
      }

      const duration = Date.now() - startTime;

      if (FEATURE_FLAGS.DEBUG_DATA_FLOW) {
        logger.debug({
          slug,
          ipoId,
          duration,
          consolidationMs: consolidationResult.performanceMs,
          totalMs: duration,
        }, '[DataConsolidation] Upsert complete');
      }

      // S-02 hook — the step ledger (B1..B7, F1/F2/F4/F5/F6).
      //
      // THIS is the door the live orchestrators actually use.
      // `BaseScraperOrchestrator` writes through here, NOT through
      // `data-persister.upsertIPO`, so a hook placed only on that function fires
      // for backfill scripts and never for a real scrape — which is exactly what
      // the S-02 proof run caught: after NSE and BSE both wrote Rays of Belief,
      // its ledger still had no B rows. Both doors are hooked, because "the write
      // path" is two functions, not one.
      //
      // Best-effort, after the primary write, like every other post-write side
      // effect (`non-fatal-side-effects.md`).
      try {
        if (isNew) await initStepLedger(ipoId);
        await recordDiscoverySteps(ipoId, {
          source,
          created: isNew,
          fields: Object.keys(consolidatedIPOData).filter((f) => !repositoryDropped.includes(f)),
          offeringType: (consolidatedIPOData as { offeringType?: string }).offeringType ?? null,
          consolidated: true,
          conflictsDetected: consolidationResult.conflictsDetected ?? 0,
          conflictsBySeverity: consolidationResult.conflictsBySeverity ?? {},
          fieldSourcesWritten: FEATURE_FLAGS.ENABLE_SOURCE_TRACKING,
          companyName: scrapedIPO.companyName,
          ...(lotRefusals.length + identifierRefusals.length > 0 ? { refused: [...lotRefusals, ...identifierRefusals] } : {}),
        });
      } catch (ledgerError) {
        logger.warn(
          {
            ipoId,
            source,
            error: ledgerError instanceof Error ? ledgerError.message : String(ledgerError),
          },
          '[DataConsolidation] step-ledger write failed (non-fatal)'
        );
      }

      const result: ConsolidatedUpsertResult = {
        ipoId,
        isNew,
        consolidation: consolidationResult,
        locked: true,
        skipped: false,
        ...(refusedDateFields.length > 0 ? { refusedDateFields } : {}),
        ...(lotRefusals.length > 0 ? { refusedLotFields: lotRefusals.map((r) => r.field) } : {}),
        ...(refusedGateFields.length > 0 ? { refusedGateFields } : {}),
        ...(heldFields.length > 0 ? { heldFields } : {}),
        ...(identifierRefusals.length > 0 ? { refusedIdentifierFields: identifierRefusals.map((r) => r.field) } : {}),
      };

      // Item 21 slice 1 (OD-40). This is the single write choke point CLAUDE.md
      // names, so it is the only honest place to answer "which IPOs did this
      // cycle change?". Recorded from the SAME result the caller receives, so
      // the answer cannot drift from what was actually written, and only when a
      // field really changed - a re-verify that rewrote nothing must not put a
      // page in the refresh list. Deliberately not in a try/catch: it is a
      // Set.add on an in-process Set with no I/O and nothing to fail.
      recordTouchedIfChanged(slug, result);

      return result;
    } catch (error) {
      // #928: a record held for review (OD-68/OD-69/OD-71) is a decision already
      // recorded in audit_logs - a skipped outcome at warn, not a failure.
      if ((error as { name?: string })?.name === 'IdentityHeldForReviewError') {
        logger.warn({ slug, source, reason: (error as Error).message }, '[DataConsolidation] record held for review - nothing written');
        return {
          ipoId: '',
          isNew: false,
          skipped: true,
          locked: false,
          skipReason: 'HELD_FOR_REVIEW: ' + (error as Error).message,
        };
      }
      logger.error(
        {
          slug,
          source,
          error: error instanceof Error ? error.message : String(error),
        },
        '[DataConsolidation] Failed to consolidate and upsert IPO'
      );

      // Return error result
      return {
        ipoId: '',
        isNew: false,
        skipped: true,
        locked: true,
        skipReason: 'ERROR: ' + (error instanceof Error ? error.message : String(error)),
      };
    } finally {
      // Always release lock
      if (lockResult.token) {
        await this.distributedLock.release(slug, lockResult.token);
      }
    }
  }

  /**
   * Map ScrapedIPO to consolidation input format
   */
  private mapScrapedIPOToConsolidationInput(
    scrapedIPO: ScrapedIPO,
    source: ScraperSource
  ): Record<string, any> {
    // W-145: the incoming record used to carry `listingExchange` (SINGULAR)
    // while the stored record carries `listingExchanges` (PLURAL), so the
    // consolidator never compared like with like and the field escaped every
    // priority/merge rule. The singular key is mapped to the canonical array
    // HERE, at the one boundary, and the singular spelling never enters the
    // record shape again. `undefined` (unknown) is OMITTED entirely, so the
    // absent-never-overwrites-present guard keeps the stored value.
    const listingExchanges = toListingExchangesForSource(scrapedIPO.listingExchange, source);

    return {
      companyName: scrapedIPO.companyName,
      segment: scrapedIPO.segment,
      offeringType: scrapedIPO.offeringType,
      sector: scrapedIPO.sector,
      issueSize: scrapedIPO.issueSize,
      priceRangeMin: scrapedIPO.priceRangeMin,
      priceRangeMax: scrapedIPO.priceRangeMax,
      lotSize: scrapedIPO.lotSize,
      faceValue: scrapedIPO.faceValue,
      status: scrapedIPO.status,
      openDate: scrapedIPO.openDate,
      closeDate: scrapedIPO.closeDate,
      allotmentDate: scrapedIPO.allotmentDate,
      listingDate: scrapedIPO.listingDate,
      companyDescription: scrapedIPO.companyDescription,
      registrar: scrapedIPO.registrar,
      leadManagers: scrapedIPO.leadManagers,
      ...(listingExchanges ? { listingExchanges } : {}),
      symbol: scrapedIPO.symbol,
      isin: scrapedIPO.isin,
    };
  }

  /**
   * Map database IPO record to consolidation input format
   */
  private mapIPOToRecord(ipo: any): Record<string, any> {
    return {
      companyName: ipo.companyName,
      segment: ipo.segment,
      offeringType: ipo.offeringType,
      sector: ipo.sector,
      issueSize: ipo.issueSize,
      priceRangeMin: ipo.priceRangeMin,
      priceRangeMax: ipo.priceRangeMax,
      lotSize: ipo.lotSize,
      faceValue: ipo.faceValue,
      status: ipo.status,
      openDate: ipo.openDate,
      closeDate: ipo.closeDate,
      allotmentDate: ipo.allotmentDate,
      listingDate: ipo.listingDate,
      companyDescription: ipo.companyDescription,
      registrar: ipo.registrar,
      leadManagers: ipo.leadManagers,
      listingExchanges: ipo.listingExchanges,
      symbol: ipo.symbol,
      isin: ipo.isin,
    };
  }

  /**
   * Extract consolidated values from consolidation result
   */
  private extractConsolidatedData(
    result: ConsolidationResult,
    originalScraped: ScrapedIPO,
    source: ScraperSource,
    existingIPO: IPO | null | undefined,
    claimed: ReadonlySet<string>
  ): Partial<IPOInsert> {
    const consolidated: any = {};

    // Extract final values from consolidation result
    for (const fieldResult of result.fieldResults) {
      if (!fieldResult.notAWrite) consolidated[fieldResult.fieldName] = fieldResult.finalValue;
    }

    // W-177 round 2 (CRITICAL-1): a field can be missing from `consolidated`
    // for two entirely different reasons, and only ONE of them may fall back
    // to the raw scrape:
    //   (a) consolidation never evaluated the field a value for (honest gap —
    //       e.g. this source's incoming value is genuinely undefined and
    //       there is no stored value either) -> falling back to
    //       `originalScraped.<field>` is a no-op (it's the same undefined).
    //   (b) consolidation evaluated the incoming value and REJECTED it
    //       (T-329 implausible issueSize, DEGENERATE_PRICE_BAND,
    //       VALIDATION_FAILED, TERMINAL_STATUS_KEPT, a lost priority
    //       resolution, ...) -> `finalValue` is the correct answer (often
    //       `undefined`/NULL on a brand-new row with nothing stored yet) and
    //       falling back to `originalScraped.<field>` re-admits the EXACT
    //       value the guard just refused. This was the door Shanti's raw
    //       share count (5,691,200) walked through as `issueSize`.
    // `rejectedSources` always names the incoming source when the incoming
    // value itself was refused (see data-consolidation-service.ts), so any
    // field with a rejectedSources entry naming THIS call's `source` is case
    // (b) — never fall back to the raw scrape for it.
    const rejectedFields = new Set<string>();
    for (const fieldResult of result.fieldResults) {
      if (fieldResult.notAWrite || fieldResult.rejectedSources?.some((r) => r.source === source)) {
        rejectedFields.add(fieldResult.fieldName);
      }
    }
    const fallback = <T>(fieldName: string, value: T): T | undefined =>
      rejectedFields.has(fieldName) ? undefined : value;

    // Ensure required fields have values
    const data: Record<string, unknown> = {
      companyName: consolidated.companyName || fallback('companyName', originalScraped.companyName),
      segment: consolidated.segment ?? fallback('segment', originalScraped.segment) ?? null,
      offeringType: consolidated.offeringType || fallback('offeringType', originalScraped.offeringType),
      sector: consolidated.sector,
      // T-329: issueSize is optional on ScrapedIPO (a source may genuinely
      // have no rupee-convertible value) — `?.toString()` on both sides
      // avoids a TypeError when neither side has a value, leaving it
      // undefined so data-persister.ts's coercePositiveOrNull writes NULL.
      // W-177 round 2: a REJECTED issueSize never falls back to the raw
      // scrape — see `rejectedFields` above.
      issueSize: consolidated.issueSize?.toString() ?? fallback('issueSize', originalScraped.issueSize)?.toString(),
      priceRangeMin: consolidated.priceRangeMin,
      priceRangeMax: consolidated.priceRangeMax,
      lotSize: consolidated.lotSize,
      faceValue: consolidated.faceValue,
      status: consolidated.status || fallback('status', originalScraped.status),
      openDate: consolidated.openDate || fallback('openDate', originalScraped.openDate),
      closeDate: consolidated.closeDate || fallback('closeDate', originalScraped.closeDate),
      allotmentDate: consolidated.allotmentDate,
      listingDate: consolidated.listingDate,
      companyDescription: consolidated.companyDescription,
      registrar: consolidated.registrar,
      leadManagers: consolidated.leadManagers,
      listingExchanges: this.extractListingExchanges(consolidated, originalScraped, source, existingIPO, claimed),
      symbol: consolidated.symbol,
      isin: consolidated.isin,
    };

    // #951: on an UPDATE, a field outside this write's claim is never written.
    // The raw-scrape fallbacks above exist so a brand-new row gets its
    // identity columns; on an existing row they re-wrote whatever the payload
    // happened to carry (an NSE-only opening-day check reduced a stored
    // ['NSE','BSE'] to ['NSE'], a BSE one then to ['BSE']). Deleting the key —
    // not setting it undefined-by-accident — is what keeps the stored column.
    if (existingIPO) {
      for (const key of Object.keys(data)) {
        if (!claimed.has(key)) delete data[key];
      }
    }

    // Bookkeeping this write owns: the row WAS scraped now, whatever it claimed.
    data.lastScrapedAt = new Date();
    return data as Partial<IPOInsert>;
  }

  /**
   * W-145: the consolidated `listingExchanges` (union of exchange
   * self-assertions, resolved by the matrix) is the value; this only decides
   * what to write when consolidation produced nothing for the field.
   *
   * The old body read the SINGULAR key off the consolidated record — a key the
   * consolidator never produced — so it always fell back to the raw scrape and
   * wrote `['NSE','BSE']` for any source that hard-coded 'BOTH', overwriting a
   * correct single-board value on every cycle.
   *
   * `undefined` is returned (not `[]`) when nothing is known, so
   * `buildNonDestructiveUpdate` / the repository leave the stored column alone.
   */
  private extractListingExchanges(
    consolidated: any,
    originalScraped: ScrapedIPO,
    source: ScraperSource,
    existingIPO: IPO | null | undefined,
    claimed: ReadonlySet<string>
  ): ('NSE' | 'BSE')[] | undefined {
    // #951: not claimed -> nothing to write. The old body fell through to the
    // raw scrape and then the stored value, so an unclaimed field was still
    // written — as this source's single board.
    if (!claimed.has('listingExchanges')) return undefined;

    const stored = (existingIPO?.listingExchanges as ('NSE' | 'BSE')[] | null | undefined) ?? undefined;
    const segment = (consolidated.segment ?? originalScraped.segment ?? existingIPO?.segment) as
      | string
      | null
      | undefined;
    const resolved: ('NSE' | 'BSE')[] | undefined =
      (Array.isArray(consolidated.listingExchanges) && consolidated.listingExchanges.length > 0
        ? consolidated.listingExchanges
        : undefined) ??
      toListingExchangesForSource(originalScraped.listingExchange, source) ??
      stored;

    if (resolved === undefined) return undefined;

    // SME invariant, last line of defence on the write itself: an SME issue
    // lists on exactly one board. The consolidator already refuses to MERGE a
    // second exchange onto an SME row (and logs the conflict); if a two-board
    // value still reaches here, keep the stored single board rather than write
    // the violation.
    if (violatesSmeSingleExchange(segment, resolved)) {
      logger.warn(
        { source, segment, resolved, stored },
        '[DataConsolidation] W-145 SME single-exchange invariant — refusing to write two exchanges'
      );
      return stored && stored.length === 1 ? stored : undefined;
    }

    return resolved;
  }

  /**
   * Get consolidation statistics for an IPO
   */
  async getIPOConsolidationStats(ipoId: string) {
    return this.consolidationService.getConsolidationStats(ipoId);
  }

  /**
   * Item 1 slice s5b — the consolidated CHILD-row writer.
   *
   * `consolidatedUpsertIPO` above resolves one field set for one `ipos` row.
   * A child table holds MANY rows per IPO, so resolution has to run once per
   * (row, field) pair, scoped by the row's natural key — otherwise FY2023's
   * stored revenue is read as FY2024's "existing value" and one year's number
   * is kept against a value it never held.
   *
   * This method DECIDES values and writes provenance; it does NOT write the
   * child row itself. The caller already holds that table's repository and its
   * unit/protection rules, and keeping the row write there is what lets the
   * flag-off path stay byte-identical to the pre-slice code.
   *
   * Currently wired for `financial_statements` only (slice scope). The other
   * tables on the item-1 card still take their old path.
   */
  async consolidatedUpsertChildRows(
    ipoId: string,
    tableName: ChildConsolidationTable,
    rows: ChildRowInput[],
    source: ScraperSource,
    docType?: string,
    confidence: number = 100,
    // OD-144: see ConsolidateIPODataInput.planRankWinnerFields. Only the field-plan walk passes it.
    // #1419 `writeRow`: also land the decided values on the child row itself. A caller with no
    // repository of its own for the table (the field-plan walk) MUST pass it; the persisters write
    // their rows themselves and leave it off.
    // F-233 `keepUntrackedStoredValue`: see ConsolidateIPODataInput (the walk sets it for a non-rank-1 answer).
    options?: { planRankWinnerFields?: readonly string[]; writeRow?: boolean; keepUntrackedStoredValue?: boolean }
  ): Promise<ConsolidatedChildRowsResult> {
    const result: ConsolidatedChildRowsResult = {
      rowsProcessed: 0,
      rowsUpdated: 0,
      rowsSkipped: 0,
      conflictsDetected: 0,
      rows: [],
    };

    // Defence in depth. The call site branches on this flag too (that is what
    // keeps the OFF path byte-identical); this second check means a future
    // caller that forgets the branch cannot silently start writing provenance
    // under a flag its operator believes is off.
    if (!FEATURE_FLAGS.ENABLE_CHILD_TABLE_CONSOLIDATION) {
      for (const row of rows) {
        result.rowsSkipped += 1;
        result.rows.push({
          rowKey: row.rowKey,
          existingRowId: row.existingRowId,
          consolidatedData: {},
          fieldsProcessed: 0,
          fieldsUpdated: 0,
          conflictsDetected: 0,
          skipped: true,
          skipReason: 'CHILD_TABLE_CONSOLIDATION_DISABLED',
        });
      }
      return result;
    }

    for (let row of rows) {
      const rowKey = typeof row.rowKey === 'string' ? row.rowKey.trim() : '';

      // A keyless row must never be written under `''`: that is the reserved
      // sentinel for one-row-per-IPO tables, so every keyless row of a
      // multi-row table would collide there and overwrite the others'
      // provenance under the widened unique key. Skip it, count it, and say
      // why — a throw here would abort the whole IPO's persistence for one
      // malformed row, which loses strictly more data than skipping one row.
      if (rowKey === '' && !SINGLETON_ROW_CHILD_TABLES.has(tableName)) {
        result.rowsSkipped += 1;
        result.rows.push({
          rowKey: '',
          existingRowId: row.existingRowId,
          consolidatedData: {},
          fieldsProcessed: 0,
          fieldsUpdated: 0,
          conflictsDetected: 0,
          skipped: true,
          skipReason: 'MISSING_ROW_KEY',
        });
        logger.error(
          { ipoId, tableName, source, docType, fields: Object.keys(row.data ?? {}) },
          '[DataConsolidation] child row has no natural key — refusing to file it under the singleton sentinel'
        );
        continue;
      }

      // D52: a Chittorgarh value never fills a document-only column; the rest of the row still goes through.
      if (source === 'CHITTORGARH') {
        const refused = Object.keys(row.data ?? {}).filter((f) => isDocumentOnlyField(tableName, f));
        if (refused.length > 0) {
          logger.warn(
            { ipoId, tableName, rowKey, source, reason: 'DOCUMENT_ONLY_FIELD', fields: refused },
            '[DataConsolidation] D52: Chittorgarh may only check a document-only field, not fill it'
          );
          const data = Object.fromEntries(Object.entries(row.data).filter(([f]) => !refused.includes(f)));
          if (Object.keys(data).length === 0) {
            result.rowsSkipped += 1;
            result.rows.push({
              rowKey,
              existingRowId: row.existingRowId,
              consolidatedData: {},
              fieldsProcessed: 0,
              fieldsUpdated: 0,
              conflictsDetected: 0,
              skipped: true,
              skipReason: 'DOCUMENT_ONLY_FIELD',
            });
            continue;
          }
          row = { ...row, data };
        }
      }

      // #1419: refuse, BEFORE any provenance is filed, a row this writer could not land (unknown
      // column, a key that names no row and no way to create one, an admin-held field).
      const incomingFields = Object.keys(row.data ?? {});
      if (options?.writeRow) {
        const probe = await this.ipoRepository.probeChildRow(tableName, ipoId, rowKey, incomingFields, source);
        if (probe.writable) {
          // F-233 / OD-168 (financial_data only, the same table the OD-168 keep rule covers): the stored
          // values travel to the consolidator, so a value with no field_sources row is judged as a stored
          // value, never as empty. Every other child table's consolidator input stays as before.
          // A caller's own read wins when given.
          const stored = (probe as Extract<ChildRowProbe, { writable: true }>).existing;
          if (tableName === 'financial_data' && stored && row.existingData === undefined) row = { ...row, existingData: stored };
        }
        if (!probe.writable) {
          // scraper/ compiles without strictNullChecks, so the union does not narrow on `writable`.
          const refused = probe as Extract<ChildRowProbe, { writable: false }>;
          result.rowsSkipped += 1;
          result.rows.push({
            rowKey,
            existingRowId: row.existingRowId,
            consolidatedData: {},
            fieldsProcessed: 0,
            fieldsUpdated: 0,
            conflictsDetected: 0,
            skipped: true,
            skipReason: refused.reason,
          });
          logger.warn(
            { ipoId, tableName, rowKey, source, reason: refused.reason, detail: refused.detail },
            '[DataConsolidation] #1419 child row cannot be landed — refused before provenance'
          );
          continue;
        }
      }

      // D56: a value landed by this call is checked first; a refused one files no provenance.
      let incomingRow: Record<string, unknown> = row.data ?? {};
      let refusedByCheck: string[] = [];
      if (options?.writeRow) {
        const gate = await gateStoredChildColumns((this.ipoRepository as unknown as { db: unknown }).db, { door: 'consolidation.child-row', source, ipoId, table: tableName, values: incomingRow });
        incomingRow = withoutRefused(incomingRow, gate.refused);
        refusedByCheck = gate.refused;
        // A refused valuation figure that is already stored leaves the page too.
        if (tableName === 'ipo_valuation' && gate.refused.length > 0) {
          try {
            const db = (this.ipoRepository as unknown as { db: never }).db;
            const outcome = await clearRefusedValuation(db, {
              ipoId,
              documentId: (row.lineage as { documentId?: string } | undefined)?.documentId ?? null,
              docType: docType ?? '',
              refused: gate.refused.map((column) => ({ column, value: (row.data as Record<string, unknown>)[column] })),
              written: new Set(),
            });
            // The page reads this list through a 30 minute cache (R-PR2166 W4).
            if (outcome.cleared.length > 0 && this.redis) await new IpoValuationRepository(db, this.redis).invalidate(ipoId);
          } catch (error) {
            const cause = error instanceof Error ? (error.cause as { message?: string; code?: string } | undefined) : undefined;
            logger.error(
              { ipoId, rowKey, errorClass: 'REFUSED_VALUATION_CLEAR_FAILED', error: error instanceof Error ? error.message : String(error), cause: cause?.message, code: cause?.code },
              '[DataConsolidation] refused valuation figures could not be cleared; stored values kept'
            );
          }
        }
      }

      const consolidation = await this.consolidationService.consolidateIPOData({
        ipoId,
        tableName,
        rowKey,
        incomingData: incomingRow,
        source,
        existingData: row.existingData,
        confidence,
        docType,
        incomingLineage: row.lineage,
        storedDocumentRefs: row.storedDocuments,
        planRankWinnerFields: options?.planRankWinnerFields,
        keepUntrackedStoredValue: options?.keepUntrackedStoredValue,
      });

      // #1419: the decided value of every field this row carried lands on the row, in the same call
      // that filed its provenance — the column then holds what field_sources says it holds.
      let rowWrite: ChildRowWrite | undefined;
      if (options?.writeRow) {
        const decided = consolidation.consolidatedData ?? {};
        const values: Record<string, unknown> = {};
        for (const field of incomingFields) {
          if (decided[field] !== undefined && !refusedByCheck.includes(field)) values[field] = decided[field];
        }
        rowWrite =
          Object.keys(values).length === 0
            ? { written: false, reason: 'NO_DECIDED_VALUE', dropped: incomingFields }
            : await this.ipoRepository.writeChildRowFields(tableName, ipoId, rowKey, values, source);
        // Every value refused by the check: nothing was decided or filed, so this is no lost write.
        if (!rowWrite.written && !incomingFields.every((f) => refusedByCheck.includes(f))) {
          const notWritten = rowWrite as Extract<ChildRowWrite, { written: false }>;
          logger.error(
            { ipoId, tableName, rowKey, source, reason: notWritten.reason, dropped: notWritten.dropped },
            '[DataConsolidation] #1419 provenance filed but the child row was NOT written'
          );
        }
      }

      result.rowsProcessed += 1;
      result.conflictsDetected += consolidation.conflictsDetected;
      if (consolidation.fieldsUpdated > 0) result.rowsUpdated += 1;
      result.rows.push({
        rowKey,
        existingRowId: row.existingRowId,
        consolidatedData: consolidation.consolidatedData ?? {},
        fieldResults: consolidation.fieldResults,
        fieldsProcessed: consolidation.fieldsProcessed,
        fieldsUpdated: consolidation.fieldsUpdated,
        conflictsDetected: consolidation.conflictsDetected,
        skipped: false,
        ...(rowWrite ? { rowWrite } : {}),
        ...(refusedByCheck.length > 0 ? { refusedGateFields: refusedByCheck } : {}),
      });
    }

    return result;
  }
}

// ConsolidatedUpsertResult is already exported at its `export interface`
// declaration above (TS2484: this was a duplicate re-export of the same
// name, which tsc treats as a conflict).
