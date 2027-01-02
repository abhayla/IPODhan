/**
 * Data Consolidation Service
 * Intelligently merges IPO data from multiple scrapers
 *
 * Core Responsibilities:
 * 1. Compare incoming scraper data with existing database values
 * 2. Detect conflicts using normalized comparison
 * 3. Resolve conflicts based on field-specific priority matrix
 * 4. Track which scraper provided each field (audit trail)
 * 5. Log conflicts for admin review
 *
 * Architecture:
 * - Uses field-priority-matrix for source priority
 * - Uses normalization-engine for accurate value comparison
 * - Uses field-sources-repository for audit tracking
 * - Uses data-conflicts-repository for conflict logging
 * - Implements distributed locking to prevent race conditions
 *
 * Performance:
 * - Target: <500ms per IPO consolidation
 * - Batch processing support for multiple fields
 * - Redis caching for frequently accessed data
 */

import { statedNoticeBeatsList } from './stated-pull-notice.js';
import type {
  ScraperSource,
  FieldRules,
} from '../config/field-priority-matrix';
import { exchangeHasNoValue, isOrderedField, rankOrderMode, type OrderWinner } from '@ipodhan/shared/write-path';
import { judgeByOwnersOrder } from './rank-order-live.js';
import { exchangeRevisionProvenFor } from '@ipodhan/shared/repositories';
import { refusesLiveIdentityChange } from './live-same-ipo-rules.js';
import { exchangeMayRevise } from './exchange-revision.js';
import { valuesEqualForWrite } from './write-value-equality.js';
import {
  allowsSameSourceRefresh,
  inDocumentRefreshWindow,
  allowsWebsiteSelfCorrection,
  incomingDocumentOutranksStored,
  getFieldRules,
  getSourcePriority,
  isTimeBased,
  outranksUntrackedByMatrix,
} from '../config/field-priority-matrix';
import { isFlipped } from '../config/switchover.js';
import { policyGoverns, hasManifestRow } from '../config/field-priority-matrix';
import { fieldNameToColumn } from '../config/field-name-case.js';
import { resolveFieldSourcePolicy, policyOriginString } from '../config/field-source-policy.js';
import { mapManifestSourceToScraperSource, writerSourceToManifestCode } from '../config/field-source-codes.js';
import type { IpoTypeKey } from './field-plan-generator.js';
import {
  normalize,
  areEquivalent,
  getConflictSeverity,
  validateValue,
} from './normalization-engine';
import { confidenceFor } from '../config/source-confidence';
import type { ConflictSeverity } from '../config/source-confidence';
import { FEATURE_FLAGS, shouldUseFeature } from '../config/feature-flags';
import {
  violatesSmeSingleExchange,
  decideListingExchangesOd129,
  OD129_DOCUMENT_DISAGREES_REASON,
  collapseSmeExchanges,
  SME_SINGLE_EXCHANGE_CONFLICT_REASON,
  type SmeCollapseEvidence,
} from './listing-exchange-resolution.js';
import logger from '../utils/logger.js';
import { resolveTradingHolidays, type TradingCalendar } from './trading-calendar.js';
import type { FieldDocumentRef } from '../../config/document-field-order.mjs';
import { OUTCOME_CODE, outcomeCategoryOf, outcomeCodeNameOf } from './consolidation-outcome-codes.js';
import { sql } from 'drizzle-orm';
import { decideHardDate, exchangeOrder, hardDatePlace, type Exchange } from '../utils/hard-date-order.js';
import { hardDatesToKeepOnCreate } from '../utils/hard-date-source-trust.js';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { completeLiveTermsMove, LIVE_TERM_FIELDS, type LiveTermField } from '../utils/live-terms-order.js';
import {
  DATE_DIFFERS_SOURCE_ORDER,
  SOURCE_CHANGED_OWN_VALUE,
  UNTRACKED_STORED_VALUE_DIFFERS,
  isBehaviourConflict,
  isWriterBookkeepingField,
} from '@ipodhan/shared/utils/conflict-reasons';
import {
  isBackwardMove,
  decideBackwardMove,
  ladderDay,
  BACKWARD_DRIVING_FIELD,
  EXCHANGE_SOURCES as LADDER_EXCHANGE_SOURCES,
  LADDER_EVIDENCE_FIELDS,
  type StatusEvidence,
} from '@ipodhan/shared/utils/ipo-status-ladder';
import { readDatabaseNow } from '@ipodhan/shared/db/database-clock';
import { statusRunsAheadOfWindow, type StoredBiddingDates } from './website-status-guard.js';
import { toUtcEpochDay, toUtcEpochMs } from '../utils/date-string-parsing.js';
import { documentBidDateRefused } from './document-bid-date-guard.js';
import { validateFieldValue, type ValidationRule } from './field-extraction-validation.js';
import { loadValidationRules } from '../config/validation-rules-loader.js';
import { resolveIpoTypeKey } from './field-plan-generator.js';

/**
 * A1 (E-A36b): a gate refusal for an IPO that has no row yet. `recordFailure` needs the created row's id,
 * so the record is held and the caller records it with `recordDeferredFailures` after its create.
 */
export type DeferredFailureRecord = {
  tableName: string;
  fieldName: string;
  rowKey: string;
  documentId: string | null;
  documentSha256: string | null;
  ruleId: string;
  rankAttempted: ScraperSource;
  extractedValue: string;
  cause: string;
};

/**
 * Result of field consolidation
 */
/**
 * #1368: input of `DataConsolidationService.runPreRankChecks`. Everything the checks read is passed in,
 * so the fallback door can run them with no consolidation call in flight.
 */
export interface PreRankCheckInput {
  ipoId: string;
  tableName: string;
  rowKey?: string;
  fieldName: string;
  incomingValue: any;
  incomingSource: ScraperSource;
  incomingDocType?: string;
  existingSource?: ScraperSource;
  /** The stored value (tracked or not); returned untouched on a refusal. */
  storedValue: any;
  segment?: string | null;
  heldDates?: { openDate: any; closeDate: any; listingDate: any; segment: any };
  incomingDates?: { openDate: any; closeDate: any; listingDate: any; segment: any };
  scrapedAt?: Date;
  /** Manifest ipoType for the incapable-source policy; MAINBOARD when omitted. */
  ipoType?: string;
  /** OD-21 row context. */
  offeringType: string;
  documentId: string | null;
  documentSha256: string | null;
  /** Shadow mode records no data_conflicts row. */
  shadowMode: boolean;
  /** A1: where a gate refusal for ipoId 'new' is held for the caller to record after its create. */
  deferFailureTo?: DeferredFailureRecord[];
}

/** PASS = write; NO_INCOMING_VALUE = nothing usable came in; REFUSED = keep the stored value (or empty). */
export type PreRankCheckOutcome =
  | { status: 'PASS' }
  | { status: 'NO_INCOMING_VALUE' }
  | { status: 'REFUSED'; reason: string; result: FieldConsolidationResult };

export interface FieldConsolidationResult {
  fieldName: string;
  finalValue: any;
  chosenSource: ScraperSource;
  hadConflict: boolean;
  conflictSeverity?: 'INFO' | 'WARNING' | 'CRITICAL';
  conflictReason?: string;
  rejectedSources?: Array<{
    source: ScraperSource;
    value: any;
    reason: string;
  }>;
  /** This call has no value for the field: it is left out of the consolidated data, so no caller writes it. */
  notAWrite?: boolean;
}

/**
 * Item 15 (F-49 / W-106): the four-way split behind the single `valueChanged`
 * boolean, so a re-ask that writes because `valueActuallyChanged` ALONE
 * decided it (same source, value genuinely different after normalization) is
 * countable separately from a write decided by a different/higher-priority
 * source. Without the split, a healthy PULL-NOOP ratio and a
 * `valueActuallyChanged` that has never once decided anything look identical.
 */
export interface NoopSuppressionCounts {
  writtenNoExisting: number; // !existingValueFromMap
  writtenDifferentSource: number; // hadDifferentSource
  writtenSameSourceChanged: number; // valueActuallyChanged alone decided it
  suppressedNoop: number; // existingValueFromMap && !valueChanged
}

/**
 * Result of full IPO data consolidation
 */
export interface ConsolidationResult {
  ipoId: string;
  fieldsProcessed: number;
  fieldsUpdated: number;
  conflictsDetected: number;
  conflictsBySeverity: {
    INFO: number;
    WARNING: number;
    CRITICAL: number;
  };
  fieldResults: FieldConsolidationResult[];
  consolidatedData?: Record<string, any>; // Final merged data
  errors: Array<{
    fieldName: string;
    error: string;
  }>;
  performanceMs: number;
  // Item 15: only populated on the main consolidateIPOData path (the loop that
  // computes valueActuallyChanged) — undefined on the fallback/degenerate/
  // widen-band paths, which decide writes on different logic entirely.
  noopSuppression?: NoopSuppressionCounts;
  /**
   * OD-131: the provenance writes this call decided, held back because the caller passed
   * `deferProvenance: true`. The caller commits them with `commitDeferredProvenance` AFTER its
   * own write-path refusals (sanitizers, date guards) have run, so a value the write path
   * refused never gets a `field_sources` row. Undefined when provenance was written inline.
   */
  deferredProvenance?: DeferredProvenanceWrite[];
  /** A1 (E-A36b): gate refusals for an IPO with no row yet, to record with the created id. */
  deferredFailures?: DeferredFailureRecord[];
  /** Set only by a live band-and-lot move: the write keeps all of these columns, or none of them. */
  writeTogether?: readonly string[];
}

/**
 * OD-131: one held-back `field_sources` write (the exact arguments `trackFieldSource` received).
 * Opaque to callers apart from the key fields they need to decide whether the value was stored.
 */
export interface DeferredProvenanceWrite {
  ipoId: string;
  tableName: string;
  rowKey?: string;
  fieldName: string;
  value: any;
  source: ScraperSource;
  incoming?: IncomingLineage;
  conflicts?: ConflictSeverity[];
  confirmations?: number;
  previousValue?: any;
  previousSource?: ScraperSource;
  takeOverSource?: boolean;
}

/**
 * Input for consolidation
 */
export interface ConsolidateIPODataInput {
  ipoId: string;
  tableName: string;
  /**
   * OD-144 (owner, 2026-09-30; §2.8): camelCase fields of THIS write whose incoming source is the
   * rank-1 source of the plan for the IPO's CURRENT type AND which hold a value kept and queued
   * under OD-142 ("source no longer first"). For those fields the plan's rank decides: the
   * incoming value replaces the kept one even where the write-priority matrix (or the live-IPO
   * HOLD, which guards the same matrix disagreement) would keep it. Never set for an ADMIN value.
   * Only the field-plan walk sets it, and only after reading the open queue item.
   */
  planRankWinnerFields?: readonly string[];
  /** Requirement 1.9: set only by the pull-notice check (see `stated-pull-notice.ts`). */
  statedPullNotice?: boolean;
  /**
   * F-233: a stored value with NO field_sources row has an unknown owner. When set, such a value is KEPT
   * (an equal value is still confirmed) -- the field-plan walk sets it for an answer that is not the
   * plan's rank-1 source, so a lower-ranked website answer never replaces a value that may have come
   * from the offer document (OD-73, Appendix A). Unset = the M-1 untracked rule unchanged.
   */
  keepUntrackedStoredValue?: boolean;
  /**
   * Natural key of the row within `tableName`. `''` (the default) for every table with
   * exactly one row per IPO — `ipos`, `ipo_details`, `anchor_investors`, `financial_data`.
   * Non-empty for tables that hold several rows per IPO (`financial_statements`:
   * `'2024:RESTATED'`, `peer_companies`: the peer's normalized name). See schema.ts's
   * `field_sources.rowKey` comment for the per-table convention.
   */
  rowKey?: string;
  incomingData: Record<string, any>;
  /**
   * OD-66 (owner, 2026-09-21): keys of `incomingData` this write is NOT
   * claiming — facts the caller had to supply so the write could be JUDGED,
   * never values the source is asserting.
   *
   * The filing persister must send five identity fields read off the STORED
   * row (`companyName`, `segment`, `offeringType`, `status`,
   * `listingExchange`) plus `openDate`/`closeDate` fallbacks, because
   * `computeIpoIdentitySlug` needs them to resolve the row at all. Without
   * this parameter the consolidator cannot tell them from real claims: it
   * iterates every key of `incomingData` as a claim by `source`, so a
   * corrigendum that never mentioned `status` re-stamped its provenance as
   * DRHP and — the real damage — reached `autoResolveConverged`, closing an
   * open disagreement about a field that document never read. The value never
   * moved; the audit trail did.
   *
   * The field-plan walk solved the same shape with `onlyFields`
   * (`field-plan-walk.ts:225`, "fabricated provenance for fields the walk
   * never fetched"). This is its inverse and composes with it: name what is
   * context, keep everything else a claim.
   *
   * `undefined` (omitted) means "every key is a claim" — today's behaviour,
   * unchanged for every existing caller.
   */
  contextFields?: string[];
  source: ScraperSource;
  existingData?: Record<string, any>;
  confidence?: number; // 0-100 confidence score for incoming data
  shadowMode?: boolean; // If true, returns consolidated data without DB writes
  scrapedAt?: Date; // Timestamp when data was scraped (for time-based priority)
  /**
   * T-520 round 2: which offer document this write came from (DRHP / RHP /
   * PROSPECTUS / PRICE_BAND_AD / CORRIGENDUM). All of them arrive as source
   * `DRHP`, so without this a re-extraction of an old RHP could overwrite a
   * price-band advertisement's band purely by being written later.
   */
  docType?: string;
  /**
   * #1364: reads `documents.filing_date` for the named document ids, so two documents of equal rank
   * are ordered by filing date (OD-30) instead of write time. Optional: absent (tests, callers without
   * a database) leaves equal-rank documents to the newest-write rule, as before.
   */
  documentFilingDates?: (documentIds: string[]) => Promise<Map<string, string | null>>;
  /**
   * Item 4 (OD-21), card fork C-2 resolved as the card recommends: offering
   * type and document identity are properties of the ROW being consolidated,
   * not of an individual field, so they are threaded ONCE per row here rather
   * than onto every one of the ~15 `consolidateField` params objects.
   * `offeringType` falls back to `incomingData`/`existingData` when a caller
   * has not been updated; the two document fields stay null until a caller
   * supplies them (both columns are nullable by design — a class-T/X/M field
   * can fail a rule with no document behind it at all).
   */
  offeringType?: string;
  incomingDocumentId?: string | null;
  incomingDocumentSha256?: string | null;
  /**
   * #993: `field_sources.data_lineage` for the values THIS caller supplies (the filing persister's
   * `{method, docType, documentId, sourceSha, ...}`). Merged into a provenance row only when the
   * row is written with `source` equal to this input's `source` — the incoming value (or the
   * incoming source's confirmation of it) is what the row then records. A row written for another
   * source (a set merge or SME collapse kept under the stored owner) never receives it: stamping
   * this document on a value another source owns would name the wrong evidence.
   */
  incomingLineage?: Record<string, unknown> | null;
  /** Per field, the document the stored value came from, used only when its provenance names none. */
  storedDocumentRefs?: Record<string, FieldDocumentRef>;
  /**
   * OD-131 ("Rejected = never set", 2026-09-27): hold every `field_sources` write this call
   * decides and return it in `ConsolidationResult.deferredProvenance` instead of writing it.
   * For a caller that applies its own refusals AFTER consolidation (data-persister's
   * `sanitizeIpoWriteFields`, the #180 F2 date guard): it commits only the writes whose value it
   * actually stored. Without this, a refused value kept a provenance row and the source's next
   * valid value read as a "changed own value" (OD-75). Default false: inline writes, unchanged.
   */
  deferProvenance?: boolean;
}

/** #993: the incoming caller's lineage, tagged with the source it speaks for. */
interface IncomingLineage {
  source: ScraperSource;
  lineage: Record<string, unknown>;
}

/**
 * Conflict information for logging
 */
interface ConflictInfo {
  ipoId: string;
  tableName: string;
  /** Natural key of the conflicting row within `tableName`; `''` for singleton tables. */
  rowKey?: string;
  fieldName: string;
  existingValue: any;
  existingSource: ScraperSource;
  incomingValue: any;
  incomingSource: ScraperSource;
  normalizedExisting: any;
  normalizedIncoming: any;
  severity: 'INFO' | 'WARNING' | 'CRITICAL';
  reason: string;
  // W-48: the source whose VALUE was actually kept/written after all
  // resolution branches ran (priority, untracked replace, set merge, tiebreak
  // etc). MUST be passed by the caller, never re-derived from `reason` here —
  // `reason === 'SOURCE_PRIORITY'` does not imply existingSource won (incoming
  // wins SOURCE_PRIORITY too when it outranks existing), and DEEPA's
  // faceValue/issueSize conflict rows were mislabeled NSE while DRHP's value
  // was the one actually stored.
  chosenSource: ScraperSource;
}

/** OD-144: the field-result reason when the current type's rank-1 answer replaced an OD-142 kept value. */
export const PLAN_RANK_REPLACED_KEPT_VALUE = OUTCOME_CODE.PLAN_RANK_REPLACED_KEPT_VALUE;

const PRICE_BAND_FIELDS = ['priceRangeMin', 'priceRangeMax'] as const;

/**
 * T-328 (LIFECYCLE-1 step, per docs/architecture/fable-review-2026-08-24.md
 * §5 converged order — no new tables): the fields the cross-source-
 * disagreement monitor already treats as HIGH_VALUE (price band + hard
 * dates). An unresolved cross-source disagreement on one of these, on a
 * live IPO, must never be asserted one-sided by resolveConflict — see HOLD
 * below. Kept in sync with `HIGH_VALUE_FIELDS` in
 * `cross-source-disagreement-monitor.ts` (that module owns detection; this
 * one owns correction — the whole point of this task is coupling the two).
 */
const HIGH_VALUE_LIVE_FIELDS = new Set<string>([
  'priceRangeMin',
  'priceRangeMax',
  'openDate',
  'closeDate',
]);

/**
 * OD-73 / OD-35 (owner, 2026-09-23): the dates an exchange states — open, close, listing. When
 * the exchange that set one sends a different value, that is a postponement and it updates the
 * same row; a website that set a date cannot move it on its own (equal rank is ignored).
 */
// allotmentDate (review round 1, MINOR-4): §1.11 row 19 names it "Named exception E-1 — it moves
// whenever the window moves", and OD-57(a) gives dates to the exchange.
const EXCHANGE_TIMETABLE_FIELDS = new Set<string>(['openDate', 'closeDate', 'listingDate', 'allotmentDate']);

function isExchangePostponement(fieldName: string, existingSource: ScraperSource, incomingSource: ScraperSource): boolean {
  return (
    EXCHANGE_TIMETABLE_FIELDS.has(fieldName) &&
    EXCHANGE_SOURCES.has(incomingSource) &&
    existingSource === incomingSource
  );
}

/** W11-02: lists a document or exchange may only replace with at least as many entries. */
const DOCUMENT_LIST_FIELDS: ReadonlySet<string> = new Set(['leadManagers', 'objectives']);

function distinctEntries(list: unknown[]): number {
  return new Set(
    list
      .map((entry) => (typeof entry === 'string' ? entry : JSON.stringify(entry)))
      .map((name) => name.toLowerCase().replace(/&/g, 'and').replace(/\b(private|pvt|limited|ltd)\b/g, '').replace(/[^a-z0-9]/g, ''))
      .filter(Boolean)
  ).size;
}

function isShorterList(fieldName: string, incoming: unknown, stored: unknown): boolean {
  if (!DOCUMENT_LIST_FIELDS.has(fieldName) || !Array.isArray(incoming) || !Array.isArray(stored)) return false;
  return distinctEntries(incoming) < distinctEntries(stored);
}

function filedEarlier(stored: FieldDocumentRef | undefined, incoming: FieldDocumentRef | undefined): boolean {
  if (!stored?.filingDate || !incoming?.filingDate) return false;
  // Both are ISO `YYYY-MM-DD` filing dates: compared as text, no Date parsing.
  return String(incoming.filingDate).slice(0, 10) < String(stored.filingDate).slice(0, 10);
}

/**
 * The stored value's own document read again (its newest read wins). An anchor allocation report is not
 * an offer document and carries no id, so a later read of it still replaces the earlier one.
 */
function isReReadOfStored(stored: FieldDocumentRef | undefined, incoming: FieldDocumentRef | undefined): boolean {
  if (!stored?.docType || !incoming?.docType) return false;
  if (stored.docType === 'ANCHOR_ALLOCATION_REPORT') return incoming.docType === stored.docType;
  return Boolean(stored.documentId) && stored.documentId === incoming.documentId;
}

/** IPO lifecycle states in which a HIGH_VALUE field dispute must HOLD rather than assert one-sided. */
const LIVE_STATUSES = new Set<string>(['UPCOMING', 'OPEN']);

/**
 * W-160: the two primary exchanges. Consensus BETWEEN these two (regardless
 * of which aggregator source is currently held) is the strongest possible
 * signal that a held value is wrong — see `resolveHighValueHoldEscape` below.
 */
const EXCHANGE_SOURCES = new Set<ScraperSource>(['NSE', 'BSE']);

/**
 * W-160: max days between close and listing the invariant tolerates, by
 * segment. Anything else (segment absent, e.g. RIGHTS/InvIT/REIT) uses the
 * MAINBOARD figure — the wider of the two — so the invariant never
 * false-positives on a segment it can't classify.
 */
const MAX_LISTING_GAP_DAYS: Record<string, number> = {
  MAINBOARD: 12,
  SME: 6,
};

function toEpochDay(value: any): number | null {
  // W-160b: was `new Date(value).getTime()` — a bound local-TZ parse of a
  // raw date string (T-327 class); `toUtcEpochDay` computes the UTC
  // calendar day explicitly and never re-parses via `new Date(rawString)`.
  return toUtcEpochDay(value);
}

/**
 * W-160: open < close < listing, plus the close→listing gap-by-segment. Only
 * checks pairs where BOTH sides are present/parseable — missing data is
 * "can't judge", never treated as a violation (a false-positive override is
 * worse than leaving an already-conservative HOLD in place).
 */
function datesSatisfyOrderInvariant(
  openDate: any,
  closeDate: any,
  listingDate: any,
  segment: any
): boolean {
  const open = toEpochDay(openDate);
  const close = toEpochDay(closeDate);
  const listing = toEpochDay(listingDate);

  if (open !== null && close !== null && !(open < close)) return false;
  if (close !== null && listing !== null) {
    if (!(close < listing)) return false;
    const maxGap = MAX_LISTING_GAP_DAYS[String(segment)] ?? MAX_LISTING_GAP_DAYS.MAINBOARD;
    if (listing - close > maxGap) return false;
  }
  return true;
}

type HeldDateSet = {
  openDate: any; closeDate: any; listingDate: any; segment: any;
  openSource?: ScraperSource | null; closeSource?: ScraperSource | null;
};
type IncomingDateSet = {
  openDate: any; closeDate: any; listingDate: any; segment: any;
};

/** Websites allowed to correct a self-contradicting held pair (runnable website sources only). */
const IMPOSSIBLE_PAIR_CORRECTING_SOURCES: ReadonlySet<string> = new Set(['CHITTORGARH']);
/** Holders whose value a website may never replace, even from an impossible pair (E-1, OD-73). */
const IMPOSSIBLE_PAIR_PROTECTED_HOLDERS: ReadonlySet<string> = new Set(['NSE', 'BSE', 'ADMIN']);

/**
 * A held open/close pair that contradicts itself: both present and open is not strictly before
 * close. Absent data never counts (a missing date cannot be judged).
 */
export function heldOpenNotBeforeClose(held: { openDate: any; closeDate: any }): boolean {
  const open = toEpochDay(held.openDate);
  const close = toEpochDay(held.closeDate);
  return open !== null && close !== null && !(open < close);
}

/**
 * W-160 round 2 (MAJOR-3): the STRICT counterpart to
 * `datesSatisfyOrderInvariant` above, used ONLY to decide whether an
 * INCOMING candidate triple is trustworthy enough to override a held value.
 * Unlike the lenient version (which treats a missing date as "can't judge,
 * don't block"), this one requires ALL THREE dates to be present and
 * parseable — an incoming triple with an unknown listingDate must never
 * silently pass just because there was nothing to check. Also checks
 * open < listing explicitly (not just close < listing): a corrupt/garbage
 * listingDate that happens to sit before the incoming OPEN date (the exact
 * Kanohar shape: listing Sep-16 vs a wrong held open of Dec-09) must
 * disqualify the escape rather than being silently accepted.
 */
function datesFullySatisfyInvariant(
  openDate: any,
  closeDate: any,
  listingDate: any,
  segment: any
): boolean {
  const open = toEpochDay(openDate);
  const close = toEpochDay(closeDate);
  const listing = toEpochDay(listingDate);

  if (open === null || close === null || listing === null) return false;
  if (!(open < close)) return false;
  if (!(open < listing)) return false;
  if (!(close < listing)) return false;

  const maxGap = MAX_LISTING_GAP_DAYS[String(segment)] ?? MAX_LISTING_GAP_DAYS.MAINBOARD;
  if (listing - close > maxGap) return false;

  return true;
}

/**
 * W-160 round 2 (MAJOR-3): a consensus row older than this is not trusted as
 * still-live agreement — an exchange's stance from weeks ago proves nothing
 * about what it would say today. 7 days comfortably spans one IPO's HOLD
 * window (open→listing is at most ~3 weeks) without keeping stale rows alive
 * indefinitely.
 */
const HOLD_CONFLICT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * W-160b: is a `data_conflicts.detected_at` value within `HOLD_CONFLICT_MAX_AGE_MS`
 * of `now`? Uses `toUtcEpochMs` (Date passthrough / explicit UTC parse) instead of
 * `new Date(row.detectedAt).getTime()` (T-327 ratchet class). An unparseable
 * `detectedAt` can't be judged fresh, so it fails closed (treated as stale).
 */
