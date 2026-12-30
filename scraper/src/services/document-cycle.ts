/**
 * The per-cycle document step — T-403 WP B wiring.
 *
 * This is what `scraper/src/index.ts`'s `primarySourceDiscovery` step calls when
 * `ENABLE_DOCUMENT_STATE_MACHINE` is on. It is a separate module rather than
 * inline in `index.ts` so the query -> plan -> run -> log flow is unit-testable
 * without booting the whole one-shot cycle.
 *
 * Cadence: EVERY cycle (30 min), not once a day. That is the point. The old step
 * was daily because it re-fetched NSE for every candidate IPO unconditionally,
 * so running it per cycle would have been 48x the traffic for no new data. With
 * the state machine deciding what is outstanding, a cycle where nothing has
 * changed costs zero requests, so there is no reason to wait a day to notice
 * that a Prospectus has been filed.
 *
 * Logging contract (decision-matrix §7.4): the attempt json goes on each state
 * row, the step ledger row is written by `index.ts`'s `runStep` wrapper with the
 * counts this function returns in `reason`, and one `scraper_logs` row per cycle
 * with `source='DOCUMENTS'` is written here so the existing metrics tracker and
 * alert thresholds cover documents like any other source.
 */

import { isNotCompanyWebsite } from './company-website-rule.js';
import { SEBI_FINAL_LISTED_DAYS, iposNamedBySebiFinalList, type MissingFinal } from './sebi-final-listing.js';
import { drainCurrentRereads, redisReadLedger, type CurrentRereadDrainSummary } from './current-reread-drain.js';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { inRereadWindow, loadRequestedRereads } from './reread-window.js';
import { closedRemovalVerdict, storedDay, TRADED_DAY_SQL } from './closed-ipo-removal.js';
import { RECENT_LISTING_DAYS } from '@ipodhan/shared/utils/final-figures';
import { THIRD_PARTY_URL_PATTERN } from '@ipodhan/shared/utils/third-party-hosts';
import { eq, sql } from 'drizzle-orm';
import { db, getRedisClient } from '@ipodhan/shared';
import { DocumentRepository, DocumentFetchStateRepository, IPORepository, IpoPipelineStepsRepository, IpoFieldPlanRepository } from '@ipodhan/shared';
import { plantFieldPlanForIpo, createIpoTypeShareLock } from './field-plan-planting.js';
import { recordBseDiscoveryMetadata, recordDocumentSourceHints, recordDiscoveredLeadManagers } from './data-persister.js';
import { describeDbCause } from '@ipodhan/shared/errors/db-cause';
import { documents as documentsTable, scraperLogs } from '@ipodhan/shared/db/schema';
import logger from '../utils/logger.js';
import { runStoredZipExpansionPass } from './stored-zip-expansion-pass.js';
import {
  DocumentDiscoveryRunner,
  defaultFetcher,
  FETCH_TIMEOUT_MS,
  SEBI_HEADERS,
  DOWNLOAD_TIMEOUT_MS,
  downloadHeadersFor,
  sourceOfDocumentUrl,
  hostnameOf,
  toStateRow,
  type DiscoveryIpo,
  type IpoRunResult,
} from './document-discovery-runner.js';
import { NetworkCounter } from '../utils/network-counter.js';
import {
  isVerifierUrl,
  isResolvedAddressPrivate,
  loadRegistrarDocumentHosts,
  resetRegistrarDocumentHostsCache,
} from './company-host-source.js';
import { deriveLifecycleStage } from '../scheduler/stage-reconciler.js';
import {
  isInLiveWindow,
  isDiscoveryCandidate,
  LIVE_WINDOW_DAYS_AFTER_LISTING,
  CYCLE_BUDGET,
  planIpoCycle,
  heldStatesSqlList,
  OPEN_STATES,
  type IssueShape,
} from './document-state-machine.js';
import type { DocumentFetchStateRow } from '@ipodhan/shared/repositories/document-fetch-state-repository';
import {
  decideIpoPurge,
  projectPurgeDueAt,
  storedFileState,
  type IpoPurgeInputs,
  type StoredFileState,
  purgeIpoDocuments,
  getRetentionDays,
  getMaxRetentionDays,
  hasStoredFile,
  getStoreDir,
  getStoreSizeBytes,
  storeDocument,
} from './document-store.js';
import { isEarlierOfferDocument } from './earlier-offer-document.js';
import { FEATURE_FLAGS } from '../config/feature-flags.js';
import { walkFieldPlanForIPO } from './field-plan-walk.js';
import { runAnswersOnlyRound, buildAnswersRoundStore } from './field-plan-answers-round.js';
import { FieldSourceOverridesRepository } from '@ipodhan/shared/repositories/field-source-overrides-repository';
import { createFieldSourceOverridesReader } from '../config/field-source-overrides-reader.js';
import {
  buildFieldPlanWalkFetchers,
  buildFieldPlanGapKeySource,
  buildFieldPlanWalkOrchestrator,
  buildFieldPlanWalkWitnessVerdictWriter,
  buildFieldPlanWalkReopenDeps,
  buildFieldPlanWalkHoldDeps,
  buildFieldPlanReceiptDocTypes,
  fieldPlanWalkHasFetchers,
} from './field-plan-walk-deps.js';
import { initStepLedger } from './step-ledger.js';
import { recordDocumentRunSteps } from './step-ledger-recorders.js';
import {
  processPendingFilings,
  buildAutoPersistDeps,
  DEFAULT_MAX_SPAWNS_PER_CYCLE,
  anchorMaxSpawnsPerCycle,
  type AutoPersistDeps,
  type AutoPersistResult,
  type SpawnBudget,
  FILING_EXTRACTION_LOCK_TTL_MS,
  EXTRACTOR_VERSION,
  EXTRACTABLE_DOC_TYPES,
} from './filing-auto-persist.js';
import { buildDocFetcherChangeReask } from './extractor-version-floors.js';
import { needsReread, FINAL_FILING_TYPES } from './reread-pending.js';
import { restorePurgedFinals, type PurgedFinal } from './purged-filing-refetch.js';
import { DistributedLock } from '../utils/distributed-lock.js';
import { isExtractableDocType } from '../config/document-admission-status.js';
import { asReadDocument, storeType } from './nse-ratios-advert.js';
import {
  computeCalendarGate,
  CALENDAR_GATE_ELIGIBLE_STAGES,
  type CalendarGateReason,
  type HolidayLookup,
} from './document-cycle-calendar-gate.js';

/** MAJOR-1: key + TTL for the cycle-level extraction lock (document-cycle.ts). */
export const FILING_EXTRACTION_LOCK_KEY = 'filing-auto-persist:cycle';
/**
 * W-168 round 2: moved to `filing-auto-persist.ts` (re-exported here
 * unchanged for existing importers) so `anchorMaxSpawnsPerCycle()` can clamp
 * against it without a circular import between the two modules. Still the
 * SAME constant the F3 static test checks. OD-55 changed the worst case it is
 * checked against: there is no per-document budget to multiply by the spawn
 * count any more, so the worst case is ONE document running to
 * `HUNG_PROCESS_CEILING_MS` (2 h) plus the anchor pass's own worst case plus
 * slack, and that sum MUST stay under this TTL — otherwise a document the
 * owner has explicitly allowed to take an hour keeps running after the lock
 * protecting it from a second overlapping cycle has already expired.
 */
export { FILING_EXTRACTION_LOCK_TTL_MS };

/**
 * W-140: registry of Redis locks currently held by an in-flight document
 * cycle, so a signal handler in `index.ts` (SIGTERM/SIGINT, which calls
 * `process.exit` and therefore skips this file's `finally` block below) can
 * still release them before the process dies. Without this, a deploy that
 * signals a running cycle leaves `FILING_EXTRACTION_LOCK_KEY` held for its
 * full TTL, starving every extraction step until it expires. OD-55 raised the
 * stake here rather than changing the mechanism: that TTL was 45 minutes (two
 * lost cycles) and is now the 2-hour ceiling plus slack, so an unreleased lock
 * costs a whole night of document work instead of an hour. The release path
 * this registry exists for is what keeps that cost at zero.
 *
 * `registerHeldLock`/`unregisterHeldLock` are called right around the same
 * acquire/finally-release pair that already manages the lock's lifecycle —
 * this registry never changes when or whether the lock is released on the
 * normal path, it only gives the signal path a way to do the same release.
 */
const heldLocks: Array<{ key: string; token: string }> = [];

export function registerHeldLock(key: string, token: string): void {
  heldLocks.push({ key, token });
}

export function unregisterHeldLock(key: string, token: string): void {
  const index = heldLocks.findIndex((entry) => entry.key === key && entry.token === token);
  if (index !== -1) {
    heldLocks.splice(index, 1);
  }
}

/**
 * Release every lock currently in the registry — token-checked (so it can
 * only ever release a lock this process actually acquired), swallows errors
 * (the TTL is the fallback), and logs one line per lock released. Idempotent:
 * calling it with an empty registry (nothing held, or already released) is a
 * no-op.
 */
export async function releaseHeldLocks(): Promise<void> {
  if (heldLocks.length === 0) return;
  const toRelease = heldLocks.splice(0, heldLocks.length);
  const redis = getRedisClient();
  const lock = new DistributedLock(redis);
  for (const { key, token } of toRelease) {
    try {
      const released = await lock.release(key, token);
      logger.warn({ key, released }, 'Signal path: released held lock before exit');
    } catch (error) {
      logger.warn(
        { key, error: error instanceof Error ? error.message : String(error) },
        'Signal path: failed to release held lock (non-fatal — it will expire via TTL)'
      );
    }
  }
}

/**
 * W-102: whole-extraction-pass (PASS 2) wall-clock ceiling across all
 * candidate IPOs, checked BETWEEN IPOs (never interrupting a
 * `processPendingFilings` call already in flight) — python extraction runs
 * (minutes, not milliseconds) must never be charged against
 * `CYCLE_BUDGET.DISCOVERY_MS`, but they still need a ceiling so pass 2 cannot
 * run unbounded inside a 30-minute cron cycle. Local to this file (not
 * `CYCLE_BUDGET` in document-state-machine.ts) — this round's touch-scope
 * kept that file untouched.
 */
export const DEFAULT_EXTRACTION_BUDGET_MS = 25 * 60 * 1000;

/**
 * Cadence decision D-13 / cycle-overrun RCA (2026-09-06 observed 1,210-1,278s
 * document cycles): discovery (`CYCLE_BUDGET.DISCOVERY_MS`) and extraction
 * (`DEFAULT_EXTRACTION_BUDGET_MS`) used to be two INDEPENDENT budgets — a
 * worst case of 60s + 25min = ~26min per document cycle, on top of whatever
 * the rest of the same pm2 wake (live numbers, aggregators, purge) spent,
 * against a 30-minute wake. This is the ONE budget the two share: extraction
 * gets whatever discovery did not use, capped so discovery + extraction +
 * the purge reservation below can never together exceed this number. Default
 * 20 min leaves 10 min of the 30-min wake for everything else in the same
 * `runCycle` invocation (`scraper/src/index.ts`).
 */
export const DEFAULT_WAKE_BUDGET_MS = 20 * 60 * 1000;

/**
 * Fixed reservation, subtracted from the wake budget before computing
 * extraction's share — `triggerDocumentPurge()` (`index.ts`) runs `runDocumentPurge()`
 * as a separate step in the SAME wake, after this cycle returns. Without a
 * reservation, a wake budget fully spent on discovery+extraction leaves the
 * purge step nothing, and a slow purge (file deletes) has no ceiling of its
 * own to fall back to.
 */
export const PURGE_RESERVE_MS = 2 * 60 * 1000;

/**
 * Reviewer MEDIUM (round 3): the post-budget-trip reservation loop (purge
 * slot + up to `listedCap` LISTED rows, below) previously had NO time
 * ceiling of its own — a slow reserved visit could push the wake past
 * `wakeBudgetMs` even though the extraction budget correctly floors at 0.
 * This caps the reservation pass to whichever is earlier: the wake budget
 * minus the purge reservation, or this fixed ceiling from the moment the
 * discovery budget trips.
 */
export const RESERVATION_CEILING_MS = 3 * 60 * 1000;

/**
 * #468: guaranteed rank-2 (UPCOMING/PRE_OPEN) slots reserved when the
 * discovery budget trips, mirroring the rank-4 purge reservation (W-124) and
 * the rank-3 LISTED reservation (W-136) below. RCA: before this, only ranks
 * 3 and 4 had a reservation — a full OPEN+CLOSED (rank 0/1) backlog alone
 * could burn the whole `budgetMs` every cycle, and the loop would `break`
 * before ever reaching rank 2, starving every UPCOMING row indefinitely
 * (observed: Manika Plastech, ~48-96 production cycles with zero
 * `document_fetch_state` rows).
 *
 * `1`, not a `listedCap`-style multi-row cap: UPCOMING/PRE_OPEN is a live,
 * time-sensitive tier (an IPO opening tomorrow, not a backlog to work
 * through like LISTED backfill) — same urgency class as the single purge
 * slot, which also guarantees exactly one candidate per cycle regardless of
 * how many rank-4 rows are queued. The candidates within this tier are
 * already ordered soonest-`open_date`-first (`CANDIDATE_IPOS_SQL` /
 * `orderAndCapCandidates`'s rank-2 tie-break), so the single slot always
 * goes to the most urgent (soonest-opening) UPCOMING row — the one the
 * defect argues matters most to never starve.
 */
export const UPCOMING_RESERVE_SLOTS = 1;

/**
 * MAJOR-1 (#468 round 2): the two `stage` values `lifecycleRank` maps to
 * rank 2 (UPCOMING/PRE_OPEN) — shared by `enrichRotatingCandidates`'s rank-2
 * call and `loadCandidateIpos`'s unenriched-drop, so the stage list lives in
 * exactly one place rather than being re-typed at each call site.
 */
const RANK2_STAGES = new Set(['UPCOMING', 'PRE_OPEN']);

/** `DOCUMENT_CYCLE_WAKE_BUDGET_MS` env override, default `DEFAULT_WAKE_BUDGET_MS`. */
export function getWakeBudgetMs(): number {
  const raw = process.env.DOCUMENT_CYCLE_WAKE_BUDGET_MS;
  if (!raw) return DEFAULT_WAKE_BUDGET_MS;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_WAKE_BUDGET_MS;
}

export interface DocumentCycleSummary {
  ipos: number;
  skipped: number;
  found: number;
  notYetFiled: number;
  blocked: number;
  networkCalls: number;
  durationMs: number;
  budgetExhausted: boolean;
  /** S-02 round 4 item 7: documents in MANUAL_REVIEW among this cycle's candidate IPOs. */
  extractionBlocked: number;
  /** S-02 round 4 item 7: documents currently FAILED among this cycle's candidate IPOs. */
  extractionFailed: number;
  /**
   * W-122: the per-cycle LISTED-backfill cap in effect this cycle
   * (`DOCUMENT_CYCLE_LISTED_CAP`, default 2 — see `getListedCap()`). Never
   * caps OPEN/CLOSED/UPCOMING/WITHDRAWN/POSTPONED candidates.
   */
  listedCap: number;
  /**
   * W-122: LISTED candidates present this cycle but deferred past the cap —
   * they are simply not offered to `runIpo` this cycle; the state table
   * remembers where each one is, so they are picked up (in the same
   * most-recent-first order) on a later cycle once OPEN/CLOSED/UPCOMING work
   * is caught up.
   */
  listedDeferred: number;
  /**
   * W-124 round 2 (MAJOR-1): LISTED candidates whose documents are already
   * FOUND/NOT_APPLICABLE/SUPERSEDED (or every open row already attempted this data slot) this
   * cycle — `alreadyComplete === true`. These never enter `candidates` at all
   * (they need no work), so PASS 1/2 and the F4 tally never see them and they
   * never spend a cap slot.
   */
  listedComplete: number;
  /**
   * W-124 round 2 (MAJOR-2) / W-135: LISTED candidates `enrichListedCandidates`
   * actually visited this cycle. Visiting continues until either `listedCap *
   * 4` INCOMPLETE rows have been found (complete rows are visited/enriched
   * but do not consume this bound — W-135) or the absolute
   * `LISTED_ENRICH_VISIT_CEILING` (200) total visits is hit, whichever comes
   * first.
   */
  listedEnriched: number;
  /**
   * W-124 round 2 (MAJOR-2) / W-135: LISTED candidates present this cycle but
   * never visited by `enrichListedCandidates` — i.e. past whichever bound
   * (`listedCap * 4` incomplete rows found, or the `LISTED_ENRICH_VISIT_CEILING`
   * total-visit ceiling) was hit first. Their rotation/completeness is
   * unknown, so they are deferred whole, same as a capped-out row, until an
   * earlier LISTED row rotates out of the way.
   */
  listedSkippedUnenriched: number;
  /**
   * W-136: LISTED slots reserved this cycle when the budget tripped before
   * the LISTED tier was reached — mirrors `purgeReserved` for WITHDRAWN rows.
   * `min(listedCap, unprocessed LISTED candidates at the trip point)`.
   */
  listedReserved: number;
  /**
   * Round 3 reviewer fix: LISTED rows that WOULD have been reserved (within
   * `listedCap`) but were skipped because the reservation deadline
   * (`startedAt + wakeBudgetMs - PURGE_RESERVE_MS`, or `RESERVATION_CEILING_MS`
   * from the trip point, whichever is earlier) was already reached.
   */
  listedReservedSkippedByDeadline: number;
  /**
   * W-136: LISTED candidates actually processed via the post-budget-trip
   * reservation (a subset of `listedReserved` — can be lower only if fewer
   * unprocessed LISTED candidates existed than the cap).
   */
  listedProcessedAfterBudget: number;
  /**
   * #468: rank-2 (UPCOMING/PRE_OPEN) slots reserved this cycle when the
   * budget tripped before rank 2 was reached — mirrors `purgeReserved` /
   * `listedReserved`. `min(UPCOMING_RESERVE_SLOTS, unprocessed rank-2
   * candidates at the trip point)`. Only non-zero when
   * `ENABLE_UPCOMING_DISCOVERY_RESERVATION` is on.
   */
  upcomingReserved: number;
  /**
   * #468: rank-2 candidates that WOULD have been reserved but were skipped
   * because the shared reservation deadline (same one W-136's LISTED
   * reservation uses) was already reached.
   */
  upcomingReservedSkippedByDeadline: number;
  /**
   * #468: rank-2 candidates actually processed via the post-budget-trip
   * reservation (a subset of `upcomingReserved`).
   */
  upcomingProcessedAfterBudget: number;
  /**
   * #1316: rank-2 (UPCOMING/PRE_OPEN) candidates with ZERO
   * `document_fetch_state` rows this cycle (`lastActivityAt === null` after
   * `enrichRotatingCandidates`) — i.e. never visited by `runIpo` at all.
   * Unlike `upcomingReserved` (a fixed 1-slot reservation that only fires
   * when the discovery budget trips), the first-touch pass runs BEFORE the
   * ranked walk and is bounded by the COUNT of such rows, not a slot number,
   * so N zero-row rows all get their first visit in ONE cycle instead of
   * roughly N cycles. See the first-touch pass, right before PASS 1's main
   * loop.
   */
  firstTouchReserved: number;
  /** #1316: first-touch candidates actually visited this cycle (subset of `firstTouchReserved`). */
  firstTouchProcessed: number;
  /**
   * #1316: first-touch candidates NOT reached because the pass's own
   * deadline (the wake's remaining time, `startedAt + wakeBudgetMs -
   * PURGE_RESERVE_MS`) was hit first — logged with identities
   * (signal-ownership.md R1/R6), resumed next cycle (state persisted).
   */
  firstTouchSkippedByDeadline: number;
  /**
   * Cadence D-13: CLOSED/LISTED/WITHDRAWN candidates skipped this cycle
   * because a calendar gate (Sunday/Saturday/NSE holiday) made only
   * UPCOMING/PRE_OPEN/OPEN candidates eligible for network work. 0 on an
   * ungated (normal trading day) cycle.
   */
  calendarSkipped: number;
  /** Why the gate fired this cycle, or null when it did not. */
  calendarGateReason: CalendarGateReason | null;
  /**
   * Item 7 S2 (spec §2.1, OD-19/OD-33/OD-55): true only when EVERY pass of
   * this cycle ran to completion on its own budget slice — discovery
   * (PASS 1), extraction, field-plan generation (PASS 2.5) and the
   * field-plan walk (PASS 3) — and no DUE LISTED work was deferred past the
   * per-cycle cap (round 2 of #943: only rows not yet attempted since entering
   * LISTED, or with a new document since, are due). `false` means at least one
   * pass stopped early or due work was deferred; the caller (index.ts's data-job slot) MUST NOT stamp the
   * slot finished when this is false, or a partial wake reads as a
   * complete data-job slot (independent-review HIGH finding: the caller
   * previously keyed the stamp on `budgetExhausted` — PASS 1 only — so a
   * later pass stopping silently still closed the slot).
   */
  slotComplete: boolean;
  /**
   * Item 7 S2: which pass(es) stopped this cycle short of `slotComplete`,
   * for the one-line-per-incomplete-wake log the staging proof counts
   * (signal-ownership R1/R3 — a count with no identity is not detection).
   * Empty when `slotComplete` is true.
   */
  incompletePasses: string[];
}

/**
 * #623: `extraction_blocked=N`/`extraction_failed=N` was a bare count while the
 * cause of every blocked document already sits in `documents.extraction_error`
 * (signal-ownership R1/R6 — a number is not a reading). This classifies that
 * stored reason into one of a small set of classes so the cycle summary can name
 * WHICH kind of block it is: a validator correctly refusing bad data (class 3 in
 * #623) reads very differently from a document parked after exhausting retries
 * (class 4) or a photographed PDF with no text layer (class 2). `other` is the
 * explicit fallback for a reason string that matches none of the known shapes —
 * it must never be silently misfiled into one of the named classes.
 */
export type BlockedReasonClass =
  | 'zero_rows'
  | 'no_text'
  | 'validation_refusal'
  | 'parked_after_attempts'
  | 'other';

/**
 * Classifies a `documents.extraction_error` string into a `BlockedReasonClass`.
 * Order matters: `parked_after_attempts` and `zero_rows`/`no_text` are checked
 * before the broader `validation_refusal` patterns so a retry-exhaustion message
 * that happens to mention e.g. "mismatch" is still filed under
 * `parked_after_attempts`, not `validation_refusal`.
 */
export function classifyBlockedReason(reason: string | null | undefined): BlockedReasonClass {
  if (!reason) return 'other';
  if (/blocked_after_\d+_attempts/i.test(reason)) return 'parked_after_attempts';
  if (/only \d+ investor rows?/i.test(reason)) return 'zero_rows';
  if (/no text/i.test(reason)) return 'no_text';
  if (/mismatch|disagreed|unreadable|unresolvable|mangled/i.test(reason)) return 'validation_refusal';
  return 'other';
}

/**
 * #623: one blocked document's identity + reason, collected during the F4 tally
 * loop so the cycle summary can name names instead of printing a bare count.
 */
export interface BlockedDocumentDetail {
  documentId: string;
  companyName: string;
  docType: string;
  status: 'MANUAL_REVIEW' | 'FAILED';
  reason: string | null;
  reasonClass: BlockedReasonClass;
}

const MAX_NAMES_PER_CLASS_LINE = 20;
const MAX_BLOCKED_DOCUMENTS_IN_SUMMARY = 50;

/**
 * #623: one line per reason class naming the blocked documents in it (capped),
 * plus one line per `parked_after_attempts` document naming its own reason
 * verbatim (attempts/version live inside that string already — see class 4 in
 * #623, e.g. `blocked_after_10_attempts@extract_filing.py@2026-09-03`). Returns
 * `[]` when nothing is blocked, so a clean cycle logs no extra lines at all.
 */
export function formatBlockedDocumentLines(details: BlockedDocumentDetail[]): string[] {
  if (details.length === 0) return [];

  const byClass = new Map<BlockedReasonClass, BlockedDocumentDetail[]>();
  for (const d of details) {
    const list = byClass.get(d.reasonClass) ?? [];
    list.push(d);
    byClass.set(d.reasonClass, list);
  }

  const lines: string[] = [];
  const classOrder: BlockedReasonClass[] = [
    'zero_rows',
    'no_text',
    'validation_refusal',
    'parked_after_attempts',
    'other',
  ];
  for (const cls of classOrder) {
    const group = byClass.get(cls);
    if (!group || group.length === 0) continue;
    const names = group.map((d) => `${d.companyName}(${d.docType})`);
    const shown = names.slice(0, MAX_NAMES_PER_CLASS_LINE);
    const suffix = names.length > MAX_NAMES_PER_CLASS_LINE ? ` +${names.length - MAX_NAMES_PER_CLASS_LINE} more` : '';
    lines.push(`extraction_blocked[${cls}]=${group.length}: ${shown.join(' ')}${suffix}`);
  }

  const parked = byClass.get('parked_after_attempts') ?? [];
  for (const d of parked) {
    lines.push(`extraction_blocked[parked_after_attempts] ${d.companyName}(${d.docType}): ${d.reason}`);
  }

  return lines;
}