function isDetectedAtStillFresh(detectedAt: unknown, now: number): boolean {
  const detectedAtMs = toUtcEpochMs(detectedAt);
  if (detectedAtMs === null) return false;
  return now - detectedAtMs <= HOLD_CONFLICT_MAX_AGE_MS;
}

/**
 * W-60: terminal `ipo_status` values (commit 4a96ab7d). Once an IPO is
 * WITHDRAWN or POSTPONED, the web updater's own `TERMINAL_STATUSES` guard
 * (`web/lib/services/status-updater-service.ts`) refuses to move it back —
 * but the scraper's per-field resolver had no matching guard, so a stored
 * terminal value was silently overwritten by the next ordinary NSE/BSE
 * status write via plain source priority. Defined locally (not imported
 * from web) to keep the scraper package dependency-free of web.
 */
// #983 / OD-132: DELISTED (set by the post-listing price job) is terminal too, so an ordinary
// NSE/BSE status write cannot take it back to LISTED.
/** #1256: a scraped `ipos.status` that would move down the ladder without an exchange relaunch. */
export const BACKWARD_STATUS_KEPT = OUTCOME_CODE.BACKWARD_STATUS_KEPT;

// #1298 (§2.9, owner 2026-09-08): POSTPONED is NOT terminal — "it comes back". It is held by its own
// guard (`POSTPONED_KEPT_NO_RELAUNCH` below) until a relaunch filing arrives (OD-139).
export const TERMINAL_IPO_STATUSES: ReadonlySet<string> = new Set<string>(['WITHDRAWN', 'DELISTED']);

/** #1298: a stored POSTPONED kept because no relaunch filing has arrived since the postponement. */
export const POSTPONED_KEPT_NO_RELAUNCH = OUTCOME_CODE.POSTPONED_KEPT_NO_RELAUNCH;

// #1379 round 3: every rejected-source code lives in ONE categorized table (consolidation-outcome-codes.ts);
// the emit sites below use OUTCOME_CODE.<NAME>, and a static test proves every emit is a table entry.
export { OUTCOME_CODE, outcomeCategoryOf } from './consolidation-outcome-codes.js';

/** True only for a KEEP code from the table; every REFUSE code AND every unknown code is false (fail closed). */
export function isPriorityLossReason(reason: unknown): boolean {
  return outcomeCodeNameOf(reason) !== null && outcomeCategoryOf(reason) === 'KEEP';
}

/**
 * `field_sources.previous_value` is a text column; `String(['BSE','NSE'])`
 * writes the lossy `BSE,NSE`, so objects/arrays are JSON-encoded (matching how
 * `data_conflicts.value1/value2` are stored).
 */
function serializeFieldValue(value: any): string {
  return typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value);
}

/**
 * #993: the `data_lineage` one provenance row is written with. The incoming caller's lineage (the
 * filing persister's `{method, docType, documentId, sourceSha, ...}`) is included ONLY when the row
 * is written for the incoming source itself; a row written for the stored owner (set merge, SME
 * collapse) gets none of it, because that document is not the evidence for that row. The policy
 * origin, when present, is always recorded. `undefined` when there is nothing to record, so the
 * repository's merge leaves any stored lineage as it is (unchanged from before #993).
 */
export function provenanceLineage(
  incoming: { source: string; lineage: Record<string, unknown> } | undefined,
  rowSource: string,
  policyOrigin: string | undefined
): Record<string, unknown> | undefined {
  const fromIncoming = incoming && incoming.source === rowSource ? incoming.lineage : undefined;
  if (!fromIncoming && !policyOrigin) return undefined;
  return { ...(fromIncoming ?? {}), ...(policyOrigin ? { policyOrigin } : {}) };
}

/**
 * Item 3 slice S1d: the configuration that decided this write, for `field_sources.data_lineage`.
 * Returns `undefined` (no policy origin) when the field has no manifest row at all — the write
 * was then decided purely by the legacy matrix through the shim (field-priority-matrix.ts), not
 * by any resolver configuration.
 *
 * `resolveFieldSourcePolicy`'s `origin` is built from `manifest.version` BEFORE the ipoType-
 * specific rank lookup (field-source-policy.ts) — it is the SAME value for every `ipoType`, so
 * this always resolves with 'MAINBOARD' rather than threading the caller's real ipoType through
 * every one of `trackFieldSource`'s nine call sites for a value that would not change.
 */
function computePolicyOrigin(fieldName: string, tableName: string): string | undefined {
  // CRITICAL-1 (Tier A review, PR #753): this must be byte-identical to origin/main when the
  // flag is off -- no manifest load, no resolver call. Previously this ran unconditionally
  // (no flag guard at all), which loaded+validated the 190-row manifest on EVERY write even
  // with ENABLE_POLICY_WRITER off (the prod default via slotAwareFlagDefault).
  if (!FEATURE_FLAGS.ENABLE_POLICY_WRITER) return undefined;
  if (!hasManifestRow(fieldName, tableName)) return undefined;
  try {
    const policy = resolveFieldSourcePolicy({
      table: tableName,
      column: fieldNameToColumn(fieldName),
      ipoType: 'MAINBOARD',
    });
    return policyOriginString(policy.origin);
  } catch {
    return undefined;
  }
}

/**
 * M-1: may `source` replace a stored value that has NO provenance row?
 *
 * Item 3 slice S1b: when the field's reconciliation group is FLIPPED (and `ENABLE_POLICY_WRITER`
 * is on), the untracked rule is redefined per card finding 2 — any source the resolver RANKS for
 * this table/column/ipoType may replace an untracked value (ADMIN included). This intentionally
 * widens the legacy rule ("strictly better than the single WORST-ranked source the field
 * lists"): with a two-rank policy like `ipos.issue_size` -> [DOC, CHITTORGARH], the old rule made
 * the second (and worst-listed) rank, CHITTORGARH, permanently unable to heal an untracked value
 * — exactly the #728 prod class (27 staging rows a BSE-only history could never repair). Being
 * ranked at all is proof enough the manifest trusts this source for this field.
 *
 * Unflipped fields (or the flag off) keep today's rule UNCHANGED, delegated to
 * `outranksUntrackedByMatrix` in field-priority-matrix.ts — moved there in this slice so the
 * worst-rank arithmetic lives in one place, not duplicated across the flip boundary.
 */
function outranksUntrackedValue(
  fieldName: string,
  source: ScraperSource,
  tableName?: string,
  ipoType: IpoTypeKey = 'MAINBOARD'
): boolean {
  if (tableName && FEATURE_FLAGS.ENABLE_POLICY_WRITER && isFlipped(tableName, fieldNameToColumn(fieldName))) {
    const policy = resolveFieldSourcePolicy({ table: tableName, column: fieldNameToColumn(fieldName), ipoType });
    if (source === 'ADMIN') return true;
    return policy.ranks.some((code) => mapManifestSourceToScraperSource(code) === source);
  }
  return outranksUntrackedByMatrix(fieldName, source);
}

/**
 * #1236 round 3 / #1363 review: the fallback write door's source-precedence decision, built from the
 * SAME rank functions `resolveConflict` uses (`getSourcePriority`, `outranksUntrackedValue`), so the
 * door cannot rank differently. The door has none of the consolidator's cross-source evidence
 * (relaunch state, W-160 hold escapes, TZ tie-break, OD-144 plan rank), so wherever that evidence
 * could decide, it keeps the stored value: it only ever accepts a subset of what the consolidation
 * door accepts, never a value that door would refuse. The next consolidated write decides the rest.
 *
 *  - `status`: a BACKWARD move is kept (the consolidator allows one only on date-ladder evidence the door
 *    lacks); terminal and POSTPONED statuses are kept by the persister's terminal-status guard.
 *  - no provenance row (untracked stored value): the consolidator's untracked rule.
 *  - a tracked HIGH_VALUE_LIVE field on a live IPO: kept (the consolidator HOLDs a one-sided change there).
 *  - a provenance row: replaced only when BOTH sides are ranked for the field and the incoming source
 *    strictly outranks the holder. An unranked holder (e.g. an offer document holding `segment`, which
 *    the matrix does not list) or an equal rank (including the same source) keeps the stored value.
 */
export function fallbackDoorMayReplaceStoredValue(params: {
  fieldName: string;
  /** The stored value's provenance source; null when the row has no provenance row for the field. */
  holderSource: ScraperSource | null;
  incomingSource: ScraperSource;
  ipoId: string;
  segment: string | null | undefined;
  listingExchanges: readonly string[] | null | undefined;
  ipoStatus: string | null | undefined;
  storedValue: unknown;
  incomingValue: unknown;
  storedDates?: StoredBiddingDates;
  storedName?: unknown;
  incomingName?: unknown;
}): { allowed: boolean; reason: string } {
  const { fieldName, holderSource, incomingSource } = params;
  if (refusesLiveIdentityChange({
    field: fieldName, incoming: incomingSource, proven: exchangeRevisionProvenFor(params.ipoId),
    storedValue: params.storedValue, incomingValue: params.incomingValue,
    storedName: params.storedName, incomingName: params.incomingName,
  })) {
    return { allowed: false, reason: OUTCOME_CODE.HELD_UNPROVEN_SAME_IPO };
  }
  if (fieldName === 'status' && incomingSource !== 'ADMIN' && isBackwardMove(params.storedValue, params.incomingValue)) {
    return { allowed: false, reason: 'BACKWARD_STATUS_NEEDS_EVIDENCE' };
  }
  if (fieldName === 'status' && statusRunsAheadOfWindow(incomingSource, params.incomingValue, params.storedDates ?? {})) {
    return { allowed: false, reason: OUTCOME_CODE.STATUS_AHEAD_OF_DATES };
  }
  // This door does not know the document type, so it refuses even a later advertisement date; the next consolidated write decides.
  if (
    incomingSource === 'DRHP' &&
    documentBidDateRefused({ fieldName, docType: undefined, storedValue: params.storedValue, storedSource: holderSource, incomingValue: params.incomingValue })
  ) {
    return { allowed: false, reason: OUTCOME_CODE.SOURCE_PRIORITY };
  }
  const ipoType = resolveIpoTypeKey({
    id: params.ipoId,
    segment: (params.segment as 'MAINBOARD' | 'SME' | null) ?? null,
    listingExchanges: (params.listingExchanges as ('NSE' | 'BSE')[] | null | undefined) ?? null,
  });
  if (holderSource === null) {
    return outranksUntrackedValue(fieldName, incomingSource, 'ipos', ipoType)
      ? { allowed: true, reason: 'OUTRANKS_UNTRACKED' }
      : { allowed: false, reason: 'DOES_NOT_OUTRANK_UNTRACKED' };
  }
  // With the source order on, only the consolidator knows the IPO's rule set, so this door replaces nothing across sources.
  if (rankOrderMode() === 'on' && holderSource !== incomingSource && incomingSource !== 'ADMIN') {
    return { allowed: false, reason: OUTCOME_CODE.SOURCE_PRIORITY };
  }
  // Same trigger as resolveConflict's HOLD (a tracked value only; the untracked branch above has none).
  if (
    HIGH_VALUE_LIVE_FIELDS.has(fieldName) &&
    params.ipoStatus != null &&
    LIVE_STATUSES.has(String(params.ipoStatus)) &&
    holderSource !== 'ADMIN' &&
    incomingSource !== 'ADMIN'
  ) {
    return { allowed: false, reason: 'HIGH_VALUE_LIVE_HOLD' };
  }
  const venue = params.listingExchanges ?? null;
  const holderRank = getSourcePriority(fieldName, holderSource, 'ipos', ipoType, venue);
  const incomingRank = getSourcePriority(fieldName, incomingSource, 'ipos', ipoType, venue);
  if (holderRank === -1) return { allowed: false, reason: 'HOLDER_UNRANKED' };
  if (incomingRank === -1 || incomingRank >= holderRank) return { allowed: false, reason: OUTCOME_CODE.SOURCE_PRIORITY };
  return { allowed: true, reason: OUTCOME_CODE.SOURCE_PRIORITY };
}

/**
 * W-24 helper: normalize a resolved value for the "did anything change?" test.
 * Exported (review round 6, item 2) so field-plan-walk.ts's PULL-WRITE
 * agreement check compares like-for-like instead of a raw `!==` between a JS
 * value and a pg round-trip (NUMERIC -> string, date -> Date) — the exact
 * false-loss class this same file fixed for the row-update decision (S-02 §5,
 * above).
 */
export function normalizeChosen(fieldName: string, value: any, rules: FieldRules): any {
  return value !== null && value !== undefined ? normalize(fieldName, value, rules) : null;
}

/** Fields whose value is a SET the sources each report a partial view of. */
const SET_VALUED_FIELDS = new Set<string>(['listingExchanges']);

function unionSetValues(existing: any[], incoming: any[]): any[] {
  const key = (v: any) => (typeof v === 'string' ? v.toLowerCase().trim() : JSON.stringify(v));
  const seen = new Set(existing.map(key));
  const merged = [...existing];
  for (const value of incoming) {
    if (!seen.has(key(value))) {
      seen.add(key(value));
      merged.push(value);
    }
  }
  return merged;
}

function toFiniteNumber(value: any): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : Number(String(value).replace(/[^0-9.\-]/g, ''));
  return Number.isFinite(n) ? n : null;
}

/**
 * T-276/T-281: which price-band fields must be rejected because the incoming
 * band is degenerate (min === max) while a real stored range already exists?
 *
 * Returns an empty set unless the band AS IT WOULD STAND AFTER THE WRITE (an
 * incoming end beside the stored other end when only one is incoming) has
 * floor equal to cap AND a stored real range (`min < max`) can be found. Only
 * the ends whose value changes are returned. A zero-width band is a
 * legitimate value for a FIXED_PRICE issue, so it is only rejected when it
 * would destroy a real range on a book-built issue.
 *
 * T-281 (T-280 live finding): the ORIGINAL guard read the stored range only
 * from `existingSourceMap`, which is populated exclusively from tracked
 * `field_sources` rows. A row repaired by a script that wrote straight to the
 * `ipos` table (the T-276/T-280 backfill discipline) has NO tracked
 * `field_sources` entry, so the guard silently no-opped and a degenerate
 * CHITTORGARH scrape collapsed the repaired range on the very next cycle -
 * this is the cross-source collapse T-280's live-effect check caught. The
 * guard now ALSO falls back to `existingData` (the raw `ipos` row passed by
 * the caller) so an untracked-but-real stored range is still protected,
 * regardless of which source last wrote it or whether it was ever tracked.
 *
 * The FIXED_PRICE exemption uses the `issueType` enum column (BOOK_BUILDING |
 * FIXED_PRICE | HYBRID) - the same signal `data-validation.ts` already uses
 * for the `PRICE_BAND_DEGENERATE` warning - never a heuristic on the values.
 */
export function collectDegeneratePriceBandFields(
  incomingData: Record<string, any>,
  existingSourceMap: Map<string, { value: any; source: ScraperSource; updatedAt?: Date }>,
  existingData?: Record<string, any> | null
): Set<string> {
  const empty = new Set<string>();
  const incomingEnds = PRICE_BAND_FIELDS.filter(f => f in incomingData);
  if (incomingEnds.length === 0) return empty;

  const existingMin = toFiniteNumber(
    existingSourceMap.get('priceRangeMin')?.value ?? existingData?.priceRangeMin
  );
  const existingMax = toFiniteNumber(
    existingSourceMap.get('priceRangeMax')?.value ?? existingData?.priceRangeMax
  );
  if (existingMin === null || existingMax === null) return empty;
  if (existingMin >= existingMax) return empty;    // nothing real to protect

  // A write that carries ONE end (the field-plan walk writes a field at a time) is judged on the band as it
  // would stand after the write: the incoming end beside the stored other end. Real case 2026-12-14,
  // mehta-hitech-industries-ltd on production: stored 225 to 240, a final prospectus supplied floor 240 alone
  // (its offer price), and the both-ends-only check let the band collapse to 240 and 240.
  const afterMin = 'priceRangeMin' in incomingData ? toFiniteNumber(incomingData.priceRangeMin) : existingMin;
  const afterMax = 'priceRangeMax' in incomingData ? toFiniteNumber(incomingData.priceRangeMax) : existingMax;
  if (afterMin === null || afterMax === null) return empty;
  if (afterMin !== afterMax) return empty; // the band stays a real range

  // Fixed-price issues legitimately have min === max: the issue-type signal (same field
  // `data-validation.ts` checks for PRICE_BAND_DEGENERATE), not a heuristic on the values. Checked on both
  // sides: the freshest scrape may carry the classification even when the stored row predates it.
  if (incomingData.issueType === 'FIXED_PRICE' || existingData?.issueType === 'FIXED_PRICE') {
    return empty;
  }

  // Only an end whose incoming value differs from the stored one is refused: an end repeated unchanged
  // (the walk passes the stored floor along as identity) is not a write.
  const stored: Record<string, number> = { priceRangeMin: existingMin, priceRangeMax: existingMax };
  return new Set<string>(incomingEnds.filter(f => toFiniteNumber(incomingData[f]) !== stored[f]));
}

/**
 * T-308 (round-6 P1, 3rd occurrence of this class): widen-aware counterpart
 * to `collectDegeneratePriceBandFields` above.
 *
 * The narrowing guard protects a REAL stored band from being collapsed by an
 * incoming degenerate write. But it does nothing for the opposite direction:
 * once a HIGHER-priority source (e.g. NSE/BSE, which rank above MONEYCONTROL
 * in `FIELD_PRIORITY_MATRIX.priceRangeMin/Max`) has already written a
 * degenerate band - typically at close/listing, when the source starts
 * reporting a single final price instead of the original band - normal
 * `resolveConflict` priority resolution NEVER lets a lower-priority source's
 * CORRECT wide band win, even when that lower-priority source is the only one
 * still reporting the truth. The wrong degenerate value becomes permanent:
 * "the guard only blocks narrowing and never widens" (round-6 review finding).
 *
 * Returns the price-band field names that must bypass normal priority
 * resolution and force-accept the incoming (real, wider) value, because the
 * value CURRENTLY STORED is itself a degenerate collapse on a non-FIXED_PRICE
 * issue. A degenerate stored value is corruption, not a settled fact, so it
 * gets no priority protection regardless of which source wrote it.
 */
export function collectDegenerateBandFieldsToWiden(
  incomingData: Record<string, any>,
  existingSourceMap: Map<string, { value: any; source: ScraperSource; updatedAt?: Date }>,
  existingData?: Record<string, any> | null
): Set<string> {
  const empty = new Set<string>();
  if (!PRICE_BAND_FIELDS.every(f => f in incomingData)) return empty;

  const incomingMin = toFiniteNumber(incomingData.priceRangeMin);
  const incomingMax = toFiniteNumber(incomingData.priceRangeMax);
  if (incomingMin === null || incomingMax === null) return empty;
  if (incomingMin >= incomingMax) return empty; // incoming isn't a real (widening) band

  // A FIXED_PRICE issue's degenerate stored value is legitimate, not corrupt -
  // never force-overwrite it.
  if (incomingData.issueType === 'FIXED_PRICE' || existingData?.issueType === 'FIXED_PRICE') {
    return empty;
  }

  const existingMin = toFiniteNumber(
    existingSourceMap.get('priceRangeMin')?.value ?? existingData?.priceRangeMin
  );
  const existingMax = toFiniteNumber(
    existingSourceMap.get('priceRangeMax')?.value ?? existingData?.priceRangeMax
  );
  if (existingMin === null || existingMax === null) return empty; // nothing stored to widen
  if (existingMin !== existingMax) return empty; // existing is already a real band - normal priority applies

  return new Set<string>(PRICE_BAND_FIELDS);
}

/**
 * T-329 (round-7 P1-3 GUARD) — `issueSize` plausibility floor + shares x band
 * coherence, applied at the record level so BOTH the segment and the price
 * band are visible together (the field-priority-matrix's per-field {min,max}
 * validation has no segment dimension and cannot see `lotSize`/`priceRangeMax`
 * in the same call - see field-priority-matrix.ts `issueSize` entry).
 *
 * Thresholds derived from the live prod distribution (evidence/2026-08-26-
 * T-322/db-queries.txt: segment MAINBOARD 134 rows, SME 167 rows) and the
 * review's plausibility sweep (plausibility.txt SIZE_IMPLAUSIBLE_MAINBOARD/
 * SIZE_IMPLAUSIBLE_SME): every genuine MAINBOARD issue size on record is
 * comfortably above Rs10 Cr and every genuine SME issue size is above Rs1 Cr;
 * the 19 polluted rows (7 MAINBOARD + 12 SME) all sit at Rs0.30-8.97 Cr -
 * strictly below both floors, with a wide margin (smallest genuine SME issue
 * observed is well over 10x the floor). A MAINBOARD IPO below Rs10 Cr or an
 * SME IPO below Rs1 Cr is definitionally impossible under SEBI ICDR sizing
 * norms (SME issues alone require a post-issue paid-up capital of at least
 * Rs3 Cr, mainboard issues are materially larger) - these are floors, not
 * medians, chosen to reject-with-margin rather than flag borderline-real data.
 *
 * The coherence check catches the shape even when a segment floor alone
 * would not (e.g. a small MAINBOARD SHARE COUNT that happens to clear Rs10
 * Cr as a raw number but disagrees wildly with shares x band).
 *
 * W-04 (walk ledger, round-2): the original symmetric coherence check
 * (`|issueSize - shares*bandMax| / issueSize > 0.25`) assumed
 * `noOfSharesOffered`/`sharesOffered` always means "the full issue at the
 * cap price" - it does not. Two real, both-correct shapes coexist on NSE:
 *   1. Purple Style Labs: NSE's share count was the NET offer AFTER the
 *      anchor portion, at the FLOOR price - anchors can take up to 60% of
 *      the QIB 50% (i.e. up to ~30% of the total issue), so the real
 *      issueSize can run to ~1.43x (shares * floor).
 *   2. Deepa Jewellers: NSE's share count was the FULL issue, at the CAP
 *      price - issueSize == shares * bandMax exactly.
 * A symmetric +/-25% band around `shares * bandMax` rejects case 1 outright.
 * The check is now asymmetric and only fires on genuinely incoherent shapes:
 * reject if issueSize is smaller than even the net-of-anchor offer priced at
 * the FLOOR (with a small tolerance), or larger than a full offer at the CAP
 * with room for an anchor share on top.
 *
 * Sources whose `issueSize` is the FILING's own total (`DRHP`, `ADMIN`) are
 * exempt from the coherence check entirely: the filing states the total
 * directly, and an exchange share count (of ambiguous net/full meaning)
 * cannot overrule it. The segment floor still applies to every source - it
 * is a plausibility check on the issueSize value itself, not on how it
 * relates to shares x band.
 *
 * Violations are rejected (never written) and logged to `data_conflicts`
 * with a named reason (`ISSUE_SIZE_IMPLAUSIBLE_SEGMENT_FLOOR` /
 * `ISSUE_SIZE_INCOHERENT_WITH_SHARES_BAND`) via the same reject-in-place
 * pattern as `collectDegeneratePriceBandFields` above.
 */
export const MAINBOARD_ISSUE_SIZE_FLOOR = 10_00_00_000; // Rs10 Cr
export const SME_ISSUE_SIZE_FLOOR = 1_00_00_000; // Rs1 Cr
const ISSUE_SIZE_COHERENCE_TOLERANCE = 0.25; // 25% slack below the floor-priced net offer
const ISSUE_SIZE_COHERENCE_CEILING_MULTIPLIER = 1.5; // full offer at cap + room for anchor share

// Sources whose issueSize is the filing's own stated total - the exchange
// share count cannot overrule a filing-stated total, so these are exempt
// from the shares-x-band coherence check (segment floor still applies).
const ISSUE_SIZE_FILING_TOTAL_SOURCES = new Set<ScraperSource>(['DRHP', 'ADMIN']);

export interface ImplausibleIssueSizeResult {
  fields: Set<string>;
  reason?: 'ISSUE_SIZE_IMPLAUSIBLE_SEGMENT_FLOOR' | 'ISSUE_SIZE_INCOHERENT_WITH_SHARES_BAND';
}

export function collectImplausibleIssueSizeFields(
  incomingData: Record<string, any>,
  existingData?: Record<string, any> | null,
  source?: ScraperSource
): ImplausibleIssueSizeResult {
  const empty: ImplausibleIssueSizeResult = { fields: new Set() };
  if (!('issueSize' in incomingData)) return empty;

  const issueSize = toFiniteNumber(incomingData.issueSize);
  if (issueSize === null || issueSize <= 0) return empty; // NULL/0 is "unknown", handled elsewhere

  const segment = incomingData.segment ?? existingData?.segment;
  const floor =
    segment === 'MAINBOARD' ? MAINBOARD_ISSUE_SIZE_FLOOR : segment === 'SME' ? SME_ISSUE_SIZE_FLOOR : null;

  if (floor !== null && issueSize < floor) {
    return { fields: new Set(['issueSize']), reason: OUTCOME_CODE.ISSUE_SIZE_IMPLAUSIBLE_SEGMENT_FLOOR };
  }

  if (source && ISSUE_SIZE_FILING_TOTAL_SOURCES.has(source)) return empty;

  const shares = toFiniteNumber(incomingData.noOfSharesOffered ?? incomingData.sharesOffered);
  const bandMax = toFiniteNumber(incomingData.priceRangeMax ?? existingData?.priceRangeMax);
  const bandMin = toFiniteNumber(incomingData.priceRangeMin ?? existingData?.priceRangeMin) ?? bandMax;
  if (shares !== null && shares > 0 && bandMax !== null && bandMax > 0 && bandMin !== null && bandMin > 0) {
    const netOfferAtFloor = shares * bandMin;
    const fullOfferAtCap = shares * bandMax;
    const lowerBound = netOfferAtFloor * (1 - ISSUE_SIZE_COHERENCE_TOLERANCE);
    const upperBound = fullOfferAtCap * ISSUE_SIZE_COHERENCE_CEILING_MULTIPLIER;
    if (issueSize < lowerBound || issueSize > upperBound) {
      return { fields: new Set(['issueSize']), reason: OUTCOME_CODE.ISSUE_SIZE_INCOHERENT_WITH_SHARES_BAND };
    }
  }

  return empty;
}

/**
 * #1368: what `runPreRankChecks` needs beyond its input. The OD-21 gate runs only when
 * `fieldExtractionFailuresRepository` is given (unchanged rule: a gate that cannot record a failure does
 * not drop values); `validationRules` may throw, which the fallback door treats as "cannot check" (fail closed).
 */
export interface PreRankCheckDeps {
  fieldExtractionFailuresRepository?: {
    recordFailure(input: Record<string, any>): Promise<any>;
    markResolved(ipoId: string, tableName: string, fieldName: string, rowKey?: string): Promise<number>;
  };
  validationRules: () => ValidationRule[];
  tradingHolidays?: ReadonlySet<string> | TradingCalendar;
  dataConflictsRepository: { upsertConflict(input: Record<string, any>): Promise<unknown> };
}

/**
 * #1368: the per-field checks that run BEFORE any ranking, as ONE method both `ipos` write doors
 * run: `consolidateField` (the consolidation door) and the persister's IPO_WRITE_GUARDS entry
 * `pre-rank-field-checks` (the fallback door, which runs when consolidation throws). In order:
 *   1. the OD-21 per-field validation gate (item 4; flag ENABLE_FIELD_EXTRACTION_VALIDATION and a
 *      wired failures repository, exactly as before);
 *   2. value normalization (`normalize`: the matrix's currency / date / company-name rules); an
 *      incoming value that normalizes to nothing is NO_INCOMING_VALUE (the caller keeps the stored value);
 *   3. the field matrix validation bounds (`validateValue` on the normalized value): VALIDATION_FAILED;
 *   4. the incapable-source refusal (spec section 2.3.5, item 3 slice S1c): REJECTED_INCAPABLE_SOURCE.
 * The written value is never the normalized one: both doors write the source's value as given
 * (normalization only decides comparison and validation), so the fallback door matches the primary.
 * Every input is passed explicitly; nothing is read from the per-call instance state, because the
 * service is a shared singleton and the fallback door runs after another call's state was set.
 */
export async function runPreRankChecks(input: PreRankCheckInput, deps: PreRankCheckDeps): Promise<PreRankCheckOutcome> {
  const {
    ipoId,
    tableName,
    fieldName,
    incomingValue,
    incomingSource,
    existingSource,
    storedValue,
  } = input;
  const rowKey = input.rowKey ?? '';
  const ipoType = input.ipoType ?? 'MAINBOARD';
  const rules = getFieldRules(fieldName);

  // ==================== Item 4 (OD-21): per-field validation gate ====================
  // Runs on the INCOMING value only: the stored value already passed this
  // same gate on a previous cycle, or predates the gate. No all-at-once
  // backfill sweep is in scope for this item.
  //
  // Three outcomes, and only ONE of them drops anything:
  //   FAIL            -> this field alone is dropped and recorded with its
  //                      cause; every other field on the same document is
  //                      untouched, because this function runs per field.
  //   NO_RULE_APPLIES -> KEPT. A value the current rule set was never
  //                      written to judge is not a failed value.
  //   PASS            -> falls through unchanged.
  if (
    FEATURE_FLAGS.ENABLE_FIELD_EXTRACTION_VALIDATION &&
    deps.fieldExtractionFailuresRepository
  ) {
    const columnName = toColumnName(fieldName);
    // #1380: the calendar is loaded once per service build (memoized), never per field.
    const calendar = await resolveTradingHolidays(deps.tradingHolidays);
    const outcome = validateFieldValue({
      table: tableName,
      column: columnName,
      value: incomingValue,
      offeringType: input.offeringType,
      segment: input.segment ?? null,
      // The row's OWN relevant date, never "today" — this is what makes a
      // 2022 backlog row judged by the 2022-era rule. For a date field it is
      // the value under test itself (a listing date decides which T+n regime
      // governs its own gap check); otherwise the row's listing/open date.
      asOfDate: resolveAsOfDate(columnName, incomingValue, input),
      rules: deps.validationRules(),
      row: {
        open_date: input.incomingDates?.openDate ?? input.heldDates?.openDate ?? null,
        close_date: input.incomingDates?.closeDate ?? input.heldDates?.closeDate ?? null,
        listing_date: input.incomingDates?.listingDate ?? input.heldDates?.listingDate ?? null,
      },
      holidays: calendar.holidays,
      holidayYears: calendar.years,
    });

    if (outcome.status === 'FAIL') {
      try {
        // A36: an IPO that has no row yet carries the sentinel 'new'. The failure table's ipo_id is a
        // uuid with a foreign key, so the insert always threw ("invalid input syntax for type uuid")
        // and logged an error that read like a database outage. The field is still refused below;
        // only the record is skipped, and it is logged at warn with the rule and cause.
        if (ipoId === 'new') {
          if (input.deferFailureTo) {
            input.deferFailureTo.push({
              tableName,
              fieldName,
              rowKey: rowKey ?? '',
              documentId: input.documentId,
              documentSha256: input.documentSha256,
              ruleId: outcome.ruleId,
              rankAttempted: incomingSource,
              extractedValue: String(incomingValue).slice(0, 2000),
              cause: outcome.cause,
            });
          } else {
            logger.warn(
              { tableName, fieldName, ruleId: outcome.ruleId, cause: outcome.cause },
              '[DataConsolidation] item 4: field refused for an IPO with no row yet; failure record skipped (no ipo_id to attach it to)'
            );
          }
        } else {
          await deps.fieldExtractionFailuresRepository.recordFailure({
            ipoId,
            tableName,
            fieldName,
            rowKey,
            documentId: input.documentId,
            documentSha256: input.documentSha256,
            ruleId: outcome.ruleId,
            rankAttempted: incomingSource,
            extractedValue: String(incomingValue).slice(0, 2000),
            cause: outcome.cause,
          });
        }
      } catch (error) {
        // Recording is best-effort; a logging failure must not turn a
        // dropped field into a written bad value OR abort the document.
        logger.error(
          {
            ipoId,
            tableName,
            fieldName,
            ruleId: outcome.ruleId,
            cause: outcome.cause,
            error: error instanceof Error ? error.message : String(error),
          },
          '[DataConsolidation] item 4: could not record a field-extraction failure'
        );
      }

      return {
        status: 'REFUSED',
        reason: `${OUTCOME_CODE.VALIDATION_RULE_FAILED}${outcome.ruleId}`,
        result: {
          fieldName,
          finalValue: storedValue ?? null,
          chosenSource: existingSource || incomingSource,
          hadConflict: false,
          rejectedSources: [
            {
              source: incomingSource,
              value: incomingValue,
              reason: `${OUTCOME_CODE.VALIDATION_RULE_FAILED}${outcome.ruleId}`,
            },
          ],
        },
      };
    }

    if (outcome.status === 'PASS' && ipoId !== 'new') {
      // A later rank finally produced a value this rule accepts — close the
      // open failure rows for this exact field so the unresolved index is a
      // list of things still wrong, not a history of everything ever tried.
      try {
        await deps.fieldExtractionFailuresRepository.markResolved(ipoId, tableName, fieldName, rowKey);
      } catch {
        // non-fatal; the row simply stays open until the next passing write
      }
    }
  }

  const normalizedIncoming = normalize(fieldName, incomingValue, rules);
  if (normalizedIncoming === null || normalizedIncoming === undefined) {
    return { status: 'NO_INCOMING_VALUE' };
  }

  // Validate incoming value. #1368: a value the field's normalizer could not parse comes back as NaN
  // (`normalizeCurrency` / `normalizeNumber`), and NaN passes every numeric bound (`NaN < min` and
  // `NaN > max` are both false), so the raw unparseable text used to reach the write. Refused here.
  if (
    (typeof normalizedIncoming === 'number' && Number.isNaN(normalizedIncoming)) ||
    !validateValue(normalizedIncoming, rules)
  ) {
    // Stage 1 round 3 (signal-ownership.md R6): a matrix-level refusal was
    // previously silent — the field was dropped with no log line, so a
    // valid write (e.g. a legal lot under the old min:10 floor) vanished
    // with no trace in the run log. Make the skip visible.
    //
    // Review round 8: this call was lost in round 6's edit to this same
    // file (a working-copy mixup while isolating an unrelated TS2484
    // diagnosis in round 7 restored a stale intermediate version of this
    // file that predated stage 1 round 3's addition, then only the
    // narrowly-scoped normalizeChosen export was manually reapplied on
    // top — this block was not). Restored verbatim from commit 98fcc55c.
    logger.warn(
      {
        ipoId,
        tableName,
        fieldName,
        value: normalizedIncoming,
        source: incomingSource,
        rule: rules.validation,
      },
      '[DataConsolidation] matrix validation refused a field value - field skipped'
    );

    return {
      status: 'REFUSED',
      reason: OUTCOME_CODE.VALIDATION_FAILED,
      result: {
        fieldName,
        finalValue: storedValue, // Keep existing
        chosenSource: existingSource || incomingSource,
        hadConflict: false,
        rejectedSources: [
          {
            source: incomingSource,
            value: incomingValue,
            reason: OUTCOME_CODE.VALIDATION_FAILED,
          },
        ],
      },
    };
  }

  // ==================== Item 3 slice S1c: an INCAPABLE source is refused ====================
  // The manifest marks some (field, source) pairs `capability.<SRC>.capable === false`: the
  // source structurally CANNOT produce a correct value for that field (BSE's issue size
  // measured 41-76% below the printed total on 6/6 live mainboard IPOs, #728; NSE's computed
  // offer value excludes the OFS portion; no filing document carries a live intra-bid
  // subscription figure). This is strictly stronger than "not ranked": an unranked-but-capable
  // source merely loses a priority contest and still WINS an empty slot, because Case 1 below
  // accepts whoever arrives first. #728 reached the live page through exactly that door, so
  // the refusal must sit ABOVE Case 1, the untracked-value rule and the priority decision --
  // not inside them. There is no "rank last" fallback: an incapable source is never written.
  //
  // Gated by the same flag+flip condition as every other S1b resolver decision
  // (`policyGoverns`), so an unflipped field's behaviour is byte-identical to today's.
  // The lookup key is the MANIFEST code, via `writerSourceToManifestCode` -- the writer stores
  // `DRHP` for every filing document while the manifest says `DOC`/`RHP`/`PRICE_BAND_AD`, so a
  // raw-string comparison would silently miss every document-sourced refusal.
  if (policyGoverns(fieldName, tableName)) {
    const policy = resolveFieldSourcePolicy({
      table: tableName,
      column: fieldNameToColumn(fieldName),
      ipoType: ipoType as IpoTypeKey,
    });
    const manifestCode = writerSourceToManifestCode(incomingSource, input.incomingDocType);
    const incapableReason = policy.incapable[manifestCode];

    if (incapableReason !== undefined) {
      logger.warn(
        {
          ipoId,
          tableName,
          fieldName,
          incomingSource,
          manifestCode,
          incomingValue,
          storedValue,
          reason: incapableReason,
        },
        '[DataConsolidation] REJECTED_INCAPABLE_SOURCE - the manifest marks this source incapable of this field; value refused'
      );

      if (FEATURE_FLAGS.ENABLE_CONFLICT_DETECTION && !input.shadowMode) {
        try {
          await deps.dataConflictsRepository.upsertConflict({
            ipoId,
            tableName,
            rowKey,
            fieldName,
            source1: existingSource ?? incomingSource,
            value1: storedValue === null || storedValue === undefined ? null : String(storedValue),
            source2: incomingSource,
            value2: incomingValue === null || incomingValue === undefined ? null : String(incomingValue),
            resolvedSource: existingSource ?? incomingSource,
            resolutionReason: OUTCOME_CODE.REJECTED_INCAPABLE_SOURCE,
            severity: 'WARNING',
          });
        } catch (error) {
          console.error(
            '[DataConsolidation] Failed to record REJECTED_INCAPABLE_SOURCE conflict (non-fatal):',
            error
          );
        }
      }

      // The stored value is returned untouched -- including `undefined`/`null` for an empty
      // slot, which is the whole point of the guard. No `trackFieldSource` call: an incapable
      // source never earns provenance on this field.
      return {
        status: 'REFUSED',
        reason: OUTCOME_CODE.REJECTED_INCAPABLE_SOURCE,
        result: {
          fieldName,
          finalValue: storedValue ?? null,
          chosenSource: existingSource ?? incomingSource,
          hadConflict: true,
          conflictSeverity: 'WARNING',
          conflictReason: 'REJECTED_INCAPABLE_SOURCE',
          rejectedSources: [
            {
              source: incomingSource,
              value: incomingValue,
              reason: OUTCOME_CODE.REJECTED_INCAPABLE_SOURCE,
            },
          ],
        },
      };
    }
  }

  return { status: 'PASS' };
}

/**
 * Data Consolidation Service
 * Main orchestrator for intelligent data merging
 */
export class DataConsolidationService {
  private currentShadowMode: boolean = false;

  constructor(
    private fieldSourcesRepository: any, // FieldSourcesRepository from web
    private dataConflictsRepository: any, // DataConflictsRepository from web
    // W-145 round 2: OPTIONAL. `listing_performance.exchange` is the strongest
    // evidence for which single board an SME issue actually listed on. Omitted
    // (tests, callers without the repo) simply drops that evidence tier.
    private listingPerformanceRepository?: { findByIPO(ipoId: string): Promise<any> },
    /**
     * Item 4 (OD-21). OPTIONAL — omitted (tests, callers without the repo)
     * means the gate cannot record anything, so it does not run at all rather
     * than dropping values it could not account for.
     */
    private fieldExtractionFailuresRepository?: {
      recordFailure(input: Record<string, any>): Promise<any>;
      markResolved(ipoId: string, tableName: string, fieldName: string, rowKey?: string): Promise<number>;
    },
    /**
     * Item 4 (OD-21). OPTIONAL trading-holiday calendar, ISO `YYYY-MM-DD`.
     * `undefined` means "not supplied": a working-day assertion then returns
     * NO_RULE_APPLIES and the value is KEPT, never judged against a calendar
     * this process does not have.
     */
    private tradingHolidays?: ReadonlySet<string> | TradingCalendar
  ) {}

  /**
   * Rules are read ONCE per process, not once per field. A malformed file has
   * already failed the process at startup (`validateValidationRulesAtStartup`
   * in index.ts), so a throw here can only mean the file changed under a
   * running process — logged once and treated as "no rules", which KEEPS
   * every value rather than dropping values against a rule set that failed to
   * load. Losing the gate is recoverable; blanking fields is not.
   */
  private validationRulesCache: ValidationRule[] | null = null;

  private getValidationRules(): ValidationRule[] {
    if (this.validationRulesCache) return this.validationRulesCache;
    try {
      this.validationRulesCache = loadValidationRules();
    } catch (error) {
      logger.error(
        { error: error instanceof Error ? error.message : String(error) },
        '[DataConsolidation] item 4: validation rules failed to load at write time — gate disabled for this process, values are KEPT'
      );
      this.validationRulesCache = [];
    }
    return this.validationRulesCache;
  }

  /** Row-level context for the item-4 gate, set once per consolidateIPOData call. */
  private currentValidationContext: {
    offeringType: string;
    documentId: string | null;
    documentSha256: string | null;
  } = { offeringType: 'ALL', documentId: null, documentSha256: null };