/**
 * #623: `scraper_logs.error_message` counts-by-class suffix, e.g.
 * ` (zero_rows=8 validation_refusal=6 parked_after_attempts=2)`. Empty string
 * when nothing is blocked, so a clean cycle's errorMessage stays exactly
 * `null` (see the call site) rather than gaining a stray empty parenthesis.
 */
export function formatBlockedByClassSuffix(details: BlockedDocumentDetail[]): string {
  if (details.length === 0) return '';
  const counts = new Map<BlockedReasonClass, number>();
  for (const d of details) counts.set(d.reasonClass, (counts.get(d.reasonClass) ?? 0) + 1);
  const parts = [...counts.entries()].map(([cls, n]) => `${cls}=${n}`);
  return ` (${parts.join(' ')})`;
}

/** `ipos=4 skipped=2 found=3 not_yet=1 blocked=0 calls=5 extraction_blocked=0 extraction_failed=0` — the ledger `reason`. */
export function formatCycleReason(s: DocumentCycleSummary): string {
  return (
    `ipos=${s.ipos} skipped=${s.skipped} found=${s.found} not_yet=${s.notYetFiled} ` +
    `blocked=${s.blocked} calls=${s.networkCalls} extraction_blocked=${s.extractionBlocked} ` +
    `extraction_failed=${s.extractionFailed}${s.budgetExhausted ? ' budget=exhausted' : ''}` +
    `${s.calendarGateReason ? ` calendar_gate=${s.calendarGateReason} calendar_skipped=${s.calendarSkipped}` : ''}`
  );
}

/** Aggregate per-IPO results into the one line the ledger and audit read. */
export function summarize(
  results: IpoRunResult[],
  durationMs: number,
  budgetExhausted = false,
  extraction: { blocked: number; failed: number } = { blocked: 0, failed: 0 },
  listedInfo: {
    cap: number;
    deferred: number;
    complete?: number;
    enriched?: number;
    skippedUnenriched?: number;
    reserved?: number;
    processedAfterBudget?: number;
    reservedSkippedByDeadline?: number;
  } = { cap: 0, deferred: 0 },
  calendarInfo: { skipped: number; reason: CalendarGateReason | null } = { skipped: 0, reason: null },
  upcomingInfo: {
    reserved?: number;
    processedAfterBudget?: number;
    reservedSkippedByDeadline?: number;
  } = {},
  /**
   * Item 7 S2 (spec §2.1, OD-19/OD-33/OD-55): per-pass early-stop flags.
   * Every field defaults false/0 so existing callers (and tests) that never
   * pass this argument get `slotComplete: true` exactly when `budgetExhausted`
   * is false and `listedDeferred` is 0, which keeps this an
   * additive change to `summarize`'s public signature.
   */
  slotInfo: {
    extractionExhausted?: boolean;
    fieldPlanGenSkippedNoBudget?: boolean;
    fieldPlanGenExhausted?: boolean;
    fieldPlanWalkSkippedNoBudget?: boolean;
    fieldPlanWalkExhausted?: boolean;
  } = {},
  /**
   * #1316: first-touch pass counters — see `DocumentCycleSummary.firstTouchReserved`.
   * Added LAST (not inserted before `slotInfo`) so existing positional callers
   * of `summarize()` (document-cycle-slot-complete.test.ts et al.) keep
   * binding their 8th argument to `slotInfo`, not to this one.
   */
  firstTouchInfo: {
    reserved?: number;
    processed?: number;
    skippedByDeadline?: number;
  } = {}
): DocumentCycleSummary {
  const incompletePasses: string[] = [];
  if (budgetExhausted) incompletePasses.push('discovery');
  if (slotInfo.extractionExhausted) incompletePasses.push('extraction');
  if (slotInfo.fieldPlanGenSkippedNoBudget) incompletePasses.push('field_plan_generation_no_budget');
  if (slotInfo.fieldPlanGenExhausted) incompletePasses.push('field_plan_generation_exhausted');
  if (slotInfo.fieldPlanWalkSkippedNoBudget) incompletePasses.push('field_plan_walk_no_budget');
  if (slotInfo.fieldPlanWalkExhausted) incompletePasses.push('field_plan_walk_exhausted');
  // Round 2 of #943: LISTED deferral IS a completion condition again, because
  // `listedDeferred` now counts only LISTED IPOs with a DUE row (not yet
  // attempted since entering LISTED, or a new document seen since: OD-56,
  // OD-81). A row attempted once at LISTED is not due (planIpoCycle), so the
  // due set shrinks every wake and the slot logs complete once it is empty.
  // No other job fetches LISTED documents: the 22:00 closed-IPO job runs only
  // the §2.4 field-plan walk, which never reads a document (§6.1).
  if ((listedInfo.deferred ?? 0) > 0) incompletePasses.push('listed_deferred');
  // #1316: a first-touch row not reached before the pass's own deadline is a
  // live candidate still deferred this wake — the same completion signal
  // `listed_deferred` gives above.
  if ((firstTouchInfo.skippedByDeadline ?? 0) > 0) incompletePasses.push('first_touch_deferred');
  return {
    ipos: results.length,
    skipped: results.filter((r) => r.skipped).length,
    found: results.reduce((n, r) => n + r.found.length, 0),
    notYetFiled: results.reduce((n, r) => n + r.notYetFiled.length, 0),
    blocked: results.reduce((n, r) => n + r.blocked.length, 0),
    networkCalls: results.reduce((n, r) => n + r.networkCalls, 0),
    durationMs,
    budgetExhausted,
    extractionBlocked: extraction.blocked,
    extractionFailed: extraction.failed,
    listedCap: listedInfo.cap,
    listedDeferred: listedInfo.deferred,
    listedComplete: listedInfo.complete ?? 0,
    listedEnriched: listedInfo.enriched ?? 0,
    listedSkippedUnenriched: listedInfo.skippedUnenriched ?? 0,
    listedReserved: listedInfo.reserved ?? 0,
    listedProcessedAfterBudget: listedInfo.processedAfterBudget ?? 0,
    listedReservedSkippedByDeadline: listedInfo.reservedSkippedByDeadline ?? 0,
    upcomingReserved: upcomingInfo.reserved ?? 0,
    upcomingProcessedAfterBudget: upcomingInfo.processedAfterBudget ?? 0,
    upcomingReservedSkippedByDeadline: upcomingInfo.reservedSkippedByDeadline ?? 0,
    firstTouchReserved: firstTouchInfo.reserved ?? 0,
    firstTouchProcessed: firstTouchInfo.processed ?? 0,
    firstTouchSkippedByDeadline: firstTouchInfo.skippedByDeadline ?? 0,
    calendarSkipped: calendarInfo.skipped,
    calendarGateReason: calendarInfo.reason,
    slotComplete: incompletePasses.length === 0,
    incompletePasses,
  };
}

/**
 * What we know about the issue that makes some document types impossible (R9/F15).
 *
 * The first cut never populated this, so `notApplicableTypes` could never fire:
 * a fixed-price issue would be asked for a PRICE_BAND_AD and an anchor report
 * every 30 minutes forever, find neither, and eventually drift into BLOCKED_ALL
 * — a self-inflicted alert that would drown the real ones.
 *
 * `isFixedPrice` is derived from the band we already store: a fixed-price issue
 * has one price, so min === max (and a book-built issue never does). The BSE
 * board's `IR_FLAG_FULL` refines this inside the runner when it is fetched, but
 * that arrives after the plan is computed, so the DB-derived value is what makes
 * the FIRST cycle correct.
 */
export function deriveIssueShape(row: Record<string, unknown>): IssueShape {
  const status = String(row.status ?? '').toUpperCase();
  const min = row.price_range_min === null || row.price_range_min === undefined ? null : Number(row.price_range_min);
  const max = row.price_range_max === null || row.price_range_max === undefined ? null : Number(row.price_range_max);
  const issueType = row.issue_type === null || row.issue_type === undefined ? null : String(row.issue_type);
  // The stored issue type is authoritative when present (a collapsed book-built band must not read as
  // fixed price, a fixed-price row with a NULL or odd band must). Band equality is only the fallback.
  const isFixedPrice =
    issueType !== null
      ? issueType === 'FIXED_PRICE'
      : min !== null && max !== null && Number.isFinite(min) && Number.isFinite(max) && min > 0 && min === max;
  return {
    isFixedPrice,
    // #1298 (§2.9 "POSTPONED — not terminal, it comes back"): only WITHDRAWN stops the document
    // walk; a POSTPONED issue keeps its document plan so a relaunch RHP is still found.
    withdrawn: status === 'WITHDRAWN',
    // Item 24 (#795): the explicit offering-type guard's input. `isFixedPrice`
    // above is FALSE whenever the band is NULL, so it cannot be relied on to
    // exclude a non-IPO type from hunting a price band ad.
    offeringType: row.offering_type === null || row.offering_type === undefined
      ? null
      : String(row.offering_type),
  };
}

/**
 * W-122: default LISTED-backfill cap per cycle, when
 * `DOCUMENT_CYCLE_LISTED_CAP` is unset/blank/invalid.
 */
export const DEFAULT_LISTED_CAP = 2;

/** E1687: the never-settled backlog is enriched under listedCap * this many incomplete rows, separately from in-window LISTED rows. */
export const BACKLOG_ENRICH_FACTOR = 2;

/**
 * W-122: parse `DOCUMENT_CYCLE_LISTED_CAP` safely — a non-negative integer,
 * `0` meaning "no LISTED backfill at all this cycle". Any missing/blank/
 * non-numeric/negative value falls back to `DEFAULT_LISTED_CAP` rather than
 * producing `NaN` or a silently-unbounded cap.
 */
export function getListedCap(): number {
  const raw = process.env.DOCUMENT_CYCLE_LISTED_CAP;
  if (raw === undefined || raw.trim() === '') return DEFAULT_LISTED_CAP;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return DEFAULT_LISTED_CAP;
  return Math.trunc(n);
}

/**
 * W-135: absolute safety ceiling on how many LISTED rows
 * `enrichListedCandidates` will VISIT in one cycle, independent of the
 * `maxToEnrich` (incomplete-row) bound. Without it, a cycle where every
 * LISTED row in the backlog happens to be complete would keep visiting rows
 * forever looking for `maxToEnrich` incomplete ones, re-introducing the
 * unbounded N+1 (`store.listForIpo` per row) MAJOR-2 was meant to prevent.
 */
export const LISTED_ENRICH_VISIT_CEILING = 200;

/**
 * W-122: lifecycle urgency rank. Lower sorts first.
 *
 * OPEN and CLOSED are time-critical (an OPEN issue's PRICE_BAND_AD/anchor
 * report is only available while it is live; a CLOSED issue's Prospectus
 * becomes due the moment it leaves the board). UPCOMING is next — nothing is
 * overdue yet, ordered by how soon it opens. LISTED is backfill: real, but
 * never urgent, so it must never crowd out a live issue's budget slot again
 * (the Deepa Jewellers incident this fixes). WITHDRAWN/POSTPONED only need one
 * visit to close their rows as NOT_APPLICABLE (F15/M3) — last, always.
 */
function lifecycleRank(ipo: Pick<DiscoveryIpo, 'stage' | 'issue'>): number {
  if (ipo.issue?.withdrawn) return 4;
  switch (ipo.stage) {
    case 'OPEN':
      return 0;
    case 'CLOSED':
      return 1;
    case 'LISTED':
      return 3;
    case 'UPCOMING':
    case 'PRE_OPEN':
    default:
      return 2;
  }
}

/**
 * Sortable "YYYY-MM-DD" key for a `date`-column value that may arrive here as
 * either a `Date` instance or a date-only string, depending on the pg
 * driver's parser config — WITHOUT ever running a raw string through
 * `new Date(...)` (T-327: that parses at LOCAL midnight, then a later
 * `.toISOString()`/`.getTime()` read shifts the calendar date a day on any
 * host whose process TZ isn't UTC, e.g. prod PM2 on Asia/Kolkata — see
 * `.claude/rules/utc-naive-timestamp-normalization.md`).
 *
 * A `Date` instance is read with its UTC getters (safe: formatting an
 * already-constructed Date, not parsing a string). A string is matched for
 * its leading `YYYY-MM-DD` and returned as-is — lexical comparison on that
 * prefix is chronological order, so no numeric conversion is needed at all.
 */
function dateSortKey(value: unknown): string | null {
  if (!value) return null;
  if (value instanceof Date) {
    const y = value.getUTCFullYear();
    const m = String(value.getUTCMonth() + 1).padStart(2, '0');
    const d = String(value.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  const match = String(value).trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : null;
}

/** Present dates sort before null/unparsable ones, in either direction (nulls always last). */
function compareByDate(aDate: unknown, bDate: unknown, direction: 'asc' | 'desc'): number {
  const aKey = dateSortKey(aDate);
  const bKey = dateSortKey(bDate);
  if (aKey === null || bKey === null) {
    if (aKey === bKey) return 0;
    return aKey === null ? 1 : -1;
  }
  if (aKey === bKey) return 0;
  const cmp = aKey < bKey ? -1 : 1;
  return direction === 'asc' ? cmp : -cmp;
}

/**
 * Sortable millisecond epoch for a `lastActivityAt`-shaped value, or `null`
 * when there is nothing to compare (never touched).
 */
function activityTimeKey(value: unknown): number | null {
  if (!value) return null;
  if (value instanceof Date) {
    const t = value.getTime();
    return Number.isNaN(t) ? null : t;
  }
  const t = new Date(String(value)).getTime();
  return Number.isNaN(t) ? null : t;
}

/**
 * W-124: LISTED-tier rotation comparator — least-recently-touched first.
 *
 * `null` (never attempted this IPO's documents at all) sorts before every
 * timestamp, so a LISTED row that has NEVER been offered to `runIpo` always
 * gets first crack at the cap. Two non-null timestamps sort ascending (the
 * longer-ago one first), so a row processed this cycle — which bumps its
 * `last_attempt_at` — sinks to the back of the LISTED queue next cycle.
 */
function compareByActivity(aVal: unknown, bVal: unknown): number {
  const aTime = activityTimeKey(aVal);
  const bTime = activityTimeKey(bVal);
  if (aTime === null && bTime === null) return 0;
  if (aTime === null) return -1;
  if (bTime === null) return 1;
  return aTime - bTime;
}

/**
 * W-122/W-124: order candidates by lifecycle urgency and cap how many LISTED
 * (backfill) candidates pass 1/pass 2 get to see this cycle.
 *
 * This is the SOURCE OF TRUTH for the order (unit-tested here without a
 * database); `loadCandidateIpos`'s SQL `ORDER BY` is written to already
 * produce the same order so a slow/degraded DB round-trip is never the
 * reason a live IPO's row sits behind stale LISTED backfill, but this
 * function is what actually decides — and is what the tests exercise.
 *
 * Guarantees this function makes (W-124, replacing the W-122 comment that
 * overstated fairness — the LISTED order used to be listing-date-desc ONLY,
 * so the same most-recent rows won the cap every cycle and rows below them
 * never got a turn while they stayed incomplete):
 *
 *   1. Within OPEN/CLOSED, urgency rank always wins (unchanged from W-122).
 *   2. Within LISTED, rows ROTATE: least-recently-touched first
 *      (`lastActivityAt` ascending, `null` = never touched sorts first),
 *      tie-broken by `listingDate` descending. A LISTED row `runIpo` actually
 *      processes this cycle sinks to the back of the LISTED queue next cycle,
 *      so every LISTED row eventually gets a turn instead of the newest
 *      listings permanently starving the older ones.
 *   3. The per-cycle LISTED cap (`cap`) is charged ONLY against LISTED rows
 *      that are NOT already complete (`alreadyComplete !== true` — i.e.
 *      `planIpoCycle(...).skipIpo` is false, so `runIpo` would actually make
 *      network calls for it). A LISTED row whose documents are already
 *      FOUND/NOT_APPLICABLE/SUPERSEDED (or already attempted this data slot) costs zero
 *      network calls either way, so it is never charged against the cap —
 *      and (W-124 round 2, MAJOR-1) it never enters `candidates` at all; it
 *      is counted in the returned `listedComplete` instead, so PASS 1/2 and
 *      the F4 extraction tally never spend a DB round trip on it.
 *   4. The cap NEVER removes OPEN/CLOSED/UPCOMING/WITHDRAWN/POSTPONED
 *      candidates — only an incomplete LISTED candidate is ever deferred.
 *   5. Reserving a slot for the WITHDRAWN/POSTPONED purge path against the
 *      wall-clock discovery budget is `runDocumentCycle`'s job (this
 *      function has no budget concept) — see the purge-reservation comment
 *      there.
 */
export function orderAndCapCandidates(
  candidates: DiscoveryIpo[],
  cap: number
): { candidates: DiscoveryIpo[]; listedDeferred: number; listedComplete: number } {
  const safeCap = Number.isFinite(cap) && cap >= 0 ? Math.trunc(cap) : DEFAULT_LISTED_CAP;

  const ordered = candidates
    .map((c, idx) => ({ c, idx }))
    .sort((a, b) => {
      const ra = lifecycleRank(a.c);
      const rb = lifecycleRank(b.c);
      if (ra !== rb) return ra - rb;
      if (ra === 2) {
        // MAJOR-1 (#468 round 2): mirror rank 3's rotation key so the single
        // reserved slot (`UPCOMING_RESERVE_SLOTS`) advances across cycles
        // instead of the same soonest-opening row winning it forever. A row
        // the reservation actually processes bumps its `lastActivityAt`
        // (`enrichRotatingCandidates`), so it rotates behind every other
        // still-untouched rank-2 row on the next cycle — exactly the
        // guarantee rank 3 already has (see `compareByActivity`'s comment).
        const byActivity = compareByActivity(a.c.lastActivityAt, b.c.lastActivityAt);
        if (byActivity !== 0) return byActivity;
        // MINOR-2: now only a tie-break among equally-rotated (usually both
        // never-touched) rows, not the primary key — see this function's
        // MINOR-2 note below for why a NULLS-FIRST special case here is not
        // needed on top of the rotation key.
        const byOpenDate = compareByDate(a.c.openDate, b.c.openDate, 'asc');
        if (byOpenDate !== 0) return byOpenDate;
      } else if (ra === 3) {
        // E1687: in-window LISTED rows first, the never-settled backlog behind them, so the backlog only takes
        // cap slots no in-window row needs.
        if ((a.c.backlog === true) !== (b.c.backlog === true)) return a.c.backlog === true ? 1 : -1;
        const byActivity = compareByActivity(a.c.lastActivityAt, b.c.lastActivityAt);
        if (byActivity !== 0) return byActivity;
        const byListingDate = compareByDate(a.c.listingDate, b.c.listingDate, 'desc');
        if (byListingDate !== 0) return byListingDate;
      }
      // Stable tie-break so the order never reshuffles cycle to cycle for
      // candidates with the same rank and date.
      const byId = a.c.id.localeCompare(b.c.id);
      return byId !== 0 ? byId : a.idx - b.idx;
    })
    .map((x) => x.c);

  let listedSeen = 0;
  let listedDeferred = 0;
  let listedComplete = 0;
  const capped: DiscoveryIpo[] = [];
  for (const c of ordered) {
    if (lifecycleRank(c) === 3) {
      // W-124 round 2 (MAJOR-1): a LISTED row with nothing due this cycle
      // costs zero network calls, and (unlike the round-1 fix) it does not
      // even enter `candidates` any more — there is no work for PASS 1, PASS
      // 2, or the F4 tally to do for it, so counting it here (never charging
      // it against the cap) is a CONSEQUENCE of skipping it, not a reason to
      // pass it through.
      if (c.alreadyComplete === true) {
        listedComplete++;
        continue;
      }
      if (listedSeen < safeCap) {
        capped.push(c);
        listedSeen++;
      } else {
        listedDeferred++;
      }
    } else if (lifecycleRank(c) === 2) {
      // MAJOR-1 (#468 round 2): mirror the LISTED alreadyComplete drop above
      // — a rank-2 row with nothing left to do (FOUND/NOT_APPLICABLE/
      // SUPERSEDED, or every open row already attempted this data slot) costs zero
      // network calls, so letting it hold the single reserved slot forever
      // purely because it opens soonest would defeat the rotation fix above.
      // Unlike LISTED there is NO cap here (rule 4: the cap never removes
      // OPEN/CLOSED/UPCOMING/WITHDRAWN/POSTPONED candidates) — this is
      // purely the "nothing to do" drop, not a capacity limit, so every
      // rank-2 row with real work due still enters `candidates`.
      if (c.alreadyComplete !== true) {
        capped.push(c);
      }
    } else {
      capped.push(c);
    }
  }
  return { candidates: capped, listedDeferred, listedComplete };
}

/**
 * W-124: enrich each LISTED candidate with the two facts `orderAndCapCandidates`
 * needs that no plain `ipos` row carries — its rotation timestamp and whether
 * it is already complete — then decide `alreadyComplete` (no `runIpo` call for
 * it can cost a network request either way, so it must never spend a cap slot).
 *
 * `lastActivityAt` is the newest `document_fetch_state.last_attempt_at` across
 * the IPO's doc-type rows (the persisted per-IPO fetch state the cycle already
 * keeps). When the IPO has no fetch-state rows with an attempt yet at all
 * (`store.listForIpo` returns none, or every row's `last_attempt_at` is null —
 * e.g. a LISTED row whose doc-type rows were only ever created, never
 * attempted), that is NOT "never touched": it falls back to the newest
 * `documents.updated_at` for the IPO as a proxy (`lastActivityIsProxy: true`)
 * so a row this cycle actually fetched something for still rotates behind one
 * that genuinely has nothing on file. Only `null` (no fetch-state attempts AND
 * no documents at all) means "never touched".
 *
 * Runs ONLY over LISTED candidates (bounded by the live window already
 * applied above) — OPEN/CLOSED/UPCOMING/WITHDRAWN/POSTPONED never rotate or
 * cap, so enriching them would be pure waste.
 *
 * W-124 round 2 (MAJOR-2): also bounded to at most `maxToEnrich` LISTED
 * candidates (`listedCap * 4` — see `loadCandidateIpos`) rather than every
 * LISTED row in the live window. Each LISTED row costs 1-2 remote DB round
 * trips here (`store.listForIpo` + a `documents.findByIPO` fallback), run
 * BEFORE the discovery budget clock even starts; the per-cycle cap only ever
 * admits `cap` incomplete LISTED rows anyway, so scanning far more than
 * `cap` gives the rotation enough margin to find `cap` eligible rows without
 * paying an unbounded N+1 for a backlog the cap could never use in one
 * cycle.
 *
 * W-135: `maxToEnrich` counts only INCOMPLETE rows (`plan.skipIpo === false`)
 * — a row this function finds already complete is still enriched (so
 * `listedComplete` stays accurate) but does NOT consume the bound. Round-2's
 * original "stop at maxToEnrich visited" let the newest LISTED rows fill the
 * whole bound forever once THEY became complete, starving every older LISTED
 * row behind them of enrichment (and therefore of a cap slot) for as long as
 * they stayed in the live window — seen live on the 2026-09-04 staging soak
 * (`listedEnriched 8, listedComplete 0` every cycle, 9 older rows stuck at
 * `listedSkippedUnenriched`). An absolute `LISTED_ENRICH_VISIT_CEILING` still
 * bounds total rows VISITED, so a backlog that happens to be entirely
 * complete cannot re-introduce an unbounded N+1 while searching for
 * incomplete rows that do not exist. `candidates` is already ordered
 * lifecycle-rank-first then (within LISTED) listing-date-desc — the SQL's own
 * order — so iterating in place enriches that "listing_date desc then id"
 * prefix up to whichever bound is hit first. LISTED rows never visited are
 * left un-enriched; the caller drops them from `candidates` entirely (counted
 * as `listedSkippedUnenriched`) since their rotation/completeness is unknown.
 *
 * Also stores the computed `CyclePlan` on `c.precomputedPlan` (MAJOR-2) so
 * `runIpo` does not run `planIpoCycle` a second time for the same rows.
 */
/**
 * MAJOR-1 (#468 round 2): generalized from the LISTED-only `enrichListedCandidates`
 * so rank-2 (UPCOMING/PRE_OPEN) candidates can be given the SAME rotation
 * timestamp + already-complete decision that rank-3 (LISTED) already has,
 * rather than a parallel implementation. `stages` selects which candidates
 * this call enriches; `maxToEnrich === Infinity` (rank 2's call, below)
 * disables the incomplete-count bound entirely — rank 2 is the live,
 * time-sensitive tier (never a backlog to ration like LISTED, per
 * `lifecycleRank`'s doc comment), so every rank-2 row in the live window is
 * enriched, not just the first N incomplete ones.
 *
 * LISTED's call site is unchanged in every observable way: `stages: {LISTED}`
 * and the same `listedCap * 4` bound reproduce the exact behavior
 * `enrichListedCandidates` had before this generalization.
 */
async function enrichRotatingCandidates(
  candidates: DiscoveryIpo[],
  deps: {
    store: Pick<DocumentFetchStateRepository, 'listForIpo'>;
    documents: Pick<DocumentRepository, 'findByIPO'>;
  },
  stages: ReadonlySet<string>,
  maxToEnrich: number,
  include: (c: DiscoveryIpo) => boolean = () => true
): Promise<{ enriched: number }> {
  let enriched = 0; // total rows VISITED (complete + incomplete) — the return value
  let incompleteSeen = 0; // rows that actually consume the maxToEnrich bound
  const visitCeiling = Number.isFinite(maxToEnrich)
    ? Math.max(maxToEnrich, LISTED_ENRICH_VISIT_CEILING)
    : Infinity;
  for (const c of candidates) {
    if (!stages.has(c.stage)) continue;
    if (!include(c)) continue;
    if (incompleteSeen >= maxToEnrich) break;
    if (enriched >= visitCeiling) break;

    const persisted = await deps.store.listForIpo(c.id);
    const rows = persisted.map(toStateRow);

    let lastAttemptAt: Date | null = null;
    for (const row of rows) {
      const at = row.lastAttemptAt;
      if (at && (!lastAttemptAt || at.getTime() > lastAttemptAt.getTime())) {
        lastAttemptAt = at;
      }
    }

    if (lastAttemptAt) {
      c.lastActivityAt = lastAttemptAt;
      c.lastActivityIsProxy = false;
    } else {
      let proxy: Date | null = null;
      try {
        for (const d of await deps.documents.findByIPO(c.id)) {
          const at = (d as { updatedAt?: Date | null }).updatedAt ?? null;
          if (at && (!proxy || at.getTime() > proxy.getTime())) proxy = at;
        }
      } catch (error) {
        // Non-fatal: without the proxy this row is simply treated as "never
        // touched" (sorts first), which is the safe default, not a crash.
        logger.warn(
          { ipoId: c.id, error: error instanceof Error ? error.message : String(error) },
          'W-124: could not load documents.updated_at proxy for LISTED rotation (non-fatal)'
        );
      }
      c.lastActivityAt = proxy;
      c.lastActivityIsProxy = proxy !== null;
    }

    const bseNumberHeld = c.bseIpoNo != null;
    const { sebiListsFinal } = c;
    let plan = planIpoCycle({ stage: c.stage, rows, issue: c.issue, options: { bseNumberHeld, sebiListsFinal } });

    // Round 2 of #943 (OD-81 event 2): a LISTED row already attempted at
    // LISTED is due again only when a document for the IPO was first seen after
    // its last attempt. Read `documents.uploaded_at` ONLY when that is the one
    // thing keeping an open row out of the plan, so a LISTED IPO with nothing
    // open still costs no extra DB round trip (W-124 round 2, MAJOR-1).
    const heldByListedOnce =
      c.stage === 'LISTED' &&
      (plan.skipIpo || sebiListsFinal === true) &&
      rows.some((r) => OPEN_STATES.includes(r.state) && r.attemptedAtStage === 'LISTED');
    if (heldByListedOnce) {
      let newestDocumentSeenAt: Date | null = null;
      try {
        for (const d of await deps.documents.findByIPO(c.id)) {
          const at = (d as { uploadedAt?: Date | null }).uploadedAt ?? null;
          if (at && (!newestDocumentSeenAt || at.getTime() > newestDocumentSeenAt.getTime())) {
            newestDocumentSeenAt = at;
          }
        }
      } catch (error) {
        // Non-fatal: no new-document event is seen this wake; the next wake reads again.
        logger.warn(
          { ipoId: c.id, error: error instanceof Error ? error.message : String(error) },
          'Round 2: could not load documents.uploaded_at for the LISTED new-document check (non-fatal)'
        );
      }
      if (newestDocumentSeenAt) {
        plan = planIpoCycle({ stage: c.stage, rows, issue: c.issue, options: { newestDocumentSeenAt, bseNumberHeld, sebiListsFinal } });
      }
    }
    c.alreadyComplete = plan.skipIpo;
    c.precomputedPlan = plan;
    enriched++;
    if (!plan.skipIpo) incompleteSeen++;
  }
  return { enriched };
}

/**
 * W-153: candidate IPOs query, with the LISTED-tier order now rotation-aware.
 *
 * Root cause (W-144): `enrichListedCandidates` bounds its scan to
 * `listedCap * 4` INCOMPLETE LISTED rows (W-135) — a hard requirement, kept
 * exactly as-is here. Before this fix, the rows it scanned were whichever
 * ones this query's `ORDER BY` happened to put first — `listing_date DESC`,
 * a fixed, never-changing order. When more than `listedCap * 4` LISTED rows
 * are simultaneously incomplete, that scan visits the SAME newest-by-listing-
 * date rows every cycle forever; anything past the bound is silently dropped
 * as `listedSkippedUnenriched` and never gets a turn.
 *
 * Fix: a LEFT JOIN aggregates each ipo's most recent
 * `document_fetch_state.last_attempt_at`, and the LISTED tier now orders by
 * that value ASCENDING with NULLS FIRST — a LISTED row that has never been
 * attempted (no fetch-state rows at all) sorts first, exactly the same
 * "never touched wins the turn" rule `orderAndCapCandidates`'s comparator
 * already applies once a row IS scanned (W-124). `listing_date DESC` is now
 * only the tie-break for two rows with the same last-activity value (both
 * never touched, or touched in the same cycle) — it no longer decides which
 * rows are even reachable. The JOIN is a single aggregate over
 * `document_fetch_state`, computed once per cycle by Postgres, not an N+1 —
 * it costs nothing extra over the previous single-table query.
 *
 * `enrichListedCandidates` itself is UNCHANGED: it still scans the incoming
 * array in order up to the same `listedCap * 4` bound. What changed is which
 * rows arrive in that first `listedCap * 4` slice.
 */
export const CANDIDATE_IPOS_SQL = `
    SELECT i.id, i.company_name, i.slug, i.symbol, i.segment, i.status, i.price_range_min,
           i.price_range_max, i.open_date, i.listing_date, i.close_date, i.cin, i.bse_ipo_no,
           (i.postponed_at + interval '330 minutes')::date::text AS postponed_day,
           ${TRADED_DAY_SQL} AS traded_day,
           i.company_website, i.verifier_url, i.lead_managers, i.listing_exchanges,
           i.offering_type,
           -- E-fl-fixedprice-board-shape: the authoritative fixed-price signal (exchange / Chittorgarh issue type),
           -- so an issue stored with a NULL or unequal band is still recognised.
           (SELECT d.issue_type::text FROM ipo_details d WHERE d.ipo_id = i.id) AS issue_type,
           -- Item 24 (#795): the second pre-open signal. A HELD RHP only —
           -- a row still being hunted (WANTED/NOT_YET_FILED/...) says nothing
           -- about whether the issuer has filed, so it must not promote.
           EXISTS(
             SELECT 1 FROM document_fetch_state r
              WHERE r.ipo_id = i.id
                AND r.doc_type = 'RHP'
                AND r.state IN (${heldStatesSqlList()})
           ) AS has_rhp_on_file,
           -- E1687: no document and no SETTLED fetch outcome. A retired row, or a link to a third-party IPO
           -- site (never shown to a reader, E-offer-doc-official-copy), is not a document we hold. A rotation stamp (WANTED, attempts 0, no stage), a
           -- chain_incomplete visit (WANTED, no stage) and an all-sources failure (BLOCKED_ALL) do not settle a row.
           (NOT EXISTS (SELECT 1 FROM documents dx WHERE dx.ipo_id = i.id
                          AND dx.is_active IS NOT FALSE AND dx.url !~* '${THIRD_PARTY_URL_PATTERN}')
            AND NOT EXISTS (
              SELECT 1 FROM document_fetch_state sx
               WHERE sx.ipo_id = i.id
                 AND sx.attempted_at_stage IS NOT NULL
                 AND sx.state::text NOT IN ('WANTED', 'BLOCKED_ALL')
            )) AS never_settled,
           -- OD-313: the row holds its BSE number, an offer document is still open and its last visit never got
           -- BSE's detail record (same lines as chainBseUnanswered), and no official copy is held.
           (i.bse_ipo_no IS NOT NULL AND EXISTS (
              SELECT 1 FROM document_fetch_state su,
                     jsonb_array_elements(CASE WHEN jsonb_typeof(su.last_attempt::jsonb) = 'array'
                                               THEN su.last_attempt::jsonb ELSE '[]'::jsonb END) la
               WHERE su.ipo_id = i.id
                 AND su.doc_type::text IN ('RHP', 'PROSPECTUS')
                 AND su.state::text IN (${OPEN_STATES.map((s) => `'${s}'`).join(', ')})
                 AND ((la->>'source' = 'BSE' AND la->>'outcome' IN ('not_on_board', 'board_unavailable'))
                   OR (la->>'source' = 'CHAIN' AND la->>'outcome' LIKE 'bse_unanswered: %')))
            AND NOT EXISTS (SELECT 1 FROM documents du WHERE du.ipo_id = i.id AND du.type::text IN ('RHP', 'PROSPECTUS')
                  AND du.is_active IS NOT FALSE AND du.url !~* '${THIRD_PARTY_URL_PATTERN}')) AS bse_unasked,
           -- OD-351: a current listed IPO holding no official prospectus; SEBI's list may name it.
           (i.status = 'LISTED' AND i.listing_date >= CURRENT_DATE - ${SEBI_FINAL_LISTED_DAYS}
            AND NOT EXISTS (SELECT 1 FROM documents dp WHERE dp.ipo_id = i.id AND dp.type::text = 'PROSPECTUS'
                  AND dp.is_active IS NOT FALSE AND dp.url !~* '${THIRD_PARTY_URL_PATTERN}')) AS lacks_final
      FROM ipos i
      LEFT JOIN (
        SELECT ipo_id, MAX(last_attempt_at) AS last_activity
          FROM document_fetch_state
         GROUP BY ipo_id
      ) dfs ON dfs.ipo_id = i.id
     WHERE i.offering_type = 'IPO'
       AND i.hidden_at IS NULL -- §9.2 item 23: the scraper stops walking a hidden row
       AND i.status IN ('UPCOMING', 'OPEN', 'CLOSED', 'LISTED', 'WITHDRAWN', 'POSTPONED')
     ORDER BY
       CASE
         WHEN upper(i.status::text) = 'WITHDRAWN' THEN 4
         WHEN upper(i.status::text) = 'OPEN' THEN 0
         WHEN upper(i.status::text) = 'CLOSED' THEN 1
         WHEN upper(i.status::text) = 'LISTED' THEN 3
         ELSE 2
       END,
       -- E1687: a LISTED row outside the live window (the never-settled backlog) sorts behind every in-window
       -- LISTED row, so the backlog can never push a newly listed IPO out of the enrichment bound. The exact window
       -- decision stays in isDiscoveryCandidate; this key only orders.
       CASE WHEN upper(i.status::text) = 'LISTED'
             AND (i.listing_date IS NULL OR i.listing_date < CURRENT_DATE - ${LIVE_WINDOW_DAYS_AFTER_LISTING})
            THEN 1 ELSE 0 END,
       -- W-153: LISTED rotation order -- least-recently-touched first (NULL =
       -- never touched sorts first), listing_date DESC only breaks ties.
       -- The app layer (enrichRotatingCandidates/orderAndCapCandidates --
       -- enrichRotatingCandidates now also drives rank 2's UPCOMING/PRE_OPEN
       -- rotation, not just LISTED) remains the source of truth once a
       -- row's real fetch-state rows are read; this ordering only decides
       -- which rows are reachable within the W-135 enrichment bound.
       CASE WHEN upper(i.status::text) = 'LISTED' THEN dfs.last_activity END ASC NULLS FIRST,
       CASE WHEN upper(i.status::text) = 'LISTED' THEN i.listing_date END DESC NULLS LAST,
       CASE WHEN upper(i.status::text) NOT IN ('LISTED', 'OPEN', 'CLOSED', 'WITHDRAWN', 'POSTPONED')
            THEN i.open_date END ASC NULLS LAST,
       i.id
`;

/**
 * E-fl-plan: the IPOs the field-plan walk (PASS 3) must visit that the DOCUMENT worklist left out. PASS 1 drops
 * an IPO with no document work and caps LISTED ones (`listedCap`); neither says anything about missing fields, so
 * a newly listed or document-complete IPO was not asked for days (prod 23 Dec 2026: 757 plan rows unclaimed).
 * Least recently walked first, so a walk cut by its budget reaches everyone over the next wakes.
 */
export const FIELD_WALK_WINDOW_SQL = `
    /* field-walk-window */
    SELECT i.id, i.slug, i.status, i.listing_date
      FROM ipos i
      LEFT JOIN (
        SELECT ipo_id, MAX(last_attempt_at) AS last_walked
          FROM ipo_field_plan
         GROUP BY ipo_id
      ) p ON p.ipo_id = i.id
     WHERE i.offering_type = 'IPO'
       AND i.hidden_at IS NULL
       AND (i.status IN ('UPCOMING', 'OPEN', 'CLOSED')
            OR (i.status = 'LISTED' AND i.listing_date >= CURRENT_DATE - ${LIVE_WINDOW_DAYS_AFTER_LISTING + 1}))
     ORDER BY p.last_walked ASC NULLS FIRST, i.id
`;

export async function loadFieldWalkRemainder(
  alreadyListed: ReadonlySet<string>,
  calendarGated: boolean
): Promise<Array<{ id: string; slug: string | null }>> {
  const result = await db.execute(sql.raw(FIELD_WALK_WINDOW_SQL));
  const rows = ((result as unknown as { rows?: Record<string, unknown>[] }).rows ?? []) as Record<string, unknown>[];
  return rows
    .filter((r) => !alreadyListed.has(String(r.id)))
    .filter((r) => {
      const status = String(r.status ?? '').toUpperCase();
      // Cadence D-13: a calendar-gated wake asks only issues still moving toward listing.
      if (calendarGated) return status === 'UPCOMING' || status === 'OPEN';
      return isInLiveWindow({ status, listingDate: (r.listing_date as Date | string | null) ?? null });
    })
    .map((r) => ({ id: String(r.id), slug: (r.slug as string | null) ?? null }));
}

/** Candidate IPOs: live-window only (R10 — history is WP F's job, not the cycle's). */
export async function loadCandidateIpos(deps: {
  store: Pick<DocumentFetchStateRepository, 'listForIpo'>;
  documents: Pick<DocumentRepository, 'findByIPO'>;
  /** OD-351: which of the current listed IPOs without a prospectus SEBI's list names. Absent = none. */
  sebiNamed?: (missing: MissingFinal[]) => Promise<Set<string>>;
}): Promise<{
  candidates: DiscoveryIpo[];
  listedCap: number;
  listedDeferred: number;
  listedComplete: number;
  listedEnriched: number;
  listedSkippedUnenriched: number;
}> {
  const result = await db.execute(sql.raw(CANDIDATE_IPOS_SQL));
  const rows = ((result as unknown as { rows?: Record<string, unknown>[] }).rows ?? []) as Record<
    string,
    unknown
  >[];

  const sebiNamed =
    (await deps.sebiNamed?.(
      rows
        .filter((r) => r.lacks_final === true)
        .map((r) => ({ id: String(r.id), companyName: String(r.company_name ?? '') }))
    )) ?? new Set<string>();

  const todayIst = istDayIso();
  const candidates: DiscoveryIpo[] = rows
    .filter((r) => {
      // D292: its files are removed, so nothing is fetched, re-fetched or demoted for it.
      const closed = closedRemovalVerdict({
        closeDate: r.close_date as Date | string | null,
        openDate: r.open_date as Date | string | null,
        status: r.status as string | null,
        postponedDay: r.postponed_day as string | null,
        listingDate: r.listing_date as Date | string | null,
        tradedDay: r.traded_day as string | null,
        todayIst,
      });
      if (closed === 'remove') return false;
      // A WITHDRAWN issue is outside the live window but must still be visited once, to close its
      // open rows as NOT_APPLICABLE (F15/M3). A POSTPONED one stays in scope (§2.9, #1298): its
      // relaunch filing is still to come.
      const status = String(r.status ?? '').toUpperCase();
      if (status === 'WITHDRAWN' || status === 'POSTPONED') return true;
      if (sebiNamed.has(String(r.id))) return true;
      return isDiscoveryCandidate({
        status: r.status as string | null,
        listingDate: (r.listing_date as Date | null) ?? null,
        neverSettled: r.never_settled === true,
        bseIpoNo: r.bse_ipo_no === null || r.bse_ipo_no === undefined ? null : Number(r.bse_ipo_no),
        symbol: (r.symbol as string | null) ?? null,
        listingExchanges: (r.listing_exchanges as string[] | null) ?? null,
        bseUnasked: r.bse_unasked === true,
      });
    })
    .map((r) => ({
      // E1687: admitted only by the never-settled clause (outside the live window): sorts behind every in-window
      // LISTED row and is enriched under its own bound.
      backlog:
        String(r.status ?? '').toUpperCase() === 'LISTED' &&
        !isInLiveWindow({ status: r.status as string | null, listingDate: (r.listing_date as Date | null) ?? null }),
      id: String(r.id),
      sebiListsFinal: sebiNamed.has(String(r.id)),
      companyName: String(r.company_name ?? ''),
      slug: (r.slug as string | null) ?? null,
      symbol: (r.symbol as string | null) ?? null,
      segment: (r.segment as string | null) ?? null,
      // Item 24 (#795): promotion now rests on open_date / a held RHP /
      // offering_type — facts this pipeline cannot suppress — and no longer on
      // the price band, which is the OUTPUT of the document the stage gates.
      stage: deriveLifecycleStage({
        id: String(r.id),
        companyName: String(r.company_name ?? ''),
        status: r.status as string | null,
        priceRangeMin: (r.price_range_min as string | null) ?? null,
        openDate: (r.open_date as Date | string | null) ?? null,
        hasRhpOnFile: r.has_rhp_on_file === true,
        offeringType: (r.offering_type as string | null) ?? null,
        // Item 24 round 2 (M1): the rule's final clause - an issue with no usable
        // promotion signal must be VISIBLE, never silently stalled - shipped in
        // round 1 with ZERO production callers, so in production it was still
        // silently stalled. Wired to the real logger here, at the live call site.
        // WARN, not INFO: a live issue whose stage can never advance means no
        // pre-open document will ever be fetched for it, which is the class of
        // defect this whole change exists to remove.
      }, {
        onUnresolved: (report) =>
          logger.warn(
            { ipoId: report.id, companyName: report.companyName, reason: report.reason },
            '[document-cycle] UPCOMING issue has no usable promotion signal - its stage cannot advance (item 24 #795)'
          ),
      }),
      bseIpoNo: r.bse_ipo_no === null || r.bse_ipo_no === undefined ? null : Number(r.bse_ipo_no),
      companyWebsite: (r.company_website as string | null) ?? null,
      // T-403 r5 (3): validated on the READ, not only on the write. The column
      // is reachable by a backfill, an admin edit or a future scraper, and the
      // verifier rung fetches whatever is in it.
      verifierUrl: isVerifierUrl(r.verifier_url as string | null)
        ? String(r.verifier_url).trim()
        : null,
      // T-503: read only so `recordDiscoveredLeadManagers` can decide
      // write-once without a second query per IPO — the runner itself never
      // reads it.
      leadManagers: Array.isArray(r.lead_managers) ? (r.lead_managers as string[]) : null,
      // Item 5 slice s4: carried only so the field-plan generator can
      // resolve this IPO's own type key — the runner itself never reads it.
      listingExchanges: Array.isArray(r.listing_exchanges)
        ? (r.listing_exchanges as ('NSE' | 'BSE')[])
        : null,
      issue: deriveIssueShape(r),
      // W-122: carried only to drive the urgency ordering below; the runner
      // itself never reads these two fields.
      openDate: (r.open_date as Date | string | null) ?? null,
      listingDate: (r.listing_date as Date | string | null) ?? null,
      // PR #1464 fix round 1: the identity binding of SEBI/company-rung documents reads these.
      closeDate: (r.close_date as Date | string | null) ?? null,
      cin: (r.cin as string | null) ?? null,
    }));

  // W-124: LISTED-only enrichment (rotation timestamp + already-complete),
  // BEFORE ordering/capping — see `enrichRotatingCandidates`. W-124 round 2
  // (MAJOR-2): bounded to `listedCap * 4` LISTED rows so the N+1 enrichment
  // loop cannot outgrow the backlog before the discovery budget even starts.
  const listedCap = getListedCap();
  const { enriched: inWindowEnriched } = await enrichRotatingCandidates(
    candidates,
    deps,
    new Set(['LISTED']),
    listedCap * 4,
    (c) => c.backlog !== true
  );
  // E1687: the never-settled backlog has its own, smaller bound and its own call, so it can never consume the
  // in-window bound above and no in-window LISTED row is dropped as unenriched because of it. The two sets are
  // disjoint, so no row is enriched twice.
  const { enriched: backlogEnriched } = await enrichRotatingCandidates(
    candidates,
    deps,
    new Set(['LISTED']),
    listedCap * BACKLOG_ENRICH_FACTOR,
    (c) => c.backlog === true
  );
  const listedEnriched = inWindowEnriched + backlogEnriched;

  // MAJOR-1 (#468 round 2): the SAME enrichment for rank 2 (UPCOMING/PRE_OPEN)
  // — mirrors the LISTED call directly above rather than a parallel
  // implementation. `Infinity` here is LOAD-BEARING FOR CORRECTNESS, not a
  // rationing choice like the LISTED cap above. `CANDIDATE_IPOS_SQL` orders
  // rank 2 by `open_date ASC` only (`dfs.last_activity` is applied to LISTED
  // alone) — it does NOT know about the rotation key the app layer computes
  // to pick which starved row goes first (see the rank-2 sort near the top
  // of this file). SQL order and app-layer rotation order therefore
  // disagree, and that disagreement is harmless ONLY because every rank-2
  // row gets enriched and re-sorted in memory regardless of where SQL put
  // it. A finite bound would silently reintroduce the #468 starvation: rows
  // SQL happens to sort late would never reach the in-memory rotation at
  // all, no matter how starved they are. This is guarded, not just
  // documented — bounding this call to `1` turns two tests in
  // document-cycle-passes.test.ts / document-cycle-listed-order.test.ts red,
  // so do not "optimise" this to a finite number without reading why first.
  await enrichRotatingCandidates(candidates, deps, RANK2_STAGES, Infinity);

  // MAJOR-2: a LISTED row past the enrichment bound has no rotation
  // timestamp and no `alreadyComplete`/`precomputedPlan` decision — offering
  // it to `orderAndCapCandidates` un-enriched would either wrongly consume a
  // cap slot or wrongly skip it, so it is dropped from `candidates` entirely
  // (deferred whole, same as a capped-out row) and counted separately. Rank 2
  // has no such bound (enriched with `Infinity` above), so every rank-2 row
  // reaching here already has an `alreadyComplete` decision and this filter
  // is a no-op for it.
  let listedSkippedUnenriched = 0;
  const boundedCandidates = candidates.filter((c) => {
    if (c.stage !== 'LISTED') return true;
    if (c.alreadyComplete !== undefined) return true;
    listedSkippedUnenriched++;
    return false;
  });

  const {
    candidates: ordered,
    listedDeferred,
    listedComplete,
  } = orderAndCapCandidates(boundedCandidates, listedCap);
  // E1687: the consumer of the never-settled clause. Counts of backlog rows admitted by the SQL filter, enriched,
  // and kept after the cap, so the staging proof reads the drain without a database query.
  const backlogAdmitted = candidates.filter((c) => c.backlog === true).length;
  if (backlogAdmitted > 0) {
    logger.info(
      {
        backlogAdmitted,
        backlogEnriched,
        backlogKept: ordered.filter((c) => c.backlog === true).length,
        backlogUnenrichedDropped: boundedCandidates.length === candidates.length ? 0 : candidates.filter((c) => c.backlog === true && c.alreadyComplete === undefined).length,
      },
      '[document-cycle] never-settled LISTED backlog (E1687)'
    );
  }
  return { candidates: ordered, listedCap, listedDeferred, listedComplete, listedEnriched, listedSkippedUnenriched };
}

/** The minimal shape PASS 2 (extraction) needs for one candidate IPO. */
export interface ExtractionOnlyCandidate {
  id: string;
  companyName: string;
  slug: string | null;
  segment: string | null;
  /**
   * The OLDEST eligible document's `uploaded_at` for this IPO — the ordering
   * key `capExtractionOnlyCandidates` sorts by (oldest first). Only set for
   * rows produced by `selectExtractionOnlyCandidates`/`loadExtractionOnlyCandidateIpos`;
   * a plain live-window `DiscoveryIpo` carries none, which is fine — it is
   * never passed through the cap (PASS 2's live-window candidates are
   * uncapped, only the additive extraction-only set is).
   */
  oldestEligibleDocumentAt?: Date;
}

/** The one documents-row shape `selectExtractionOnlyCandidates` reads. */
export interface StoredDocumentForExtractionCandidacy {
  ipoId: string;
  type: string;
  extractionStatus: string | null;
  purgedUnread: boolean;
  /** When this document was fetched — the age `capExtractionOnlyCandidates` orders by. */
  uploadedAt?: Date;
  /** nse-ratios-advert.ts: the stored file is named by this when `type` is the type it is read as. */
  storedType?: string;
  /**
   * F-158/OD-98 recurrence (measured on staging 2026-09-25): a PENDING,
   * purged_unread=false row is not necessarily a STORED file — 89 of 92 such
   * rows on staging are discovered links never downloaded (no sha256, no file
   * on disk). Without this field an extraction-only candidate could be a row
   * `selectPendingFilings` (filing-auto-persist.ts) will immediately skip for
   * "no sha256" / "no stored file", permanently head-of-line-blocking the cap
   * ahead of the documents that ARE stored (the skyways-air-services-ltd
   * class). `null`/`undefined` means "no hash on the row" — never a candidate.
   */
  sha256?: string | null;
}

/**
 * F-158/OD-90 follow-up, owner delegation 2026-09-24 (see docs/design/
 * data-sourcing-pull-model.md OD-98): the EXTRACTION pass (PASS 2) must pick
 * up a stored, never-read document — extraction_status PENDING, type
 * extractable, purged_unread=false — even when its IPO is OUTSIDE the live
 * window `loadCandidateIpos` gates discovery/fetching on. Discovery and
 * fetching stay live-window only (OD-56: a LISTED document is attempted once,
 * and again only for a new document; OD-65: no re-read of an already-read
 * document) — this only widens which IPOs PASS 2 (extraction) considers, so a
 * document already sitting on disk with nothing left to fetch is not
 * stranded once its IPO leaves the live window (the Skyways class, F-158).
 *
 * Pure, so "a PENDING extractable document makes its IPO a candidate, an
 * ADDENDUM (non-extractable) PENDING row does not, and an IPO with no such
 * document is not a candidate" is testable without a database.
 * `alreadyCandidateIds` excludes an IPO PASS 1 already selected — PASS 2
 * already iterates `candidates` first, so this set is additive, never a
 * second dispatch of the same IPO.
 */
export function selectExtractionOnlyCandidates(
  ipos: ExtractionOnlyCandidate[],
  documentsByIpoId: ReadonlyMap<string, StoredDocumentForExtractionCandidacy[]>,
  alreadyCandidateIds: ReadonlySet<string>,
  options: {
    storeDir?: string;
    /** Injectable for tests — same shape `hasStoredFile` reads (M7's file-demotion check). */
    hasStoredFile?: (ipoId: string, docType: string, storeDir: string, sha256?: string | null) => boolean;
  } = {}
): ExtractionOnlyCandidate[] {
  const storeDir = options.storeDir ?? getStoreDir();
  const fileExists = options.hasStoredFile ?? hasStoredFile;
  const result: ExtractionOnlyCandidate[] = [];
  for (const ipo of ipos) {
    if (alreadyCandidateIds.has(ipo.id)) continue;
    const docs = documentsByIpoId.get(ipo.id) ?? [];
    // F-158/OD-98 recurrence fix: a candidate must be STORED and never read —
    // exactly the predicate `selectPendingFilings` (filing-auto-persist.ts)
    // uses to decide whether it can even attempt the document (sha256 present
    // AND its file exists at `documentPath`). Reusing `hasStoredFile` (the
    // same on-disk check `demoteMissingFiles` uses) rather than a second
    // implementation of "does this document actually have bytes on disk".
    const eligible = docs.filter(
      (d) =>
        d.extractionStatus === 'PENDING' &&
        !d.purgedUnread &&
        isExtractableDocType(d.type) &&
        !!d.sha256 &&
        fileExists(ipo.id, storeType(d), storeDir, d.sha256)
    );
    if (eligible.length === 0) continue;
    const oldestEligibleDocumentAt = eligible.reduce<Date | undefined>((oldest, d) => {
      if (!d.uploadedAt) return oldest;
      return !oldest || d.uploadedAt.getTime() < oldest.getTime() ? d.uploadedAt : oldest;
    }, undefined);
    result.push({ ...ipo, ...(oldestEligibleDocumentAt ? { oldestEligibleDocumentAt } : {}) });
  }
  return result;
}

/**
 * Owner-facing cap (supervisor review round 3 of the F-158/OD-98 fix, before
 * merge): measured on staging, 95 PENDING/not-purged documents already sit
 * outside the live window (PROSPECTUS on LISTED 74, RHP/LISTED 13, ANCHOR 6,
 * DRHP 1, PBA 1). Uncapped, the first wake after deploy would add all 95 to
 * PASS 2 in one cycle — risking the 2-hour wake-budget ceiling and starving
 * the live data slots on the box that serves production. Same shape as the
 * zip-member expansion pass's per-wake bound (`stored-zip-expansion-pass.ts`):
 * a named constant, deterministic order (oldest eligible document first, so a
 * backlog drains in FIFO order across cycles rather than starving on
 * insertion order), and the selected/deferred counts logged on the same
 * summary line as the rest of PASS 2 (see the call site in `runDocumentCycle`).
 *
 * Pure — sorts a copy, never mutates its input — so "5 eligible IPOs, cap 3 ->
 * exactly the 3 oldest selected, 2 deferred, the next cycle takes the rest"
 * is one deterministic assertion with no database or clock.
 */
export const EXTRACTION_ONLY_PER_CYCLE = 3;

export function capExtractionOnlyCandidates(
  candidates: ExtractionOnlyCandidate[],
  cap: number = EXTRACTION_ONLY_PER_CYCLE
): { selected: ExtractionOnlyCandidate[]; deferred: number } {
  const sorted = [...candidates].sort((a, b) => {
    const at = a.oldestEligibleDocumentAt?.getTime() ?? Number.POSITIVE_INFINITY;
    const bt = b.oldestEligibleDocumentAt?.getTime() ?? Number.POSITIVE_INFINITY;
    if (at !== bt) return at - bt;
    return a.id.localeCompare(b.id); // stable tie-break — never an arbitrary re-order between cycles
  });
  return { selected: sorted.slice(0, Math.max(0, cap)), deferred: Math.max(0, sorted.length - Math.max(0, cap)) };
}

/**
 * DB-reading wrapper: every IPO (any status, any live-window position) that
 * holds AT LEAST ONE documents row in PENDING with purged_unread=false,
 * narrowed to extractable types by the pure predicate above (never a
 * hand-typed type list — the same SSOT `isExtractableDocType` reads
 * everywhere else). One query, not one-per-IPO: `document-admission-
 * status.ts`'s list is short and this runs once per cycle, same cost class
 * as `loadCandidateIpos`'s own single query.
 */
export async function loadExtractionOnlyCandidateIpos(): Promise<ExtractionOnlyCandidate[]> {
  // ONE query — every PENDING/purged_unread=false document row plus its IPO's
  // identity, the document's sha256 (F-158/OD-98 recurrence: candidacy
  // requires a STORED file, never just a discovered link) and uploaded_at
  // (the cap's ordering key). The extractable-type filter and the
  // stored-file check both run through `selectExtractionOnlyCandidates` —
  // the SAME predicate `selectPendingFilings` uses to decide whether a
  // document can even be attempted — never a second, hand-copied filter.
  const result = await db.execute(sql`
    SELECT i.id, i.company_name AS "companyName", i.slug, i.segment,
           d.type::text AS type, d.uploaded_at AS "uploadedAt", d.sha256 AS "sha256",
           d.url AS "url", d.extraction_status::text AS "extractionStatus",
           EXISTS (SELECT 1 FROM documents p WHERE p.ipo_id = d.ipo_id AND p.type = 'PRICE_BAND_AD') AS "hasPriceBandAd"
      FROM documents d
      JOIN ipos i ON i.id = d.ipo_id
     WHERE (d.extraction_status = 'PENDING'
        OR (d.extraction_status = 'NOT_EXTRACTABLE' AND d.type = 'RATIOS_BASIS_ISSUE_PRICE'))
       AND d.purged_unread = false
  `);
  const rows = ((result as unknown as { rows?: Record<string, unknown>[] }).rows ?? []) as Record<string, unknown>[];
  const ipoById = new Map<string, ExtractionOnlyCandidate>();
  const docsByIpoId = new Map<string, StoredDocumentForExtractionCandidacy[]>();
  for (const r of rows) {
    const id = String(r.id);
    if (!ipoById.has(id)) {
      ipoById.set(id, {
        id,
        companyName: String(r.companyName ?? ''),
        slug: (r.slug as string | null) ?? null,
        segment: (r.segment as string | null) ?? null,
      });
    }
    const uploadedAt = r.uploadedAt ? new Date(r.uploadedAt as string | Date) : undefined;
    const read = asReadDocument(
      { type: String(r.type ?? ''), url: r.url as string | null, extractionStatus: String(r.extractionStatus ?? '') },
      r.hasPriceBandAd === true
    );
    const doc: StoredDocumentForExtractionCandidacy = {
      ipoId: id,
      type: read.type,
      storedType: read.storedType,
      extractionStatus: read.extractionStatus as StoredDocumentForExtractionCandidacy['extractionStatus'],
      purgedUnread: false,
      sha256: (r.sha256 as string | null) ?? null,
      ...(uploadedAt ? { uploadedAt } : {}),
    };
    const existing = docsByIpoId.get(id);
    if (existing) existing.push(doc);
    else docsByIpoId.set(id, [doc]);
  }
  return selectExtractionOnlyCandidates([...ipoById.values()], docsByIpoId, new Set());
}

/**
 * Item 45 (OD-164(g), spec §2.5.6 item 7): one stored, already-read document an extractor version
 * bump may re-open. `recordedVersion` is the version `document_fetch_state` holds for it (by document
 * id, else by its IPO's row for that type — the same fallback `selectPendingFilings` reads).
 */
export interface StoredReadDocument {
  ipoId: string;
  type: string;
  storedType?: string;
  extractionStatus: string | null;
  purgedUnread: boolean;
  sha256: string | null;
  recordedVersion: string | null;
  /** `document_fetch_state.read_switches`, the field switches on at that read (OD-302). */
  recordedSwitches?: string | null;
  /** `documents.id`, named in the skipped-no-file log line. */
  documentId?: string;
  /** `documents.url` and `.extraction_error`, read to download a purged final filing again (OD-317). */
  url?: string | null;
  extractionError?: string | null;
  /** `documents.is_active`; a retired document is never downloaded again. */
  isActive?: boolean | null;
  /** False when the document's own type has no `document_fetch_state` row, so a read cannot be stamped. */
  stampable?: boolean;
}

/** An IPO holding at least one version re-read, with the date its files become purgeable. */
export interface RereadCandidate extends ExtractionOnlyCandidate {
  /**
   * When the purge deletes this IPO's files: `projectPurgeDueAt` over the purge's OWN inputs
   * (`decideIpoPurge` — OD-32's last-extraction clock, the hard cap, the textless and
   * never-extracted holds, the per-document window). `null` = the purge will not take them as
   * things stand (a hold, no clock, not a purge candidate), so the re-read is not racing a delete.
   */
  purgeDueAt: Date | null;
  /** The issue's close date: the tie-break, most recently closed first (OD-22). */
  closeDate?: Date | null;
  openDate?: Date | null;
  /** Status UPCOMING or OPEN and the close day (IST) not passed: readers are deciding on it now. */
  upcomingOrOpen?: boolean;
  /** Current and not yet open: read before the open ones, so its page is right on the opening day. */
  upcoming?: boolean;
  /** Closed or listed, and listed (or, with no listing date, closed) within `RECENT_LISTING_DAYS`. */
  justClosed?: boolean;
  /** Closed and not yet listed: read in the same first group as upcoming and open issues. */
  awaitingListing?: boolean;
  /** The purge takes the files within `REREAD_PURGE_IMMINENT_MS`: read now or never. */
  purgeImminent?: boolean;
  /** OD-330: the oldest version any of its pending documents was last read at (`rereadAgeKey`). */
  oldestReadVersion?: string;
  /** The same over its pending final documents only, which is what a finals visit reads. */
  oldestFinalReadVersion?: string;
  /** D177: closed more than 7 days ago and not named: kept pending, never read again on its own. */
  outsideRereadWindow?: boolean;
  /** D177: named for a re-read, read as if current. */
  requested?: boolean;
  /** Filing documents waiting for this re-read, for the leftover counts. */
  pendingDocuments?: number;
}

/** Sorts after every version string: nothing pending, or a read that could never move the IPO back. */
const NO_PENDING_READ = '~';

/** OD-330: `''` (no version recorded) sorts first. An unstampable document would stay first for ever. */
function rereadAgeKey(d: StoredReadDocument): string {
  return d.stampable === false ? NO_PENDING_READ : (d.recordedVersion ?? '');
}

/**
 * How close to the purge a re-read jumps the queue: the document job's three daily runs (OD-19) get
 * at least one full round of attempts before the files go.
 */
export const REREAD_PURGE_IMMINENT_MS = 24 * 60 * 60 * 1000;

/** Cap on the document ids named in the re-read log line (signal-ownership R1). */
export const REREAD_LOG_IDS_CAP = 10;

/** One IPO row the re-read selection reads: identity, close date and the purge's own inputs. */
export type RereadIpoRow = ExtractionOnlyCandidate & {
  closeDate: Date | string | null;
  openDate?: Date | string | null;
  postponedDay?: string | null;
  tradedDay?: string | null;
  listingDate?: Date | string | null;
  status?: string | null;
  purgeInputs: IpoPurgeInputs | null;
};

export interface RereadSelection {
  candidates: RereadCandidate[];
  skippedNoFile: number;
  skippedNoFileIds: string[];
  unknownFile: number;
  unknownFileCauses: string[];
  /** Current IPOs' final filings that need a re-read but have no file (OD-317). */
  purgedCurrent?: PurgedFinal[];
  /**
   * Current IPOs whose stored anchor report was read before the anchor reader last changed. Kept apart from
   * `candidates`: the anchor report has its own reader and spawn budget, and takes no filing re-read place.
   */
  anchors?: RereadCandidate[];
}

/**
 * Item 45: the IPOs whose stored documents a version bump re-opens. A document qualifies when it is
 * COMPLETED, of a filing type (`EXTRACTABLE_DOC_TYPES`), below its type's re-read floor (`rereadSinceFor`, derived from
 * EXTRACTOR_VERSION_CHANGES — the same filter `selectPendingFilings` applies), not purged unread, and
 * its file is still on disk. A purged file is never a candidate, so it is never retried: there is
 * nothing to read, and it is counted in `skippedNoFile` (ids in `skippedNoFileIds`). A file whose
 * directory could not be READ (any error but "not there") is neither: it is counted in
 * `unknownFile` with its cause and judged again next cycle.
 */
const ANCHOR_REREAD_TYPE = 'ANCHOR_ALLOCATION_REPORT';
const FILING_REREAD_TYPES: ReadonlySet<string> = new Set(EXTRACTABLE_DOC_TYPES.map((t) => String(t).toUpperCase()));

/** Stored statuses an issue can have before it lists (a stale UPCOMING or OPEN is past its close). */
const AWAITING_LISTING_STATUSES: ReadonlySet<string> = new Set(['UPCOMING', 'OPEN', 'CLOSED']);

export function selectRereadCandidates(
  ipos: ReadonlyArray<RereadIpoRow>,
  documentsByIpoId: ReadonlyMap<string, StoredReadDocument[]>,
  options: {
    storeDir?: string;
    retentionDays?: number;
    maxRetentionDays?: number;
    now?: Date;
    fileState?: (ipoId: string, docType: string, storeDir: string, sha256?: string | null) => StoredFileState;
    /** D177: IPO ids named for a re-read (`reread-window.ts`). */
    requested?: ReadonlySet<string>;
  } = {}
): RereadSelection {
  const storeDir = options.storeDir ?? getStoreDir();
  const fileState = options.fileState ?? storedFileState;
  const retentionDays = options.retentionDays ?? getRetentionDays();
  const maxRetentionDays = options.maxRetentionDays ?? getMaxRetentionDays();
  const now = options.now ?? new Date();
  const out: RereadSelection = { candidates: [], skippedNoFile: 0, skippedNoFileIds: [], unknownFile: 0, unknownFileCauses: [], purgedCurrent: [], anchors: [] };
  const day = (v: Date | string | null | undefined): Date | null => {
    const d = v ? new Date(v) : null;
    return d && Number.isFinite(d.getTime()) ? d : null;
  };
  for (const ipo of ipos) {
    let pending = false;
    let oldestReadVersion = NO_PENDING_READ;
    let oldestFinalReadVersion = NO_PENDING_READ;
    const close = day(ipo.closeDate);
    const status = String(ipo.status ?? '').toUpperCase();
    const upcomingOrOpen =
      (status === 'UPCOMING' || status === 'OPEN') && (!close || istDayIso(close) >= istDayIso(now));
    // The page hides figures no final document confirms for this long (OD-281/287), so those reads go first.
    const listed = day(ipo.listingDate) ?? close;
    const justClosed =
      !upcomingOrOpen && (status !== 'WITHDRAWN' && status !== 'POSTPONED') &&
      listed !== null && istDayIso(listed) >= istDayIso(new Date(now.getTime() - RECENT_LISTING_DAYS * 86_400_000));
    // Allotment and listing are still ahead, so readers treat the issue as a current one.
    const listingDay = day(ipo.listingDate);
    const awaitingListing =
      justClosed && AWAITING_LISTING_STATUSES.has(status) && (!listingDay || istDayIso(listingDay) >= istDayIso(now));
    const requested = options.requested?.has(ipo.id) === true;
    const inWindow = requested || inRereadWindow({ status, closeDate: close }, now);
    // D292: its files are about to go and are not read again; a named single-IPO correction still is.
    const goes = ipo.purgeInputs?.eligible !== false && closedRemovalVerdict({ closeDate: ipo.closeDate, openDate: ipo.openDate, status, postponedDay: ipo.postponedDay, listingDate: ipo.listingDate, tradedDay: ipo.tradedDay, todayIst: istDayIso(now) }) === 'remove';
    if (goes && !requested) continue;
    let pendingDocuments = 0;
    let anchorPending = false;
    for (const d of documentsByIpoId.get(ipo.id) ?? []) {
      const type = d.type.toUpperCase();
      // A report with no fetch-state row could not record its new version and would be read every cycle.
      if (
        type === ANCHOR_REREAD_TYPE && (upcomingOrOpen || justClosed || requested) && d.extractionStatus === 'COMPLETED' &&
        !d.purgedUnread && d.sha256 && d.stampable !== false && d.isActive !== false &&
        needsReread(type, d.recordedVersion, d.recordedSwitches) &&
        fileState(ipo.id, storeType(d), storeDir, d.sha256).kind === 'present'
      ) {
        anchorPending = true;
      }
      // The filing re-read path's own types (anchors are collected above; corrigenda are read once).
      if (d.extractionStatus !== 'COMPLETED' || d.purgedUnread || !FILING_REREAD_TYPES.has(type) || !d.sha256) continue;
      if (!needsReread(type, d.recordedVersion, d.recordedSwitches)) continue;
      const state = fileState(ipo.id, storeType(d), storeDir, d.sha256);
      const label = d.documentId ?? `${ipo.id}/${type}`;
      if (state.kind === 'absent') {
        out.skippedNoFile++;
        out.skippedNoFileIds.push(label);
        if ((requested || ((upcomingOrOpen || justClosed) && inWindow)) && FINAL_FILING_TYPES.has(type) && d.documentId && d.isActive !== false) {
          out.purgedCurrent!.push({ ipoId: ipo.id, documentId: d.documentId, type: storeType(d), sha256: d.sha256, url: d.url ?? null, lastError: d.extractionError ?? null });
        }
        continue;
      }
      if (state.kind === 'unknown') {
        out.unknownFile++;
        out.unknownFileCauses.push(`${label}: ${state.cause}`);
        continue;
      }
      pending = true;
      pendingDocuments++;
      const age = rereadAgeKey(d);
      if (age < oldestReadVersion) oldestReadVersion = age;
      if (FINAL_FILING_TYPES.has(type) && age < oldestFinalReadVersion) oldestFinalReadVersion = age;
    }
    if (!pending && !anchorPending) continue;
    // Every IPO here has a re-read pending, so the purge holds it to the hard cap (OD-279).
    const purgeDueAt = ipo.purgeInputs
      ? projectPurgeDueAt({ ...ipo.purgeInputs, rereadPending: true }, { retentionDays, maxRetentionDays, now })
      : null;
    const purgeImminent = purgeDueAt !== null && purgeDueAt.getTime() - now.getTime() <= REREAD_PURGE_IMMINENT_MS;
    const { closeDate: _c, openDate: _o, postponedDay: _pd, tradedDay: _td, listingDate: _l, status: _s, purgeInputs: _p, ...identity } = ipo;
    const candidate = { ...identity, purgeDueAt, closeDate: close, openDate: day(ipo.openDate), upcomingOrOpen, upcoming: upcomingOrOpen && status === 'UPCOMING', justClosed, awaitingListing, purgeImminent, oldestReadVersion, oldestFinalReadVersion, requested, outsideRereadWindow: !inWindow, pendingDocuments }; // app-clock-ok: in-memory ranking keys for the re-read order, never written or compared in SQL
    if (pending) out.candidates.push(candidate);
    if (anchorPending) out.anchors!.push(candidate);
  }
  return out;
}

/**
 * Item 45: the order the two re-read passes (reservation pre-pass and top-up) visit IPOs in:
 *  1. files the purge takes within `REREAD_PURGE_IMMINENT_MS` — after that the re-read can never
 *     run — soonest first;
 *  2. upcoming IPOs, soonest opening first, then open ones (their readers are deciding now);
 *  3. closed IPOs, soonest purged first, then those the purge will not take, latest closed first
 *     (OD-22);
 *  4. IPOs with no re-read, in the caller's (lifecycle) order.
 * The purge holds a pending re-read to the hard cap (OD-279), so tier 1 is files near that cap or of
 * a withdrawn issue. Stable, never
 * mutates input.
 */
export function orderForRereads<T extends { id: string }>(
  ipos: readonly T[],
  rereads: ReadonlyMap<string, RereadCandidate>
): T[] {
  const LAST = Number.MAX_SAFE_INTEGER;
  // Compared left to right, ascending: tier, then that tier's own keys.
  const keys = (ipo: T): number[] => {
    const r = rereads.get(ipo.id);
    if (!r) return [5, 0, 0, 0];
    const purge = r.purgeDueAt?.getTime() ?? LAST;
    const opens = r.openDate?.getTime() ?? LAST;
    const closedRecency = r.closeDate ? -r.closeDate.getTime() : LAST;
    const current = r.upcomingOrOpen === true;
    if (r.purgeImminent) return [0, purge, current ? opens : LAST, closedRecency];
    if (current) return [r.upcoming ? 1 : 2, opens, purge, 0];
    return [r.awaitingListing ? 3 : 4, purge, closedRecency, 0];
  };
  return ipos
    .map((ipo, index) => ({ ipo, index, key: keys(ipo) }))
    .sort((a, b) => {
      const firstDiff = a.key.findIndex((k, i) => k !== b.key[i]);
      if (firstDiff === -1) return a.index - b.index;
      return a.key[firstDiff] < b.key[firstDiff] ? -1 : 1;
    })
    .map((e) => e.ipo);
}

/**
 * Item 45: the IPO order the re-read passes use this cycle. Every cycle candidate stays in it; an IPO
 * outside the cycle's candidates that holds a re-read is added, in `orderForRereads` order, at most `cap` of
 * them (EXTRACTION_ONLY_PER_CYCLE, the same small cap the never-read extraction-only set uses); the rest
 * wait for a later cycle. Spawns are still bounded by the cycle's one SpawnBudget, not by this list.
 */
export function planRereadPasses(
  cycleCandidates: readonly ExtractionOnlyCandidate[],
  rereadCandidates: readonly RereadCandidate[],
  cap: number = EXTRACTION_ONLY_PER_CYCLE
): { order: ExtractionOnlyCandidate[]; outOfWindow: ExtractionOnlyCandidate[]; outOfWindowDeferred: number } {
  const byId = new Map(rereadCandidates.map((c) => [c.id, c]));
  const inCycle = new Set(cycleCandidates.map((c) => c.id));
  // Picked in visit order: by purge date alone, a just-closed IPO that purges later never gets under the cap.
  const byPurge = orderForRereads(rereadCandidates.filter((c) => !inCycle.has(c.id)), byId);
  const outside = [...new Set(rereadVisits(byPurge, byId).map((v) => v.ipo))];
  const limit = Math.max(0, cap);
  const outOfWindow = outside
    .slice(0, limit)
    .map(
      ({ purgeDueAt: _p, closeDate: _c, openDate: _o, upcomingOrOpen: _u, upcoming: _n, justClosed: _j, awaitingListing: _a, purgeImminent: _i, oldestReadVersion: _v, oldestFinalReadVersion: _f, requested: _r, outsideRereadWindow: _w, pendingDocuments: _d, ...c }) =>
        c as ExtractionOnlyCandidate
    );
  return {
    order: orderForRereads([...cycleCandidates, ...outOfWindow], byId),
    outOfWindow,
    outOfWindowDeferred: Math.max(0, outside.length - limit),
  };
}

/**
 * The visits of a re-read pass, in order. A cycle has about three slots, so every upcoming, open,
 * not yet listed or just listed IPO's final offer document is offered before any IPO's remaining documents. Files about to be
 * purged still go first, whole.
 *
 * OD-330: among just listed IPOs, and among older ones, the one last read at the oldest version goes first,
 * so a new reader version never sends a filing that has not been read yet to the back of the queue.
 */
export function rereadVisits<T extends { id: string }>(
  order: readonly T[],
  rereads: ReadonlyMap<string, RereadCandidate>
): Array<{ ipo: T; finalsOnly: boolean }> {
  const visit = (finalsOnly: boolean) => (ipo: T) => ({ ipo, finalsOnly });
  const imminent = order.filter((i) => rereads.get(i.id)?.purgeImminent);
  const rest = order.filter((i) => !rereads.get(i.id)?.purgeImminent);
  const closed = (i: T): number => rereads.get(i.id)?.closeDate?.getTime() ?? 0;
  const oldestFirst = (list: T[], key: 'oldestReadVersion' | 'oldestFinalReadVersion'): T[] => {
    const version = (i: T): string => rereads.get(i.id)?.[key] ?? NO_PENDING_READ;
    return [...list].sort((a, b) => (version(a) < version(b) ? -1 : version(a) > version(b) ? 1 : 0));
  };
  const first = (i: T): boolean => {
    const r = rereads.get(i.id);
    return r?.upcomingOrOpen === true || r?.awaitingListing === true;
  };
  const current = rest.filter(first);
  const justClosed = rest
    .filter((i) => !first(i) && rereads.get(i.id)?.justClosed)
    .sort((a, b) => closed(b) - closed(a));
  const older = rest.filter((i) => !first(i) && !rereads.get(i.id)?.justClosed);
  return [
    ...imminent.map(visit(false)),
    ...[...current, ...oldestFirst(justClosed, 'oldestFinalReadVersion')].map(visit(true)),
    ...[...current, ...oldestFirst(justClosed, 'oldestReadVersion'), ...oldestFirst(older, 'oldestReadVersion')].map(visit(false)),
  ];
}

/** The purge's inputs from one `PURGE_INPUTS_SELECT_SQL` row (shared by the purge and the re-read order). */
export function purgeInputsFromRow(row: Record<string, unknown>): IpoPurgeInputs {
  return {
    closeDate: (row.close_date as Date | string | null) ?? null,
    // #1298: a POSTPONED issue comes back (§2.9); its files are not purged as a withdrawn one's are.
    withdrawn: String(row.status ?? '').toUpperCase() === 'WITHDRAWN',
    status: (row.status as string | null) ?? null,
    openDate: (row.open_date as Date | string | null) ?? null,
    postponedDay: (row.postponed_day as string | null) ?? null,
    listingDate: (row.listing_date as Date | string | null) ?? null,
    tradedDay: (row.traded_day as string | null) ?? null,
    unreadCount: Number(row.unread_count ?? 0),
    textlessCount: Number(row.textless_count ?? 0),
    latestExtractedAt: (row.latest_extracted_at as Date | string | null) ?? null,
    documentCount: Number(row.document_count ?? 0),
    unextractedCount: Number(row.unextracted_count ?? 0),
    eligible: row.purge_eligible === undefined || row.purge_eligible === null ? true : row.purge_eligible === true,
  };
}

/**
 * Item 45: every IPO (live window or not) holding a stored, already-read document below its type's
 * re-read floor. ONE query; the floor, extractable-type and on-disk filters run in the pure
 * `selectRereadCandidates` above. Read-only.
 */
export async function loadRereadCandidates(): Promise<RereadSelection> {
  const result = await db.execute(sql`
    SELECT i.id, i.company_name AS "companyName", i.slug, i.segment, i.close_date AS "closeDate",
           i.open_date AS "openDate", i.listing_date AS "listingDate", i.status::text AS status,
           (i.postponed_at + interval '330 minutes')::date::text AS "postponedDay",
           ${sql.raw(TRADED_DAY_SQL)} AS "tradedDay",
           d.id AS "documentId", d.type::text AS type, d.sha256 AS "sha256",
           d.url AS "url", d.extraction_error AS "extractionError", d.is_active AS "isActive",
           COALESCE(
             (SELECT s.extractor_version FROM document_fetch_state s
               WHERE s.ipo_id = d.ipo_id AND d.type = 'RATIOS_BASIS_ISSUE_PRICE' AND s.doc_type = 'PRICE_BAND_AD' LIMIT 1),
             (SELECT s.extractor_version FROM document_fetch_state s
               WHERE s.ipo_id = d.ipo_id AND s.doc_type::text = d.type::text LIMIT 1),
             (SELECT s.extractor_version FROM document_fetch_state s WHERE s.document_id = d.id LIMIT 1)
           ) AS "recordedVersion",
           COALESCE(
             (SELECT s.read_switches FROM document_fetch_state s
               WHERE s.ipo_id = d.ipo_id AND d.type = 'RATIOS_BASIS_ISSUE_PRICE' AND s.doc_type = 'PRICE_BAND_AD' LIMIT 1),
             (SELECT s.read_switches FROM document_fetch_state s
               WHERE s.ipo_id = d.ipo_id AND s.doc_type::text = d.type::text LIMIT 1),
             (SELECT s.read_switches FROM document_fetch_state s WHERE s.document_id = d.id LIMIT 1)
           ) AS "recordedSwitches",
           EXISTS (SELECT 1 FROM documents p WHERE p.ipo_id = d.ipo_id AND p.type = 'PRICE_BAND_AD') AS "hasPriceBandAd",
           EXISTS (SELECT 1 FROM document_fetch_state s
                    WHERE s.ipo_id = d.ipo_id AND s.doc_type::text = d.type::text) AS "stampable"
      FROM documents d
      JOIN ipos i ON i.id = d.ipo_id
     WHERE d.extraction_status = 'COMPLETED'
       AND d.purged_unread = false
       AND d.sha256 IS NOT NULL
  `);
  const rows = ((result as unknown as { rows?: Record<string, unknown>[] }).rows ?? []) as Record<string, unknown>[];
  // PR #1472 r1 (MAJOR-2): the purge's OWN inputs for these IPOs — the same select list
  // `runDocumentPurge` reads (PURGE_INPUTS_SELECT_SQL), without its candidate filter, so an IPO the
  // purge would never pick reads as never-purging rather than being left out.
  const purgeResult = await db.execute(
    sql.raw(`${PURGE_INPUTS_SELECT_SQL}     WHERE i.id IN (
             SELECT d3.ipo_id FROM documents d3
              WHERE d3.extraction_status = 'COMPLETED' AND d3.purged_unread = false AND d3.sha256 IS NOT NULL)
     GROUP BY i.id, i.close_date, i.status`)
  );
  const purgeRows = ((purgeResult as unknown as { rows?: Record<string, unknown>[] }).rows ?? []) as Record<string, unknown>[];
  const purgeInputsById = new Map(purgeRows.map((r) => [String(r.id), purgeInputsFromRow(r)]));
  const ipoById = new Map<string, RereadIpoRow>();
  const docsByIpoId = new Map<string, StoredReadDocument[]>();
  for (const r of rows) {
    const id = String(r.id);
    if (!ipoById.has(id)) {
      ipoById.set(id, {
        id,
        companyName: String(r.companyName ?? ''),
        slug: (r.slug as string | null) ?? null,
        segment: (r.segment as string | null) ?? null,
        closeDate: (r.closeDate as Date | string | null) ?? null,
        openDate: (r.openDate as Date | string | null) ?? null,
        postponedDay: (r.postponedDay as string | null) ?? null,
        tradedDay: (r.tradedDay as string | null) ?? null,
        listingDate: (r.listingDate as Date | string | null) ?? null,
        status: (r.status as string | null) ?? null,
        purgeInputs: purgeInputsById.get(id) ?? null,
      });
    }
    const read = asReadDocument({ type: String(r.type ?? ''), url: r.url as string | null }, r.hasPriceBandAd === true);
    const doc: StoredReadDocument = {
      ipoId: id,
      type: read.type,
      storedType: read.storedType,
      extractionStatus: 'COMPLETED',
      purgedUnread: false,
      sha256: (r.sha256 as string | null) ?? null,
      recordedVersion: (r.recordedVersion as string | null) ?? null,
      recordedSwitches: (r.recordedSwitches as string | null) ?? null,
      documentId: r.documentId === undefined || r.documentId === null ? undefined : String(r.documentId),
      url: (r.url as string | null) ?? null,
      extractionError: (r.extractionError as string | null) ?? null,
      isActive: (r.isActive as boolean | null) ?? null,
      stampable: r.stampable !== false,
    };
    const list = docsByIpoId.get(id);
    if (list) list.push(doc);
    else docsByIpoId.set(id, [doc]);
  }
  let requested: ReadonlySet<string> = new Set();
  try {
    requested = await loadRequestedRereads(getRedisClient());
  } catch (error) {
    // The purge reads these candidates too: an unavailable Redis client must not stop it.
    logger.warn(
      { cause: error instanceof Error ? error.message : String(error) },
      'No Redis client for named re-read requests (non-fatal): only the re-read window applies'
    );
  }
  return selectRereadCandidates([...ipoById.values()], docsByIpoId, { requested });
}

/**
 * Demote any FOUND row whose file is no longer on disk back to WANTED (M7).
 *
 * Purged too early, disk wiped, a failed rename — whatever the cause, without
 * this the state says FOUND forever and the document is silently absent: the
 * worst of both outcomes, because nothing re-fetches it and nothing reports it.
 *
 * Mutates `rows` in place as well as writing, so the caller's plan sees the
 * demoted state in the SAME cycle rather than a cycle later.
 */
export async function demoteMissingFiles(
  store: Pick<DocumentFetchStateRepository, 'update'>,
  ipoId: string,
  rows: DocumentFetchStateRow[],
  storeDir: string = getStoreDir(),
  /**
   * documentId -> persisted sha256 (W-1). With it, a FOUND row is checked
   * against the exact file its document row names; without it, the older
   * "any file of this type" check still applies, so a row stored before the
   * column existed is not demoted for lacking a hash.
   */
  sha256ByDocumentId: Map<string, string | null> = new Map(),
  /** documentId -> the type the file is stored under, which need not be the type that was asked. */
  typeByDocumentId: Map<string, string> = new Map()
): Promise<number> {
  let demoted = 0;
  for (const row of rows) {
    if (row.state !== 'FOUND') continue;
    const sha = row.documentId ? sha256ByDocumentId.get(row.documentId) ?? null : null;
    const storedType = (row.documentId && typeByDocumentId.get(row.documentId)) || row.docType;
    // A document row is not always re-typed with its file, so the asked type's own file still counts.
    const underAsked = hasStoredFile(ipoId, row.docType, storeDir, sha);
    // An RHP does not answer a Prospectus row: that filing is still missing.
    const earlier = !underAsked && isEarlierOfferDocument(storedType, row.docType);
    if (underAsked || (!earlier && hasStoredFile(ipoId, storedType, storeDir, sha))) continue;
    logger.warn(
      { ipoId, docType: row.docType, storedType },
      earlier
        ? 'FOUND row points at an earlier offer document — demoting to WANTED, this type is still missing'
        : 'FOUND document has no file on disk — demoting to WANTED so it is re-fetched'
    );
    await store.update(row.id, { state: 'WANTED', nextRetryAt: null, documentId: null });
    row.state = 'WANTED';
    row.documentId = null;
    demoted++;
  }
  return demoted;
}

/**
 * Run one document-discovery cycle.
 *
 * The wall-clock budget (R12) is checked between IPOs: discovery must never
 * starve the 30-minute scrape it shares a process with. Remaining IPOs are not
 * lost, they are simply next cycle's work — which is safe precisely because the
 * state table remembers where we stopped.
 */
export async function runDocumentCycle(
  options: {
    budgetMs?: number;
    /** Explicit override — bypasses the shared wake-budget arithmetic below (tests / callers that know better). */
    extractionBudgetMs?: number;
    /**
     * Item 5 slice s4 review fix: explicit override for PASS 3's ceiling,
     * mirroring `extractionBudgetMs` exactly (tests / callers that know
     * better bypass the shared wake-budget arithmetic below).
     */
    fieldPlanBudgetMs?: number;
    now?: () => number;
    /** Cadence D-13 calendar gate — one shared wake budget for discovery + extraction. Test-injectable. */
    wakeBudgetMs?: number;
    holidayLookup?: HolidayLookup;
    gateNow?: Date;
  } = {}
): Promise<DocumentCycleSummary> {
  const budgetMs = options.budgetMs ?? CYCLE_BUDGET.DISCOVERY_MS;
  const wakeBudgetMs = options.wakeBudgetMs ?? getWakeBudgetMs();
  const now = options.now ?? Date.now;
  const startedAt = now();
  const calendarGate = await computeCalendarGate(options.gateNow ?? new Date(startedAt), options.holidayLookup);
  const redis = getRedisClient();
  const store = new DocumentFetchStateRepository(db, redis);
  const documents = new DocumentRepository(db, redis);
  const ipoRepository = new IPORepository(db, redis);
  const stepsRepository = new IpoPipelineStepsRepository(db, redis);
  const fieldPlanRepository = new IpoFieldPlanRepository(db, redis);
  // Tier A MAJOR-1 (§2.8): PASS 2.5 plants from the type read under the ipos lock, never from the
  // start-of-wake `candidates` snapshot, so an admin type save mid-wake can never be undone.
  const plantLock = createIpoTypeShareLock(db as never, (tx) => new IpoFieldPlanRepository(tx as never, redis));
  // CRITICAL-1 fix (S4 review round 2): built once per cycle, same reason every other repository
  // above is (ruling 33 / F-101) -- resolved ONCE per walk run inside the walk itself
  // (`resolvePolicyForPlan`'s per-field call), never a DB read per field.
  const fieldSourceOverridesReader = createFieldSourceOverridesReader(
    new FieldSourceOverridesRepository({ db: db })
  );
  const counter = new NetworkCounter();

  // Built lazily and reused across IPOs: the dependency set opens repositories
  // and a cache invalidator, and rebuilding it per IPO would be pure waste.
  // Stays undefined entirely when the flag is off.
  let autoPersistDeps: AutoPersistDeps | undefined;

  // MAJOR-1: ONE budget object for the WHOLE cycle (every IPO shares it — not
  // reset per IPO), and one Redis lock so a second, overlapping cycle cannot
  // start extracting the same IN_PROGRESS rows while this one is still
  // running. `lockToken` is undefined when the flag is off (no lock needed)
  // or when the lock could not be acquired (extraction skipped this cycle).
  const distributedLock = new DistributedLock(redis);
  let lockToken: string | undefined;
  const spawnBudget: SpawnBudget = { remaining: DEFAULT_MAX_SPAWNS_PER_CYCLE };
  // W-168: the anchor allocation report's OWN cycle-wide budget, separate from
  // `spawnBudget` above — see `filing-auto-persist.ts`'s `anchorSpawnBudget`
  // doc comment for why (three failing SME anchors used to eat the whole
  // filing budget for the cycle).
  const anchorSpawnBudget: SpawnBudget = { remaining: anchorMaxSpawnsPerCycle() };
  if (FEATURE_FLAGS.ENABLE_FILING_AUTO_PERSIST) {
    const lock = await distributedLock.acquire(FILING_EXTRACTION_LOCK_KEY, { ttl: FILING_EXTRACTION_LOCK_TTL_MS });
    if (lock.acquired) {
      lockToken = lock.token;
      if (lockToken) {
        registerHeldLock(FILING_EXTRACTION_LOCK_KEY, lockToken);
      }
    } else {
      logger.warn(
        { key: FILING_EXTRACTION_LOCK_KEY },
        'Filing auto-persist lock already held by another cycle — skipping extraction this cycle (non-fatal)'
      );
    }
  }

  // MINOR-C: everything that can run while the extraction lock is held is
  // wrapped in try/finally so a throw ANYWHERE in the cycle body — not just
  // inside the per-IPO try/catch below — still releases the lock. Before this,
  // a throw between acquire() (above) and release() (previously at the very
  // end of the function) leaked the lock for its full 45-minute TTL, since
  // nothing between those two points ran under a finally.
  try {
    // OD-37 slice 22-7: load the registrar host set ONCE for this cycle and
    // hand it to the runner. The allow-list check stays pure and synchronous;
    // the DB read happens here, at the cycle boundary, exactly once.
    //
    // Until this call existed, `isTrustedDocumentHost` was invoked with one
    // argument everywhere, so its `registrarHosts` parameter only ever took its
    // own empty default and a filing served by a legitimate registrar was
    // refused — even though the loader, the cache and the parameter had all
    // been built and merged.
    let registrarHosts: ReadonlySet<string> = new Set();
    try {
      // The reset belongs INSIDE the guard too: it is part of the same optional
      // step, and leaving it outside meant a failure there still took the whole
      // cycle down — which is exactly what this guard exists to prevent.
      resetRegistrarDocumentHostsCache();
      registrarHosts = await loadRegistrarDocumentHosts(db as never);
      logger.info(
        { registrarHostCount: registrarHosts.size },
        'OD-37: registrar document host allow-list loaded for this cycle'
      );
    } catch (err) {
      // Degrade to an empty set, never take the cycle down with it. An empty
      // set is exactly the behaviour before this slice: registrar-hosted
      // documents are refused, nothing else changes. Making this read fatal
      // would mean a transient registrars query failure stops ALL document
      // discovery — strictly worse than not widening the allow-list, and the
      // first version of this slice did precisely that (34 tests said so).
      logger.warn(
        { cause: err instanceof Error ? err.message : String(err) },
        'OD-37: registrar host allow-list could not be read — continuing with an EMPTY set, so registrar-hosted documents are refused this cycle (pre-slice-22-7 behaviour), and discovery is NOT stopped'
      );
    }

    const runner = new DocumentDiscoveryRunner({
      fetcher: defaultFetcher,
      store,
      documents,
      counter,
      registrarHosts,
    });

    const { candidates: allCandidates, listedCap, listedDeferred, listedComplete, listedEnriched, listedSkippedUnenriched } =
      await loadCandidateIpos({
        store,
        documents,
        sebiNamed: (missing) =>
          iposNamedBySebiFinalList(missing, {
            redis,
            fetchPage: async (url) => {
              const res = await defaultFetcher(url, { headers: SEBI_HEADERS, timeoutMs: FETCH_TIMEOUT_MS });
              return { status: res.status, body: res.body.toString('utf8') };
            },
            logger,
          }),
      });

    // Cadence D-13: on a calendar-gated wake (Sunday/Saturday/NSE holiday),
    // CLOSED/LISTED/WITHDRAWN candidates get no network work this cycle —
    // only UPCOMING/PRE_OPEN/OPEN candidates (still moving toward listing)
    // stay eligible. The state table remembers where every skipped candidate
    // is, so nothing is lost — it is simply picked up the next non-gated cycle.
    let calendarSkipped = 0;
    const candidates = calendarGate.gated
      ? allCandidates.filter((c) => {
          const eligible = CALENDAR_GATE_ELIGIBLE_STAGES.has(c.stage);
          if (!eligible) calendarSkipped++;
          return eligible;
        })
      : allCandidates;
    if (calendarGate.gated) {
      logger.info(
        { reason: calendarGate.reason, calendarSkipped, eligible: candidates.length, total: allCandidates.length },
        'Document cycle: calendar gate — live-only'
      );
    }

    const results: IpoRunResult[] = [];
    let budgetExhausted = false;
    // Item 7 S2 (spec §2.1, OD-19, OD-33, OD-55): every pass below can stop
    // early on its own wake-budget slice — extraction (PASS 2), field-plan
    // generation (PASS 2.5, skipped OR exhausted), and the field-plan walk
    // (PASS 3, zero budget OR exhausted). Any one of these true means the
    // data-job slot did NOT finish this wake, even when `budgetExhausted`
    // (PASS 1's own flag) is false — the independent-review HIGH finding:
    // the caller previously stamped the slot on PASS 1 alone.
    let extractionExhausted = false;
    let fieldPlanGenSkippedNoBudget = false;
    let fieldPlanGenExhausted = false;
    let fieldPlanWalkSkippedNoBudget = false;
    let fieldPlanWalkExhausted = false;
    // Item 7 / F4: tallied AFTER pass 2 (below), across every candidate — see
    // the loop right before `summarize()`.
    let extractionBlocked = 0;
    let extractionFailed = 0;
    // #623: identities + reasons behind the two counters above, collected in
    // the same post-pass-2 tally loop so the cycle summary can name names.
    const blockedDocumentDetails: BlockedDocumentDetail[] = [];

    // PASS 1 — discovery, exactly as before (ledger hooks, hints, demotion),
    // under the discovery budget. W-102: this pass no longer runs extraction
    // (see PASS 2 below) — python extraction time must never be charged
    // against the discovery budget.
    const processCandidate = async (ipo: DiscoveryIpo): Promise<void> => {
    try {
      const persisted = await store.listForIpo(ipo.id);

      // W-1: hand demotion the persisted hashes so a FOUND row is checked
      // against the exact file its document row names.
      // F4 (S-02 round 6): extraction_blocked/extraction_failed are NOT
      // tallied here any more — this snapshot is taken BEFORE pass 2 (below)
      // has written anything, and only for the IPOs pass 1 reaches before its
      // own discovery budget runs out. The real tally runs after pass 2, over
      // every candidate.
      const shaByDocId = new Map<string, string | null>();
      const typeByDocId = new Map<string, string>();
      try {
        for (const d of await documents.findByIPO(ipo.id)) {
          typeByDocId.set(d.id, String(d.type));
          shaByDocId.set(d.id, (d as { sha256?: string | null }).sha256 ?? null);
        }
      } catch (error) {
        // Non-fatal: without the map, demotion falls back to the older
        // any-file-of-this-type check rather than skipping the pass.
        logger.warn(
          { ipoId: ipo.id, error: error instanceof Error ? error.message : String(error) },
          'Could not load document hashes for demotion (non-fatal)'
        );
      }
      const demoted = await demoteMissingFiles(store, ipo.id, persisted, getStoreDir(), shaByDocId, typeByDocId);

      // MAJOR-2: a demotion (FOUND -> WANTED) opens up a doc type the
      // enrichment-time plan did not see as due, so a precomputed plan is
      // only safe to reuse when nothing was demoted for this IPO this cycle.
      if (demoted > 0) ipo.precomputedPlan = undefined;

      const rows = persisted.map(toStateRow);
      const result = await runner.runIpo(ipo, rows);
      results.push(result);

      // S-02 hook 1 — defensive ledger init. An IPO whose row was created before
      // the ledger existed (or by a path that somehow bypassed upsertIPO) has no
      // step rows at all, and every recordStep below would then be the only row
      // it ever gets. Idempotent (`onConflictDoNothing`), so this costs one
      // no-op insert per IPO per cycle and guarantees the grid is never ragged.
      await initStepLedger(ipo.id);

      // S-02 hook 2 — C1..C5, D1..D5, I3, I4 from the run that just happened.
      // The existing rows are read first so a rung that failed THIS cycle cannot
      // overwrite a DONE an earlier cycle earned (see planDocumentRunSteps).
      // Cached by the repository, so this is not a per-IPO round trip every time.
      let existingSteps: Record<string, { status: string }> | undefined;
      try {
        existingSteps = {};
        for (const row of await stepsRepository.findByIpo(ipo.id)) {
          existingSteps[row.stepId] = { status: row.status };
        }
      } catch (error) {
        // Without the map the recorder falls back to "write everything", which is
        // the pre-existing behaviour — never a reason to skip recording.
        existingSteps = undefined;
        logger.warn(
          { ipoId: ipo.id, error: error instanceof Error ? error.message : String(error) },
          'Could not read the step ledger for the no-downgrade check (non-fatal)'
        );
      }
      await recordDocumentRunSteps(result, {
        withdrawn: ipo.issue?.withdrawn === true,
        existing: existingSteps,
      });

      // Remember the IPO_NO while the IPO is still on the board (it leaves once
      // closed, exactly when the Prospectus becomes due) and how many lead
      // managers BSE listed (so the nightly audit can catch the co-BRLM class).
      //
      // Routed through data-persister, NOT written here: `scraper-write-path.md`
      // and the R0 write ratchet require every `ipos` write to go through the
      // shared write path. Non-fatal — bookkeeping must never fail a cycle.
      // T-403 M-6: persist the issuer website read off a filing cover, so rung
      // 4 (the investor page) becomes reachable for the NEXT document this IPO
      // needs. Non-fatal, and routed through data-persister.
      if (result.learnedCompanyWebsite && !isNotCompanyWebsite(result.learnedCompanyWebsite, ipo.companyName, ipo.leadManagers ?? [])) {
        try {
          await recordDocumentSourceHints(
            ipoRepository,
            ipo.id,
            { companyWebsite: result.learnedCompanyWebsite },
            { companyWebsite: ipo.companyWebsite },
            {
              source: 'DRHP',
              winnerSource: coverWinnerSource(result.learnedCompanyWebsiteDocType),
              evidence: result.learnedCompanyWebsiteEvidence ? { companyWebsite: result.learnedCompanyWebsiteEvidence } : {},
            }
          );
        } catch (error) {
          logger.warn(
            { ipoId: ipo.id, error: error instanceof Error ? error.message : String(error) },
            'Failed to record company website (non-fatal)'
          );
        }
      }

      if (result.resolvedBseIpoNo || result.leadManagers.length > 0) {
        try {
          await recordBseDiscoveryMetadata(ipoRepository, ipo.id, {
            bseIpoNo: result.resolvedBseIpoNo ?? null,
            // F-2: the column counts what the BSE PAYLOAD listed, and that is
            // what the nightly co-BRLM check compares against. A count NSE
            // supplied is not a BSE payload count, so it is deliberately not
            // written here — the lead managers themselves are still carried on
            // the result and consumed below, by recordDiscoveredLeadManagers.
            bsePayloadLeadManagerCount:
              result.leadManagerSource === 'BSE' && result.leadManagers.length > 0
                ? result.leadManagers.length
                : null,
          });
        } catch (error) {
          logger.warn(
            { ipoId: ipo.id, error: error instanceof Error ? error.message : String(error) },
            'Failed to record BSE discovery metadata (non-fatal)'
          );
        }
      }

      // T-503 / #416: this same discovery fetch parsed real lead-manager
      // names off the BSE/NSE core-API payload (result.leadManagers) — write
      // them through the shared path when the main scrape cycle never
      // populated the field. recordDiscoveredLeadManagers's write-once guard
      // is now a SQL WHERE clause evaluated at write time (not a snapshot
      // read here), so it never overwrites a ranked source's value even
      // under a concurrent cycle. Non-fatal — bookkeeping-adjacent discovery
      // data, never a reason to fail a cycle.
      if (result.leadManagers.length > 0 && result.leadManagerSource) {
        try {
          await recordDiscoveredLeadManagers(ipoRepository, ipo.id, result.leadManagers, result.leadManagerSource);
        } catch (error) {
          // #1074 (signal-ownership.md R6): log the Postgres cause, not just the wrapper's
          // generic "Failed query" message — this catch swallowed a 42P10 on every call for
          // 18 warnings across 9 IPOs before the cause was visible in any log line.
          const cause = describeDbCause(error);
          logger.warn(
            {
              ipoId: ipo.id,
              error: error instanceof Error ? error.message : String(error),
              pgCode: cause.code,
              pgConstraint: cause.constraint,
              pgDetail: cause.detail,
            },
            'Failed to record discovered lead managers (non-fatal)'
          );
        }
      }
    } catch (error) {
      logger.error(
        {
          ipoId: ipo.id,
          company: ipo.companyName,
          error: error instanceof Error ? error.message : String(error),
        },
        'Document discovery failed for one IPO (non-fatal) — continuing'
      );
    }
    };

    const processedIds = new Set<string>();

    // #1316 — first-touch pass: every rank-2 (UPCOMING/PRE_OPEN) candidate
    // with ZERO `document_fetch_state` rows (`lastActivityAt === null`,
    // computed by `enrichRotatingCandidates` above — see that function's
    // doc comment for why null, not a proxy, means "never touched") gets its
    // FIRST `runIpo` visit HERE, before the ranked walk below, in ONE pass —
    // bounded by the COUNT of such rows, never by a fixed slot number.
    //
    // Independent review (contract 3, issue #1316): the existing rank-2
    // reservation below (`UPCOMING_RESERVE_SLOTS`, gated behind
    // `ENABLE_UPCOMING_DISCOVERY_RESERVATION`) only fires when the discovery
    // budget trips and reserves exactly ONE slot — so N never-touched
    // UPCOMING rows behind a full OPEN+CLOSED backlog take roughly N cycles
    // to all get a first visit (proven: document-cycle-passes.test.ts's
    // "N=4 starved UPCOMING rows ... across 4 cycles"). Spec §5.4: "The live
    // tier keeps absolute priority, so a live IPO can never queue behind
    // history." A brand-new live IPO with no fetch-state row at all is the
    // sharpest form of that: it has had NO visit yet, not merely a stale one.
    //
    // Deliberately UNCONDITIONAL (not gated behind
    // ENABLE_UPCOMING_DISCOVERY_RESERVATION): a first visit is baseline
    // correctness the spec states as a "never", not a tunable reservation
    // knob — and the smaller change here is adding this pass alongside the
    // existing reservation (which still guards an ALREADY-touched rank-2 row
    // from starving when the budget trips) rather than redesigning the flag.
    //
    // Cheap by construction: a first visit only creates the
    // `document_fetch_state` rows for document types already due
    // (`runIpo` -> `planIpoCycle`); it does not itself download anything a
    // later, budgeted pass would not also fetch. Still, a live host can be
    // slow, so this pass has its own deadline (the wake's remaining time,
    // same ceiling the purge/LISTED reservations use) rather than an
    // unbounded loop — a row not reached by the deadline is logged with its
    // id (signal-ownership.md R1/R6: a count alone is not a reading) and
    // resumes next cycle, same as any other deferred candidate.
    //
    // Cadence check (owner decision 2026-09-03,
    // scraper/src/scheduler/due-step-cycle.ts): this pass adds no wake and
    // changes no wake-budget constant — it only reorders WHICH candidates
    // `runIpo` visits first inside the SAME `DOCUMENT_CYCLE_WAKE_BUDGET_MS`
    // wake the ranked walk already runs under.
    //
    // Round 1 reviewer fix (MAJOR): `startedAt + wakeBudgetMs - PURGE_RESERVE_MS`
    // alone left this pass free to run for basically the WHOLE wake (~18 of
    // 20 minutes) before the OPEN/CLOSED ranked walk below ever got a turn —
    // a large batch of zero-row UPCOMING rows could starve OPEN/CLOSED for
    // one wake, exactly backwards from spec §5.4 ("the live tier keeps
    // absolute priority"). Bounded by `RESERVATION_CEILING_MS` (3 min) from
    // the cycle start (this pass runs first, so no extra clock read), same constant and same reasoning the
    // post-budget-trip purge/LISTED/UPCOMING reservations already use
    // (line ~215) — never let an unbounded reserved pass outrun the wake.
    // Rows left unvisited past the cap are logged by id below and lead the
    // NEXT wake's first-touch pass (`orderAndCapCandidates`'s rank-2
    // rotation key already sorts a never-touched row first).
    const firstTouchDeadline = Math.min(startedAt + wakeBudgetMs - PURGE_RESERVE_MS, startedAt + RESERVATION_CEILING_MS);
    // MAJOR-1 mirror (see `orderAndCapCandidates`'s rank-2 `alreadyComplete`
    // drop): `lastActivityAt === null` alone is not the same test as "zero
    // document_fetch_state rows" — a row that HAS a persisted row but was
    // never attempted (e.g. an admin-set FOUND with no `last_attempt_at`)
    // also reads `lastActivityAt === null`. `alreadyComplete === true` means
    // `planIpoCycle` found nothing due, so a first visit would cost a call
    // for zero benefit — excluded here exactly like the existing reservation
    // excludes it from holding its slot.
    const firstTouchCandidates = candidates.filter(
      (c) => RANK2_STAGES.has(c.stage) && c.lastActivityAt == null && c.alreadyComplete !== true
    );
    let firstTouchProcessed = 0;
    let firstTouchSkippedByDeadline = 0;
    for (const ipo of firstTouchCandidates) {
      if (now() >= firstTouchDeadline) {
        firstTouchSkippedByDeadline++;
        continue;
      }
      await processCandidate(ipo);
      processedIds.add(ipo.id);
      firstTouchProcessed++;
    }
    if (firstTouchSkippedByDeadline > 0) {
      logger.warn(
        {
          skipped: firstTouchSkippedByDeadline,
          remainingIds: firstTouchCandidates
            .filter((c) => !processedIds.has(c.id))
            .map((c) => c.id),
        },
        '#1316: first-touch pass ran out of wake time before every zero-row live candidate got its first visit this cycle — the rest resume next cycle (document_fetch_state has no row for them yet)'
      );
    }

    // W-124: reserve one slot per cycle for the WITHDRAWN/POSTPONED purge path
    // (rank 4 — `deriveIssueShape(...).withdrawn`), regardless of the discovery
    // budget. Before this, a full live backlog (OPEN/CLOSED/UPCOMING/LISTED)
    // could burn the whole `budgetMs` and the loop would `break` before ever
    // reaching rank 4 at the tail of `candidates` — a WITHDRAWN/POSTPONED
    // issue's still-open rows (F15/M3) would then never close, starving the
    // purge path indefinitely under sustained load. When the budget trips, and
    // a purge candidate has not yet been processed this cycle, one — the next
    // one in walk order — is processed anyway before the pass stops; every
    // other exhausted-budget candidate still resumes next cycle as before.
    const purgeReserved = candidates.some((c) => c.issue?.withdrawn === true);
    let purgeProcessed = false;
    let listedReserved = 0;
    let listedProcessedAfterBudget = 0;
    let listedReservedSkippedByDeadline = 0;
    let upcomingReserved = 0;
    let upcomingProcessedAfterBudget = 0;
    let upcomingReservedSkippedByDeadline = 0;

    for (let i = 0; i < candidates.length; i++) {
      const ipo = candidates[i];
      const isPurgeCandidate = ipo.issue?.withdrawn === true;

      // #1316: a candidate the first-touch pass above already visited this
      // cycle is neither re-walked nor allowed to consume a rank-4/3/2
      // reservation slot below — `results`/`document_fetch_state` already
      // reflect its (only) visit for this cycle.
      if (processedIds.has(ipo.id)) continue;

      if (now() - startedAt >= budgetMs) {
        // Round 3 reviewer fix: the reservation pass below (purge slot + up to
        // `listedCap` LISTED rows) previously ran with no ceiling of its own —
        // a slow reserved visit could push the wake past `wakeBudgetMs` even
        // though the extraction budget correctly floors at 0. Bound it to
        // whichever is earlier: the wake budget minus the purge reservation,
        // or a fixed ceiling from this trip point.
        const reservationDeadline = Math.min(
          startedAt + wakeBudgetMs - PURGE_RESERVE_MS,
          now() + RESERVATION_CEILING_MS
        );

        if (purgeReserved && !purgeProcessed && now() < reservationDeadline) {
          const purgeIdx = candidates.findIndex(
            (c, idx) => idx >= i && c.issue?.withdrawn === true
          );
          if (purgeIdx !== -1) {
            await processCandidate(candidates[purgeIdx]);
            processedIds.add(candidates[purgeIdx].id);
            purgeProcessed = true;
          }
        }

        // W-136: mirror the purge reservation for LISTED rows. Without this,
        // a full live (OPEN/CLOSED/UPCOMING) backlog burns the whole budget
        // every cycle, LISTED never gets a `runIpo` call, its rotation stamp
        // never advances, and the same `listedCap` LISTED rows are re-selected
        // forever while every other LISTED row starves (the ESDS/Priority
        // Jewels staging stall this fixes). Reserve up to `listedCap` LISTED
        // candidates — from the trip point onward, in walk order — that have
        // not already been processed this cycle (by the normal walk above or
        // by the purge slot); independent of, and can fire alongside, the
        // purge reservation.
        // `lifecycleRank(c) === 3` is the LISTED rank (see `lifecycleRank`'s
        // switch above: 0=OPEN, 1=CLOSED, 2=UPCOMING/PRE_OPEN, 3=LISTED, 4=WITHDRAWN/POSTPONED).
        const remainingListed = candidates
          .slice(i)
          .filter((c) => lifecycleRank(c) === 3 && !processedIds.has(c.id));
        listedReserved = Math.min(listedCap, remainingListed.length);
        for (const listedCandidate of remainingListed.slice(0, listedCap)) {
          if (now() >= reservationDeadline) {
            listedReservedSkippedByDeadline++;
            continue;
          }
          await processCandidate(listedCandidate);
          processedIds.add(listedCandidate.id);
          listedProcessedAfterBudget++;
        }

        // #468: mirror the purge/LISTED reservations for rank-2
        // (UPCOMING/PRE_OPEN) candidates. Without this, a full OPEN+CLOSED
        // (rank 0/1) backlog burns the whole budget every cycle, rank 2
        // never gets a `runIpo` call, and `document_fetch_state` never gets
        // a row for it — the Manika Plastech starvation this fixes. Reserve
        // up to `UPCOMING_RESERVE_SLOTS` rank-2 candidates — from the trip
        // point onward, in walk order (already soonest-`open_date`-first,
        // per `CANDIDATE_IPOS_SQL` / `orderAndCapCandidates`) — that have
        // not already been processed this cycle; independent of, and can
        // fire alongside, the purge and LISTED reservations. Gated behind
        // `ENABLE_UPCOMING_DISCOVERY_RESERVATION` (default off in prod) —
        // this changes scheduler work-selection behaviour, per the parent
        // contract's default.
        // `lifecycleRank(c) === 2` is the UPCOMING/PRE_OPEN rank (see
        // `lifecycleRank`'s switch above).
        if (FEATURE_FLAGS.ENABLE_UPCOMING_DISCOVERY_RESERVATION) {
          const remainingUpcoming = candidates
            .slice(i)
            .filter((c) => lifecycleRank(c) === 2 && !processedIds.has(c.id));
          upcomingReserved = Math.min(UPCOMING_RESERVE_SLOTS, remainingUpcoming.length);
          for (const upcomingCandidate of remainingUpcoming.slice(0, UPCOMING_RESERVE_SLOTS)) {
            if (now() >= reservationDeadline) {
              upcomingReservedSkippedByDeadline++;
              continue;
            }
            await processCandidate(upcomingCandidate);
            processedIds.add(upcomingCandidate.id);
            upcomingProcessedAfterBudget++;
          }
        }

        budgetExhausted = true;
        logger.warn(
          {
            processed: results.length,
            remaining: candidates.length - results.length,
            budgetMs,
            purgeReserved,
            purgeProcessed,
            listedReserved,
            listedProcessedAfterBudget,
            listedReservedSkippedByDeadline,
            upcomingReserved,
            upcomingProcessedAfterBudget,
            upcomingReservedSkippedByDeadline,
          },
          'Document discovery budget exhausted — remaining IPOs resume next cycle (state is persisted); a purge slot, up to listedCap LISTED slots, and (when ENABLE_UPCOMING_DISCOVERY_RESERVATION is on) an UPCOMING slot are reserved regardless of budget'
        );
        break;
      }

      await processCandidate(ipo);
      processedIds.add(ipo.id);
      if (isPurgeCandidate) purgeProcessed = true;
    }

    // PASS 1.5 — item 22 round 3 (OD-36, F-154): expand a few zips stored
    // before their other members were kept, through the runner's own
    // `expandStoredZip` (the same function the repair CLI uses). Bounded per
    // wake and idempotent (stored-zip-expansion-pass.ts). Skipped on a
    // calendar-gated wake, like every other non-live network step (D-13).
    // Non-fatal: a failure here must never stop extraction.
    if (!calendarGate.gated) {
      try {
        await runStoredZipExpansionPass({ selection: documents, expander: runner });
      } catch (error) {
        logger.warn(
          { cause: error instanceof Error ? error.message : String(error) },
          'Stored-zip member expansion pass failed (non-fatal) — the zips stay selected for the next wake'
        );
      }
    }

    // PASS 2 — extraction. W-102: over EVERY candidate (not only the ones pass
    // 1 reached before its own budget ran out), so a slow discovery pass never
    // starves extraction. Runs only when the flag is on AND the cycle lock was
    // acquired above; gated the same way the old per-IPO hook was, just moved
    // out from under the discovery budget. Non-fatal per candidate — one IPO's
    // extraction failure must not stop the rest.
    //
    // Cycle-overrun RCA: extraction gets whatever is LEFT of the shared wake
    // budget after discovery (PASS 1, above) — never the fixed
    // `DEFAULT_EXTRACTION_BUDGET_MS` on top of it — with `PURGE_RESERVE_MS`
    // held back for the purge step that runs later in the same wake
    // (`triggerDocumentPurge` in index.ts). `options.extractionBudgetMs`
    // (tests, or a caller with a better estimate) bypasses this arithmetic.
    const extractionBudgetMs =
      options.extractionBudgetMs ??
      Math.max(0, Math.min(DEFAULT_EXTRACTION_BUDGET_MS, wakeBudgetMs - (now() - startedAt) - PURGE_RESERVE_MS));
    if (FEATURE_FLAGS.ENABLE_FILING_AUTO_PERSIST) {
      if (!lockToken) {
        // Logged once above when the lock failed.
      } else {
        const extractionStartedAt = now();
        // Owner delegation 2026-09-24 (F-158/OD-90 follow-up): PASS 2 (this
        // loop, and ONLY this loop — discovery/PASS 1 above already ran over
        // `candidates` alone, and PASS 2.5/PASS 3 below stay on `candidates`
        // too) additionally considers every IPO holding a stored, never-read,
        // extractable document (PENDING, purged_unread=false) even when it is
        // outside the live window `candidates` is built from. Additive only —
        // `alreadyCandidateIds` excludes anything `candidates` already names,
        // so no IPO is ever dispatched twice.
        let extractionOnlyCandidates: ExtractionOnlyCandidate[] = [];
        try {
          const alreadyCandidateIds = new Set(candidates.map((c) => c.id));
          const eligible = (await loadExtractionOnlyCandidateIpos()).filter(
            (ipo) => !alreadyCandidateIds.has(ipo.id)
          );
          // Owner-facing cap (OD-98 review round 3): measured on staging, 95
          // PENDING/not-purged documents already sit outside the live window —
          // uncapped, the first wake after deploy would add all 95 to this
          // loop in one cycle, risking the wake-budget ceiling and starving
          // the live data slots. Oldest eligible document first, so a backlog
          // drains FIFO across cycles; the deferred count is logged below.
          const { selected, deferred } = capExtractionOnlyCandidates(eligible);
          extractionOnlyCandidates = selected;
          if (selected.length > 0 || deferred > 0) {
            logger.info(
              {
                selected: selected.length,
                deferred,
                cap: EXTRACTION_ONLY_PER_CYCLE,
                ipoIds: selected.map((c) => c.id),
              },
              'Extraction-only candidates outside the live window (F-158/OD-98 stranded-readmit follow-up)'
            );
          }
        } catch (error) {
          logger.warn(
            { cause: error instanceof Error ? error.message : String(error) },
            'Loading extraction-only candidates failed (non-fatal) — this cycle extracts live-window candidates only'
          );
        }
        const extractionCandidates: ExtractionOnlyCandidate[] = [
          ...candidates.map((c) => ({ id: c.id, companyName: c.companyName, slug: c.slug ?? null, segment: c.segment ?? null })),
          ...extractionOnlyCandidates,
        ];
        // Signal-ownership R6 (failures carry their cause): an extraction-only
        // candidate is selected specifically because it is believed STORED
        // (F-158/OD-98) — so if `processPendingFilings` still skips every one
        // of its documents, that reason (already extracted, MANUAL_REVIEW,
        // backoff window, or — were the predicate above ever wrong again — no
        // sha256/no stored file) must be visible, not silently absorbed. Only
        // logged for THIS additive set; live-window candidates already surface
        // their own signal via `spawned/failed/skippedBudget` above.
        const extractionOnlyIds = new Set(extractionOnlyCandidates.map((c) => c.id));
        // W-168: one summary line per cycle — accumulated across every
        // candidate IPO's `processPendingFilings` call, logged once after
        // this loop (not per IPO, which would bury the cycle-wide picture
        // the live evidence needed: three failing anchors in a row was only
        // visible by reading every per-IPO log line by hand).
        const anchorCycleTotals = { considered: 0, spawned: 0, persisted: 0, manualReview: 0, failed: 0, markerWriteFailed: 0 };
        // #1247 item 4: a pending anchor is NOT phase-filtered inside
        // `processPendingFilings` the way filing documents are, so calling it
        // more than once for the same IPO this cycle (the reservation split
        // below can do that) would try the same pending anchor again on every
        // repeat call. Every call after an IPO's first this cycle sets
        // `skipAnchorPass: true`.
        const anchorsHandledIpoIds = new Set<string>();
        const rereadIpos: ExtractionOnlyCandidate[] = [];
        let rereadsSpawned = 0;
        // #1247 r1 review (MAJOR): a document already ATTEMPTED this cycle —
        // any outcome, filing/anchor/corrigendum, success or failure or box-
        // busy — is never offered to `processPendingFilings` again, whatever
        // pass or call re-selects it. Without this, a pre-pass re-read that
        // hard-fails is stamped FAILED (not COMPLETED), so `isNeverRead`
        // reads it as fresh again and the fresh pass spawns the SAME document
        // a second time in the same cycle.
        const attemptedDocumentIds = new Set<string>();
        // #1247 r1 review (MINOR-1): once ANY call this cycle reports the box
        // busy, every remaining pass stops immediately — a busy box is a
        // signal about the WHOLE box, not one IPO's call, and the old single
        // pass already ended entirely on the first busy signal (previously
        // each `processPendingFilings` call only ended ITS OWN candidate
        // list, so a cycle with many IPOs could still wait ~90s at each one).
        let boxBusyThisCycle = false;
        /**
         * One `processPendingFilings` call for one IPO, shared by every pass
         * below so the extraction-time-budget check, deadline wiring, cycle
         * logging and the item-4/MAJOR guards live in exactly one place.
         * `{ ok: false, reason: 'budget' }` — the wall-clock extraction
         * budget has already tripped; every caller stops ALL remaining
         * passes. `{ ok: false, reason: 'error' }` — this ONE IPO's call
         * threw; callers skip it and continue with the next IPO (matching
         * the old per-IPO try/catch — a single IPO's throw must not cancel
         * the rest of the cycle). `{ ok: true, result }` — normal; the
         * caller also checks `result.boxBusy` (MINOR-1, above).
         */
        // #1247 r1 review: `scraper/` runs with `strict: false` (no
        // strictNullChecks), so a `{ ok: false; reason } | { ok: true;
        // result }` discriminated union does not narrow through `if
        // (!outcome.ok)` here the way it would under strict mode — TS keeps
        // reporting the full union at every access. A single non-discriminated
        // shape with optional fields (checked directly, non-null-asserted
        // where a caller has already checked the guard field — the existing
        // pattern in this file, e.g. `autoPersistDeps!`) sidesteps that.
        interface CallOnceOutcome {
          ok: boolean;
          reason?: 'budget' | 'error';
          result?: AutoPersistResult;
        }
        const callOnce = async (ipo: ExtractionOnlyCandidate): Promise<CallOnceOutcome> => {
          if (now() - extractionStartedAt >= extractionBudgetMs) {
            extractionExhausted = true;
            logger.warn(
              { extractionBudgetMs },
              'Document extraction budget exhausted — remaining candidates resume next cycle (spawn budget/state persisted)'
            );
            return { ok: false, reason: 'budget' };
          }
          try {
            if (!autoPersistDeps) {
              autoPersistDeps = buildAutoPersistDeps();
              autoPersistDeps.spawnBudget = spawnBudget;
              autoPersistDeps.anchorSpawnBudget = anchorSpawnBudget;
              autoPersistDeps.attemptedDocumentIds = attemptedDocumentIds;
            }
            // F3: same absolute deadline + clock on every call this cycle, so
            // the per-document deadline check inside `processPendingFilings`
            // reads consistently with this loop's own extraction-budget check.
            autoPersistDeps.deadlineMs = extractionStartedAt + extractionBudgetMs;
            autoPersistDeps.now = now;
            autoPersistDeps.skipAnchorPass = anchorsHandledIpoIds.has(ipo.id);
            const autoPersist = await processPendingFilings(
              {
                id: ipo.id,
                companyName: ipo.companyName,
                slug: ipo.slug ?? null,
                segment: ipo.segment ?? null,
              },
              autoPersistDeps
            );
            anchorsHandledIpoIds.add(ipo.id);
            if (autoPersist.spawned > 0 || autoPersist.failed > 0 || autoPersist.skippedBudget > 0) {
              logger.info(
                { ipoId: ipo.id, company: ipo.companyName, ...autoPersist },
                'Filing auto-persist complete for one IPO'
              );
            }
            if (extractionOnlyIds.has(ipo.id) && autoPersist.skipped.length > 0) {
              logger.warn(
                { ipoId: ipo.id, slug: ipo.slug, company: ipo.companyName, reasons: autoPersist.skipped },
                'Extraction-only candidate (F-158/OD-98) skipped by processPendingFilings — see reasons'
              );
            }
            anchorCycleTotals.considered += autoPersist.anchorsConsidered;
            anchorCycleTotals.spawned += autoPersist.anchorsSpawned;
            anchorCycleTotals.persisted += autoPersist.anchorsPersisted;
            anchorCycleTotals.manualReview += autoPersist.anchorsManualReview;
            anchorCycleTotals.failed += autoPersist.anchorsFailed;
            // #648: rolls filing- and anchor-side marker-write failures into the
            // one line this cycle already prints below — signal-ownership.md
            // R1 (a count, printed where a human reads the cycle already).
            anchorCycleTotals.markerWriteFailed += autoPersist.markerWriteFailed;
            if (autoPersist.boxBusy) {
              boxBusyThisCycle = true;
              extractionExhausted = true;
              logger.warn(
                { ipoId: ipo.id },
                'box busy: ending the whole extraction pass for this cycle, not just this IPO (#1247 r1 MINOR-1)'
              );
            }
            return { ok: true, result: autoPersist };
          } catch (error) {
            logger.error(
              { ipoId: ipo.id, error: error instanceof Error ? error.message : String(error) },
              'Filing auto-persist threw (non-fatal) — continuing the cycle'
            );
            return { ok: false, reason: 'error' };
          }
        };

        // #1247 item 1: never-read documents no longer get first call on the
        // WHOLE budget — a busy week of new filings could starve extractor-
        // version re-reads for weeks (measured: ~7.4 new docs/day against 9
        // slots/day leaves re-reads ~1.6/day; 22 re-opened RHP/DRHP docs took
        // ~2 weeks to drain, zero in a busy week). Fix, in three short passes
        // over the SAME shared `spawnBudget`:
        //   1. a reservation pre-pass, capped to `RESERVED_REREAD_SLOTS`,
        //      offered to re-reads FIRST — it spends a slot only when a
        //      re-read is actually pending, in candidate order (live IPOs,
        //      OPEN -> CLOSED -> UPCOMING, first);
        //   2. the never-read ("fresh") pass gets whatever the reservation
        //      pre-pass did NOT spend — unchanged full budget when nothing
        //      was pending to reserve for (spec silent on the exact split;
        //      this follows the "detection floor" style of every other
        //      reservation in this file — a fixed, small, always-checked
        //      slot rather than a percentage);
        //   3. a re-read top-up pass spends whatever is left after (1) and
        //      (2) on any IPO the fresh pass found still holding re-reads
        //      (`rereadsDeferred`) — so a light day (few/no fresh documents)
        //      still lets re-reads use the rest of the budget, exactly as
        //      before this fix.
        const RESERVED_REREAD_SLOTS = 1;
        // Item 45 (OD-164(g), spec §2.5.6 item 7): the re-read passes visit IPOs in `orderForRereads`
        // order (about to be purged, then upcoming/open, then closed), and also reach an IPO outside the live window whose stored document a
        // version bump re-opened — at most EXTRACTION_ONLY_PER_CYCLE of those per cycle, the same small
        // cap the never-read extraction-only set uses. Re-reads stay inside the same spawn budget.
        let rereadById = new Map<string, RereadCandidate>();
        let outOfWindowRereads: ExtractionOnlyCandidate[] = [];
        let rereadOrder: ExtractionOnlyCandidate[] = extractionCandidates;
        let anchorRereads: ExtractionOnlyCandidate[] = [];
        try {
          const selection = await loadRereadCandidatesRestoring();
          const { skippedNoFile, unknownFile } = selection;
          // D177: only IPOs in the window (or named) are re-read; the rest are counted apart and stay pending.
          const rereadCandidates = selection.candidates.filter((c) => !c.outsideRereadWindow);
          const older = selection.candidates.filter((c) => c.outsideRereadWindow);
          rereadById = new Map(rereadCandidates.map((c) => [c.id, c]));
          const plan = planRereadPasses(extractionCandidates, rereadCandidates);
          outOfWindowRereads = plan.outOfWindow;
          rereadOrder = plan.order;
          const anchors = (selection.anchors ?? []).filter((c) => !c.outsideRereadWindow);
          anchorRereads = orderForRereads(anchors, new Map(anchors.map((c) => [c.id, c])));
          // A re-read reaches only these IPOs; their anchors are not this pass's business.
          for (const c of outOfWindowRereads) anchorsHandledIpoIds.add(c.id);
          if (selection.candidates.length > 0 || skippedNoFile > 0 || unknownFile > 0) {
            logger.info(
              {
                rereadIpos: rereadCandidates.length,
                rereadDocuments: rereadCandidates.reduce((n, c) => n + (c.pendingDocuments ?? 0), 0),
                // D177: left on their old reader version on purpose, so a flat number here is not a stuck queue.
                olderNotRereadIpos: older.length,
                olderNotRereadDocuments: older.reduce((n, c) => n + (c.pendingDocuments ?? 0), 0),
                olderNotRereadIds: older.slice(0, REREAD_LOG_IDS_CAP).map((c) => c.slug ?? c.id),
                outOfWindowSelected: outOfWindowRereads.length,
                outOfWindowDeferred: plan.outOfWindowDeferred,
                skippedNoFile,
                // signal-ownership R1: a count is resolved to identities (capped).
                skippedNoFileIds: selection.skippedNoFileIds.slice(0, REREAD_LOG_IDS_CAP),
                // A directory that could not be read is not a purged file: retried next cycle.
                unknownFile,
                unknownFileCauses: selection.unknownFileCauses.slice(0, REREAD_LOG_IDS_CAP),
                extractorVersion: EXTRACTOR_VERSION,
              },
              'Extractor-version re-read candidates (item 45): purged files are skipped, never retried; unreadable directories are retried next cycle'
            );
          }
        } catch (error) {
          logger.warn(
            { cause: error instanceof Error ? error.message : String(error) },
            'Loading re-read candidates failed (non-fatal) — this cycle re-reads in lifecycle order, live window only'
          );
        }
        spawnBudget.phase = 'rereads';
        const reservationCap = Math.min(RESERVED_REREAD_SLOTS, spawnBudget.remaining);
        const budgetBeforeReservation = spawnBudget.remaining;
        spawnBudget.remaining = reservationCap;
        spawnBudget.pairOverdraw = budgetBeforeReservation - reservationCap;
        for (const { ipo, finalsOnly } of rereadVisits(rereadOrder, rereadById)) {
          if (boxBusyThisCycle || spawnBudget.remaining <= 0) break;
          spawnBudget.finalsOnly = finalsOnly;
          const outcome = await callOnce(ipo);
          // #1247 r1 review (MINOR-2): an 'error' (this ONE IPO's call threw)
          // skips just that IPO and continues — it must not read the same as
          // 'budget' (which correctly stops every remaining pass).
          if (!outcome.ok) {
            if (outcome.reason === 'budget') break;
            continue;
          }
          rereadsSpawned += outcome.result!.spawned;
          if (boxBusyThisCycle) break; // MINOR-1: busy stops this pass too
        }
        const spentOnReservation = reservationCap - spawnBudget.remaining;
        spawnBudget.remaining = budgetBeforeReservation - spentOnReservation;
        spawnBudget.pairOverdraw = 0;
        spawnBudget.finalsOnly = false;

        spawnBudget.phase = 'fresh';
        for (const ipo of extractionCandidates) {
          if (boxBusyThisCycle) break;
          const outcome = await callOnce(ipo);
          if (!outcome.ok) {
            if (outcome.reason === 'budget') break;
            continue;
          }
          if ((outcome.result!.rereadsDeferred ?? 0) > 0) rereadIpos.push(ipo);
          if (boxBusyThisCycle) break;
        }

        spawnBudget.phase = 'rereads';
        const topUpIds = new Set(rereadIpos.map((c) => c.id));
        for (const c of outOfWindowRereads) if (!topUpIds.has(c.id)) rereadIpos.push(c);
        const topUpList = orderForRereads(rereadIpos, rereadById);
        for (const { ipo, finalsOnly } of rereadVisits(topUpList, rereadById)) {
          if (boxBusyThisCycle || spawnBudget.remaining <= 0) break;
          spawnBudget.finalsOnly = finalsOnly;
          const outcome = await callOnce(ipo);
          if (!outcome.ok) {
            if (outcome.reason === 'budget') break;
            continue;
          }
          rereadsSpawned += outcome.result!.spawned;
          if (boxBusyThisCycle) break;
        }
        spawnBudget.phase = undefined;
        spawnBudget.finalsOnly = false;
        // Stored anchor reports read by an older anchor reader, last so every other document goes first.
        // They draw only on the anchor budget: the filing budget is closed for these calls.
        for (const ipo of anchorRereads) {
          if (boxBusyThisCycle || anchorSpawnBudget.remaining <= 0) break;
          anchorsHandledIpoIds.delete(ipo.id);
          const filingBudgetLeft = spawnBudget.remaining;
          spawnBudget.remaining = 0;
          const outcome = await callOnce(ipo);
          spawnBudget.remaining = filingBudgetLeft;
          if (!outcome.ok && outcome.reason === 'budget') break;
        }
        if (rereadIpos.length > 0 || rereadsSpawned > 0) {
          logger.info(
            { rereadIpos: rereadIpos.length, rereadsSpawned, spawnBudgetRemaining: spawnBudget.remaining },
            'Extractor-version re-read pass (reservation pre-pass + top-up, #1247 item 1)'
          );
        }
        // W-168: log even when everything was zero — a silent cycle IS the
        // evidence that nothing starved anything, and its absence would be
        // exactly the gap the live-evidence incident exposed (no single line
        // said how the cycle's spawn budget was actually spent on anchors).
        logger.info(
          { ...anchorCycleTotals, anchorSpawnBudgetRemaining: anchorSpawnBudget.remaining },
          'Anchor auto-persist summary for this cycle (W-168)'
        );
      }
    }

    // PASS 2.5 — field-plan generation (item 5 slice s4). Runs BEFORE the
    // field-plan walk (PASS 3, item 6): the walk consumes the rows this
    // writes, so generating after it would leave every new row unasked until
    // the NEXT cycle. Over the SAME
    // `candidates` the cycle already selected — no new selection logic.
    // RECONCILED, NEVER REGENERATED: `upsertGeneratedRows` inserts rows for
    // (ipo, table, row_key, field) keys that do not already exist (design
    // §2.3); since item 3 slice S7 (#732), and since #893's same-version
    // override fix, it ALSO re-ranks an existing NON-SUPPLIED row in place
    // whenever the effective source order actually changed — a higher
    // `manifest_version`, OR a different rank1/2/3_source, OR a different
    // `policy_origin` at the SAME version (an override set or expired). A
    // SUPPLIED row is never touched by this upsert (unchanged from main
    // before item 3; see #968 for the still-open, out-of-scope question of
    // ever reopening one). A re-plan that changes nothing — same ranks, same
    // policy_origin, same or lower version — still writes and mutates
    // nothing. Non-fatal per IPO — one IPO's plan-generation failure must
    // not stop the rest of the cycle.
    //
    // Review fix (Tier B, #693): mirrors PASS 2's ceiling exactly rather
    // than inventing a third convention — PASS 3 takes whatever remains of
    // the shared wake budget after PASS 1 + PASS 2, checked BETWEEN IPOs.
    // A zero-or-negative remainder is LOGGED and the whole pass is skipped
    // (never silently iterated with an already-blown deadline) — the flag
    // ships OFF and the per-IPO cost is small today, but "add the ceiling
    // before flipping the flag" is a promise with nothing enforcing it, so
    // it is built now while it is cheap and risk-free.
    // PASS 2.5 runs BEFORE the walk, so its ceiling must also hold back
    // `PURGE_RESERVE_MS` -- generation that ate the whole wake would starve
    // the very walk that consumes the rows it just wrote.
    const fieldPlanGenBudgetMs =
      options.fieldPlanBudgetMs ??
      Math.max(0, wakeBudgetMs - (now() - startedAt) - PURGE_RESERVE_MS);
    if (FEATURE_FLAGS.ENABLE_FIELD_PLAN) {
      if (fieldPlanGenBudgetMs <= 0) {
        fieldPlanGenSkippedNoBudget = true;
        logger.warn(
          { fieldPlanGenBudgetMs },
          'Field-plan generation skipped — no wake budget remains after discovery/extraction (item 5 slice s4)'
        );
      } else {
        const fieldPlanStartedAt = now();
        const fieldPlanTotals = {
          ipos: 0,
          rowsInserted: 0,
          rowsReranked: 0,
          settledReopened: 0,
          settledRetargeted: 0,
          settledRestoreDue: 0,
          failed: 0,
        };
        for (const ipo of candidates) {
          if (now() - fieldPlanStartedAt >= fieldPlanGenBudgetMs) {
            fieldPlanGenExhausted = true;
            logger.warn(
              {
                fieldPlanGenBudgetMs,
                processed: fieldPlanTotals.ipos,
                remaining: candidates.length - fieldPlanTotals.ipos,
              },
              'Field-plan generation budget exhausted — remaining IPOs resume next cycle (item 5 slice s4)'
            );
            break;
          }
          try {
            // CRITICAL-1 fix (S4 review round 2): override-aware entry point -- an active
            // field_source_overrides row now changes the ranks a NEWLY GENERATED plan row is
            // planted with, not just what the walk asks at read time.
            // OD-76: the SAME planting function the closed-IPO job uses -- one
            // code path for "create this IPO's plan rows".
            const planted = await plantFieldPlanForIpo(
              {
                id: ipo.id,
                segment: (ipo.segment as 'MAINBOARD' | 'SME' | null) ?? null,
                listingExchanges: ipo.listingExchanges ?? null,
              },
              { overrides: fieldSourceOverridesReader, fieldPlanRepository, lockIpoType: plantLock }
            );
            if (planted.rowsGenerated === 0) continue;
            fieldPlanTotals.ipos++;
            fieldPlanTotals.rowsInserted += planted.inserted;
            fieldPlanTotals.rowsReranked += planted.updated;
            // #968 (OD-95): settled rows an override reopened, moved or restored this pass.
            fieldPlanTotals.settledReopened += planted.settledReopened ?? 0;
            fieldPlanTotals.settledRetargeted += planted.settledRetargeted ?? 0;
            fieldPlanTotals.settledRestoreDue += planted.settledRestoreDue ?? 0;
          } catch (error) {
            fieldPlanTotals.failed++;
            logger.error(
              { ipoId: ipo.id, error: error instanceof Error ? error.message : String(error) },
              'Field-plan generation threw (non-fatal) — continuing the cycle'
            );
          }
        }
        // UNCONDITIONAL on purpose. A summary gated on `rowsInserted > 0`
        // goes silent on exactly the cycle the reconciled-not-regenerated
        // proof reads -- the second wake, where zero new rows IS the expected
        // result -- making "everything was already planned" look identical to
        // "PASS 2.5 never ran". A pass that ran always says so.
        logger.info(fieldPlanTotals, 'PASS 2.5 field-plan generation summary for this cycle (item 5 slice s4)');
      }
    }
    // PASS 3 — the field-plan walk (item 6). Runs AFTER extraction for the
    // same reason PASS 2 runs after discovery: it re-asks fields, and a field
    // whose answer arrived in a document PASS 2 just extracted should be
    // asked against that document, not against the state before it.
    //
    // Budget: PASS 3 gets whatever is LEFT of the SHARED wake budget after
    // PASS 1 and PASS 2 — never a fixed budget on top of it — with
    // `PURGE_RESERVE_MS` still held back for the purge step that runs later
    // in the same wake (`triggerDocumentPurge` in index.ts). This mirrors
    // PASS 2's own arithmetic exactly (see `extractionBudgetMs` above); a
    // fourth reserved slot is how a cycle overruns its wake.
    //
    // A zero or negative remainder means PASS 1+2 consumed the wake. That is
    // logged rather than silently skipped: the staging proof says in so many
    // words that a quiet plan table must not be read as evidence the walk
    // works until this line has been checked.
    const fieldPlanBudgetMs = Math.max(0, wakeBudgetMs - (now() - startedAt) - PURGE_RESERVE_MS);
    if (FEATURE_FLAGS.ENABLE_FIELD_PLAN_WALK) {
      if (fieldPlanBudgetMs <= 0) {
        fieldPlanWalkSkippedNoBudget = true;
        logger.warn(
          { wakeBudgetMs, elapsedMs: now() - startedAt, purgeReserveMs: PURGE_RESERVE_MS },
          'PASS 3 (field-plan walk) got NO budget this cycle — PASS 1+2 consumed the wake. The plan table is unchanged because the walk never ran, not because there was nothing to do.'
        );
      } else if (!fieldPlanWalkHasFetchers()) {
        // The flag is on but no source adapter is registered.
        //
        // The ORIGINAL reason was that running would mark every field
        // EXHAUSTED, a terminal state. That is no longer what happens: since
        // the F1 fix a missing adapter is classified TRANSIENT, so an
        // unguarded run would record the non-terminal CHECK_FAILED and the
        // fields would stay askable. The refusal is still right, for a
        // smaller and now-accurate reason: every field would be claimed,
        // charged an attempt, and re-asked every data slot for work no
        // source was ever asked to do -- pointless churn that also delays the
        // first real pass once the adapters land. It is no longer a
        // data-destroying bug, so the guard is cheap insurance rather than
        // the last line of defence.
        logger.warn(
          { fieldPlanBudgetMs },
          'PASS 3 (field-plan walk) is FLAGGED ON but has no registered source fetchers — refusing to run rather than marking every field EXHAUSTED unasked. The per-source adapters are the second half of enabling this (field-plan-walk-deps.ts).'
        );
      } else {
        const fieldPlanStartedAt = now();
        const fieldPlanDeadlineMs = fieldPlanStartedAt + fieldPlanBudgetMs;
        const walkRepository = new IpoFieldPlanRepository(db, redis);
        // Every counter the walk returns is aggregated here, because a
        // counter with no consumer is not detection, it is a variable
        // (signal-ownership R1/R3). Two of these decide whether this pass was
        // healthy at all:
        //   fieldsCheckFailed -- the number that distinguishes "the walk is
        //     working" from "every field is failing transiently and being
        //     re-asked every data slot forever". Without it the F1 fix is
        //     invisible: the plan looks busy and nothing is ever supplied.
        //   outcomesFailed -- the DB-unreachable signal F4 exists to surface.
        //     If this is non-zero the walk is releasing claims it could not
        //     settle, and no other line says so.
        const walkTotals = {
          iposWalked: 0,
          fieldsAttempted: 0,
          fieldsSupplied: 0,
          fieldsExhausted: 0,
          fieldsCheckFailed: 0,
          fieldsNotAvailableYet: 0,
          fieldsProvisional: 0,
          fieldsWriteSkipped: 0,
          fieldsSkippedProtected: 0,
          outcomesRefused: 0,
          outcomesFailed: 0,
        };
        // Review round 2 (signal-ownership R1: a count is not a reading) --
        // identities behind fieldsWriteSkipped/fieldsExhausted across every
        // IPO's walk this cycle, capped the same way BlockedDocumentDetail
        // (#623) caps its own name list, so the summary line stays readable
        // even on a bad cycle rather than growing unbounded.
        const MAX_WALK_IDENTITY_LINES = 50;
        const droppedWriteLines: string[] = [];
        const exhaustedFieldLines: string[] = [];
        // #1498 (OD-171): every row a newer document record re-opened, with its outcome.
        const receiptReopenedLines: string[] = [];
        let receiptReopenedCount = 0;
        // Review round 3, MINOR-3 (real cost): these two used to be called
        // INSIDE `for (const ipo of candidates)` below, so the BSE board and
        // Chittorgarh list were re-fetched once per IPO (40x per cycle on
        // staging), defeating ruling 33's per-cycle memo entirely —
        // `field-plan-walk-deps.ts`'s own header says "PASS 3 builds it once
        // per cycle"; the call site did not match its own contract. Hoisted
        // above the loop: built once, the SAME instances handed to every
        // IPO's walk.
        const fieldPlanOrchestrator = buildFieldPlanWalkOrchestrator();
        const fieldPlanFetchers = buildFieldPlanWalkFetchers();
        // #884: one gap key per cycle — a gap row is re-offered only when it changes.
        const fieldPlanGapKeys = buildFieldPlanGapKeySource({ fetchers: fieldPlanFetchers, extractorVersion: EXTRACTOR_VERSION });
        // S3b-2: hoisted once per cycle, same convention as the two builders above — a no-op
        // unless FEATURE_FLAGS.ENABLE_VERDICT_WRITER is true (field-plan-walk.ts's own guard).
        const fieldPlanWitnessVerdictWriter = buildFieldPlanWalkWitnessVerdictWriter();
        // #968 fix round 1: supersession check + admin conflicts writer for override-reopened rows.
        const fieldPlanReopenDeps = buildFieldPlanWalkReopenDeps();
        // §2.4 clarification: an admin-held field is asked (witnesses) and never written.
        const fieldPlanHoldDeps = buildFieldPlanWalkHoldDeps();
        // #1498 (OD-171): the document types each DOC rank reads, so only such a record re-opens a row.
        const fieldPlanReceiptDocTypes = buildFieldPlanReceiptDocTypes();
        // OD-171 amended: a DOC-fetcher logic change (DOC_FETCHER_LOGIC_SINCE) re-asks rows attempted before it, once.
        const fieldPlanFetcherChange = buildDocFetcherChangeReask(fieldPlanReceiptDocTypes);
        // The document worklist goes first (it holds the open and upcoming issues), then every other IPO in
        // the live window: a field can be missing on an IPO that has no document work (E-fl-plan).
        const walkList: Array<{ id: string; slug?: string | null }> = [...candidates];
        try {
          walkList.push(...(await loadFieldWalkRemainder(new Set(candidates.map((c) => c.id)), calendarGate.gated)));
        } catch (error) {
          logger.warn(
            { cause: error instanceof Error ? error.message : String(error) },
            'PASS 3: could not load the live-window IPOs outside the document worklist (non-fatal) — walking the worklist only'
          );
        }
        for (const ipo of walkList) {
          if (now() >= fieldPlanDeadlineMs) {
            fieldPlanWalkExhausted = true;
            logger.warn(
              { fieldPlanBudgetMs, ...walkTotals },
              'PASS 3 field-plan budget exhausted — remaining IPOs resume next cycle (every settled field is already committed)'
            );
            break;
          }
          try {
            const walk = await walkFieldPlanForIPO(
              ipo.id,
              {
                fieldPlanRepository: walkRepository as never,
                orchestrator: fieldPlanOrchestrator,
                sourceFetchers: fieldPlanFetchers,
                gapKeys: fieldPlanGapKeys,
                // Review round 2, RCA1: the walk's write path needs the
                // existing row's identity to write through `preResolvedIPO`
                // rather than falling into consolidatedUpsertIPO's CREATE
                // path — reuse the SAME repository instance this function
                // already opened (line ~1161), never a second one.
                ipoRepository,
                // CRITICAL-1 fix (S4 review round 2): wires layer 2 (field_source_overrides) into
                // the real production walk -- the ONLY thing missing was this line; the walk's
                // default resolver was already override-aware and safe when the table is absent.
                overrides: fieldSourceOverridesReader,
                trackWitnessVerdict: fieldPlanWitnessVerdictWriter,
                ...fieldPlanReopenDeps,
                ...fieldPlanHoldDeps,
                receiptDocTypes: fieldPlanReceiptDocTypes,
                fetcherChange: fieldPlanFetcherChange,
              },
              { deadlineMs: fieldPlanDeadlineMs, now }
            );
            walkTotals.iposWalked += 1;
            walkTotals.fieldsAttempted += walk.fieldsAttempted;
            walkTotals.fieldsSupplied += walk.fieldsSupplied;
            walkTotals.fieldsExhausted += walk.fieldsExhausted;
            walkTotals.fieldsCheckFailed += walk.fieldsCheckFailed;
            walkTotals.fieldsNotAvailableYet += walk.fieldsNotAvailableYet;
            walkTotals.fieldsProvisional += walk.fieldsProvisional;
            walkTotals.fieldsWriteSkipped += walk.fieldsWriteSkipped;
            walkTotals.fieldsSkippedProtected += walk.fieldsSkippedProtected;
            walkTotals.outcomesRefused += walk.outcomesRefused;
            walkTotals.outcomesFailed += walk.outcomesFailed;
            if (droppedWriteLines.length < MAX_WALK_IDENTITY_LINES) {
              for (const d of walk.droppedWrites) {
                droppedWriteLines.push(`${ipo.id}:${d.tableName}.${d.fieldName} (source=${d.source}, ${d.skipReason})`);
              }
            }
            if (exhaustedFieldLines.length < MAX_WALK_IDENTITY_LINES) {
              for (const e of walk.exhaustedFields) {
                exhaustedFieldLines.push(`${ipo.id}:${e.tableName}.${e.fieldName}`);
              }
            }
            for (const r of walk.receiptReopened ?? []) {
              receiptReopenedCount += 1;
              if (receiptReopenedLines.length < MAX_WALK_IDENTITY_LINES) {
                receiptReopenedLines.push(
                  `${ipo.slug ?? ipo.id}:${r.tableName}${r.rowKey ? `[${r.rowKey}]` : ''}.${r.fieldName} ${r.stateBefore}/${r.attemptsBefore} -> ${r.outcome}`
                );
              }
            }
          } catch (error) {
            // Non-fatal per IPO, exactly like PASS 2 — one IPO's walk failing
            // must not stop the rest, and the claim it held goes stale and is
            // reclaimed rather than stranded.
            logger.error(
              { ipoId: ipo.id, error: error instanceof Error ? error.message : String(error) },
              'Field-plan walk threw for one IPO (non-fatal) — continuing the cycle'
            );
          }
        }
        // Logged even when every count is zero: a silent cycle IS the evidence
        // that the walk ran and found nothing due, which is a different fact
        // from the walk never running (the branch above).
        logger.info(
          {
            ...walkTotals,
            fieldPlanBudgetMs,
            elapsedMs: now() - fieldPlanStartedAt,
            // Review round 2 (signal-ownership R1): identities, not just
            // counts — capped at MAX_WALK_IDENTITY_LINES per class.
            droppedWrites: droppedWriteLines,
            exhaustedFields: exhaustedFieldLines,
            receiptReopenedCount,
            receiptReopened: receiptReopenedLines,
          },
          'PASS 3 field-plan walk summary for this cycle (item 6)'
        );

        // Item 42 (OD-163(a)+(b)): stored values written outside the walk get their listed sources'
        // answers recorded (answers only, no page value). Runs AFTER every candidate's due fields, in
        // what is left of the SAME PASS 3 deadline (B4(a): the live tier runs first), and never for
        // a LISTED IPO here -- LISTED runs it in the 22:00 closed-IPO job inside that job's cap.
        if (!fieldPlanWalkExhausted && fieldPlanHoldDeps.trackHeldFieldWitnesses && FEATURE_FLAGS.ENABLE_VERDICT_WRITER) {
          const answersRoundStore = buildAnswersRoundStore(db as never);
          for (const ipo of candidates) {
            if (now() >= fieldPlanDeadlineMs) break;
            try {
              await runAnswersOnlyRound(
                ipo.id,
                {
                  fieldPlanRepository: walkRepository as never,
                  orchestrator: fieldPlanOrchestrator,
                  sourceFetchers: fieldPlanFetchers,
                  ipoRepository,
                  overrides: fieldSourceOverridesReader,
                  trackHeldFieldWitnesses: fieldPlanHoldDeps.trackHeldFieldWitnesses,
                },
                answersRoundStore,
                { deadlineMs: fieldPlanDeadlineMs, now },
                { listedAllowed: false }
              );
            } catch (error) {
              logger.warn(
                { ipoId: ipo.id, error: error instanceof Error ? error.message : String(error) },
                'answers-only round threw for one IPO (non-fatal); no value was changed'
              );
            }
          }
        }
      }
    }

    // F4 (S-02 round 6): tally extraction_blocked/extraction_failed AFTER
    // pass 2 has run, across EVERY candidate IPO — not only the ones pass 1
    // reached before its own budget ran out, and reading state AFTER pass 2
    // had a chance to write it. A document pass 2 just pushed into
    // MANUAL_REVIEW or FAILED shows up in THIS cycle's summary, not a cycle
    // late. Non-fatal per IPO — a read failure here must not fail the cycle.
    for (const ipo of candidates) {
      try {
        for (const d of await documents.findByIPO(ipo.id)) {
          const extractionStatus = (d as { extractionStatus?: string | null }).extractionStatus;
          const extractionError = (d as { extractionError?: string | null }).extractionError ?? null;
          const docType = (d as { type?: string }).type ?? 'UNKNOWN';
          if (extractionStatus === 'MANUAL_REVIEW') {
            extractionBlocked++;
            blockedDocumentDetails.push({
              documentId: d.id,
              companyName: ipo.companyName,
              docType,
              status: 'MANUAL_REVIEW',
              reason: extractionError,
              reasonClass: classifyBlockedReason(extractionError),
            });
          } else if (extractionStatus === 'FAILED') {
            extractionFailed++;
            if (extractionError) {
              blockedDocumentDetails.push({
                documentId: d.id,
                companyName: ipo.companyName,
                docType,
                status: 'FAILED',
                reason: extractionError,
                reasonClass: classifyBlockedReason(extractionError),
              });
            }
          }
        }
      } catch (error) {
        logger.warn(
          { ipoId: ipo.id, error: error instanceof Error ? error.message : String(error) },
          'Could not load document extraction status for the cycle summary (non-fatal)'
        );
      }
    }

    // #623: name every blocked document and its reason, grouped by class, right
    // after the existing bare-count summary line — see formatBlockedDocumentLines.
    for (const line of formatBlockedDocumentLines(blockedDocumentDetails)) {
      logger.info({ source: 'DOCUMENTS' }, line);
    }

    const summary = summarize(
      results,
      now() - startedAt,
      budgetExhausted,
      { blocked: extractionBlocked, failed: extractionFailed },
      {
        cap: listedCap,
        deferred: listedDeferred,
        complete: listedComplete,
        enriched: listedEnriched,
        skippedUnenriched: listedSkippedUnenriched,
        reserved: listedReserved,
        processedAfterBudget: listedProcessedAfterBudget,
        reservedSkippedByDeadline: listedReservedSkippedByDeadline,
      },
      { skipped: calendarSkipped, reason: calendarGate.reason },
      {
        reserved: upcomingReserved,
        processedAfterBudget: upcomingProcessedAfterBudget,
        reservedSkippedByDeadline: upcomingReservedSkippedByDeadline,
      },
      {
        extractionExhausted,
        fieldPlanGenSkippedNoBudget,
        fieldPlanGenExhausted,
        fieldPlanWalkSkippedNoBudget,
        fieldPlanWalkExhausted,
      },
      {
        reserved: firstTouchCandidates.length,
        processed: firstTouchProcessed,
        skippedByDeadline: firstTouchSkippedByDeadline,
      }
    );

    // One scraper_logs row per cycle for source=DOCUMENTS, so the existing metrics
    // tracker and alert thresholds cover documents like any other source (§7.4).
    // Item 7: extractionBlocked > 0 also forces PARTIAL and carries
    // `extraction_blocked=<n>` in error_message, so MANUAL_REVIEW documents are
    // visible to the SAME alert path as a discovery block — no new machinery.
    // Non-fatal: a logging failure must never fail the cycle.
    try {
      await db.insert(scraperLogs).values({
        source: 'DOCUMENTS',
        status: summary.blocked > 0 || summary.extractionBlocked > 0 ? 'PARTIAL' : 'SUCCESS',
        recordsProcessed: summary.found,
        recordsFailed: summary.blocked,
        durationMs: summary.durationMs,
        // #623: `scraper_logs` has no free-form JSON metadata column (text
        // columns only — see errorMessage below), so the class breakdown rides
        // in errorMessage as a compact suffix rather than a structured field;
        // the full per-document detail lives in the log lines above, not here.
        errorMessage:
          summary.extractionBlocked > 0
            ? `extraction_blocked=${summary.extractionBlocked}${formatBlockedByClassSuffix(blockedDocumentDetails)}`
            : null,
      } as never);
    } catch (error) {
      logger.error(
        { error: error instanceof Error ? error.message : String(error) },
        'Failed to write DOCUMENTS scraper_logs row (non-fatal)'
      );
    }

    logger.info({ ...summary, byHost: counter.byHost() }, 'Document discovery cycle complete');
    return summary;
  } finally {
    // MAJOR-1 + MINOR-C: release the extraction lock so the NEXT cycle can
    // acquire it — non-fatal, skipped entirely when this cycle never held it
    // (flag off, or another cycle already had it), and now guaranteed to run
    // on EVERY exit path (return above, or a throw anywhere in the try block)
    // rather than only the successful-fallthrough path.
    if (lockToken) {
      unregisterHeldLock(FILING_EXTRACTION_LOCK_KEY, lockToken);
      try {
        await distributedLock.release(FILING_EXTRACTION_LOCK_KEY, lockToken);
      } catch (error) {
        logger.warn(
          { error: error instanceof Error ? error.message : String(error) },
          'Failed to release filing auto-persist lock (non-fatal — it will expire via TTL)'
        );
      }
    }
  }
}

export interface PurgeSummary {
  candidates: number;
  purged: number;
  filesDeleted: number;
  bytesFreed: number;
  /** Past the retention window but kept because a re-read is pending (OD-279). */
  rereadHeld?: number;
}

/**
 * W-101: bounded to IPOs that can possibly be due — a close date exists and is
 * already past the soft window (the first cut scanned every IPO row with a
 * close date, which grows without limit as the table does — N4).
 *
 * `{{RETENTION_DAYS}}` is substituted with a validated, `Math.trunc`-ed
 * integer (see `getRetentionDays()`) before execution — never user input, so
 * this is not a SQL-injection surface — which keeps this string a plain,
 * test-inspectable constant (see `stage-reconciler-job.ts`'s
 * `RECONCILER_PRESENCE_SQL` for the same pattern) instead of a parameter-bound
 * template that a regex test cannot read without a live database.
 *
 * Found live 2026-09-03: `upper(i.status)` failed with Postgres 42883
 * ("function upper(ipo_status) does not exist") on EVERY run — `ipos.status`
 * is the `ipo_status` enum, not text, and `upper()` has no enum overload.
 * `upper(i.status::text)` fixes it.
 */
export const PURGE_INPUTS_SELECT_SQL = `
    SELECT i.id,
           i.slug,
           i.close_date,
           i.open_date,
           (i.postponed_at + interval '330 minutes')::date::text AS postponed_day,
           i.listing_date,
           ${TRADED_DAY_SQL} AS traded_day,
           i.status,
           count(s.id) FILTER (
             WHERE s.state NOT IN ('EXTRACTED', 'NOT_APPLICABLE')
           )::int AS unread_count,
           -- Item 18 slice 2. Documents this IPO has marked COMPLETED that
           -- stored NO page text. Their bytes are the only copy we hold, so any
           -- non-zero count here vetoes the purge for the whole IPO.
           --
           -- Measured 2026-09-10: NSE's ratios archives are newspaper
           -- PHOTOGRAPHS - extraction runs, reports COMPLETED, and stores
           -- nothing. Without this the purge would delete exactly those files.
           --
           -- Counted with a correlated NOT EXISTS rather than another LEFT JOIN:
           -- joining document_pages would multiply the rows this GROUP BY
           -- counts and corrupt unread_count beside it.
           count(DISTINCT d.id) FILTER (
             WHERE d.extraction_status = 'COMPLETED'
               AND NOT EXISTS (
                 SELECT 1 FROM document_pages p WHERE p.document_id = d.id
               )
           )::int AS textless_count,
           -- Item 18 slice 2b. Every document's OWN extraction clock, so the
           -- retention window can be each document's rather than the IPO's.
           --
           -- The contract defines item 18 as "PDF deleted seven days after its
           -- LAST SUCCESSFUL EXTRACTION"; the close-date anchor belonged to
           -- neither document on a two-document IPO. Aggregated as a min so one
           -- recently-read document holds the whole directory, and counted
           -- separately so a NULL (never extracted) is distinguishable from an
           -- old timestamp - reading NULL as old is how an unread file gets
           -- deleted before anything read it.
           min(d.extracted_at) FILTER (WHERE d.extracted_at IS NOT NULL) AS newest_extracted_at,
           max(d.extracted_at) FILTER (WHERE d.extracted_at IS NOT NULL) AS latest_extracted_at,
           count(d.id)::int AS document_count,
           count(d.id) FILTER (WHERE d.extracted_at IS NULL)::int AS unextracted_count,
           -- PR #1472 r1: false when the purge never considers this IPO (the WHERE below); the
           -- re-read ordering reads it, the purge's own rows are always true.
           bool_and(i.offering_type = 'IPO' AND i.hidden_at IS NULL) AS purge_eligible
      FROM ipos i
      LEFT JOIN document_fetch_state s ON s.ipo_id = i.id
      LEFT JOIN documents d ON d.ipo_id = i.id
`;

export const PURGE_CANDIDATES_SQL = `${PURGE_INPUTS_SELECT_SQL}     WHERE i.offering_type = 'IPO'
       AND i.hidden_at IS NULL -- §9.2 item 23: a hidden row's documents stay for admins
       AND (
         (i.close_date IS NOT NULL AND i.close_date < now() - make_interval(days => {{RETENTION_DAYS}}))
         OR upper(i.status::text) = 'WITHDRAWN'
         -- #933 (OD-32): a document's OWN extraction clock is a candidate
         -- trigger independent of close_date. Before this, an IPO whose
         -- close_date was NULL or not yet due was never even considered here,
         -- however old its last successful extraction was -- so the RCA was
         -- never a decidePurge bug alone, it started at candidate selection.
         OR EXISTS (
           SELECT 1 FROM documents d2
            WHERE d2.ipo_id = i.id
              AND d2.extracted_at IS NOT NULL
              AND d2.extracted_at < now() - make_interval(days => {{RETENTION_DAYS}})
         )
       )
     GROUP BY i.id, i.close_date, i.open_date, i.listing_date, i.status
`;

/**
 * Substitutes every `{{RETENTION_DAYS}}` placeholder in `PURGE_CANDIDATES_SQL`.
 *
 * #933 round 2 CRITICAL (Tier A review of PR #1131): the query gained a
 * SECOND `{{RETENTION_DAYS}}` occurrence (the extraction-age EXISTS arm)
 * alongside the original close-date arm, but the call site substituted with
 * `String.prototype.replace(string, ...)`, which replaces only the FIRST
 * match. The second arm reached Postgres as the literal text
 * `{{RETENTION_DAYS}}` on every single run, which is invalid SQL syntax;
 * `runDocumentPurge`'s caller treats a purge failure as non-fatal
 * (`non-fatal-side-effects.md`), so the purge silently did NOTHING, forever —
 * including the withdrawal arm and the 30-day hard cap — and the store would
 * grow to the 5 GB cap (the 2026-06-13 disk-full class). Exported so a test
 * can assert on the ACTUAL substitution path rather than duplicating it.
 */
export function buildPurgeCandidatesSql(retentionDays: number): string {
  // W-101: retentionDays is validated finite/>=0 by getRetentionDays(); Math.trunc
  // guards against a non-integer env value producing invalid SQL syntax.
  return PURGE_CANDIDATES_SQL.replaceAll('{{RETENTION_DAYS}}', String(Math.trunc(retentionDays)));
}

/**
 * PURGE_PDFS (D4). Deletes local PDFs for IPOs past
 * `close_date + PROSPECTUS_RETENTION_DAYS`, or withdrawn. FILES ONLY — the
 * `documents` and `document_fetch_state` rows and everything extracted from the
 * PDFs are retained, so nothing we learned is lost with the bytes.
 */
/** Bytes on disk under these IPOs' store folders; an unreadable folder counts as 0. */
function storedBytes(ipoIds: readonly string[], storeDir: string = getStoreDir()): number {
  let total = 0;
  for (const id of ipoIds) {
    try {
      for (const f of readdirSync(join(storeDir, id))) total += statSync(join(storeDir, id, f)).size;
    } catch {
      // the figure is for the log only
    }
  }
  return total;
}

/**
 * D292: before the files go, the never-read ones are recorded as removed (`purged_unread`), their
 * status untouched, so a later scan can find them and no job takes them for read or wanted.
 */
async function markRemovedUnread(ipoId: string, fileNames: readonly string[]): Promise<void> {
  const hashes = fileNames.map((f) => /-([0-9a-f]{8})\.pdf$/i.exec(f)?.[1]).filter((h): h is string => !!h);
  if (!hashes.length) return;
  await db.execute(sql`
    UPDATE documents SET purged_unread = true
     WHERE ipo_id = ${ipoId} AND extraction_status IS DISTINCT FROM 'COMPLETED'
       AND left(sha256, 8) IN (${sql.join(hashes.map((h) => sql`${h}`), sql`, `)})`);
}

function storedFileNames(ipoId: string, storeDir: string = getStoreDir()): string[] {
  try {
    return readdirSync(join(storeDir, ipoId));
  } catch {
    return [];
  }
}

const megabytes = (bytes: number) => Math.round((bytes / 1048576) * 10) / 10;

/** When the newest file under this IPO's store folder was written; null when there is none to see. */
function newestStoredAt(ipoId: string, storeDir: string = getStoreDir()): Date | null {
  try {
    const pdfs = readdirSync(join(storeDir, ipoId)).filter((f) => f.endsWith('.pdf'));
    const times = pdfs.map((f) => statSync(join(storeDir, ipoId, f)).mtimeMs);
    return times.length ? new Date(Math.max(...times)) : null;
  } catch {
    return null;
  }
}

export async function runDocumentPurge(): Promise<PurgeSummary> {
  const retentionDays = getRetentionDays();
  const maxRetentionDays = getMaxRetentionDays();

  const result = await db.execute(sql.raw(buildPurgeCandidatesSql(retentionDays)));
  const rows = ((result as unknown as { rows?: Record<string, unknown>[] }).rows ?? []) as Record<
    string,
    unknown
  >[];

  // OD-279: IPOs with a re-read still to run keep their files. With extraction switched off no
  // re-read can run, so nothing is held. A failed read leaves COMPLETED and drops out of this set.
  // If the query fails, the error stops this purge: deleting cannot be undone, the next wake retries.
  const rereadPending = new Set(
    FEATURE_FLAGS.ENABLE_FILING_AUTO_PERSIST && rows.length > 0
      ? await loadRereadCandidates().then((s) => [...s.candidates, ...(s.anchors ?? [])].map((c) => c.id))
      : []
  );
  const held: string[] = [];

  const summary: PurgeSummary = { candidates: 0, purged: 0, filesDeleted: 0, bytesFreed: 0, rereadHeld: 0 };
  const kept: { ipo: string; mb: number; reason: string }[] = [];
  const storeBytesBefore = await getStoreSizeBytes();
  for (const row of rows) {
    const status = String(row.status ?? '').toUpperCase();
    // PR #1472 r1 (MAJOR-2): ONE decision — `decideIpoPurge` is `decidePurge` (withdrawn, the
    // textless veto, OD-32's last-extraction clock, the hard cap) AND item 18 s2b's per-document
    // window — so the re-read ordering's "when do these files go" is this purge's own answer.
    const decision = decideIpoPurge(
      {
        ...purgeInputsFromRow(row),
        rereadPending: rereadPending.has(String(row.id)),
        newestFileStoredAt: rereadPending.has(String(row.id)) ? newestStoredAt(String(row.id)) : null, // app-clock-ok: file mtime, compared only with the process clock, never with a database time
      },
      { retentionDays, maxRetentionDays }
    );
    if (!decision.purge) {
      if (decision.reason === 'reread_pending') held.push(String(row.id));
      if (decision.reason.startsWith('keep_') && storedFileNames(String(row.id)).length > 0) {
        kept.push({ ipo: String(row.slug ?? row.id), mb: megabytes(storedBytes([String(row.id)])), reason: decision.reason });
      }
      if (decision.reason === 'held_own_window') {
        logger.info(
          { ipoId: String(row.id), unextracted: Number(row.unextracted_count ?? 0), latest: row.latest_extracted_at },
          'Purge held: a document is still inside its own retention window (item 18 s2b)'
        );
      }
      continue;
    }

    summary.candidates++;
    const files = storedFileNames(String(row.id));
    if (files.length > 0) {
      logger.info(
        {
          ipoId: String(row.id),
          slug: row.slug ?? null,
          files: files.length,
          mb: megabytes(storedBytes([String(row.id)])),
          closeDate: storedDay(row.close_date as Date | string | null),
          reason: decision.reason,
        },
        'Purging IPO document PDFs'
      );
    }
    if (decision.reason === 'closed_over_one_month') {
      try {
        await markRemovedUnread(String(row.id), files);
      } catch (error) {
        // Kept until the record can be written: a file is never removed without it.
        logger.error(
          { ipoId: String(row.id), cause: error instanceof Error ? error.message : String(error) },
          'Could not record the removal; this IPO keeps its files until the next run'
        );
        continue;
      }
    }
    const purge = await purgeIpoDocuments(String(row.id));
    if (!purge.purged) continue;
    summary.purged++;
    summary.filesDeleted += purge.filesDeleted;
    summary.bytesFreed += purge.bytesFreed;
    logger.info(
      {
        ipoId: String(row.id),
        reason: decision.reason,
        // #933: names which clock actually fired, since the anchor now
        // differs per IPO (extraction when available, close_date otherwise).
        anchor: row.latest_extracted_at ? 'last_successful_extraction' : 'close_date',
      },
      'Purged IPO document PDFs'
    );
  }
  if (kept.length > 0) {
    // Every one, uncapped: a file held here is never deleted, so this line is where it stays seen.
    logger.info({ count: kept.length, ipos: kept }, 'Kept: state or dates do not say the IPO ended (D292)');
  }
  if (summary.filesDeleted > 0) {
    logger.info(
      { storeMbBefore: megabytes(storeBytesBefore), storeMbAfter: megabytes(await getStoreSizeBytes()), files: summary.filesDeleted },
      'Document store after the purge'
    );
  }
  summary.rereadHeld = held.length;
  if (held.length > 0) {
    logger.info(
      { held: held.length, bytesHeld: storedBytes(held), ipoIds: held.slice(0, REREAD_LOG_IDS_CAP) },
      'Purge held past the retention window: a re-read is pending (OD-279)'
    );
  }
  return summary;
}

/** The winner-engine source for the document whose cover printed the website; other document types keep the filing door's DRHP. */
function coverWinnerSource(docType: string | undefined): string | undefined {
  if (docType === 'PRICE_BAND_AD') return 'ADVERT';
  return docType === 'DRHP' || docType === 'RHP' || docType === 'PROSPECTUS' ? docType : undefined;
}

/** The re-read selection, after current IPOs' purged final filings are downloaded again (OD-317). */
async function loadRereadCandidatesRestoring(): Promise<RereadSelection> {
  const selection = await loadRereadCandidates();
  if (!selection.purgedCurrent?.length) return selection;
  const { restored } = await restorePurgedFinals(selection.purgedCurrent, {
    download: async (url) => {
      const host = hostnameOf(url);
      if (host === null || (await isResolvedAddressPrivate(host))) throw new Error(`refused address: ${url}`);
      return defaultFetcher(url, { headers: downloadHeadersFor(sourceOfDocumentUrl(url)), timeoutMs: DOWNLOAD_TIMEOUT_MS });
    },
    store: storeDocument,
    recordError: async ({ documentId, ipoId }, extractionError) => {
      await db.update(documentsTable).set({ extractionError }).where(eq(documentsTable.id, documentId));
      await new DocumentRepository(db, getRedisClient()).invalidateForIpo(ipoId);
    },
  });
  return restored > 0 ? loadRereadCandidates() : selection;
}

/** OD-320: the current-IPO re-read drain over the cycle's own lock, order and writer. */
export async function runCurrentRereadDrain(): Promise<CurrentRereadDrainSummary> {
  const lock = new DistributedLock(getRedisClient());
  return drainCurrentRereads({
    loadCandidates: loadRereadCandidatesRestoring,
    visits: (current) => {
      const byId = new Map(current.map((c) => [c.id, c]));
      return rereadVisits(orderForRereads(current, byId), byId);
    },
    acquireLock: async () => {
      const held = await lock.acquire(FILING_EXTRACTION_LOCK_KEY, { ttl: FILING_EXTRACTION_LOCK_TTL_MS });
      const token = held.acquired ? held.token : undefined;
      if (!token) return null;
      registerHeldLock(FILING_EXTRACTION_LOCK_KEY, token);
      return async () => {
        unregisterHeldLock(FILING_EXTRACTION_LOCK_KEY, token);
        try {
          await lock.release(FILING_EXTRACTION_LOCK_KEY, token);
        } catch (error) {
          logger.warn(
            { error: error instanceof Error ? error.message : String(error) },
            'Failed to release filing auto-persist lock (non-fatal — it will expire via TTL)'
          );
        }
      };
    },
    buildPersistDeps: () => buildAutoPersistDeps(),
    readLedger: redisReadLedger(getRedisClient(), EXTRACTOR_VERSION),
    persist: (ipo, deps) =>
      processPendingFilings(
        { id: ipo.id, companyName: ipo.companyName, slug: ipo.slug ?? null, segment: ipo.segment ?? null },
        deps
      ),
  });
}