  /**
   * Consolidate IPO data from multiple sources
   * Main entry point for scrapers
   */
  async consolidateIPOData(
    input: ConsolidateIPODataInput
  ): Promise<ConsolidationResult> {
    const startTime = Date.now();

    // Set shadow mode for this consolidation (defaults to false for production)
    this.currentShadowMode = input.shadowMode ?? false;
    // OD-131: collect instead of write when the caller will refuse values after this call.
    // Passed down explicitly (never an instance field), same reason as #993's lineage below:
    // the service is a shared singleton and one IPO's pending writes must never reach another's.
    const provenanceSink: DeferredProvenanceWrite[] | undefined = input.deferProvenance ? [] : undefined;
    // A1: a refusal for an IPO with no row yet is held here (per call, never an instance field) and returned.
    const failureSink: DeferredFailureRecord[] | undefined = input.ipoId === 'new' ? [] : undefined;

    // Item 4 (OD-21): row-level validation context (fork C-2, row-level).
    this.currentValidationContext = {
      offeringType: String(
        input.offeringType ??
          input.incomingData?.offeringType ??
          input.existingData?.offeringType ??
          // NOT 'IPO': an unknown offering type must match no offering-scoped
          // rule at all, so the value is KEPT. Guessing 'IPO' would judge an
          // NCD's face_value by the equity enum and drop a correct value.
          'UNKNOWN'
      ),
      documentId: input.incomingDocumentId ?? null,
      documentSha256: input.incomingDocumentSha256 ?? null,
    };
    // Captured before any await: the context above lives on a shared service instance.
    const { offeringType } = this.currentValidationContext;
    // #993: passed down explicitly (never an instance field) — the service is a shared singleton,
    // and a lineage left on `this` by one IPO's consolidation must never reach another IPO's row.
    const incoming: IncomingLineage | undefined = input.incomingLineage
      ? { source: input.source, lineage: input.incomingLineage }
      : undefined;

    // Check if consolidation is enabled
    if (
      !FEATURE_FLAGS.ENABLE_DATA_CONSOLIDATION ||
      !shouldUseFeature('CONSOLIDATION_PERCENTAGE', input.ipoId)
    ) {
      // Fallback: Accept all incoming data without conflict detection
      return this.fallbackConsolidation(input, startTime);
    }

    const result: ConsolidationResult = {
      ipoId: input.ipoId,
      fieldsProcessed: 0,
      fieldsUpdated: 0,
      conflictsDetected: 0,
      conflictsBySeverity: { INFO: 0, WARNING: 0, CRITICAL: 0 },
      fieldResults: [],
      consolidatedData: {},
      errors: [],
      performanceMs: 0,
      noopSuppression: {
        writtenNoExisting: 0,
        writtenDifferentSource: 0,
        writtenSameSourceChanged: 0,
        suppressedNoop: 0,
      },
    };

    try {
      // Get existing field sources for this IPO
      let existingFieldSources;
      try {
        // For new IPOs (ipoId === 'new'), there are no existing field sources
        if (input.ipoId === 'new') {
          existingFieldSources = [];
        } else {
          existingFieldSources = await this.fieldSourcesRepository.findByIPOId(input.ipoId);
        }
      } catch (repoError) {
        // Re-throw repository errors (database connection issues, etc.)
        throw repoError;
      }

      // Convert to map for quick lookup
      const existingSourceMap = new Map<
        string,
        { value: any; source: ScraperSource; updatedAt?: Date; docType?: string; documentId?: string }
      >();
      for (const fieldSource of existingFieldSources) {
        // s4: provenance is per ROW, not per table. Without the row-key match a second
        // child row (FY2023 next to FY2024) reads the FIRST row's source as its own
        // existing value and can be 'kept' against a value it never held.
        if (
          fieldSource.tableName === input.tableName &&
          (fieldSource.rowKey ?? '') === (input.rowKey ?? '')
        ) {
          const key = fieldSource.fieldName;
          existingSourceMap.set(key, {
            // The stored cell wins, blank included: a blanked impossible figure keeps its old field_sources
            // row, and falling back to it would write the figure back (E-doc-eps-followups W3). The
            // provenance value stands in only when the caller did not read the column.
            value: input.existingData?.[key] !== undefined ? input.existingData[key] : fieldSource.value,
            source: fieldSource.source,
            updatedAt: fieldSource.updatedAt,
            // T-520 round 2: the document this value came from, so a
            // DRHP-vs-DRHP refresh is ordered by document authority.
            docType: (fieldSource.dataLineage as { docType?: string } | null | undefined)?.docType,
            documentId: (fieldSource.dataLineage as { documentId?: string } | null | undefined)?.documentId ?? undefined,
          });
        }
      }

      // T-276 no-narrowing guard: a DEGENERATE incoming band (min === max) must
      // never overwrite a stored real range. NSE/BSE report a single `issuePrice`
      // before the band is announced and `parsePriceRange` widens that into a
      // zero-width {min: p, max: p}; with SAME_SOURCE_REFRESH enabled that fake
      // band would now be free to re-collapse a corrected range every cycle.
      // A degenerate band is still accepted when nothing real is stored (genuine
      // fixed-price issues).
      const degenerateBandFields = collectDegeneratePriceBandFields(
        input.incomingData,
        existingSourceMap,
        input.existingData
      );
      for (const fieldName of degenerateBandFields) {
        result.fieldsProcessed++;
        const trackedField = existingSourceMap.get(fieldName);
        // T-281: the field may have a real value in `ipos` with no tracked
        // `field_sources` row (the repair-script scenario) - fall back to the
        // raw stored value/source so the untracked row still reports its true
        // origin instead of throwing on a non-null assertion of `undefined`.
        result.fieldResults.push({
          fieldName,
          finalValue: trackedField?.value ?? input.existingData?.[fieldName],
          chosenSource: trackedField?.source ?? input.source,
          hadConflict: false,
          rejectedSources: [
            {
              source: input.source,
              value: input.incomingData[fieldName],
              reason: OUTCOME_CODE.DEGENERATE_PRICE_BAND,
            },
          ],
        });
      }

      // T-308 widen-aware guard: an ALREADY-degenerate stored band (min ===
      // max, not FIXED_PRICE) is corruption, not a settled fact - it gets no
      // priority protection. A real (min < max) incoming band force-wins
      // regardless of source rank, so a lower-priority source's correct band
      // can repair a higher-priority source's earlier collapse.
      const widenBandFields = collectDegenerateBandFieldsToWiden(
        input.incomingData,
        existingSourceMap,
        input.existingData
      );
      for (const fieldName of widenBandFields) {
        result.fieldsProcessed++;
        const existingField = existingSourceMap.get(fieldName);
        await this.trackFieldSource({
          sink: provenanceSink,
          incoming,
          ipoId: input.ipoId,
          tableName: input.tableName,
          // Price band lives on the singleton `ipos` row — '' forever.
          rowKey: input.rowKey ?? '',
          fieldName,
          value: input.incomingData[fieldName],
          source: input.source,
          previousValue: existingField?.value ?? input.existingData?.[fieldName],
          previousSource: existingField?.source,
        });
        result.fieldResults.push({
          fieldName,
          finalValue: input.incomingData[fieldName],
          chosenSource: input.source,
          hadConflict: true,
          conflictSeverity: 'INFO',
          conflictReason: 'DEGENERATE_BAND_WIDENED',
        });
        result.fieldsUpdated++;
      }

      // T-329 (round-7 P1-3 GUARD): reject an issueSize that fails the
      // segment-floor / shares-x-band plausibility check - never written,
      // logged to data_conflicts with a named reason so admin review can see
      // why a source's issueSize was refused.
      const implausibleIssueSize = collectImplausibleIssueSizeFields(
        input.incomingData,
        input.existingData,
        input.source
      );
      for (const fieldName of implausibleIssueSize.fields) {
        result.fieldsProcessed++;
        const trackedField = existingSourceMap.get(fieldName);
        const existingValue = trackedField?.value ?? input.existingData?.[fieldName];
        const existingSource = trackedField?.source ?? input.source;

        if (
          FEATURE_FLAGS.ENABLE_CONFLICT_DETECTION &&
          !this.currentShadowMode
        ) {
          await this.logConflict({
            ipoId: input.ipoId,
            tableName: input.tableName,
            // issueSize is an `ipos` column — singleton, '' forever.
            rowKey: input.rowKey ?? '',
            fieldName,
            existingValue,
            existingSource,
            incomingValue: input.incomingData[fieldName],
            incomingSource: input.source,
            normalizedExisting: existingValue,
            normalizedIncoming: input.incomingData[fieldName],
            severity: 'CRITICAL',
            reason: implausibleIssueSize.reason!,
            // The implausible incoming value is rejected outright — nothing
            // is written, so the existing value/source stands.
            chosenSource: existingSource,
          });
        }

        result.fieldResults.push({
          fieldName,
          finalValue: existingValue,
          chosenSource: existingSource,
          hadConflict: false,
          rejectedSources: [
            {
              source: input.source,
              value: input.incomingData[fieldName],
              reason: implausibleIssueSize.reason!,
            },
          ],
        });
      }

      // W-160 round 2 (CRITICAL-1): the HELD triple (stored row) and the
      // INCOMING triple (this cycle's full payload, falling back to held for
      // whatever the source didn't send) computed ONCE per call, BEFORE the
      // per-field loop — so when a source reports openDate AND closeDate
      // together, both fields' escape checks see the SAME pair, and either
      // both flip or neither (never one field judged against the other
      // field's stale stored value — see `resolveHighValueHoldEscape`).
      const heldDates = {
        openDate: existingSourceMap.get('openDate')?.value ?? input.existingData?.openDate,
        closeDate: existingSourceMap.get('closeDate')?.value ?? input.existingData?.closeDate,
        listingDate: input.existingData?.listingDate,
        segment: input.existingData?.segment,
        // Who holds each date: the aggregator escape in `resolveHighValueHoldEscape` never touches a
        // pair an exchange or an admin holds either half of.
        openSource: existingSourceMap.get('openDate')?.source ?? null,
        closeSource: existingSourceMap.get('closeDate')?.source ?? null,
      };
      // W-145 round 2: a union never shrinks, so an SME row already stored with
      // TWO exchanges can only be repaired by an evidence-based collapse. The
      // evidence is gathered once per call, and only for the rows that need it.
      const storedExchanges = input.existingData?.listingExchanges;
      const smeSegment = input.existingData?.segment ?? input.incomingData.segment ?? null;
      // Item 3 slice S1b, card finding 8: which manifest ipoType a FLIPPED field's policy is
      // resolved for. A create (no stored row) or a row whose segment isn't known yet has no
      // way to tell MAINBOARD from SME — resolveIpoTypeKey requires `segment !== 'SME'` to
      // mean MAINBOARD, so an explicit unknown-segment `null`/undefined already falls there.
      // Identity fields (`ipos.segment`, `ipos.listing_exchanges` themselves) always resolve
      // with the MAINBOARD list. This is safe today only because NEITHER field is in any
      // `flipped` group (switchover.json's only flipped group is `issue-size`, which does not
      // list them) — an identity field's own rank is never actually consulted, so which
      // ipoType key it falls back to doesn't matter yet. The ranks are NOT identical across
      // ipoType keys for fields that ARE flipped (e.g. `ipos.issue_size` MAINBOARD/SME_BSE/
      // SME_NSE all list `[DOC, CHITTORGARH]`, but `ipos.lot_size` ranks differ per key:
      // MAINBOARD `[DOC, BSE, NSE]` vs SME_BSE `[DOC, BSE, CHITTORGARH]` vs SME_NSE `[DOC, NSE,
      // CHITTORGARH]`). This is a re-resolved-next-wake default for the create path, not a
      // permanent misclassification — but whoever flips an identity group later must revisit
      // this MAINBOARD fallback, since the identical-ranks assumption will no longer hold.
      const ipoTypeForPolicy = resolveIpoTypeKey({
        id: input.ipoId,
        segment: (smeSegment as 'MAINBOARD' | 'SME' | null) ?? null,
        listingExchanges: storedExchanges ?? input.incomingData?.listingExchanges ?? null,
      });
      let smeCollapseEvidence: SmeCollapseEvidence | undefined;
      if (violatesSmeSingleExchange(smeSegment, storedExchanges)) {
        let listingRecordExchange: any = null;
        try {
          // Round 3: an absent repository is a MISSING evidence tier, not a
          // silent no-op — say so once, so a mis-wired caller is visible.
          if (!this.listingPerformanceRepository) {
            logger.info(
              { ipoId: input.ipoId },
              '[DataConsolidation] W-145 tier 1 skipped: no listing repository'
            );
          }
          listingRecordExchange =
            input.ipoId !== 'new' && this.listingPerformanceRepository
              ? (await this.listingPerformanceRepository.findByIPO(input.ipoId))?.exchange ?? null
              : null;
        } catch (error) {
          // Evidence gathering is never allowed to fail the consolidation.
          logger.warn(
            { ipoId: input.ipoId, error: error instanceof Error ? error.message : String(error) },
            '[DataConsolidation] W-145 listing-record evidence lookup failed (non-fatal)'
          );
        }
        smeCollapseEvidence = {
          listingRecordExchange,
          trackedExchangeRows: existingFieldSources
            .filter(
              (row: any) =>
                row.tableName === input.tableName &&
                (row.fieldName === 'symbol' || row.fieldName === 'listingExchanges')
            )
            .map((row: any) => ({
              fieldName: row.fieldName,
              source: row.source,
              value: row.value,
              updatedAt: row.updatedAt,
            })),
          incomingSource: input.source,
        };
      }

      const incomingDates = {
        openDate: 'openDate' in input.incomingData ? input.incomingData.openDate : heldDates.openDate,
        closeDate: 'closeDate' in input.incomingData ? input.incomingData.closeDate : heldDates.closeDate,
        listingDate: 'listingDate' in input.incomingData ? input.incomingData.listingDate : heldDates.listingDate,
        segment: heldDates.segment,
      };

      const designatedExchange = await this.readDesignatedExchange(input);

      // #1256: the field_sources rows the forward-only status rule reads (spec row 8, OD-83),
      // collected once per call from the rows already loaded above — `ipos` singleton row only.
      const ladderEvidence: StatusEvidence[] =
        input.tableName === 'ipos' && (input.rowKey ?? '') === ''
          ? existingFieldSources
              .filter(
                (row: any) =>
                  row.tableName === 'ipos' && (row.rowKey ?? '') === '' && LADDER_EVIDENCE_FIELDS.includes(row.fieldName)
              )
              .map((row: any) => ({
                fieldName: String(row.fieldName),
                source: String(row.source),
                previousValue: row.previousValue === null || row.previousValue === undefined ? null : String(row.previousValue),
                previousSource: row.previousSource === null || row.previousSource === undefined ? null : String(row.previousSource),
                // findByIPOId is cache-backed: a cached row's timestamp comes back as a string.
                updatedAt: new Date(row.updatedAt),
              }))
          : [];

      const documentRefreshOpen = input.source === 'DRHP' && (await this.readRefreshWindow(input));
      // 11.1: an exchange is granted nothing new unless this record is proven to be the IPO.
      const exchangeRefreshOpen =
        EXCHANGE_SOURCES.has(input.source) &&
        exchangeRevisionProvenFor(input.ipoId) &&
        (await this.readRefreshWindow(input));

      // OD-66: a field the caller declared as CONTEXT is not this write's
      // claim, so it is never resolved, never re-stamped with this source's
      // provenance, and never allowed to auto-resolve an open conflict. It
      // still reached the caller's identity/slug logic — it just stops here.
      const contextFields = new Set(input.contextFields ?? []);

      // #1364: the incoming document, for ranking two documents. The filing persister's lineage names
      // it ({docType, documentId}) on every write, but `upsertIPO` passed no `docType`, so the
      // DRHP-vs-DRHP refresh ranked by write time. Taken from the lineage here, at the one place every
      // caller reaches; used ONLY for the document ranking (not for the manifest source code).
      const lineageDoc = (input.incomingLineage ?? null) as { docType?: unknown; documentId?: unknown } | null;
      const rankDocType = input.docType ?? (typeof lineageDoc?.docType === 'string' ? lineageDoc.docType : undefined);
      const incomingDocumentId = typeof lineageDoc?.documentId === 'string' ? lineageDoc.documentId : null;
      let filingDates = new Map<string, string | null>();
      if (rankDocType && input.documentFilingDates) {
        const ids = [...new Set([incomingDocumentId, ...[...existingSourceMap.values()].map((e) => e.documentId)].filter((x): x is string => !!x))];
        if (ids.length > 0) {
          try {
            filingDates = await input.documentFilingDates(ids);
          } catch (readError) {
            // Without dates two equal-rank documents cannot be ordered, so the stored value stays.
            logger.warn(
              { ipoId: input.ipoId, error: readError instanceof Error ? readError.message : String(readError) },
              '#1364 document filing-date read failed; equal-rank documents keep the stored value'
            );
          }
        }
      }
      const incomingDocRef = rankDocType
        ? {
            docType: rankDocType,
            documentId: incomingDocumentId,
            filingDate: incomingDocumentId ? filingDates.get(incomingDocumentId) ?? null : null,
            datable: Boolean(incomingDocumentId && input.documentFilingDates),
          }
        : undefined;
      const storedDocRef = (fieldName: string) => {
        const e = existingSourceMap.get(fieldName);
        return e?.docType
          ? { docType: e.docType, documentId: e.documentId ?? null, filingDate: e.documentId ? filingDates.get(e.documentId) ?? null : null }
          : input.storedDocumentRefs?.[fieldName];
      };

      // Requirement 6.2: one complete record from a better source moves band and lot together, past the live hold.
      const liveMove = await this.completeLiveTerms(input, existingSourceMap, {
        offeringType, ipoType: ipoTypeForPolicy, listingExchanges: storedExchanges ?? input.incomingData?.listingExchanges ?? null,
        incomingDocRef, storedDocRef, heldDates, incomingDates,
      });
      for (const fieldName of liveMove) {
        if (widenBandFields.has(fieldName)) continue;
        result.fieldsProcessed++;
        const fieldResult = await this.moveLiveTerm(input, fieldName, existingSourceMap.get(fieldName)!, provenanceSink, incoming);
        result.fieldResults.push(fieldResult);
        result.fieldsUpdated++;
        result.conflictsDetected++;
        result.conflictsBySeverity[fieldResult.conflictSeverity!]++;
      }
      if (liveMove.length > 0) result.writeTogether = [...LIVE_TERM_FIELDS];

      // Process each field in incoming data
      for (const [fieldName, incomingValue] of Object.entries(
        input.incomingData
      )) {
        if (contextFields.has(fieldName)) continue;
        if (degenerateBandFields.has(fieldName)) continue;
        if (widenBandFields.has(fieldName)) continue;
        if (implausibleIssueSize.fields.has(fieldName)) continue;
        if (liveMove.includes(fieldName as LiveTermField)) continue;
        result.fieldsProcessed++;

        // #818 / F-181 (spec §1 class I: "writer named, no ranking"): a column the writer stamps
        // itself (lastScrapedAt, updatedAt, ...) has no source to rank, so it is never resolved:
        // the incoming stamp passes through, with no provenance row and no data_conflicts row.
        // Resolving it made every re-scrape of a document a "source changed its own value"
        // (OD-75) record and kept the OLD stamp on the row.
        if (isWriterBookkeepingField(fieldName)) {
          result.fieldResults.push({
            fieldName,
            finalValue: incomingValue,
            chosenSource: input.source,
            hadConflict: false,
          });
          continue;
        }

        // Ahead of every branch, the untracked one included: who the page is about is not an unproven record's to change.
        if (
          input.tableName === 'ipos' &&
          refusesLiveIdentityChange({
            field: fieldName,
            incoming: input.source,
            storedValue: input.existingData?.[fieldName],
            incomingValue,
            storedName: input.existingData?.companyName,
            incomingName: input.incomingData.companyName,
            proven: exchangeRevisionProvenFor(input.ipoId),
          })
        ) {
          result.fieldResults.push(await this.holdUnprovenValue({
            ipoId: input.ipoId, fieldName, incomingSource: input.source, incomingValue,
            existingSource: existingSourceMap.get(fieldName)?.source ?? input.source,
            existingValue: input.existingData?.[fieldName],
            tracked: existingSourceMap.has(fieldName),
          }));
          result.conflictsDetected++;
          result.conflictsBySeverity.CRITICAL++;
          continue;
        }

        try {
          const fieldResult = await this.consolidateField({
            incoming,
            provenanceSink,
            failureSink,
            ipoId: input.ipoId,
            tableName: input.tableName,
            rowKey: input.rowKey ?? '',
            fieldName,
            incomingValue,
            incomingSource: input.source,
            existingValue: existingSourceMap.get(fieldName)?.value,
            existingSource: existingSourceMap.get(fieldName)?.source,
            // W-16b (Deepa walk, 2026-09-02): `existingSourceMap` is built ONLY
            // from tracked `field_sources` rows, so a field stored before source
            // tracking existed looked empty here — an incoming `undefined` then
            // hit "no existing value, accept incoming" and nulled a real stored
            // value (observed: NSE update wiped `lead_managers`). The raw stored
            // value travels alongside so the absent-never-overwrites-present
            // guard sees it regardless of provenance state.
            existingRowValue: input.existingData?.[fieldName],
            scrapedAt: input.scrapedAt,
            existingUpdatedAt: existingSourceMap.get(fieldName)?.updatedAt,
            existingDocType: existingSourceMap.get(fieldName)?.docType,
            incomingDocType: input.docType,
            existingDocRef: storedDocRef(fieldName),
            incomingDocRef,
            documentRefreshOpen,
            exchangeRefreshOpen:
              exchangeRefreshOpen &&
              exchangeMayRevise({
                fieldName,
                source: input.source,
                incomingValue,
                record: input.incomingData,
                stored: input.existingData,
              }),
            incomingRecord: input.incomingData,
            // T-328: threaded so resolveConflict can HOLD a disputed
            // HIGH_VALUE field rather than assert one side while the IPO is
            // live. `ipos.status` is already on the row passed as
            // `existingData` — no new column, no new table.
            ipoStatus: input.existingData?.status,
            // W-160 round 2: the held/incoming date triples computed once
            // above the loop — see the comment there for why per-field
            // computation deadlocked.
            heldDates,
            incomingDates,
            ladderEvidence,
            segment: smeSegment,
            smeCollapseEvidence,
            ipoType: ipoTypeForPolicy,
            // OD-64: the row's listing venue decides which exchange may speak
            // about `status` and the price band. Same fallback chain the
            // ipoType resolution above already uses.
            listingExchanges: storedExchanges ?? input.incomingData?.listingExchanges ?? null,
            planRankWins: input.planRankWinnerFields?.includes(fieldName) ?? false,
            statedPullNotice: input.statedPullNotice ?? false,
            designatedExchange,
            keepUntrackedStoredValue: input.keepUntrackedStoredValue ?? false,
          });

          // OD-263: an exchange's figure is a reading, never the issue size. Naming the stored value in
          // the result would make the caller write its own (possibly blank or old) copy back.
          if (exchangeHasNoValue(fieldName, input.source, offeringType)) fieldResult.notAWrite = true;
          result.fieldResults.push(fieldResult);

          if (fieldResult.hadConflict) {
            result.conflictsDetected++;
            if (fieldResult.conflictSeverity) {
              result.conflictsBySeverity[fieldResult.conflictSeverity]++;
            }
          }

          // Track if field was updated (value actually changed from existing)
          // Field is updated if: (1) no existing value, (2) chose incoming over different source, OR (3) same source but value changed (time-based fields)
          //
          // S-02 §5 write-suppression fix: this used to be a raw `!==` between
          // `fieldResult.finalValue` (a JS number/string from the scraper) and
          // `existingValueFromMap.value` (whatever was stored — a pg NUMERIC
          // column round-trips as a STRING, e.g. "6800000000.00", and a date
          // column round-trips as a `Date`). `6800000000 !== "6800000000.00"`
          // is true even though nothing changed, so every re-scrape of an
          // unchanged numeric/date field counted as a write. Reuse the SAME
          // normalize+areEquivalent pair `provenanceUnchanged` (below) already
          // uses for the field_sources decision, so the `ipos` row-update
          // decision and the provenance decision can no longer disagree.
          const existingValueFromMap = existingSourceMap.get(fieldResult.fieldName);
          const choseIncoming = fieldResult.chosenSource === input.source;
          const hadDifferentSource = existingValueFromMap && existingValueFromMap.source !== input.source;
          const rulesForField = getFieldRules(fieldResult.fieldName);
          const normalizedFinal = normalizeChosen(fieldResult.fieldName, fieldResult.finalValue, rulesForField);
          const normalizedExistingFromMap = existingValueFromMap
            ? normalizeChosen(fieldResult.fieldName, existingValueFromMap.value, rulesForField)
            : null;
          const valueActuallyChanged =
            !!existingValueFromMap && !areEquivalent(normalizedFinal, normalizedExistingFromMap);
          const valueChanged =
            !fieldResult.notAWrite &&
            (!existingValueFromMap || (choseIncoming && (hadDifferentSource || valueActuallyChanged)));
          if (valueChanged) {
            result.fieldsUpdated++;
          }
          // Item 15 (F-49 / W-106): split the single valueChanged write into
          // WHY it wrote, so "valueActuallyChanged alone decided it" (same
          // source, genuinely different value) is countable separately from
          // a write a different/higher-priority source would have caused
          // anyway. `valueChanged` itself is unchanged — this only counts.
          if (result.noopSuppression) {
            if (!existingValueFromMap) {
              result.noopSuppression.writtenNoExisting++;
            } else if (!valueChanged) {
              result.noopSuppression.suppressedNoop++;
            } else if (hadDifferentSource) {
              result.noopSuppression.writtenDifferentSource++;
            } else {
              result.noopSuppression.writtenSameSourceChanged++;
            }
          }
        } catch (error) {
          result.errors.push({
            fieldName,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }

      // Build consolidated data object from field results
      result.consolidatedData = {};
      for (const fieldResult of result.fieldResults) {
        if (!fieldResult.notAWrite) result.consolidatedData[fieldResult.fieldName] = fieldResult.finalValue;
      }
    } catch (error) {
      // Re-throw critical errors (repository/database failures)
      if (error instanceof Error &&
          (error.message.includes('Database') || error.message.includes('connection'))) {
        throw error;
      }

      console.error('[DataConsolidation] Fatal error:', error);
      result.errors.push({
        fieldName: '__global__',
        error: error instanceof Error ? error.message : String(error),
      });
    }

    result.performanceMs = Date.now() - startTime;

    if (provenanceSink) {
      result.deferredProvenance = provenanceSink;
    }
    if (failureSink && failureSink.length > 0) {
      result.deferredFailures = failureSink;
    }

    if (FEATURE_FLAGS.DEBUG_DATA_FLOW) {
      console.log('[DataConsolidation] Result:', {
        ipoId: input.ipoId,
        source: input.source,
        fieldsProcessed: result.fieldsProcessed,
        fieldsUpdated: result.fieldsUpdated,
        conflictsDetected: result.conflictsDetected,
        performanceMs: result.performanceMs,
      });
    }

    return result;
  }

  /**
   * Consolidate a single field
   * Core conflict detection and resolution logic
   */
  /** #1368: `runPreRankChecks` with this service's own dependencies (the consolidation door). */
  runPreRankChecks(input: PreRankCheckInput): Promise<PreRankCheckOutcome> {
    return runPreRankChecks(input, {
      fieldExtractionFailuresRepository: this.fieldExtractionFailuresRepository,
      validationRules: () => this.getValidationRules(),
      tradingHolidays: this.tradingHolidays,
      dataConflictsRepository: this.dataConflictsRepository,
    });
  }

  /**
   * The fields one record may move together past the live hold (`completeLiveTermsMove`); empty = nothing here
   * applies and the field loop decides as before. With the owner's source-order switch on, his order decides.
   */
  private async completeLiveTerms(
    input: ConsolidateIPODataInput,
    sources: Map<string, { value: any; source: ScraperSource }>,
    ctx: {
      offeringType: string; ipoType: string; listingExchanges: readonly string[] | null;
      incomingDocRef?: FieldDocumentRef; storedDocRef: (field: string) => FieldDocumentRef | undefined;
      heldDates: HeldDateSet; incomingDates: IncomingDateSet;
    }
  ): Promise<LiveTermField[]> {
    const { incomingData, existingData, source } = input;
    if (
      input.tableName !== 'ipos' || input.ipoId === 'new' || !existingData || !LIVE_STATUSES.has(existingData.status) ||
      rankOrderMode() === 'on' || LIVE_TERM_FIELDS.some((f) => incomingData[f] == null || input.contextFields?.includes(f))
    ) {
      return [];
    }
    // Read for an offered date; this record is asked about the same way (D27).
    const designatedExchange = await this.readDesignatedExchange({ ...input, incomingData: { ...incomingData, openDate: null } });
    const order = this.dateOrderFor({
      tableName: 'ipos', fieldName: 'openDate', ipoStatus: existingData.status, segment: existingData.segment,
      listingExchanges: ctx.listingExchanges, designatedExchange, incomingSource: source,
    });
    if (!order) return [];
    const move = completeLiveTermsMove({
      stored: existingData,
      holders: Object.fromEntries(LIVE_TERM_FIELDS.map((f) => [f, sources.get(f)?.source])),
      incoming: incomingData,
      source,
      offeringType: ctx.offeringType,
      ownExchange: order.own,
      listed: order.listed,
      proven: exchangeRevisionProvenFor(input.ipoId),
      laterDocument: (f) => incomingDocumentOutranksStored(ctx.storedDocRef(f), ctx.incomingDocRef, f, 'ipos') === true,
    });
    if (!move) return [];
    // All or none: a value the per-field checks would refuse stops the whole move. Nothing is recorded here;
    // the field loop runs the same checks and records as it always did.
    for (const fieldName of LIVE_TERM_FIELDS) {
      const check = await runPreRankChecks({
        ipoId: input.ipoId, tableName: 'ipos', rowKey: input.rowKey ?? '', fieldName, incomingValue: incomingData[fieldName],
        incomingSource: source, incomingDocType: input.docType, existingSource: sources.get(fieldName)?.source,
        storedValue: existingData[fieldName], segment: existingData.segment, heldDates: ctx.heldDates,
        incomingDates: ctx.incomingDates, scrapedAt: input.scrapedAt, ipoType: ctx.ipoType,
        offeringType: ctx.offeringType, shadowMode: true,
        documentId: input.incomingDocumentId ?? null, documentSha256: input.incomingDocumentSha256 ?? null,
      }, {
        fieldExtractionFailuresRepository: this.fieldExtractionFailuresRepository && { recordFailure: async () => undefined, markResolved: async () => 0 },
        validationRules: () => this.getValidationRules(),
        tradingHolidays: this.tradingHolidays,
        dataConflictsRepository: { upsertConflict: async () => undefined },
      });
      if (check.status !== 'PASS') return [];
    }
    return move;
  }

  /** One field of the move: provenance, the admin's listing of both values, and the older open dispute closed. */
  private async moveLiveTerm(
    input: ConsolidateIPODataInput,
    fieldName: LiveTermField,
    held: { value: any; source: ScraperSource },
    provenanceSink: DeferredProvenanceWrite[] | undefined,
    incoming: IncomingLineage | undefined
  ): Promise<FieldConsolidationResult> {
    const { ipoId, source } = input;
    const rowKey = input.rowKey ?? '';
    const value = input.incomingData[fieldName];
    const rules = getFieldRules(fieldName);
    const severity = getConflictSeverity(fieldName, normalize(fieldName, held.value, rules), normalize(fieldName, value, rules), rules);
    const resolutionReason = held.source === source ? OUTCOME_CODE.SOURCE_CHANGED_OWN_VALUE : OUTCOME_CODE.SOURCE_PRIORITY;
    await this.resolveOpenRows(ipoId, 'ipos', rowKey, fieldName, source,
      (row) => isBehaviourConflict(row) || row.resolutionReason === 'HELD_DISPUTED_HIGH_VALUE_LIVE');
    await this.logConflict({
      ipoId, tableName: 'ipos', rowKey, fieldName, existingValue: held.value, existingSource: held.source,
      incomingValue: value, incomingSource: source, normalizedExisting: held.value, normalizedIncoming: value,
      severity: held.source === source ? 'INFO' : severity, reason: resolutionReason, chosenSource: source,
    });
    await this.trackFieldSource({
      sink: provenanceSink, incoming, ipoId, tableName: 'ipos', rowKey, fieldName, value, source,
      conflicts: [severity], previousValue: held.value, previousSource: held.source,
    });
    return {
      fieldName, finalValue: value, chosenSource: source, hadConflict: true, conflictSeverity: severity,
      conflictReason: resolutionReason,
      rejectedSources: [{ source: held.source, value: held.value, reason: resolutionReason }],
    };
  }

  /**
   * 11.1: may a document or exchange replace its own value on every field of this IPO? The status and
   * listing date come from the IPO row: a child-table write carries only its own row. Unreadable = no.
   */
  private async readRefreshWindow(input: ConsolidateIPODataInput): Promise<boolean> {
    let row: any = input.existingData;
    const exec = this.fieldSourcesRepository?.db;
    if (input.tableName !== 'ipos' && typeof exec?.execute === 'function') {
      try {
        const res: any = await exec.execute(sql`SELECT status, listing_date AS "listingDate" FROM ipos WHERE id = ${input.ipoId}::uuid`);
        row = (res?.rows ?? res ?? [])[0];
      } catch (error) {
        logger.warn({ ipoId: input.ipoId, error: error instanceof Error ? error.message : String(error) }, 'IPO status unreadable - only granted fields refresh');
        return false;
      }
    }
    return inDocumentRefreshWindow(row?.status, row?.listingDate, input.scrapedAt);
  }

  /**
   * W11-02: a price band or bid date moved by a later filing of the SAME source is not a live dispute.
   * Only when the record states both ends in order and both filing dates place it no earlier.
   */
  private isLaterFilingOfOwnRecord(
    params: { fieldName: string; tableName: string; incomingSource: ScraperSource; existingSource?: ScraperSource; incomingRecord?: Record<string, any> },
    existingDocRef: FieldDocumentRef | undefined,
    incomingDocRef: FieldDocumentRef | undefined
  ): boolean {
    const { fieldName, tableName, incomingSource, existingSource, incomingRecord } = params;
    if (incomingSource !== 'DRHP' || existingSource !== 'DRHP') return false;
    const band = fieldName === 'priceRangeMin' || fieldName === 'priceRangeMax';
    const [low, high] = band ? ['priceRangeMin', 'priceRangeMax'] : ['openDate', 'closeDate'];
    const from = incomingRecord?.[low];
    const to = incomingRecord?.[high];
    if (from === null || from === undefined || from === '' || to === null || to === undefined || to === '') return false;
    if (band ? !(Number(from) > 0 && Number(from) <= Number(to)) : !(String(from) <= String(to))) return false;
    if (!existingDocRef?.filingDate || !incomingDocRef?.filingDate || filedEarlier(existingDocRef, incomingDocRef)) return false;
    return incomingDocumentOutranksStored(existingDocRef, incomingDocRef, fieldName, tableName) === true;
  }

  /**
   * E-lead-manager-child-drift: equivalence ignores case and order, but `leadManagers` is printed as filed.
   * A differing spelling is stored when it comes from the stored value's own source (never from a lower-ranked
   * document) or from a source ranked above it; anyone else's differing case is not a correction.
   */
  private correctsLeadManagerList(
    params: { fieldName: string; tableName: string; incomingSource: ScraperSource; incomingValue: any; listingExchanges?: readonly string[] | null; existingDocRef?: FieldDocumentRef | null; incomingDocRef?: FieldDocumentRef | null },
    existingValue: unknown,
    existingSource: ScraperSource | undefined,
    ipoType: IpoTypeKey
  ): boolean {
    const { fieldName, tableName, incomingSource, incomingValue } = params;
    if (fieldName !== 'leadManagers' || !existingSource || !Array.isArray(existingValue) || !Array.isArray(incomingValue)) return false;
    if (valuesEqualForWrite(incomingValue, existingValue, fieldName)) return false;
    if (incomingSource !== existingSource) {
      const venue = params.listingExchanges ?? null;
      const holder = getSourcePriority(fieldName, existingSource, tableName, ipoType, venue);
      const incoming = getSourcePriority(fieldName, incomingSource, tableName, ipoType, venue);
      return holder !== -1 && incoming !== -1 && incoming < holder;
    }
    return !params.existingDocRef || incomingDocumentOutranksStored(params.existingDocRef, params.incomingDocRef, fieldName, tableName) !== false;
  }

  private async consolidateField(params: {
    /** OD-144: see `ConsolidateIPODataInput.planRankWinnerFields`. */
    planRankWins?: boolean;
    statedPullNotice?: boolean;
    designatedExchange?: string | null;
    /** F-233: see `ConsolidateIPODataInput.keepUntrackedStoredValue`. */
    keepUntrackedStoredValue?: boolean;
    /** #993: the incoming caller's lineage (see `ConsolidateIPODataInput.incomingLineage`). */
    incoming?: IncomingLineage;
    /** OD-131: collect provenance writes here instead of writing them (`deferProvenance`). */
    provenanceSink?: DeferredProvenanceWrite[];
    /** A1: gate refusals for ipoId 'new' are held here. */
    failureSink?: DeferredFailureRecord[];
    ipoId: string;
    tableName: string;
    /** Natural key of the child row; `''` (default) for singleton tables. */
    rowKey?: string;
    fieldName: string;
    incomingValue: any;
    incomingSource: ScraperSource;
    existingValue?: any;
    existingSource?: ScraperSource;
    existingRowValue?: any;
    scrapedAt?: Date;
    existingUpdatedAt?: Date;
    existingDocType?: string;
    incomingDocType?: string;
    /** #1364: the two documents for ranking (type, id, filing date); see consolidateIPOData. */
    existingDocRef?: FieldDocumentRef;
    incomingDocRef?: FieldDocumentRef;
    ipoStatus?: string;
    /** W11-02: the IPO is inside the window where a later document replaces its own value on any field. */
    documentRefreshOpen?: boolean;
    /** 11.1: this exchange record is proven and may replace its own value of this field. */
    exchangeRefreshOpen?: boolean;
    /** This write's own fields, without the held values `incomingDates` falls back to. */
    incomingRecord?: Record<string, any>;
    heldDates?: HeldDateSet;
    incomingDates?: IncomingDateSet;
    /** #1256: this IPO's status/date `field_sources` rows, for the forward-only status rule. */
    ladderEvidence?: StatusEvidence[];
    // W-145: the row's segment, for the SME single-exchange invariant. The
    // STORED segment leads (it is the classified row); the incoming one is
    // only a fallback for a row that has none yet.
    segment?: string | null;
    // W-145 round 2: evidence for collapsing an SME row that is ALREADY stored
    // with two exchanges (present only for such rows).
    smeCollapseEvidence?: SmeCollapseEvidence;
    /**
     * Item 3 slice S1b: which manifest ipoType a FLIPPED field's policy resolves for — computed
     * once per `consolidateIPOData` call (see `ipoTypeForPolicy` there) from the row's segment
     * and listing exchanges, MAINBOARD when unknown (card finding 8). Unused when the field's
     * group is not flipped or `ENABLE_POLICY_WRITER` is off.
     */
    ipoType?: string;
    /**
     * OD-64 (owner, 2026-09-21): `ipos.listing_exchanges` for this row. An
     * exchange that does not list the IPO is not eligible to supply its
     * `status` or price band at all — "BSE should not be there because this is
     * an NSE only IPO". Null/undefined/empty means the venue is unknown and
     * the fixed matrix order applies, unchanged.
     */
    listingExchanges?: readonly string[] | null;
  }): Promise<FieldConsolidationResult> {
    const {
      ipoId,
      tableName,
      fieldName,
      incomingValue,
      incomingSource,
      existingValue,
      existingSource,
    } = params;
    const rowKey = params.rowKey ?? '';
    const ipoType = params.ipoType ?? 'MAINBOARD';

    const rules = getFieldRules(fieldName);

    // W-16b: the stored value as it exists on the row, whether or not it has a
    // `field_sources` row to prove where it came from.
    const storedValue = existingValue ?? params.existingRowValue;

    // #1368: the per-field pre-rank checks (OD-21 validation gate, matrix validation bounds, the
    // incapable-source refusal) live in ONE method, `runPreRankChecks`, which the persister's fallback
    // door runs too (IPO_WRITE_GUARDS). Order and behaviour on this door are unchanged: the method
    // stops at "no incoming value", and the two empty-incoming returns below still decide that case.
    const preRank = await this.runPreRankChecks({
      ipoId,
      tableName,
      rowKey,
      fieldName,
      incomingValue,
      incomingSource,
      incomingDocType: params.incomingDocType,
      existingSource,
      storedValue,
      segment: params.segment ?? params.incomingDates?.segment ?? params.heldDates?.segment ?? null,
      heldDates: params.heldDates,
      incomingDates: params.incomingDates,
      scrapedAt: params.scrapedAt,
      ipoType,
      offeringType: this.currentValidationContext.offeringType,
      documentId: this.currentValidationContext.documentId,
      documentSha256: this.currentValidationContext.documentSha256,
      shadowMode: this.currentShadowMode,
      deferFailureTo: params.failureSink,
    });
    if (preRank.status === 'REFUSED') return preRank.result;

    // The exchanges print no issue size: their figure (shares offered x floor price) never fills a blank, an
    // unsourced value or an older exchange figure, whatever the source-order switch says. Against any other source
    // it goes on to be recorded as a disagreeing reading (the fresh/OFS split guard reads it, OD-261).
    if (
      exchangeHasNoValue(fieldName, incomingSource, this.currentValidationContext.offeringType) &&
      (storedValue === null || storedValue === undefined || [undefined, 'NSE', 'BSE'].includes(existingSource))
    ) {
      return {
        fieldName,
        finalValue: storedValue,
        chosenSource: existingSource || incomingSource,
        hadConflict: false,
        rejectedSources: [{ source: incomingSource, value: incomingValue, reason: OUTCOME_CODE.NOTHING_TO_RECORD }],
      };
    }

    // Normalize both values for comparison
    const normalizedIncoming = normalize(fieldName, incomingValue, rules);
    // m-1: a falsy test here read a stored `0` / `''` / `false` as "nothing
    // stored", which is exactly the absent-overwrites-present class this fix
    // exists to close.
    const normalizedExisting =
      existingValue !== null && existingValue !== undefined
        ? normalize(fieldName, existingValue, rules)
        : null;
    const normalizedStored =
      storedValue !== null && storedValue !== undefined
        ? normalize(fieldName, storedValue, rules)
        : null;

    // T-309 (T-305 round-6 P3) — the dominant root cause of the non-converging
    // conflict churn: a MISSING incoming value (the source genuinely has no
    // data for this field this cycle — e.g. chittorgarh-orchestrator-v2.ts
    // unconditionally emits `symbol: ipo.symbol`, which is `undefined` for
    // every IPO Chittorgarh doesn't carry a symbol for) is NOT a disagreement
    // with a stored real value. Before this check it fell through to Case 3
    // and was logged as a genuine conflict against the existing value on
    // EVERY cycle, forever — a field-less source can never produce a
    // non-null value, so it could never converge. Corroborated by a
    // read-only probe against prod `data_conflicts` (2026-08-24, role
    // ipodhan_app, query + output saved at
    // evidence/2026-08-24-T-309/fix2/prod-probe-conflicts.txt): 3,588 open
    // (unresolved) rows total; for allotmentDate/faceValue/symbol/registrar
    // essentially ALL of them (496-542 of ~498-573) have a NULL `value2`
    // (one of the two recorded conflicting sources), and leadManagers is
    // 483/573. `value2` is source2's raw value, not literally "incoming"
    // (the table records source1-vs-source2 pairs, not existing-vs-incoming),
    // so this does not prove every one of these rows hits this exact code
    // path — but it does show a missing-side value dominates the open
    // conflict set for precisely these fields, which is the same shape this
    // fix targets. issueSize/companyName conflicts, by contrast, have 0 null
    // sides — this fix does not address those; they are a different
    // (genuine two-value-disagreement) class. Symmetric with Case 1 below
    // (missing EXISTING accepts incoming) — this is missing INCOMING keeps
    // existing, no conflict logged.
    // #654: NEITHER side has a value, so there is nothing to record. Without
    // this the field falls through to the `trackFieldSource` call below and
    // gets a provenance row asserting a value that has never existed — a
    // false claim that reads as sourced-and-healthy to every audit.
    //
    // Measured on staging: 61 IPOs carried such a row, 8 of them live. Two
    // (Quanto Agroworld OPEN, Axiom Gas UPCOMING) fail NSE document discovery
    // with `no_symbol` while the ledger says CHITTORGARH supplied the symbol.
    //
    // This is deliberately its OWN early return rather than a widening of the
    // guard below. That one means "missing incoming keeps existing" and its
    // `NO_INCOMING_VALUE` rejection describes a real stored value being
    // preserved. Here there is no stored value to preserve and nothing was
    // rejected, so `NOTHING_TO_RECORD` says what happened instead of borrowing
    // a reason that would be untrue.
    //
    // The emptiness test is `=== null || === undefined`, never falsiness: 0,
    // false and '' are values a source genuinely supplied, and an `if (!value)`
    // guard here would silently stop recording every one of them.
    if (
      (normalizedIncoming === null || normalizedIncoming === undefined) &&
      (normalizedStored === null || normalizedStored === undefined)
    ) {
      return {
        fieldName,
        finalValue: storedValue,
        chosenSource: existingSource || incomingSource,
        hadConflict: false,
        rejectedSources: [
          {
            source: incomingSource,
            value: incomingValue,
            reason: OUTCOME_CODE.NOTHING_TO_RECORD,
          },
        ],
      };
    }

    if (
      (normalizedIncoming === null || normalizedIncoming === undefined) &&
      normalizedStored !== null &&
      normalizedStored !== undefined
    ) {
      return {
        fieldName,
        finalValue: storedValue,
        chosenSource: existingSource || incomingSource,
        hadConflict: false,
        rejectedSources: [
          {
            source: incomingSource,
            value: incomingValue,
            reason: OUTCOME_CODE.NO_INCOMING_VALUE,
          },
        ],
      };
    }

    if (
      tableName === 'ipos' &&
      incomingSource === 'DRHP' &&
      documentBidDateRefused({ fieldName, docType: params.incomingDocRef?.docType ?? params.incomingDocType, storedValue, storedSource: existingSource, incomingValue })
    ) {
      // OD-73: the differing lower-ranked value is listed for the admin. An untracked value has no second source to name.
      const listed = existingSource !== undefined && FEATURE_FLAGS.ENABLE_CONFLICT_DETECTION && !this.currentShadowMode;
      if (listed) {
        await this.logConflict({
          ipoId,
          tableName,
          rowKey,
          fieldName,
          existingValue: storedValue,
          existingSource,
          incomingValue,
          incomingSource,
          normalizedExisting: normalizedStored,
          normalizedIncoming,
          severity: 'WARNING',
          reason: OUTCOME_CODE.SOURCE_PRIORITY,
          chosenSource: existingSource,
        });
      }
      return {
        fieldName,
        finalValue: storedValue,
        chosenSource: existingSource ?? incomingSource,
        hadConflict: listed,
        rejectedSources: [{ source: incomingSource, value: incomingValue, reason: OUTCOME_CODE.SOURCE_PRIORITY }],
      };
    }

    // M-1 (round-2 review): a stored value with NO `field_sources` row is still
    // a real value. Case 1 used to gate on `normalizedExisting` (provenance
    // only), so a pre-source-tracking row's `registrar='Bigshare'` looked empty
    // and the LOWEST-priority source could replace it with no priority check and
    // no conflict row. The row carries no source column, so the stored value's
    // true origin is unknowable — it is therefore treated as untracked and only
    // a source the matrix ranks STRICTLY better than its worst listed source may
    // replace it. The replacement records the pre-existing value with a NULL
    // previous_source (unknown, never fabricated).
    if (
      normalizedStored !== null &&
      normalizedStored !== undefined &&
      (normalizedExisting === null || normalizedExisting === undefined) &&
      existingSource === undefined &&
      !(
        SET_VALUED_FIELDS.has(fieldName) &&
        Array.isArray(normalizedIncoming) &&
        Array.isArray(normalizedStored)
      )
    ) {
      if (areEquivalent(normalizedIncoming, normalizedStored)) {
        // W-25: a source CONFIRMING an untracked value is how the field earns
        // provenance — without this row the value stays untracked forever and
        // the M-1 keep-rule above can never unfreeze on its own. No previous
        // value/source: nothing changed and the prior origin is unknown.
        await this.trackFieldSource({
          sink: params.provenanceSink,
          incoming: params.incoming,
          ipoId,
          tableName,
          // Generic path (any table, any field): a child row supplies its own key
          // once the consolidated child writer lands (slices s5b/s7a/s7b).
          rowKey,
          fieldName,
          value: storedValue,
          source: incomingSource,
        });

        return {
          fieldName,
          finalValue: storedValue,
          chosenSource: incomingSource,
          hadConflict: false,
          conflictReason: 'CONFIRMED_UNTRACKED',
        };
      }

      if (
        !outranksUntrackedValue(fieldName, incomingSource, tableName, ipoType) ||
        (params.keepUntrackedStoredValue && incomingSource !== 'ADMIN')
      ) {
        logger.warn(
          { ipoId, tableName, fieldName, incomingSource, storedValue, incomingValue },
          'untracked_existing_value_kept: incoming source does not outrank an untracked stored value'
        );
        // OD-168 (F-233): under the walk's financial_data rule the differing answer is listed for the admin
        // (OD-73: a differing lower-ranked value goes to the conflicts list, OD-61), as an admin-only row
        // under UNTRACKED_STORED_VALUE_DIFFERS (the stored side has no recorded source; see that constant).
        // Nothing is resolved (resolved_source NULL) -- the admin decides.
        const listForAdmin = params.keepUntrackedStoredValue === true && incomingSource !== 'ADMIN';
        if (listForAdmin) {
          await this.logConflict({
            ipoId,
            tableName,
            rowKey,
            fieldName,
            existingValue: storedValue,
            existingSource: incomingSource,
            incomingValue,
            incomingSource,
            normalizedExisting: normalizedStored,
            normalizedIncoming,
            severity: 'INFO',
            reason: UNTRACKED_STORED_VALUE_DIFFERS,
            chosenSource: undefined as unknown as ScraperSource,
          });
        }
        return {
          fieldName,
          finalValue: storedValue,
          chosenSource: incomingSource,
          hadConflict: listForAdmin,
          rejectedSources: [
            {
              source: incomingSource,
              value: incomingValue,
              reason: OUTCOME_CODE.UNTRACKED_EXISTING_VALUE_KEPT,
            },
          ],
        };
      }

      await this.trackFieldSource({
        sink: params.provenanceSink,
        incoming: params.incoming,
        ipoId,
        tableName,
        // Generic path — real key arrives with the child writer (s5b/s7a/s7b).
        rowKey,
        fieldName,
        value: incomingValue,
        source: incomingSource,
        previousValue: storedValue,
      });

      return {
        fieldName,
        finalValue: incomingValue,
        chosenSource: incomingSource,
        hadConflict: false,
        conflictReason: 'UNTRACKED_EXISTING_VALUE_REPLACED',
      };
    }

    // Case 2b (W-18(ii), Deepa walk): two array-valued reports of the same
    // field are a MERGE, not a disagreement — `listingExchanges` ['BSE','NSE']
    // vs an NSE scrape's ['NSE'] was written to `data_conflicts` every cycle
    // even though the exchanges are a set the persister merges anyway. A
    // union that adds a member keeps the PRIOR source (there is no 'MERGED'
    // member in the `scraper_source` enum and this task adds no schema
    // change) and records the pre-merge value as provenance history.
    if (Array.isArray(normalizedIncoming) && Array.isArray(normalizedStored)) {
      const merged = unionSetValues(normalizedStored, normalizedIncoming);
      const addsNothing = merged.length === normalizedStored.length;

      // F-3: this keep-stored return used to fire for EVERY array field, so a
      // non-set list (leadManagers) could grow but never shrink — a higher-
      // ranked source reporting a SHORTER, corrected list was discarded every
      // cycle with no conflict row. Only genuinely set-valued fields merge;
      // every other array falls through to normal priority resolution.
      if (SET_VALUED_FIELDS.has(fieldName)) {
        // OD-129 (#938): listingExchanges is document-first. Decided BEFORE the
        // union and the SME repair, because a document's set REPLACES the stored
        // one (it can shrink it), and a stored document set is never widened by a
        // feed — a feed naming another board is queued for the admin instead.
        if (fieldName === 'listingExchanges') {
          const od129 = decideListingExchangesOd129({
            stored: normalizedStored as string[],
            storedSource: existingSource,
            incoming: normalizedIncoming as string[],
            incomingSource,
            segment: params.segment,
          });
          if (od129.kind === 'DOCUMENT_WRITES' || (od129.kind === 'DOCUMENT_CONFIRMS' && existingSource !== incomingSource)) {
            await this.trackFieldSource({
              incoming: params.incoming,
              ipoId,
              tableName,
              rowKey,
              fieldName,
              value: od129.value,
              source: incomingSource,
              previousValue: storedValue,
              previousSource: existingSource,
            });
          }
          if (od129.kind === 'DOCUMENT_DISAGREES' && FEATURE_FLAGS.ENABLE_CONFLICT_DETECTION && !this.currentShadowMode) {
            await this.logConflict({
              ipoId,
              tableName,
              rowKey,
              fieldName,
              existingValue: storedValue,
              existingSource: existingSource || incomingSource,
              incomingValue,
              incomingSource,
              normalizedExisting: normalizedStored,
              normalizedIncoming,
              severity: 'WARNING',
              reason: OUTCOME_CODE.OD129_DOCUMENT_LISTING_DISAGREES,
              chosenSource: existingSource || incomingSource,
            });
          }
          if (od129.kind !== 'NO_DOCUMENT') {
            const docWins = od129.kind === 'DOCUMENT_WRITES' || od129.kind === 'DOCUMENT_CONFIRMS';
            return {
              fieldName,
              finalValue: od129.kind === 'DOCUMENT_WRITES' ? od129.value : storedValue,
              chosenSource: docWins ? incomingSource : existingSource || incomingSource,
              hadConflict: od129.kind === 'DOCUMENT_DISAGREES',
              ...(od129.kind === 'DOCUMENT_DISAGREES' ? { conflictSeverity: 'WARNING' as const } : {}),
              conflictReason: od129.reason,
              ...(docWins
                ? {}
                : { rejectedSources: [{ source: incomingSource, value: incomingValue, reason: od129.reason }] }),
            };
          }
        }

        // W-145 round 2: repair BEFORE the merge branches. An SME row already
        // stored with two exchanges is wrong (an SME issue lists on exactly one
        // board) and the union can never shrink it, so every later branch would
        // just keep the bad pair — including `addsNothing`, which is the shape
        // the 5 wrong prod rows hit on every cycle. Collapse only on EVIDENCE;
        // with none, fall through and keep the pair + its conflict row.
        if (params.smeCollapseEvidence && violatesSmeSingleExchange(params.segment, normalizedStored)) {
          const collapsed = collapseSmeExchanges(normalizedStored, params.smeCollapseEvidence);
          if (collapsed) {
            logger.warn(
              {
                ipoId,
                fieldName,
                stored: storedValue,
                collapsedTo: collapsed.exchange,
                evidenceTier: collapsed.tier,
                incomingSource,
              },
              '[DataConsolidation] W-145 SME single-exchange collapse - two stored exchanges reduced to the evidenced board'
            );

            await this.trackFieldSource({
              sink: params.provenanceSink,
              incoming: params.incoming,
              ipoId,
              tableName,
              // `listingExchanges` is an `ipos` column — singleton, '' forever.
              rowKey,
              fieldName,
              value: [collapsed.exchange],
              source: existingSource || incomingSource,
              previousValue: storedValue,
              previousSource: existingSource,
            });

            // Round 3: the collapse ANSWERS the disagreement an earlier cycle
            // recorded — leaving that CRITICAL row open would keep a resolved
            // problem in the admin queue forever. Best-effort/non-fatal, like
            // every other conflict-row cleanup.
            if (FEATURE_FLAGS.ENABLE_CONFLICT_DETECTION && !this.currentShadowMode) {
              try {
                const openRows =
                  (await this.dataConflictsRepository.findUnresolvedForIPO(ipoId)) ?? [];
                for (const row of openRows) {
                  if (
                    row.tableName === tableName &&
                    (row.rowKey ?? '') === rowKey &&
                    row.fieldName === fieldName &&
                    row.resolutionReason === SME_SINGLE_EXCHANGE_CONFLICT_REASON
                  ) {
                    await this.dataConflictsRepository.resolveConflict(row.id, {
                      resolvedSource: collapsed.exchange,
                      resolutionReason: `SME_COLLAPSE_${collapsed.tier}`,
                      resolvedBy: 'SYSTEM',
                    });
                  }
                }
              } catch (error) {
                console.error(
                  '[DataConsolidation] Failed to resolve SME invariant conflict row after collapse (non-fatal):',
                  error
                );
              }
            }

            return {
              fieldName,
              finalValue: [collapsed.exchange],
              chosenSource: existingSource || incomingSource,
              hadConflict: false,
              conflictReason: `${OUTCOME_CODE.SME_SINGLE_EXCHANGE_COLLAPSE}${collapsed.tier}`,
              rejectedSources: [
                {
                  source: incomingSource,
                  value: storedValue,
                  reason: `${OUTCOME_CODE.SME_SINGLE_EXCHANGE_COLLAPSE}${collapsed.tier}`,
                },
              ],
            };
          }

          // No evidence: the pair stays, and the disagreement stays VISIBLE as
          // a CRITICAL conflict row for admin review. A guessed board is worse
          // than a tracked unknown.
          if (FEATURE_FLAGS.ENABLE_CONFLICT_DETECTION && !this.currentShadowMode) {
            await this.logConflict({
              ipoId,
              tableName,
              rowKey,
              fieldName,
              existingValue: storedValue,
              existingSource: existingSource || incomingSource,
              incomingValue,
              incomingSource,
              normalizedExisting: normalizedStored,
              normalizedIncoming,
              severity: 'CRITICAL',
              reason: OUTCOME_CODE.SME_SINGLE_EXCHANGE_INVARIANT,
              chosenSource: existingSource || incomingSource,
            });
          }

          return {
            fieldName,
            finalValue: storedValue,
            chosenSource: existingSource || incomingSource,
            hadConflict: true,
            conflictSeverity: 'CRITICAL',
            conflictReason: SME_SINGLE_EXCHANGE_CONFLICT_REASON,
            rejectedSources: [
              {
                source: incomingSource,
                value: incomingValue,
                reason: OUTCOME_CODE.SME_SINGLE_EXCHANGE_INVARIANT,
              },
            ],
          };
        }

        if (addsNothing) {
          // W-25 (round 4): a confirming source also gives an UNTRACKED set its
          // provenance row — otherwise a merged list stays untracked forever,
          // exactly as scalars did before W-25.
          if (existingSource === undefined) {
            await this.trackFieldSource({
              sink: params.provenanceSink,
              incoming: params.incoming,
              ipoId,
              tableName,
              // Set-valued fields are `ipos` columns — singleton, '' forever.
              rowKey,
              fieldName,
              value: storedValue,
              source: incomingSource,
            });
          }

          return {
            fieldName,
            finalValue: storedValue,
            chosenSource: existingSource || incomingSource,
            hadConflict: false,
            rejectedSources: [
              { source: incomingSource, value: incomingValue, reason: OUTCOME_CODE.SET_MERGE_NO_NEW_MEMBERS },
            ],
          };
        }

        // W-145 SME invariant: an SME issue lists on exactly ONE board (NSE
        // Emerge or BSE SME). A union that would give it two exchanges is a
        // disagreement about WHICH board, not two partial views of a set - so
        // it becomes a conflict row for admin review and the stored single
        // board is kept, never widened.
        if (violatesSmeSingleExchange(params.segment, merged)) {
          if (FEATURE_FLAGS.ENABLE_CONFLICT_DETECTION && !this.currentShadowMode) {
            await this.logConflict({
              ipoId,
              tableName,
              rowKey,
              fieldName,
              existingValue: storedValue,
              existingSource: existingSource || incomingSource,
              incomingValue,
              incomingSource,
              normalizedExisting: normalizedStored,
              normalizedIncoming,
              severity: 'CRITICAL',
              reason: OUTCOME_CODE.SME_SINGLE_EXCHANGE_INVARIANT,
              chosenSource: existingSource || incomingSource,
            });
          }

          return {
            fieldName,
            finalValue: storedValue,
            chosenSource: existingSource || incomingSource,
            hadConflict: true,
            conflictSeverity: 'CRITICAL',
            conflictReason: SME_SINGLE_EXCHANGE_CONFLICT_REASON,
            rejectedSources: [
              {
                source: incomingSource,
                value: incomingValue,
                reason: OUTCOME_CODE.SME_SINGLE_EXCHANGE_INVARIANT,
              },
            ],
          };
        }

        await this.trackFieldSource({
          sink: params.provenanceSink,
          incoming: params.incoming,
          ipoId,
          tableName,
          // Set-valued fields are `ipos` columns — singleton, '' forever.
          rowKey,
          fieldName,
          value: merged,
          // #938: the provenance row names the source that ADDED the member.
          // It used to carry the prior source (`existingSource || incomingSource`),
          // so an NSE scrape widening a DRHP ['BSE'] was recorded as "DRHP said
          // ['BSE','NSE']" -- a claim DRHP never made. The prior source stays
          // on the row as `previousSource`.
          source: incomingSource,
          previousValue: storedValue,
          previousSource: existingSource,
        });

        return {
          fieldName,
          finalValue: merged,
          chosenSource: existingSource || incomingSource,
          hadConflict: false,
          rejectedSources: [
            { source: incomingSource, value: incomingValue, reason: OUTCOME_CODE.SET_MERGED },
          ],
        };
      }
    }

    // Case 1: No existing value - accept incoming
    if (normalizedStored === null || normalizedStored === undefined) {
      await this.trackFieldSource({
        sink: params.provenanceSink,
        incoming: params.incoming,
        ipoId,
        tableName,
        // Generic path — real key arrives with the child writer (s5b/s7a/s7b).
        rowKey,
        fieldName,
        value: incomingValue, // Track original value, not normalized
        source: incomingSource,
      });

      return {
        fieldName,
        finalValue: incomingValue, // Return original value
        chosenSource: incomingSource,
        hadConflict: false,
      };
    }

    // Case 2: Values are equivalent - no conflict, no update needed
    if (
      areEquivalent(normalizedIncoming, normalizedExisting) &&
      !this.correctsLeadManagerList(params, existingValue, existingSource, ipoType)
    ) {
      // T-286: the sources have converged on this field since a prior cycle
      // logged a disagreement -- auto-resolve that open conflict (if any) so
      // it doesn't sit unresolved forever. Best-effort/non-fatal: this is an
      // audit-trail cleanup, never allowed to fail the consolidation itself.
      if (FEATURE_FLAGS.ENABLE_CONFLICT_DETECTION && !this.currentShadowMode) {
        try {
          // Only the two dates that drive no status hold: their row stays until the differing source agrees.
          const keepsRow = tableName === 'ipos' && (fieldName === 'allotmentDate' || fieldName === 'listingDate');
          await this.dataConflictsRepository.autoResolveConverged(
            ipoId,
            tableName,
            rowKey,
            fieldName,
            ...(keepsRow ? ([incomingSource] as const) : ([] as const))
          );
        } catch (error) {
          console.error(
            '[DataConsolidation] Failed to auto-resolve converged conflict (non-fatal):',
            error
          );
        }
      }

      // Requirement 1.5: on a live IPO's open and close date the one exception to the rule below: a source
      // higher in the order that states the stored date takes it over, so a source between the two
      // cannot replace a date the higher one states.
      const order = this.dateOrderFor(params);
      if (order && existingSource) {
        await this.resolveOpenRows(ipoId, tableName, rowKey, fieldName, existingSource, (row) =>
          row.resolutionReason === DATE_DIFFERS_SOURCE_ORDER && row.source2 === incomingSource
        );
        if (
          decideHardDate(existingSource, incomingSource, order.own, order.listed) === 'REPLACE' &&
          hardDatePlace(incomingSource, order.own, order.listed) < hardDatePlace(existingSource, order.own, order.listed)
        ) {
          await this.trackFieldSource({
            sink: params.provenanceSink,
            incoming: params.incoming,
            ipoId,
            tableName,
            rowKey,
            fieldName,
            value: existingValue,
            source: incomingSource,
            takeOverSource: true,
          });
          return { fieldName, finalValue: existingValue, chosenSource: incomingSource, hadConflict: false };
        }
      }

      // OD-73 (owner, 2026-09-23): "An identical incoming value is never written and never
      // re-stamps provenance." This branch used to re-write the `field_sources` row as an F6
      // "confirmation" whenever a DIFFERENT source repeated the stored value — on every cycle,
      // so 17 live IPOs' price bands and dates were re-stamped each run with nothing changed
      // (#908: source CHITTORGARH, previous_source CHITTORGARH, previous_value = stored value,
      // confidence 65 = base 60 + one confirmation). Agreement changes nothing, so nothing is
      // written; the converged-conflict cleanup above is the only side effect it keeps.

      // W-83 (Deepa walk, 2026-09-02): this used to return `normalizedExisting`.
      // Normalization is a COMPARISON form, not a storable value — for a
      // `company_name` field it lowercases and strips the legal suffix
      // (normalization-engine.ts `normalizeCompanyName`), and every `finalValue`
      // is copied straight onto the written row by
      // data-consolidation-orchestrator.ts `extractConsolidatedData`. So the
      // "nothing changed, keep existing" branch was silently rewriting
      // `Deepa Jewellers Limited` to `deepa jewellers` on the first equivalent
      // re-scrape. A branch that decided nothing changed must write back the
      // RAW stored value, byte for byte.

      // Requirement 9.4 / OD-399: on the listing date alone, an exchange stating the stored date has answered.
      // The answer is kept as a witness (the value and its source stay, so OD-73 holds), and the exchange is
      // named as chosen so the plan row is SUPPLIED and the silent-listing-read alarm stays quiet.
      if (await this.recordAgreeingListingExchange(params)) {
        // notAWrite: nothing on the IPO row changes, so no update is counted and no page is refreshed.
        return { fieldName, finalValue: existingValue, chosenSource: incomingSource, hadConflict: false, notAWrite: true };
      }

      return {
        fieldName,
        finalValue: existingValue, // Keep the existing value AS STORED (never normalized)
        chosenSource: existingSource!, // Keep existing source
        hadConflict: false,
      };
    }

    // E-lead-manager-child-drift: the same names, re-cased or re-ordered by a reading that may correct them.
    if (areEquivalent(normalizedIncoming, normalizedExisting)) {
      await this.trackFieldSource({
        sink: params.provenanceSink,
        incoming: params.incoming,
        ipoId,
        tableName,
        rowKey,
        fieldName,
        value: incomingValue,
        source: incomingSource,
        previousValue: existingValue,
        previousSource: existingSource,
      });
      return { fieldName, finalValue: incomingValue, chosenSource: incomingSource, hadConflict: false };
    }

    // #1256 (spec row 8, OD-83): `ipos.status` never moves down the ladder from a scraped
    // source unless an exchange moved the driving date later, or an admin set it. Checked
    // against the STORED value (with or without a provenance row), before any priority or
    // time-based resolution, so no source ordering can re-open a closed or listed IPO.
    if (fieldName === 'status' && tableName === 'ipos' && rowKey === '') {
      const refused = await this.refuseBackwardStatus({
        ipoId,
        storedValue,
        existingSource,
        incomingValue,
        incomingSource,
        heldDates: params.heldDates,
        incomingDates: params.incomingDates,
        evidence: params.ladderEvidence ?? [],
      });
      if (refused) return refused;

      const stored = { openDate: params.heldDates?.openDate, closeDate: params.heldDates?.closeDate };
      if (statusRunsAheadOfWindow(incomingSource, incomingValue, stored)) {
        logger.warn(
          { counter: 'website_status_ahead_of_dates', ipoId, from: storedValue, to: incomingValue, source: incomingSource, ...stored },
          'website status refused: the stored bidding dates do not support it'
        );
        const keptSource = existingSource ?? incomingSource;
        // Spec row 8: a status that contradicts the dates is a conflict (same shape as BACKWARD_STATUS_KEPT).
        if (FEATURE_FLAGS.ENABLE_CONFLICT_DETECTION && !this.currentShadowMode && keptSource !== incomingSource) {
          try {
            await this.dataConflictsRepository.upsertConflict({
              ipoId,
              tableName,
              rowKey,
              fieldName,
              source1: keptSource,
              value1: String(storedValue),
              source2: incomingSource,
              value2: String(incomingValue),
              resolvedSource: keptSource,
              resolutionReason: OUTCOME_CODE.STATUS_AHEAD_OF_DATES,
              severity: 'WARNING',
            });
          } catch (error) {
            logger.warn(
              { ipoId, error: error instanceof Error ? error.message : String(error) },
              'STATUS_AHEAD_OF_DATES conflict row not written (non-fatal)'
            );
          }
        }
        return {
          fieldName,
          finalValue: storedValue,
          chosenSource: keptSource,
          hadConflict: false,
          rejectedSources: [{ source: incomingSource, value: incomingValue, reason: OUTCOME_CODE.STATUS_AHEAD_OF_DATES }],
        };
      }
    }

    // Case 3: Conflict detected - resolve based on priority
    const conflict = await this.resolveConflict({
      planRankWins: params.planRankWins,
      statedPullNotice: params.statedPullNotice,
      designatedExchange: params.designatedExchange,
      segment: params.segment,
      incoming: params.incoming,
      provenanceSink: params.provenanceSink,
      ipoId,
      tableName,
      rowKey,
      fieldName,
      existingValue,
      existingValueNormalized: normalizedExisting,
      existingSource: existingSource!,
      incomingValue,
      incomingValueNormalized: normalizedIncoming,
      incomingSource,
      rules,
      scrapedAt: params.scrapedAt,
      existingUpdatedAt: params.existingUpdatedAt,
      existingDocType: params.existingDocType,
      incomingDocType: params.incomingDocType,
      existingDocRef: params.existingDocRef,
      incomingDocRef: params.incomingDocRef,
      ipoStatus: params.ipoStatus,
      documentRefreshOpen: params.documentRefreshOpen,
      exchangeRefreshOpen: params.exchangeRefreshOpen,
      incomingRecord: params.incomingRecord,
      heldDates: params.heldDates,
      incomingDates: params.incomingDates,
      ipoType,
      listingExchanges: params.listingExchanges,
    });

    return conflict;
  }

  /**
   * #1298: `readPostponedRelaunchState` (packages/shared relaunch-admin-clear.ts) on the database the
   * provenance repository writes to. 'UNKNOWN' when that database is not reachable from here or the
   * read fails — the caller then keeps POSTPONED (fail closed).
   */
  /** D27: the RHP's designated exchange of a live mainboard IPO, read only when a date is offered. */
  private async readDesignatedExchange(input: ConsolidateIPODataInput): Promise<string | null> {
    const exec = this.fieldSourcesRepository?.db;
    const hasDate = 'openDate' in input.incomingData || 'closeDate' in input.incomingData;
    if (!hasDate || input.ipoId === 'new' || input.existingData?.segment !== 'MAINBOARD' ||
        !LIVE_STATUSES.has(input.existingData?.status) || !exec || typeof exec.execute !== 'function') {
      return null;
    }
    try {
      const res: any = await exec.execute(sql`SELECT designated_exchange AS "designatedExchange" FROM ipo_details WHERE ipo_id = ${input.ipoId}::uuid`);
      return (res?.rows ?? res ?? [])[0]?.designatedExchange ?? null;
    } catch (error) {
      logger.warn({ ipoId: input.ipoId, error: error instanceof Error ? error.message : String(error) }, 'designated exchange unreadable - default exchange order used');
      return null;
    }
  }

  /** False when this is not an exchange agreeing on a listing date another source holds, or nothing was recorded. */
  private async recordAgreeingListingExchange(params: {
    ipoId: string; tableName: string; rowKey?: string; fieldName: string;
    incomingValue: unknown; incomingSource: ScraperSource; existingSource?: ScraperSource;
  }): Promise<boolean> {
    const { ipoId, tableName, fieldName, incomingSource, existingSource } = params;
    if (tableName !== 'ipos' || fieldName !== 'listingDate' || (params.rowKey ?? '') !== '') return false;
    if (!EXCHANGE_SOURCES.has(incomingSource) || !existingSource) return false;
    if (existingSource === incomingSource || existingSource === 'ADMIN') return false;
    if (this.currentShadowMode || ipoId === 'new') return false;
    const value = ladderDay(params.incomingValue);
    if (!value) return false;

    let recorded = false;
    try {
      const at = (await readDatabaseNow(this.fieldSourcesRepository.db)).toISOString();
      await this.fieldSourcesRepository.updateWitnessesOnly({
        ipoId,
        tableName,
        fieldName,
        merge: (existing: unknown, verdict: string | null) => {
          const list = (Array.isArray(existing) ? existing : []) as Array<{ source?: string; value?: unknown }>;
          const isThisAnswer = (w: { source?: string; value?: unknown }) => w.source === incomingSource && ladderDay(w.value) !== null;
          recorded = true;
          // The same answer again writes nothing (OD-73).
          if (list.some((w) => isThisAnswer(w) && ladderDay(w.value) === value)) return null;
          const answer = { source: incomingSource, value, outcome: 'SUPPLIED', at };
          return { witnesses: [...list.filter((w) => !isThisAnswer(w)), answer], verdict };
        },
      });
    } catch (error) {
      // The row then stays unsettled and the exchange is asked again.
      const cause = (error as { cause?: { message?: string; code?: string } } | null)?.cause;
      logger.warn(
        { ipoId, source: incomingSource, error: error instanceof Error ? error.message : String(error), cause: cause?.message, code: cause?.code },
        'agreeing exchange listing date not recorded'
      );
      return false;
    }
    return recorded;
  }

  /**
   * The first exchange and the listed ones for this IPO's open and close date, or null when the order
   * does not apply. A mainboard IPO can list on both, so an exchange that is reading counts as one it lists on: a row
   * first made from BSE's list does not put BSE ahead of NSE.
   */
  private dateOrderFor(params: {
    tableName: string; fieldName: string; ipoStatus?: string; segment?: string | null;
    listingExchanges?: readonly string[] | null; designatedExchange?: string | null; incomingSource: string;
  }): { own: Exchange; listed: string[] } | null {
    if (params.tableName !== 'ipos' || (params.fieldName !== 'openDate' && params.fieldName !== 'closeDate')) return null;
    if (!params.ipoStatus || !LIVE_STATUSES.has(params.ipoStatus)) return null;
    const listed = params.listingExchanges ?? [];
    const reading = params.segment === 'MAINBOARD' && EXCHANGE_SOURCES.has(params.incomingSource as ScraperSource);
    const known = reading ? [...new Set([...listed, params.incomingSource])] : [...listed];
    return { own: exchangeOrder({ ...params, listingExchanges: known })[0], listed: known };
  }

  /**
   * Requirement 1.5 (D202): what the source order says about a date offered against a stored one. null
   * leaves the older rules in charge: not a live IPO's date, an admin, two documents, a winner that would
   * put the timetable out of order, or a stored pair that is already impossible and the offer repairs.
   */
  private orderedDateVerdict(params: Parameters<DataConsolidationService['resolveConflictByRules']>[0]): 'REPLACE' | 'KEEP' | null {
    const order = this.dateOrderFor(params);
    if (!order || !params.existingSource) return null;
    const verdict = decideHardDate(params.existingSource, params.incomingSource, order.own, order.listed);
    const possible = (d?: { openDate: any; closeDate: any; listingDate: any; segment: any }) =>
      !d || datesSatisfyOrderInvariant(d.openDate, d.closeDate, d.listingDate, d.segment);
    if (verdict === 'REPLACE' && !possible(params.incomingDates)) return null;
    // A website's one-off odd window stays held: the same test a new row's dates pass (OD-202).
    if (verdict === 'REPLACE' && hardDatePlace(params.incomingSource, order.own, order.listed) === 3 && !this.websiteDateIsPlausible(params)) {
      return null;
    }
    if (!possible(params.heldDates) && possible(params.incomingDates)) return null;
    return verdict;
  }

  private websiteDateIsPlausible(params: Parameters<DataConsolidationService['resolveConflictByRules']>[0]): boolean {
    // The day of the reading itself, so the answer does not depend on when it is judged.
    const today = istDayIso(params.scrapedAt);
    const { openDate, closeDate } = params.incomingDates ?? { openDate: undefined, closeDate: undefined };
    // With one date unknown there is no window to judge, only the offered day.
    const keep = hardDatesToKeepOnCreate(
      params.incomingSource,
      { status: params.ipoStatus, openDate: openDate || closeDate, closeDate: closeDate || openDate },
      today
    );
    if (!keep[params.fieldName as 'openDate' | 'closeDate']) return false;
    const offered = toEpochDay(params.incomingValue);
    return !(params.fieldName === 'openDate' && params.ipoStatus === 'UPCOMING' && offered !== null && offered < toEpochDay(today)!);
  }

  /**
   * A date the order decided leaves no dispute behind: an open one would stop the status updater from
   * following the shown close date. A lower source's differing date is kept as one admin-list row.
   */
  private async recordOrderedDate(
    params: Parameters<DataConsolidationService['resolveConflictByRules']>[0],
    verdict: 'REPLACE' | 'KEEP'
  ): Promise<void> {
    const { ipoId, tableName, fieldName, existingSource, existingValue, incomingSource, incomingValue } = params;
    const rowKey = params.rowKey ?? '';
    const winner = verdict === 'REPLACE' ? incomingSource : existingSource;
    await this.resolveOpenRows(ipoId, tableName, rowKey, fieldName, winner, (row) =>
      isBehaviourConflict(row) || (verdict === 'REPLACE' && row.resolutionReason === DATE_DIFFERS_SOURCE_ORDER)
    );
    if (verdict === 'REPLACE' || this.currentShadowMode) return;
    try {
      await this.dataConflictsRepository.upsertConflict({
        ipoId,
        tableName,
        rowKey,
        fieldName,
        source1: existingSource,
        value1: serializeFieldValue(existingValue),
        source2: incomingSource,
        value2: serializeFieldValue(incomingValue),
        resolvedSource: existingSource,
        resolutionReason: DATE_DIFFERS_SOURCE_ORDER,
        severity: 'INFO',
      });
    } catch (error) {
      logger.error({ ipoId, fieldName, cause: error instanceof Error ? error.message : String(error) }, 'could not record the differing date');
    }
  }

  private async readPostponedRelaunchState(ipoId: string): Promise<'NOT_POSTPONED' | 'RELAUNCHED' | 'NO_RELAUNCH' | 'UNKNOWN'> {
    const exec = this.fieldSourcesRepository?.db;
    if (!exec || typeof exec.execute !== 'function') return 'UNKNOWN';
    try {
      const { readPostponedRelaunchState } = await import('@ipodhan/shared/services/relaunch-admin-clear');
      return await readPostponedRelaunchState(exec, ipoId);
    } catch (error) {
      logger.warn({ ipoId, error: error instanceof Error ? error.message : String(error) }, 'postponed relaunch evidence unreadable - POSTPONED kept');
      return 'UNKNOWN';
    }
  }

  /**
   * #1256: the scraper side of the forward-only status ladder — the same rule, the same code
   * (`decideBackwardMove`, packages/shared/src/utils/ipo-status-ladder.ts), the web ladder uses.
   * Returns the kept-existing result when a backward move is refused; null when the move is not
   * backward, comes from ADMIN, or is justified by an exchange moving the driving date later.
   *
   * The exchange's date change may arrive in THIS payload (NSE sends the extended close date and
   * "Open" together): when the incoming source is NSE/BSE and its driving date is later than the
   * stored one, that pair is the evidence, with the stored date's owner as `previousSource` —
   * so an exchange taking over a website's date is still not a relaunch.
   */
  private async refuseBackwardStatus(params: {
    ipoId: string;
    storedValue: unknown;
    existingSource: ScraperSource | undefined;
    incomingValue: unknown;
    incomingSource: ScraperSource;
    heldDates?: HeldDateSet;
    incomingDates?: IncomingDateSet;
    evidence: StatusEvidence[];
  }): Promise<FieldConsolidationResult | null> {
    const { ipoId, storedValue, existingSource, incomingValue, incomingSource } = params;
    if (incomingSource === 'ADMIN' || !isBackwardMove(storedValue, incomingValue)) return null;

    const field = BACKWARD_DRIVING_FIELD[String(incomingValue).toUpperCase()];
    const held = {
      openDate: params.heldDates?.openDate,
      closeDate: params.heldDates?.closeDate,
      listingDate: params.heldDates?.listingDate,
    };
    const dates: { openDate: unknown; closeDate: unknown; listingDate: unknown } = { ...held };
    let evidence = params.evidence;
    if (field && params.incomingDates) {
      const incomingDay = ladderDay(params.incomingDates[field]);
      const heldDay = ladderDay(held[field]);
      const storedRow = evidence.find((e) => e.fieldName === field);
      if (
        LADDER_EXCHANGE_SOURCES.has(incomingSource) &&
        storedRow?.source !== 'ADMIN' &&
        incomingDay &&
        heldDay &&
        incomingDay > heldDay
      ) {
        dates[field] = incomingDay;
        evidence = [
          ...evidence.filter((e) => e.fieldName !== field),
          {
            fieldName: field,
            source: incomingSource,
            previousValue: heldDay,
            previousSource: storedRow?.source ?? null,
            updatedAt: new Date(),
          },
        ];
      }
    }

    const decision = decideBackwardMove(storedValue, incomingValue, dates, evidence);
    if (decision.allowed === true) {
      logger.info(
        { ipoId, from: storedValue, to: incomingValue, source: incomingSource, reason: decision.reason },
        'backward_status_allowed'
      );
      return null;
    }
    // `=== false` narrows under scraper/tsconfig.json (no strictNullChecks), where `!allowed` does not.
    const cause = decision.allowed === false ? decision.cause : '';

    logger.warn(
      { ipoId, from: storedValue, to: incomingValue, source: incomingSource, cause },
      'refuse_backward_status'
    );
    const keptSource = existingSource ?? incomingSource;
    // T-286: a source contradicting itself is not a cross-source dispute (the repository refuses
    // source1 === source2); the refusal is still logged above.
    if (FEATURE_FLAGS.ENABLE_CONFLICT_DETECTION && !this.currentShadowMode && keptSource !== incomingSource) {
      try {
        await this.dataConflictsRepository.upsertConflict({
          ipoId,
          tableName: 'ipos',
          rowKey: '',
          fieldName: 'status',
          source1: keptSource,
          value1: storedValue === null || storedValue === undefined ? null : String(storedValue),
          source2: incomingSource,
          value2: incomingValue === null || incomingValue === undefined ? null : String(incomingValue),
          resolvedSource: keptSource,
          resolutionReason: OUTCOME_CODE.BACKWARD_STATUS_KEPT,
          severity: 'WARNING',
        });
      } catch (error) {
        console.error('[DataConsolidation] Failed to record BACKWARD_STATUS_KEPT conflict (non-fatal):', error);
      }
    }
    return {
      fieldName: 'status',
      finalValue: storedValue,
      chosenSource: keptSource,
      hadConflict: true,
      conflictSeverity: 'WARNING',
      conflictReason: BACKWARD_STATUS_KEPT,
      rejectedSources: [{ source: incomingSource, value: incomingValue, reason: OUTCOME_CODE.BACKWARD_STATUS_KEPT }],
    };
  }

  /**
   * W-160: the two escape hatches out of the T-328 HOLD above. HOLD is right
   * to protect a published value against ONE disagreeing source — but a
   * wrong aggregator value must not stay protected against two primary
   * exchanges that agree with each other, nor against an incoming value that
   * fixes an impossible date order the held value is already violating.
   * Field-priority ranks are untouched; this only decides whether HOLD
   * itself still applies. Returns null when neither escape fires (the
   * caller falls through to the ordinary HOLD).
   */
  private async resolveOpenRows(ipoId: string, tableName: string, rowKey: string, fieldName: string, winner: ScraperSource,
    matches: (row: any) => boolean
  ): Promise<void> {
    if (this.currentShadowMode) return;
    try {
      const open = ((await this.dataConflictsRepository.findUnresolvedForIPO(ipoId)) ?? []).filter(
        (row: any) =>
          row.tableName === tableName && (row.rowKey ?? '') === rowKey && row.fieldName === fieldName && matches(row)
      );
      for (const row of open) {
        await this.dataConflictsRepository.resolveConflict(row.id, {
          resolvedSource: winner,
          resolutionReason: OUTCOME_CODE.SOURCE_PRIORITY,
          resolvedBy: 'SYSTEM',
        });
      }
    } catch (error) {
      console.error('[DataConsolidation] Failed to resolve open date rows (non-fatal):', error);
    }
  }

  private async resolveHighValueHoldEscape(params: {
    ipoId: string;
    tableName: string;
    /** Natural key of the row whose held value is under review; `''` for singletons. */
    rowKey?: string;
    fieldName: string;
    incomingValue: any;
    incomingSource: ScraperSource;
    rules: FieldRules;
    // W-160 round 2 (CRITICAL-1): the HELD triple is the STORED row (what's
    // published today); the INCOMING triple is this cycle's full incoming
    // payload, falling back to the held value for any date the source didn't
    // send this cycle. Computed ONCE per `consolidateIPOData` call (not
    // per-field) so openDate and closeDate resolve against the SAME triple —
    // when a source reports both in one payload, checking openDate against a
    // stale held closeDate (and vice versa) is exactly the deadlock the round-1
    // version shipped: Kanohar's openDate escape needed the incoming
    // closeDate to validate, and its closeDate escape needed the incoming
    // openDate — neither ever saw the other because each was judged against
    // the OTHER field's stale stored value.
    heldDates: HeldDateSet;
    incomingDates: IncomingDateSet;
  }): Promise<{ chosenValue: any; chosenSource: ScraperSource; resolutionReason: string } | null> {
    const { ipoId, tableName, fieldName, incomingValue, incomingSource, rules, heldDates, incomingDates } = params;
    const rowKey = params.rowKey ?? '';

    // MAJOR-3: both escapes require the incoming source to be a primary
    // exchange — an aggregator (CHITTORGARH/MONEYCONTROL/etc.) can never
    // itself trigger an override, consensus or invariant.
    //
    // One narrow exception (Svatantra Microfin, 2026-12-12): a held pair whose own open date is
    // not before its close date is impossible on its face, and an exchange cannot be waited for
    // (NSE/BSE list an IPO only days before it opens), so a stale value could otherwise stay on
    // the page until then. A strictly ordered open/close/listing triple (what CHITTORGARH states,
    // completed with the held dates when a per-field walk write carries only one of them) may replace
    // such a pair through escape (b) below, but never a pair an exchange or admin holds. Consensus (a) stays exchange-only, and a held
    // pair that is merely out of order against the listing date (the Kanohar shape) still needs
    // an exchange.
    const isExchangeSource = EXCHANGE_SOURCES.has(incomingSource);
    if (!isExchangeSource) {
      const heldByProtected = [heldDates.openSource, heldDates.closeSource].some(
        (src) => src != null && IMPOSSIBLE_PAIR_PROTECTED_HOLDERS.has(src)
      );
      if (
        !IMPOSSIBLE_PAIR_CORRECTING_SOURCES.has(incomingSource) ||
        !heldOpenNotBeforeClose(heldDates) ||
        heldByProtected
      ) {
        return null;
      }
    }

    // (a) Exchange consensus: the OTHER exchange already disagreed with the
    // held value in exactly this way — recorded as an open `data_conflicts`
    // row by a prior HOLD, no older than HOLD_CONFLICT_MAX_AGE_MS. Two
    // independent exchanges agreeing outranks a single aggregator, regardless
    // of the matrix's ranks. The row is explicitly RESOLVED on match so it
    // can never be matched again or mistaken for a still-open dispute.
    if (isExchangeSource) {
      const otherExchange = incomingSource === 'NSE' ? 'BSE' : 'NSE';
      try {
        // OD-75 round 2: admin-only rows (a source changing its own value) are never a dispute.
        // OD-90: nor is a corrigendum suggestion — only an admin decides it.
        const openConflicts = ((await this.dataConflictsRepository.findUnresolvedForIPO(ipoId)) ?? []).filter(
          (row: { resolutionReason?: string | null; documentId?: string | null }) => isBehaviourConflict(row)
        );
        const normalizedIncoming = normalize(fieldName, incomingValue, rules);
        const now = Date.now();
        const priorAgreement = openConflicts.find(
          (row: any) =>
            row.tableName === tableName &&
            // s4: an open row belonging to a DIFFERENT child row is not this row's
            // dispute — matching it would release a held value on someone else's evidence.
            (row.rowKey ?? '') === rowKey &&
            row.fieldName === fieldName &&
            // Mutation-gap guard (round 2): MUST be the OTHER exchange, never
            // the SAME source repeating itself (NSE proposing X twice is not
            // consensus — it's one source, unchanged).
            row.source2 === otherExchange &&
            row.value2 !== null &&
            areEquivalent(normalize(fieldName, row.value2, rules), normalizedIncoming) &&
            row.detectedAt !== undefined &&
            // W-160b: was `new Date(row.detectedAt).getTime()` — matches the
            // T-327 ratchet's inline risky-chain shape even though
            // `detectedAt` is already a Drizzle `timestamp()` Date; route
            // through `toUtcEpochMs` (Date passthrough, no re-parse) instead.
            // A null (unparseable) detectedAt can't judge "still fresh", so
            // it fails the freshness check rather than passing by accident.
            isDetectedAtStillFresh(row.detectedAt, now)
        );
        if (priorAgreement) {
          if (!this.currentShadowMode) {
            try {
              await this.dataConflictsRepository.resolveConflict(priorAgreement.id, {
                resolvedSource: incomingSource,
                resolutionReason: OUTCOME_CODE.EXCHANGE_CONSENSUS_OVERRIDE_HELD_VALUE,
                resolvedBy: 'SYSTEM',
              });
            } catch (error) {
              console.error('[DataConsolidation] Failed to resolve consensus conflict row (non-fatal):', error);
            }
          }
          return {
            chosenValue: incomingValue,
            chosenSource: incomingSource,
            resolutionReason: OUTCOME_CODE.EXCHANGE_CONSENSUS_OVERRIDE_HELD_VALUE,
          };
        }
      } catch (error) {
        console.error('[DataConsolidation] Failed to check exchange consensus (non-fatal):', error);
      }
    }

    // (b) Date-order invariant: open < close < listing (listing within
    // MAX_LISTING_GAP_DAYS of close, by segment). Only openDate/closeDate are
    // HIGH_VALUE_LIVE_FIELDS, so only those two reach here. Fires from a
    // SINGLE exchange source — no consensus required, because a value that
    // makes the row internally impossible is wrong on its own terms. The
    // HELD side uses the lenient check (missing data never counts as a
    // violation); the INCOMING side uses the STRICT check (missing/corrupt
    // data never counts as satisfying it — MAJOR-3).
    if (fieldName === 'openDate' || fieldName === 'closeDate') {
      const heldSatisfies = datesSatisfyOrderInvariant(
        heldDates.openDate,
        heldDates.closeDate,
        heldDates.listingDate,
        heldDates.segment
      );
      const incomingSatisfies = datesFullySatisfyInvariant(
        incomingDates.openDate,
        incomingDates.closeDate,
        incomingDates.listingDate,
        incomingDates.segment
      );

      if (!heldSatisfies && incomingSatisfies) {
        // Resolve whatever open HOLD row exists for THIS field, if any — a
        // prior cycle may have already recorded one before the invariant
        // check had the data to fire.
        if (!this.currentShadowMode) {
          try {
            const openConflicts = (await this.dataConflictsRepository.findUnresolvedForIPO(ipoId)) ?? [];
            const ownRow = openConflicts.find(
              (row: any) =>
                // OD-90: a corrigendum suggestion on this field is the admin's to accept or
                // dismiss; closing it here would also bar it for good (unique suggestion_key).
                // OD-75 / OD-142: nor is an admin-only row (a source changing its own value, a
                // "source no longer first" queue item) a HOLD row; only its own rules close it.
                isBehaviourConflict(row) &&
                row.tableName === tableName &&
                (row.rowKey ?? '') === rowKey &&
                row.fieldName === fieldName
            );
            if (ownRow) {
              await this.dataConflictsRepository.resolveConflict(ownRow.id, {
                resolvedSource: incomingSource,
                resolutionReason: OUTCOME_CODE.DATE_INVARIANT_OVERRIDE_HELD_VALUE,
                resolvedBy: 'SYSTEM',
              });
            }
          } catch (error) {
            console.error('[DataConsolidation] Failed to resolve invariant conflict row (non-fatal):', error);
          }
        }
        return {
          chosenValue: incomingValue,
          chosenSource: incomingSource,
          resolutionReason: OUTCOME_CODE.DATE_INVARIANT_OVERRIDE_HELD_VALUE,
        };
      }
    }

    return null;
  }

  /**
   * Resolve conflict between two sources
   * Uses priority matrix and time-based rules
   */
  /**
   * The owner's source order (ENABLE_RANK_TABLE_ORDER) around the matrix decision. Off: the matrix alone. Report:
   * the matrix decides and every answer the order would change is logged. On: the order decides.
   */
  private async resolveConflict(
    params: Parameters<DataConsolidationService['resolveConflictByRules']>[0]
  ): Promise<FieldConsolidationResult> {
    const { ipoId, fieldName, existingSource, incomingSource, existingValue, incomingValue } = params;
    if (statedNoticeBeatsList(params)) return this.resolveConflictByRules({ ...params, ownersWinner: 'INCOMING' });
    if (exchangeHasNoValue(fieldName, incomingSource, this.currentValidationContext.offeringType)) return this.resolveConflictByRules({ ...params, ownersWinner: 'EXISTING' });
    const judged = await judgeByOwnersOrder({
      ipoId,
      fieldName,
      existingSource,
      existingDocType: params.existingDocRef?.docType ?? params.existingDocType,
      incomingSource,
      incomingDocType: params.incomingDocRef?.docType ?? params.incomingDocType,
      incomingValue,
    });
    if (judged.mode === 'off') return this.resolveConflictByRules(params);

    if (judged.mode === 'on') {
      // The table could not be read: keep what is shown rather than decide by an order he did not give. Admin
      // values and fields the order never ranks (status) do not depend on the table.
      if ('unavailable' in judged) {
        const ordered =
          isOrderedField(fieldName) && existingSource !== incomingSource && existingSource !== 'ADMIN' && incomingSource !== 'ADMIN';
        return this.resolveConflictByRules(ordered ? { ...params, ownersWinner: 'EXISTING' } : params);
      }
      let winner = judged.verdict?.winner;
      // A higher-ranked date that would put the timetable out of order is left to the date guards (D14).
      const dates = params.incomingDates;
      if (winner === 'INCOMING' && dates && /Date$/.test(fieldName) &&
          !datesSatisfyOrderInvariant(dates.openDate, dates.closeDate, dates.listingDate, dates.segment)) {
        winner = undefined;
      }
      return this.resolveConflictByRules({ ...params, ownersWinner: winner });
    }

    const result = await this.resolveConflictByRules(params);
    if ('verdict' in judged && judged.verdict && (judged.verdict.winner === 'INCOMING') !== (result.chosenSource === incomingSource)) {
      logger.info(
        {
          ipoId,
          field: `${params.tableName}.${fieldName}`,
          ruleSet: judged.verdict.ruleSet,
          designatedMissing: judged.verdict.designatedMissing,
          orderSays: judged.verdict.winner,
          shown: { source: result.chosenSource, value: result.finalValue },
          stored: { source: existingSource, value: existingValue },
          incoming: { source: incomingSource, value: incomingValue },
        },
        '[rank-order report] the owner\'s source order would decide differently (nothing changed)'
      );
    }
    return result;
  }

  private async resolveConflictByRules(params: {
    /** Set only with the source-order switch on: his order's answer, which replaces the matrix and the live hold. */
    ownersWinner?: OrderWinner;
    /** OD-144: see `ConsolidateIPODataInput.planRankWinnerFields`. */
    planRankWins?: boolean;
    statedPullNotice?: boolean;
    designatedExchange?: string | null;
    segment?: string | null;
    /** #993: the incoming caller's lineage (see `ConsolidateIPODataInput.incomingLineage`). */
    incoming?: IncomingLineage;
    /** OD-131: collect provenance writes here instead of writing them (`deferProvenance`). */
    provenanceSink?: DeferredProvenanceWrite[];
    ipoId: string;
    tableName: string;
    /** Natural key of the conflicting row; `''` for singleton tables. */
    rowKey?: string;
    fieldName: string;
    existingValue: any; // Original value
    existingValueNormalized: any; // Normalized for comparison
    existingSource: ScraperSource;
    incomingValue: any; // Original value
    incomingValueNormalized: any; // Normalized for comparison
    incomingSource: ScraperSource;
    rules: FieldRules;
    scrapedAt?: Date;
    existingUpdatedAt?: Date;
    existingDocType?: string;
    incomingDocType?: string;
    /** #1364: the two documents for ranking (type, id, filing date); see consolidateIPOData. */
    existingDocRef?: FieldDocumentRef;
    incomingDocRef?: FieldDocumentRef;
    ipoStatus?: string;
    /** W11-02: see `consolidateField`'s params of the same names. */
    documentRefreshOpen?: boolean;
    exchangeRefreshOpen?: boolean;
    incomingRecord?: Record<string, any>;
    // W-160 round 2: the held (stored) and incoming (this cycle's full
    // payload) date triples, computed once per `consolidateIPOData` call.
    heldDates?: HeldDateSet;
    incomingDates?: IncomingDateSet;
    /** Item 3 slice S1b — see `consolidateField`'s `ipoType` doc comment. */
    ipoType?: string;
    /**
     * OD-64 (owner, 2026-09-21): `ipos.listing_exchanges` for this row. An
     * exchange that does not list the IPO is not eligible to supply its
     * `status` or price band at all — "BSE should not be there because this is
     * an NSE only IPO". Null/undefined/empty means the venue is unknown and
     * the fixed matrix order applies, unchanged.
     */
    listingExchanges?: readonly string[] | null;
  }): Promise<FieldConsolidationResult> {
    const {
      ipoId,
      tableName,
      fieldName,
      existingValue,
      existingSource,
      incomingValue,
      incomingSource,
      rules,
      scrapedAt,
      existingUpdatedAt,
      existingDocType,
      incomingDocType,
      ipoStatus,
    } = params;
    const existingDocRef = params.existingDocRef ?? (existingDocType ? { docType: existingDocType } : undefined);
    const incomingDocRef = params.incomingDocRef ?? (incomingDocType ? { docType: incomingDocType } : undefined);
    const rowKey = params.rowKey ?? '';
    const ipoType = params.ipoType ?? 'MAINBOARD';

    let chosenSource: ScraperSource;
    let chosenValue: any;
    let resolutionReason: string;
    let tiebreakResolved = false;

    // T-328 (LIFECYCLE-1, no new tables): a HIGH_VALUE field disagreement on a
    // live IPO (UPCOMING/OPEN) is never asserted one-sided by plain source
    // priority. ADMIN is exempt — an explicit admin edit is never held (it is
    // never in dispute; field protection already keeps scrapers from
    // reaching a locked field before this point). Checked BEFORE source
    // priority, same precedence tier as ADMIN-always-wins below, because an
    // unresolved dispute must win over "NSE happens to rank higher".
    // OD-73 / OD-35: an exchange revising a date IT stated is a postponement, not a cross-source
    // dispute — it updates the same row through the same-source refresh below. Review round 1
    // (MINOR-3): only while the resulting timetable is still in order (open <= close <= listing,
    // the same W-160 `datesSatisfyOrderInvariant`); a "postponement" that would put the close
    // before the open is not trusted on the exchange's word and falls to the HOLD below.
    const postponementDates = params.incomingDates ?? {
      openDate: fieldName === 'openDate' ? incomingValue : undefined,
      closeDate: fieldName === 'closeDate' ? incomingValue : undefined,
      listingDate: fieldName === 'listingDate' ? incomingValue : undefined,
      segment: undefined,
    };
    const trustedPostponement =
      isExchangePostponement(fieldName, existingSource, incomingSource) &&
      datesSatisfyOrderInvariant(
        postponementDates.openDate,
        postponementDates.closeDate,
        postponementDates.listingDate,
        postponementDates.segment
      );
    // OD-144: the current type's rank-1 source answering a kept-and-queued field is not a dispute to
    // hold; it is the answer OD-142 waits for.
    const planRankWins = params.planRankWins === true && existingSource !== 'ADMIN' && incomingSource !== 'ADMIN';
    const ownersWinner = params.ownersWinner;
    const laterFilingOfOwnRecord = this.isLaterFilingOfOwnRecord(params, existingDocRef, incomingDocRef);
    const ordered = this.orderedDateVerdict(params);
    if (ordered) {
      chosenSource = ordered === 'REPLACE' ? incomingSource : existingSource;
      chosenValue = ordered === 'REPLACE' ? incomingValue : existingValue;
      resolutionReason = existingSource === incomingSource ? OUTCOME_CODE.SAME_SOURCE_REFRESH : OUTCOME_CODE.SOURCE_PRIORITY;
      tiebreakResolved = true;
    }
    if (!ordered && ownersWinner === 'HELD') return this.holdExchangeAgainstDocument(params);
    if (
      !ordered &&
      !ownersWinner &&
      !planRankWins &&
      HIGH_VALUE_LIVE_FIELDS.has(fieldName) &&
      !trustedPostponement &&
      !laterFilingOfOwnRecord &&
      ipoStatus !== undefined &&
      LIVE_STATUSES.has(ipoStatus) &&
      existingSource !== 'ADMIN' &&
      incomingSource !== 'ADMIN'
    ) {
      // W-160: the HOLD below is right to protect a published value against
      // ONE disagreeing source, but must yield when either (a) NSE and BSE —
      // the two primary exchanges — independently agree with each other on
      // the incoming value, or (b) the HELD value violates the
      // open < close < listing date-order invariant while the incoming value
      // satisfies it. Checked only when the TZ tie-break above didn't already
      // resolve the field, and only ever computed once per call.
      const heldDates = params.heldDates ?? {
        openDate: fieldName === 'openDate' ? existingValue : undefined,
        closeDate: fieldName === 'closeDate' ? existingValue : undefined,
        listingDate: undefined,
        segment: undefined,
      };
      const incomingDates = params.incomingDates ?? {
        openDate: fieldName === 'openDate' ? incomingValue : undefined,
        closeDate: fieldName === 'closeDate' ? incomingValue : undefined,
        listingDate: undefined,
        segment: undefined,
      };

      const holdEscape = await this.resolveHighValueHoldEscape({
        ipoId,
        tableName,
        rowKey,
        fieldName,
        incomingValue,
        incomingSource,
        rules,
        heldDates,
        incomingDates,
      });

      if (holdEscape) {
        chosenSource = holdEscape.chosenSource;
        chosenValue = holdEscape.chosenValue;
        resolutionReason = holdEscape.resolutionReason;
        tiebreakResolved = true;

        logger.warn(
          {
            ipoId,
            tableName,
            fieldName,
            ipoStatus,
            existingSource,
            existingValue,
            incomingSource,
            incomingValue,
            escapeReason: resolutionReason,
          },
          'hold_status_transition: overridden — exchange consensus / invariant violation'
        );
      } else {
        // HOLD: keep the previously-published value, never assert either
        // side. `hold_status_transition` naming mirrors the status-updater's
        // own log line (status-updater-service.ts) so the two halves of this
        // fix are greppable together.
        logger.warn(
          {
            ipoId,
            tableName,
            fieldName,
            ipoStatus,
            existingSource,
            existingValue,
            incomingSource,
            incomingValue,
          },
          'hold_status_transition: HIGH_VALUE field disputed on a live IPO — holding previously-published value'
        );

        // W-160 round 2 (CRITICAL-2): a HOLD on a live IPO ALWAYS persists its
        // conflict row — it IS the audit trail `resolveHighValueHoldEscape`
        // reads to detect exchange consensus, so gating it on
        // `ENABLE_CONFLICT_DETECTION` (a rollout flag for the OTHER detection
        // paths, currently off/0% in prod and staging) silently made the
        // escape permanently inert: Kanohar accumulated zero conflict rows
        // across weeks of holds. Shadow mode is still respected — a preview
        // consolidation run must never write.
        // OD-75 review round 2 (PR #914): a SELF-change (the same source moving its own value) is
        // not the escape's audit trail — the escape only ever matches the OTHER exchange — so it
        // obeys ENABLE_CONFLICT_DETECTION like every other non-HOLD conflict row.
        const holdIsSelfChange = existingSource === incomingSource;
        if (!this.currentShadowMode && (!holdIsSelfChange || FEATURE_FLAGS.ENABLE_CONFLICT_DETECTION)) {
          try {
            const conflictResult = await this.dataConflictsRepository.upsertConflict({
              ipoId,
              tableName,
              // s4 round 2 (MAJOR-1): THIS is the row `resolveHighValueHoldEscape`
              // reads back, and both of its lookups now match on the row key.
              // Writing it under `''` while the reads carry a real key makes both
              // escape paths permanently inert for child rows — silently: the held
              // value simply never releases.
              rowKey,
              fieldName,
              source1: existingSource,
              value1: existingValue === null || existingValue === undefined ? null : serializeFieldValue(existingValue),
              source2: incomingSource,
              value2: incomingValue === null || incomingValue === undefined ? null : serializeFieldValue(incomingValue),
              resolvedSource: existingSource,
              // OD-75: one source contradicting itself is not a cross-source dispute — its own
              // named reason, INFO, never the CRITICAL HOLD alert (T-286 flood protection).
              resolutionReason: holdIsSelfChange ? SOURCE_CHANGED_OWN_VALUE : 'HELD_DISPUTED_HIGH_VALUE_LIVE',
              severity: holdIsSelfChange ? 'INFO' : 'CRITICAL',
            });

            // W-161b: `upsertConflict` returns `{ skipped: true, reason }`
            // rather than throwing when it refuses a write (e.g. the W-79
            // same-source guard) — a caller that only `await`s the call and
            // never inspects the return value treats a refused write exactly
            // like a successful one. For THIS site specifically, a silent
            // skip means the HOLD leaves no audit-trail row for
            // `resolveHighValueHoldEscape` to read, permanently inert for
            // that field. The repository already logs at warn on skip; this
            // adds the HOLD-specific context (ipoId/field/both sources) so a
            // skip on the escape's own read-path is diagnosable from THIS
            // log line, not just the generic repository one.
            if ((conflictResult as { skipped?: true; reason?: string }).skipped) {
              logger.warn(
                {
                  ipoId,
                  tableName,
                  fieldName,
                  existingSource,
                  incomingSource,
                  skipReason: (conflictResult as { reason?: string }).reason,
                },
                'hold_status_transition: upsertConflict SKIPPED the HOLD audit-trail write — resolveHighValueHoldEscape will never see this dispute'
              );
            }
          } catch (error) {
            console.error('[DataConsolidation] Failed to record HOLD conflict (non-fatal):', error);
          }
        }

        return {
          fieldName,
          finalValue: existingValue,
          chosenSource: existingSource,
          hadConflict: true,
          conflictSeverity: 'CRITICAL',
          conflictReason: 'HELD_DISPUTED_HIGH_VALUE_LIVE',
          rejectedSources: [
            {
              source: incomingSource,
              value: incomingValue,
              reason: OUTCOME_CODE.HELD_DISPUTED_HIGH_VALUE_LIVE,
            },
          ],
        };
      }
    }

    // W-60: an `ipo_status` already at a terminal value (WITHDRAWN/DELISTED; POSTPONED has its own guard below, #1298)
    // must never be overwritten by a non-ADMIN source — the web updater
    // already refuses to move OFF these terminals (`TERMINAL_STATUSES` in
    // status-updater-service.ts); the scraper side of the same guard was
    // missing, so a next-cycle NSE/BSE "Closed"/"Open" write clobbered a
    // withdrawal notice via plain source priority. ADMIN may still move a
    // terminal status anywhere (including back to UPCOMING) — never held.
    // A terminal INCOMING value is still allowed to win over a non-terminal
    // existing value by the normal rules below (only existing-terminal is
    // guarded here).
    if (
      fieldName === 'status' &&
      TERMINAL_IPO_STATUSES.has(String(existingValue)) &&
      incomingSource !== 'ADMIN'
    ) {
      if (FEATURE_FLAGS.ENABLE_CONFLICT_DETECTION && !this.currentShadowMode) {
        try {
          await this.dataConflictsRepository.upsertConflict({
            ipoId,
            tableName,
            // s4 round 2 (MAJOR-1): a TERMINAL_STATUS_KEPT dispute belongs to the
            // row it was raised on, not to the whole IPO.
            rowKey,
            fieldName,
            source1: existingSource,
            value1: existingValue === null || existingValue === undefined ? null : String(existingValue),
            source2: incomingSource,
            value2: incomingValue === null || incomingValue === undefined ? null : String(incomingValue),
            resolvedSource: existingSource,
            resolutionReason: OUTCOME_CODE.TERMINAL_STATUS_KEPT,
            severity: 'WARNING',
          });
        } catch (error) {
          console.error('[DataConsolidation] Failed to record TERMINAL_STATUS_KEPT conflict (non-fatal):', error);
        }
      }

      return {
        fieldName,
        finalValue: existingValue,
        chosenSource: existingSource,
        hadConflict: true,
        conflictSeverity: 'WARNING',
        conflictReason: 'TERMINAL_STATUS_KEPT',
        rejectedSources: [
          {
            source: incomingSource,
            value: incomingValue,
            reason: OUTCOME_CODE.TERMINAL_STATUS_KEPT,
          },
        ],
      };
    }

    // #1298 (§2.9 "POSTPONED — not terminal, it comes back"; OD-83, OD-139): a stored POSTPONED
    // leaves only through the relaunch path — an exchange (NSE/BSE) reporting a non-POSTPONED status
    // AFTER a relaunch filing arrived. Every other non-ADMIN write keeps POSTPONED, and so does any
    // failure to read the relaunch evidence (fail closed). ADMIN still moves it anywhere.
    if (
      fieldName === 'status' &&
      tableName === 'ipos' &&
      String(existingValue) === 'POSTPONED' &&
      incomingSource !== 'ADMIN'
    ) {
      const wantsOut =
        incomingValue !== null && incomingValue !== undefined && String(incomingValue) !== 'POSTPONED' &&
        LADDER_EXCHANGE_SOURCES.has(incomingSource);
      const relaunch = wantsOut ? await this.readPostponedRelaunchState(ipoId) : 'NOT_ASKED';
      if (relaunch === 'RELAUNCHED') {
        logger.info(
          { ipoId, from: 'POSTPONED', to: incomingValue, source: incomingSource },
          'postponed_relaunch_released: a relaunch filing arrived, the exchange status replaces POSTPONED (§2.9)'
        );
      } else {
        if (wantsOut) {
          logger.warn(
            { ipoId, to: incomingValue, source: incomingSource, relaunch },
            'postponed_kept: no relaunch filing since the postponement (§2.9, OD-139)'
          );
        }
        return {
          fieldName,
          finalValue: existingValue,
          chosenSource: existingSource,
          hadConflict: true,
          conflictSeverity: 'WARNING',
          conflictReason: POSTPONED_KEPT_NO_RELAUNCH,
          rejectedSources: [{ source: incomingSource, value: incomingValue, reason: OUTCOME_CODE.POSTPONED_KEPT_NO_RELAUNCH }],
        };
      }
    }

    // CRITICAL: Check source priority FIRST (before time-based)
    // This ensures ADMIN and other high-priority sources can never be overridden
    // by lower-priority sources, even for time-based fields
    //
    // T-328: the TZ-signature tie-break above already decided chosenValue/
    // chosenSource/resolutionReason for this field — skip the normal
    // priority/time-based resolution so it can't be silently overwritten.
    // OD-64: both sides are ranked against the SAME venue, so a non-listing
    // exchange scores -1 and the branch below — which already refuses to let a
    // -1 incoming source win — excludes it with no second mechanism.
    const venue = params.listingExchanges;
    const existingPriority = getSourcePriority(fieldName, existingSource, tableName, ipoType, venue);
    const incomingPriority = getSourcePriority(fieldName, incomingSource, tableName, ipoType, venue);

    if (tiebreakResolved) {
      // tie-break already resolved this field — chosenValue/chosenSource/resolutionReason stand.
    } else if (ownersWinner) {
      chosenSource = ownersWinner === 'INCOMING' ? incomingSource : existingSource;
      chosenValue = ownersWinner === 'INCOMING' ? incomingValue : existingValue;
      resolutionReason = OUTCOME_CODE.SOURCE_PRIORITY;
    } else if (planRankWins) {
      // OD-144 (§2.8): the plan's rank for the IPO's CURRENT type decides this write, not the
      // global matrix; the kept value's source is recorded as previousSource below.
      chosenSource = incomingSource;
      chosenValue = incomingValue;
      resolutionReason = OUTCOME_CODE.PLAN_RANK_REPLACED_KEPT_VALUE;
    } else if (existingPriority !== incomingPriority) {
      // Lower index = higher priority
      if (
        incomingPriority !== -1 &&
        (existingPriority === -1 || incomingPriority < existingPriority)
      ) {
        chosenSource = incomingSource;
        chosenValue = incomingValue;
        resolutionReason = OUTCOME_CODE.SOURCE_PRIORITY;
      } else if (existingPriority !== -1) {
        chosenSource = existingSource;
        chosenValue = existingValue;
        resolutionReason = OUTCOME_CODE.SOURCE_PRIORITY;
      } else {
        // No priority defined, keep existing
        chosenSource = existingSource;
        chosenValue = existingValue;
        resolutionReason = OUTCOME_CODE.DEFAULT_KEEP_EXISTING;
      }
    } else if (isTimeBased(fieldName, tableName)) {
      // Same source priority - use time-based resolution (newest wins)
      // This allows updates from the SAME source to be time-based
      if (scrapedAt && existingUpdatedAt) {
        if (scrapedAt > existingUpdatedAt) {
          // Incoming data is newer
          chosenSource = incomingSource;
          chosenValue = incomingValue;
          resolutionReason = OUTCOME_CODE.TIME_BASED_PRIORITY;
        } else {
          // Existing data is newer, keep it
          chosenSource = existingSource;
          chosenValue = existingValue;
          resolutionReason = OUTCOME_CODE.TIME_BASED_PRIORITY_EXISTING_NEWER;
        }
      } else {
        // If timestamps not available, accept incoming
        chosenSource = incomingSource;
        chosenValue = incomingValue;
        resolutionReason = OUTCOME_CODE.TIME_BASED_PRIORITY;
      }
    } else if (
      existingSource === incomingSource &&
      ((incomingSource === 'DRHP' && params.documentRefreshOpen === true) ||
        params.exchangeRefreshOpen === true ||
        allowsSameSourceRefresh(fieldName, incomingSource, tableName, ipoType) ||
        // OD-180: a website's own final money total replaces its early one until the IPO lists.
        allowsWebsiteSelfCorrection(fieldName, incomingSource, ipoStatus))
    ) {
      // T-276: the SAME authoritative source has changed its mind. Keeping the
      // stored value here is what made the price-band floor permanent
      // (`NSE 360 vs NSE 342 -> DEFAULT_KEEP_EXISTING`, logged every cycle for
      // two days). Narrower than `timeBased`: it needs the same source AND the
      // field to opt in via `sameSourceRefresh`.
      // T-520 round 2 (MAJOR 2): between two OFFER DOCUMENTS, authority is the
      // document TYPE, then the filing date, never the write time — every document
      // arrives as source `DRHP`.
      const bothDocuments = incomingSource === 'DRHP' && existingSource === 'DRHP';
      const byDocument = bothDocuments
        ? incomingDocumentOutranksStored(existingDocRef, incomingDocRef, fieldName, tableName)
        : null;

      if ((bothDocuments || params.exchangeRefreshOpen === true) && isShorterList(fieldName, incomingValue, existingValue)) {
        // W11-02: a list that lost firms is a worse read, not a newer fact. Listed for the admin.
        chosenSource = existingSource;
        chosenValue = existingValue;
        resolutionReason = OUTCOME_CODE.SOURCE_CHANGED_OWN_VALUE;
      } else if (byDocument === false) {
        chosenSource = existingSource;
        chosenValue = existingValue;
        resolutionReason = OUTCOME_CODE.SAME_SOURCE_REFRESH_STORED_DOCUMENT_OUTRANKS;
      } else if (byDocument === true) {
        chosenSource = incomingSource;
        chosenValue = incomingValue;
        resolutionReason = OUTCOME_CODE.SAME_SOURCE_REFRESH_INCOMING_DOCUMENT_OUTRANKS;
      } else if (
        bothDocuments &&
        !isReReadOfStored(existingDocRef, incomingDocRef) &&
        // A caller that names no document, or cannot read filing dates (the child-table writers), is
        // judged as before W11-02 on the fields that already refreshed: nothing there could order it.
        ((incomingDocRef as { datable?: boolean } | undefined)?.datable ||
          !existingDocRef?.docType ||
          !incomingDocRef?.docType ||
          !allowsSameSourceRefresh(fieldName, incomingSource, tableName, ipoType))
      ) {
        // W11-02 / D19: an unknown type, or two documents of equal rank that cannot be ordered, give no
        // newer value. Keep the stored one and list the difference.
        chosenSource = existingSource;
        chosenValue = existingValue;
        resolutionReason = OUTCOME_CODE.SOURCE_CHANGED_OWN_VALUE;
      } else if (scrapedAt && existingUpdatedAt && scrapedAt <= existingUpdatedAt) {
        chosenSource = existingSource;
        chosenValue = existingValue;
        resolutionReason = OUTCOME_CODE.SAME_SOURCE_REFRESH_EXISTING_NEWER;
      } else {
        chosenSource = incomingSource;
        chosenValue = incomingValue;
        resolutionReason = OUTCOME_CODE.SAME_SOURCE_REFRESH;
      }
    } else if (existingSource === incomingSource) {
      // OD-75 (owner, 2026-09-23): a source changing a value IT set earlier, where the field
      // grants that source no refresh (a website moving its own date). The page keeps the old
      // value (OD-73); the change is recorded for the admin under its own reason, never alerted.
      chosenSource = existingSource;
      chosenValue = existingValue;
      resolutionReason = OUTCOME_CODE.SOURCE_CHANGED_OWN_VALUE;
    } else {
      // Same source priority, not time-based - keep existing
      chosenSource = existingSource;
      chosenValue = existingValue;
      resolutionReason = OUTCOME_CODE.DEFAULT_KEEP_EXISTING;
    }

    // Calculate conflict severity using normalized values for comparison
    const severity = getConflictSeverity(
      fieldName,
      params.existingValueNormalized,
      params.incomingValueNormalized,
      rules
    );

    // Log conflict if enabled. T-286 (P1-2): a SAME-source refresh (the same
    // scraper source changing its own reported value across cycles, e.g.
    // SAME_SOURCE_REFRESH/TIME_BASED_PRIORITY resolutions where
    // existingSource === incomingSource) is NOT a cross-source disagreement --
    // there is only one source in play, so it must never write a
    // `data_conflicts` row (that write path was the root cause of 9921/11493
    // rows having source1 === source2, which in turn destroyed the alert
    // channel with self-comparisons).
    // OD-75: the one same-source row that IS recorded — a source changing its own value where it
    // has no refresh right — under its own reason and INFO severity. Every other same-source
    // resolution (a granted refresh, a time-based update) stays out of the table (T-286).
    const selfChange = resolutionReason === SOURCE_CHANGED_OWN_VALUE;
    if (ordered) await this.recordOrderedDate(params, ordered);
    if (
      !ordered &&
      FEATURE_FLAGS.ENABLE_CONFLICT_DETECTION &&
      !this.currentShadowMode &&
      // OD-144: the OD-142 queue item already records the kept value and its source; a planned
      // replacement is not a new dispute (a row here would page the owner, OD-112).
      !planRankWins &&
      (existingSource !== incomingSource || selfChange)
    ) {
      await this.logConflict({
        ipoId,
        tableName,
        rowKey,
        fieldName,
        existingValue,
        existingSource,
        incomingValue,
        incomingSource,
        normalizedExisting: params.existingValueNormalized,
        normalizedIncoming: params.incomingValueNormalized,
        severity: selfChange ? 'INFO' : severity,
        reason: resolutionReason,
        // W-48: pass the source actually kept by the resolution above —
        // never re-derive it from `resolutionReason` in logConflict.
        chosenSource,
      });
    }

    // W-24 (live probe, Deepa): a LOSING incoming write changed nothing on the
    // row, yet it still upserted `field_sources` — and because `previousValue`
    // is undefined on this path the repository wrote NULL over the real history
    // (faceValue's previous_value went "2" -> null when BSE re-sent 2 and lost).
    // A write that neither changes the value nor the owning source must not
    // touch the provenance row at all.
    const provenanceUnchanged =
      chosenSource === existingSource && areEquivalent(params.existingValueNormalized, normalizeChosen(fieldName, chosenValue, rules));

    // Track chosen source
    if (FEATURE_FLAGS.ENABLE_SOURCE_TRACKING && !this.currentShadowMode && !provenanceUnchanged) {
      await this.trackFieldSource({
        sink: params.provenanceSink,
        incoming: params.incoming,
        ipoId,
        tableName,
        // Generic path — real key arrives with the child writer (s5b/s7a/s7b).
        rowKey,
        fieldName,
        value: chosenValue,
        source: chosenSource,
        // F6 (W-37): the chosen value had to win a real disagreement — that
        // costs confidence (CRITICAL -10, WARNING -5, floor 20).
        conflicts: [severity],
        // #1256 (MAJOR 1): `provenanceUnchanged` is false here, so the owner or the value changed.
        // When the SAME source changed its own value (NSE extending its close date,
        // SAME_SOURCE_REFRESH) the old value is recorded too: `undefined` made the repository
        // write NULL over it, so the forward-only ladder could never see a relaunch.
        previousValue: existingValue,
        previousSource: existingSource,
      });
    }

    return {
      fieldName,
      finalValue: chosenValue,
      chosenSource,
      hadConflict: true,
      conflictSeverity: severity,
      conflictReason: resolutionReason,
      rejectedSources: [
        {
          source: chosenSource === incomingSource ? existingSource : incomingSource,
          value: chosenSource === incomingSource ? existingValue : incomingValue,
          reason: resolutionReason,
        },
      ],
    };
  }

  /** The document stays; the disagreement is recorded for checking. A later advert or corrigendum that agrees with
   *  the exchange replaces the document value by the document rules, which releases it. */
  private async holdExchangeAgainstDocument(
    params: Parameters<DataConsolidationService['resolveConflictByRules']>[0]
  ): Promise<FieldConsolidationResult> {
    const { ipoId, tableName, fieldName, existingSource, existingValue, incomingSource, incomingValue } = params;
    const reason = OUTCOME_CODE.HELD_EXCHANGE_DISAGREES_WITH_DOCUMENT;
    if (!this.currentShadowMode) {
      try {
        await this.dataConflictsRepository.upsertConflict({
          ipoId,
          tableName,
          rowKey: params.rowKey ?? '',
          fieldName,
          source1: existingSource,
          value1: existingValue === null || existingValue === undefined ? null : serializeFieldValue(existingValue),
          source2: incomingSource,
          value2: incomingValue === null || incomingValue === undefined ? null : serializeFieldValue(incomingValue),
          resolvedSource: existingSource,
          resolutionReason: reason,
          severity: 'CRITICAL',
        });
      } catch (error) {
        logger.error({ ipoId, fieldName, cause: error instanceof Error ? error.message : String(error) }, '[rank-order] could not record the held value');
      }
    }
    return {
      fieldName,
      finalValue: existingValue,
      chosenSource: existingSource,
      hadConflict: true,
      conflictSeverity: 'CRITICAL',
      conflictReason: reason,
      rejectedSources: [{ source: incomingSource, value: incomingValue, reason: OUTCOME_CODE.HELD_EXCHANGE_DISAGREES_WITH_DOCUMENT }],
    };
  }

  /** Keeps the stored `ipos` value and records the difference for the admin. */
  private async holdUnprovenValue(params: {
    ipoId: string;
    fieldName: string;
    existingSource: ScraperSource;
    existingValue: unknown;
    incomingSource: ScraperSource;
    incomingValue: unknown;
    /** False when the stored value has no provenance, so `existingSource` is only the incoming one. */
    tracked: boolean;
  }): Promise<FieldConsolidationResult> {
    const { ipoId, fieldName, existingSource, existingValue, incomingSource, incomingValue } = params;
    const reason = OUTCOME_CODE.HELD_UNPROVEN_SAME_IPO;
    // W-79: the table refuses a row naming one source twice unless it carries one of these two reasons (OD-75).
    const holder = existingSource === incomingSource ? undefined : existingSource;
    const recordedAs = holder
      ? reason
      : params.tracked ? SOURCE_CHANGED_OWN_VALUE : UNTRACKED_STORED_VALUE_DIFFERS;
    if (!this.currentShadowMode) {
      try {
        await this.dataConflictsRepository.upsertConflict({
          ipoId, tableName: 'ipos', rowKey: '', fieldName,
          source1: existingSource,
          value1: existingValue === null || existingValue === undefined ? null : serializeFieldValue(existingValue),
          source2: incomingSource,
          value2: serializeFieldValue(incomingValue),
          resolvedSource: existingSource,
          resolutionReason: recordedAs,
          severity: 'CRITICAL',
        });
      } catch (error) {
        logger.error({ ipoId, fieldName, cause: error instanceof Error ? error.message : String(error) }, '[live hold] could not record the difference');
      }
    }
    return {
      fieldName,
      finalValue: existingValue,
      chosenSource: existingSource,
      hadConflict: true,
      conflictSeverity: 'CRITICAL',
      conflictReason: reason,
      rejectedSources: [{ source: incomingSource, value: incomingValue, reason: OUTCOME_CODE.HELD_UNPROVEN_SAME_IPO }],
      // A blank stays blank: nothing here may write it back.
      notAWrite: existingValue === null || existingValue === undefined,
    };
  }

  /**
   * Track field source for audit trail
   */
  private async trackFieldSource(params: {
    /** #993: merged into `data_lineage` only when `source` is the incoming caller's source. */
    incoming?: IncomingLineage;
    ipoId: string;
    tableName: string;
    /** Natural key of the row this fact belongs to; `''` (default) for singleton tables. */
    rowKey?: string;
    fieldName: string;
    value: any;
    source: ScraperSource;
    /** F6/W-37: severities this value had to win to be chosen (lowers confidence). */
    conflicts?: ConflictSeverity[];
    /** F6/W-37: number of OTHER sources that independently reported an equal value. */
    confirmations?: number;
    previousValue?: any;
    previousSource?: ScraperSource;
    /** Requirement 1.5: the value is unchanged; only its source moves up the order. */
    takeOverSource?: boolean;
    /** OD-131: when set, the write is collected here instead of written (`deferProvenance`). */
    sink?: DeferredProvenanceWrite[];
  }): Promise<void> {
    if (!FEATURE_FLAGS.ENABLE_SOURCE_TRACKING) {
      return;
    }

    if (this.currentShadowMode) {
      console.log('[SHADOW] Track field source:', params);
      return;
    }

    // T-299 (P3-10): match the sibling 'new' guards at line ~230/814 - a new-IPO
    // insert has no row yet, so its ipoId sentinel is the literal string 'new',
    // not a uuid. Without this guard every field on every new-IPO insert threw
    // `invalid input syntax for type uuid: "new"` (132 occurrences in prod logs);
    // caught and logged, but real lineage is written after insert by
    // data-persister.ts, so this write was always a no-op that only burned a
    // failing DB round-trip and flooded the error log.
    if (params.ipoId === 'new') {
      return;
    }

    // OD-131: the caller has not yet decided whether this value is stored — hold the write.
    if (params.sink) {
      const { sink, ...write } = params;
      sink.push(write);
      return;
    }

    try {
      const policyOrigin = computePolicyOrigin(params.fieldName, params.tableName);

      await this.fieldSourcesRepository.trackFieldUpdate({
        ...(params.takeOverSource ? { takeOverSource: true } : {}),
        ipoId: params.ipoId,
        tableName: params.tableName,
        fieldName: params.fieldName,
        value: params.value,
        source: params.source,
        // F6 (W-37): the written confidence describes the source that actually
        // OWNS the value after resolution, adjusted for how contested it was.
        // It is derived here, never taken from the caller's per-payload hint —
        // that hint describes the INCOMING source, which is frequently the one
        // that just lost. Before this every row was a constant 100.
        confidence: confidenceFor(params.source, {
          conflicts: params.conflicts,
          confirmations: params.confirmations,
        }),
        rowKey: params.rowKey ?? '',
        previousValue: params.previousValue !== undefined
          ? serializeFieldValue(params.previousValue)
          : undefined,
        previousSource: params.previousSource,
        // #1311: lets the repository recognise an identical restamp (value = previous value).
        incomingValue: params.previousValue !== undefined ? serializeFieldValue(params.value) : undefined,
        // Item 3 slice S1d: name the configuration that decided this write. Only set when the
        // field has a manifest row at all (`hasManifestRow`) — a row-less field's write is
        // decided purely by the legacy matrix (the shim), so it carries no policy origin.
        dataLineage: provenanceLineage(params.incoming, params.source, policyOrigin),
      });
    } catch (error) {
      console.error('[DataConsolidation] Failed to track field source:', error);
    }
  }

  /**
   * OD-131 ("Rejected = never set"): commit the provenance writes a `deferProvenance` call held
   * back, skipping every one whose value the write path refused. `isStored` is the caller's
   * answer to "did this value reach the row?"; a write it answers `false` for is dropped, so a
   * refused value leaves no `field_sources` row and can never make the same source's next valid
   * value look like a "changed own value" (OD-75). Returns the dropped writes for the caller's log.
   */
  async commitDeferredProvenance(
    writes: DeferredProvenanceWrite[] | undefined,
    isStored: (write: DeferredProvenanceWrite) => boolean
  ): Promise<{ written: number; refused: DeferredProvenanceWrite[] }> {
    const refused: DeferredProvenanceWrite[] = [];
    let written = 0;
    for (const write of writes ?? []) {
      if (!isStored(write)) {
        refused.push(write);
        continue;
      }
      await this.trackFieldSource(write);
      written++;
    }
    return { written, refused };
  }

  /**
   * Log conflict to database for admin review
   */
  private async logConflict(conflict: ConflictInfo): Promise<void> {
    if (!FEATURE_FLAGS.ENABLE_CONFLICT_DETECTION) {
      return;
    }

    if (this.currentShadowMode) {
      console.log('[SHADOW] Log conflict:', conflict);
      return;
    }

    try {
      // T-286 (P2-3): upsert, not insert -- refreshes the existing UNRESOLVED
      // row for this (ipoId, tableName, fieldName) instead of piling up a new
      // row every consolidation cycle (the "re-insert per cycle" growth that
      // left data_conflicts unbounded with resolved_at never set).
      await this.dataConflictsRepository.upsertConflict({
        ipoId: conflict.ipoId,
        rowKey: conflict.rowKey ?? '',
        tableName: conflict.tableName,
        fieldName: conflict.fieldName,
        source1: conflict.existingSource,
        // W-160 round 2 (MINOR): this used to be `JSON.stringify(...)` while
        // the HOLD write path (below) used `String(...)` — a plain date
        // string like `2026-09-08` came out as `"2026-09-08"` (quoted) from
        // this path and `2026-09-08` from HOLD's, so `new Date(...)` inside
        // `normalize()` failed to parse whichever form the exchange-consensus
        // escape read back, and consensus could never match. `serializeFieldValue`
        // is the ONE shared serialization used everywhere else a conflict
        // value is written (field_sources.previous_value) — String() for
        // primitives, JSON.stringify only for objects/arrays.
        value1: conflict.existingValue === null || conflict.existingValue === undefined
          ? null
          : serializeFieldValue(conflict.existingValue),
        source2: conflict.incomingSource,
        value2: conflict.incomingValue === null || conflict.incomingValue === undefined
          ? null
          : serializeFieldValue(conflict.incomingValue),
        // W-48: resolvedSource is the source whose value the caller actually
        // kept/wrote, passed in explicitly — never re-derived from `reason`
        // (that derivation assumed SOURCE_PRIORITY always means the existing
        // source wins, which is false: incoming wins SOURCE_PRIORITY too when
        // it outranks the existing source).
        resolvedSource: conflict.chosenSource,
        resolutionReason: conflict.reason,
        severity: conflict.severity,
      });
    } catch (error) {
      console.error('[DataConsolidation] Failed to log conflict:', error);
    }
  }

  /**
   * Fallback consolidation when features are disabled
   * Simply accepts all incoming data
   *
   * T-455 (issue #174, T-284C checker F1/F2): this branch used to run
   * completely silently — no warning at all, structured or otherwise — so a
   * row could take the accept-all/zero-conflict-detection path for months
   * (the exact T-282/T-283 production symptom) with nothing to alert on.
   * The warn below fires on EVERY call to this function, regardless of why
   * it was reached (ENABLE_DATA_CONSOLIDATION off, or CONSOLIDATION_PERCENTAGE
   * excluding this ipoId) — the caller (consolidateIPOData) is the only
   * place that decides to take this branch, so logging unconditionally here
   * is equivalent to logging on every possible fallback trigger.
   */
  private fallbackConsolidation(
    input: ConsolidateIPODataInput,
    startTime: number
  ): ConsolidationResult {
    logger.warn(
      {
        ipoId: input.ipoId,
        source: input.source,
        flag: FEATURE_FLAGS.ENABLE_DATA_CONSOLIDATION,
        percentage: FEATURE_FLAGS.CONSOLIDATION_PERCENTAGE,
        reason: !FEATURE_FLAGS.ENABLE_DATA_CONSOLIDATION
          ? 'ENABLE_DATA_CONSOLIDATION is false/unset'
          : 'CONSOLIDATION_PERCENTAGE rollout excludes this ipoId',
      },
      '[DataConsolidation] fallback mode — accepting incoming data with zero conflict detection'
    );

    const fieldResults: FieldConsolidationResult[] = [];

    for (const [fieldName, incomingValue] of Object.entries(
      input.incomingData
    )) {
      fieldResults.push({
        fieldName,
        finalValue: incomingValue,
        chosenSource: input.source,
        hadConflict: false,
      });
    }

    // Build consolidated data from field results
    const consolidatedData: Record<string, any> = {};
    for (const fieldResult of fieldResults) {
      if (!fieldResult.notAWrite) consolidatedData[fieldResult.fieldName] = fieldResult.finalValue;
    }

    return {
      ipoId: input.ipoId,
      fieldsProcessed: fieldResults.length,
      fieldsUpdated: fieldResults.length,
      conflictsDetected: 0,
      conflictsBySeverity: { INFO: 0, WARNING: 0, CRITICAL: 0 },
      fieldResults,
      consolidatedData,
      errors: [],
      performanceMs: Date.now() - startTime,
    };
  }

  /**
   * Bulk consolidate multiple IPOs
   * Useful for backfill operations
   */
  async bulkConsolidate(
    inputs: ConsolidateIPODataInput[]
  ): Promise<ConsolidationResult[]> {
    const results: ConsolidationResult[] = [];

    for (const input of inputs) {
      const result = await this.consolidateIPOData(input);
      results.push(result);

      // Rate limiting for bulk operations
      if (results.length % 10 === 0) {
        await new Promise((resolve) => setTimeout(resolve, 100)); // 100ms pause every 10 IPOs
      }
    }

    return results;
  }

  /**
   * Get consolidation statistics for monitoring
   */
  async getConsolidationStats(ipoId: string): Promise<{
    totalFields: number;
    sourceDistribution: Record<ScraperSource, number>;
    unresolvedConflicts: number;
    averageConfidence: number;
  }> {
    // For new IPOs, return empty stats
    if (ipoId === 'new') {
      return {
        totalFields: 0,
        sourceDistribution: {} as Record<ScraperSource, number>,
        unresolvedConflicts: 0,
        averageConfidence: 0,
      };
    }

    const fieldSources = await this.fieldSourcesRepository.findByIPOId(ipoId);
    const unresolvedConflicts =
      await this.dataConflictsRepository.countUnresolved(ipoId);

    const sourceDistribution: Record<string, number> = {};
    let totalConfidence = 0;

    for (const fieldSource of fieldSources) {
      sourceDistribution[fieldSource.source] =
        (sourceDistribution[fieldSource.source] || 0) + 1;
      totalConfidence += fieldSource.confidence || 100;
    }

    return {
      totalFields: fieldSources.length,
      sourceDistribution: sourceDistribution as Record<ScraperSource, number>,
      unresolvedConflicts,
      averageConfidence:
        fieldSources.length > 0 ? totalConfidence / fieldSources.length : 0,
    };
  }
}

/**
 * Export types for external use.
 * `ConsolidateIPODataInput`/`ConsolidationResult`/`FieldConsolidationResult`
 * are already `export interface` at their definitions -- re-listing them here
 * was a duplicate export of the same name (TS2484), only surfaced once
 * something else in this file (round 6's `normalizeChosen` export) made
 * `type-check:scripts` actually run clean past it. Only `ConflictInfo`
 * (defined without `export`) actually needs this block.
 */
export type { ConflictInfo };

/**
 * camelCase JS field name -> snake_case DB column name. `validation-rules.json`
 * is keyed on DB column names exactly like `field-manifest.json`, not on the JS
 * name, so the gate converts before looking a rule up.
 */
export function toColumnName(fieldName: string): string {
  return fieldName.replace(/([A-Z])/g, '_$1').toLowerCase();
}

/**
 * The date the rule set is evaluated AS OF for one field. Never "today":
 * a rule correct in 2026 is wrong on a 2022 row (F-10).
 */
function resolveAsOfDate(
  columnName: string,
  incomingValue: any,
  params: { incomingDates?: any; heldDates?: any; scrapedAt?: Date }
): Date | null {
  // A date column is judged as of its own value — a listing date decides which
  // T+n regime governs its own gap check.
  if (columnName.endsWith('_date')) {
    const own = coerceDate(incomingValue);
    if (own) return own;
  }
  return (
    coerceDate(params.incomingDates?.listingDate) ??
    coerceDate(params.heldDates?.listingDate) ??
    coerceDate(params.incomingDates?.openDate) ??
    coerceDate(params.heldDates?.openDate) ??
    coerceDate(params.scrapedAt) ??
    null
  );
}

function coerceDate(value: any): Date | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value === 'string' || typeof value === 'number') {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}
