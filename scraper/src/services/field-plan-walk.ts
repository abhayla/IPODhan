/**
 * The pull walk over `ipo_field_plan` — design §2.4, §2.2 (item 6).
 *
 * This is a SCHEDULING and BOOKKEEPING layer, not a twelfth scraper. It asks
 * ONE field at a time, in the manifest's rank order, through the SAME source
 * fetchers and the SAME consolidated write entry points that already exist,
 * and it commits that field's outcome before claiming the next one. That is
 * what makes §2.2's rule true — "the walk commits one field at a time and is
 * resumable from any point": killed anywhere, it loses at most the one field
 * in flight, whose claim goes stale and is re-claimed by the next walk.
 *
 * THE BRANCH THAT MATTERS MOST. `consolidatedUpsertIPO` can return
 * `skipped: true, skipReason: 'LOCK_NOT_ACQUIRED'` SILENTLY — no throw, no
 * error the caller sees (data-consolidation-orchestrator.ts). A plan row
 * marked SUPPLIED against a write that was dropped is a FALSE-CLEAN STATE:
 * the coverage gate, the PULL-NOOP check and the staging read all count it as
 * a field that was successfully sourced, and nothing ever re-asks it. So the
 * walk decides the plan row FROM THE RESULT of the write, never in parallel
 * with it, and a skipped return goes down `writeHappened: false` — which the
 * repository turns into "state stays PENDING, `attempts` untouched, only the
 * claim released", so the dropped work is retried rather than recorded as done.
 *
 * THE SECOND SILENT RETURN. `recordOutcome` REFUSES and writes nothing when
 * the claim token has been superseded, returning
 * `{ written: false, reason: 'CLAIM_SUPERSEDED' }` rather than throwing. A
 * caller that ignores that return counts an outcome that is not in the table.
 * Worse, a superseded claim means ANOTHER walker now owns this IPO's plan, so
 * continuing would race it field by field. Every call site here reads the
 * return, counts the refusal, and stops the walk.
 *
 * THE THIRD FAILURE MODE, and the one the first version of this comment got
 * WRONG. It claimed `recordOutcome` is called in EVERY branch. That is true of
 * the branches the walk CHOOSES, and false when the settle call itself throws:
 * the repository wraps driver errors in a DatabaseError and rethrows, which
 * propagates past every branch here into document-cycle's per-IPO catch and
 * leaves `claimed_at` set with no outcome -- invisible for the full staleness
 * window. Every settle is therefore wrapped: the claim is RELEASED before the
 * error propagates, so the row is re-claimable immediately rather than
 * stranded. The accurate statement is: every claim is SETTLED -- recorded,
 * released, or released-then-rethrown -- never abandoned.
 *
 * WHAT THIS MODULE DOES NOT DO: it does not fetch (the fetchers are the
 * existing orchestrators), it does not consolidate (item 1's writer does),
 * it does not decide field priority (the manifest did, when items 2/3
 * generated the plan rows), and it never writes a null over a value that
 * failed re-sourcing (§2.6 — EXHAUSTED marks the PLAN row only; the data
 * row's existing value is simply not touched, because this walk only ever
 * calls a writer when it HAS a value).
 */

import { isDocumentOnlyField } from './document-only-fields.js';
import { createHash } from 'node:crypto';
import { logger } from '../utils/logger.js';
import { isHiddenIpo } from '@ipodhan/shared/services/scraper-write-block';
import { normalizeChosen, isPriorityLossReason } from './data-consolidation-service.js';
import { outcomeCodeNameOf } from './consolidation-outcome-codes.js';
import { areEquivalent } from './normalization-engine.js';
import { getFieldRules } from '../config/field-priority-matrix.js';
import { mapManifestSourceToScraperSource } from '../config/field-source-codes.js';
import { withFetchProvenance, type FieldEvidence } from '@ipodhan/shared/write-path';
import { defaultSourceUrl } from '../base/source-urls.js';
import { columnToCamelCase } from '../config/field-name-case.js';
import {
  resolveFieldSourcePolicy,
  resolveFieldSourcePolicyAsync,
  policyOriginString,
  type FieldSourcePolicy,
  type OverrideReader,
} from '../config/field-source-policy.js';
import { resolveIpoTypeKey, type PlanIpo } from './field-plan-generator.js';
import { narrowRanksForReopen } from '@ipodhan/shared/utils/settled-field-override-reopen';
import { OVERRIDE_SOURCE_LOST_TO_PRIORITY } from '@ipodhan/shared/utils/conflict-reasons';
import { loadFieldManifest } from '../config/field-manifest-loader.js';
import type { StoredValueReader } from './field-plan-walk-stored-values.js';
import {
  DEFINITIVE_SUFFIX,
  holdOpenForUnanswered,
  isUnsettledAnswer,
  NO_ANSWER_MARKER,
  sourceDidNotAnswer,
  unansweredAbove,
} from './field-plan-unsettled.js';
export { sourceDidNotAnswer };
import { FEATURE_FLAGS } from '../config/feature-flags.js';
import { orderWalkRanks, reportWalkValues, type RankOrderDeps } from './rank-order-live.js';
import {
  CHILD_ROW_MISSING_REASON,
  SINGLETON_ROW_CHILD_TABLES,
  STRUCTURAL_WRITE_SKIP_REASONS,
  consolidatedWriterCapability, NO_ANCHOR_ROW_CAUSE } from './consolidated-writer-capability.js';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import {
  fieldPlanGapCodeOf,
  fieldPlanGapToken,
  type FieldPlanGapCode,
} from '@ipodhan/shared/utils/field-plan-config-gap';
import {
  fieldPlanClaimGapKeys,
  fieldPlanGapKeyFor,
  fieldPlanValidationKeyFor,
  type FieldPlanGapKeySource,
  type FieldPlanIpoGapKeys,
} from './field-plan-gap-keys.js';
import { computeVerdict, type Witness, type Verdict, type WitnessOutcome } from './witness-verdict.js';
import { IDENTIFIER_HELD_RULE } from './identifier-refusal.js';

/**
 * OD-103 (F-196): one ranked source's answer in this pass -- SUPPLIED or not -- in rank order.
 * Stored as a witness only when this pass also stored a value on the field (see
 * `writeWitnessVerdict`); a field with no stored value has no field_sources row (#684), so its
 * answers go onto its plan row instead (OD-137, `planRowAnswers`).
 */
export interface RankAnswer {
  rank: number;
  source: string;
  outcome: WitnessOutcome;
  value: unknown;
  at: string;
  docType?: string;
  cause?: string;
  recordBlank?: true;
  /** Item 38: a credited answer (value already stored by its own writer) -- `value` is null, never a count. */
  credited?: CreditedMarker;
  /** Item 38: how many stored rows carry the asked column, for a credited child-table answer. Never a value. */
  rowCount?: number;
}

/** `rank<N>:<source>=<outcome>` per answer -- the per-rank record for a pass that stored no value. */
function answerLog(answers: readonly RankAnswer[]): string[] {
  return answers.map((a) => `rank${a.rank}:${a.source}=${a.outcome}${a.cause ? ` (${a.cause})` : ''}`);
}

function rankAnswer(
  rank: number,
  source: string,
  outcome: WitnessOutcome,
  extra: Partial<Pick<RankAnswer, 'value' | 'docType' | 'cause' | 'recordBlank'>> = {}
): RankAnswer {
  return { rank, source, outcome, value: null, at: new Date().toISOString(), ...extra };
}

/**
 * A SUPPLIED answer as recorded. Item 38 (OD-103, OD-137, §9.2 item 9): a credited answer records
 * value NULL plus its marker and row count, so no reader (witness picker, baseline, verdict) can ever
 * take the row count for the document's value.
 */
function suppliedRankAnswer(
  rank: number,
  source: string,
  answer: Extract<FieldFetcherAnswer, { outcome: 'SUPPLIED' }>
): RankAnswer {
  if (isCreditedAnswer(answer)) {
    return {
      ...rankAnswer(rank, source, 'SUPPLIED', { value: null, docType: answer.documentType }),
      credited: answer.credited,
      ...(typeof answer.rowCount === 'number' ? { rowCount: answer.rowCount } : {}),
    };
  }
  return rankAnswer(rank, source, 'SUPPLIED', {
    value: answer.value,
    docType: answer.documentType,
    ...(answer.cause ? { cause: answer.cause } : {}),
  });
}

/** The stored shape of one answer (plan row or witness): credited answers carry their marker, never a value. */
function storedAnswerShape(a: RankAnswer): Witness {
  return {
    source: a.source,
    outcome: a.outcome,
    value: a.outcome === 'SUPPLIED' && !a.credited ? a.value : null,
    at: a.at,
    ...(a.docType !== undefined ? { docType: a.docType } : {}),
    ...(a.cause !== undefined ? { cause: a.cause } : {}),
    ...(a.recordBlank ? { recordBlank: true as const } : {}),
    ...(a.credited !== undefined ? { credited: a.credited } : {}),
    ...(a.rowCount !== undefined ? { rowCount: a.rowCount } : {}),
  };
}

/**
 * OD-137: the `answers` part of an outcome write, riding on the SAME claim-token-guarded
 * `recordOutcome` UPDATE (never a second write). `answers` = this pass's per-rank answers when it
 * stored NO value (witness shape, rank order; the order is the rank, so no `rank` key); `null` when
 * it stored one (field_sources.witnesses holds them, so the plan row never shows stale answers next
 * to a stored value). Flag OFF (ENABLE_VERDICT_WRITER, same gate as the witnesses) returns `{}`, so
 * the column is never touched and the write is byte-identical to before OD-137.
 */
function planRowAnswers(answers: readonly RankAnswer[] | null): { answers?: Witness[] | null } {
  if (!FEATURE_FLAGS.ENABLE_VERDICT_WRITER) return {};
  if (answers === null) return { answers: null };
  return { answers: answers.map(storedAnswerShape) };
}

/**
 * `plan.fieldName` is the manifest's raw snake_case key
 * (field-plan-generator.ts takes it verbatim from `table.field_name`);
 * `consolidatedUpsertIPO`/`consolidatedUpsertChildRows` (and everything they
 * call) read camelCase fields off the payload
 * (data-consolidation-orchestrator.ts reads `scrapedIPO.issueSize`, never
 * `scrapedIPO['issue_size']`). Writing the raw snake_case key writes a field
 * the mapper never reads — no throw, no `skipped: true`, just a silent
 * no-op — so `runWrite` below saw `happened: true` for a write that changed
 * nothing, and the plan row was recorded SUPPLIED against a value that was
 * never persisted (review round 1, C1). `toCamelFieldName` (this file's own private copy) was
 * retired in item 3 slice S1b in favour of the shared `columnToCamelCase` (field-name-case.ts) —
 * byte-identical logic, one place.
 */

/** Which write path a plan row's table takes. */
const SINGLETON_IPO_TABLES: ReadonlySet<string> = new Set(['ipos', 'ipo']);

/**
 * OD-99: the consolidated writer's capability for the path THIS walk takes for
 * `tableName` (`runWrite`: the ipos upsert, or the child-row upsert). Folded
 * into a WRITER_CANNOT_ACCEPT row's gap key (field-plan-gap-keys.ts).
 */
export function fieldPlanWriterCapability(tableName: string): string {
  return consolidatedWriterCapability(SINGLETON_IPO_TABLES.has(tableName) ? 'ipo' : 'child', tableName);
}

/** OD-99: the fallback gap key when no per-field key exists -- the writer capability alone. */
export function writerOnlyGapKey(tableName: string): string {
  return `writer-only|${fieldPlanWriterCapability(tableName)}`;
}

export interface FieldPlanWalkResult {
  ipoId: string;
  fieldsAttempted: number;
  fieldsSupplied: number;
  /** Retired: every rank gave a DEFINITIVE no. Terminal. */
  fieldsExhausted: number;
  /** Of `fieldsExhausted`, fields closed only because their table has no row yet (absent = none). */
  fieldsClosedNoRow?: number;
  /** Not retired: at least one rank failed transiently (re-asked next data slot) or every rank hit a structural gap (re-asked when its gap key changes, F-152). */
  fieldsCheckFailed: number;
  /** Of `fieldsCheckFailed`, rows where at least one ranked source did not answer (`sourceDidNotAnswer`). */
  fieldsSourceUnreached: number;
  fieldsSkippedProtected: number;
  /** Fields whose write was DROPPED — left PENDING, attempts untouched. */
  fieldsWriteSkipped: number;
  /** Fields re-askable later (NOT_AVAILABLE_YET). */
  fieldsNotAvailableYet: number;
  /** Of those, how many got a PROVISIONAL value from a lower rank meanwhile. */
  fieldsProvisional: number;
  /** `recordOutcome` returns that were REFUSED (CLAIM_SUPERSEDED). */
  outcomesRefused: number;
  /** Settle calls that THREW (the DB was unreachable); the claim was released. */
  outcomesFailed: number;
  stoppedReason: 'NO_DUE_FIELDS' | 'BUDGET_EXHAUSTED' | 'CLAIM_SUPERSEDED';
  /**
   * Identities behind `fieldsWriteSkipped` (review round 2, signal-ownership
   * R1: a count is not a reading). `document-cycle.ts`'s PASS 3 summary
   * names these, capped, the same way `BlockedDocumentDetail` already does
   * for extraction_blocked/extraction_failed (#623) — a caller aggregating
   * this across every IPO's walk in the cycle is what makes "13 rows
   * wrongly EXHAUSTED" a readable line instead of a number a human has to
   * go query for.
   */
  droppedWrites: Array<{
    tableName: string;
    rowKey: string;
    fieldName: string;
    source: string;
    skipReason: string;
  }>;
  /** Identities behind `fieldsExhausted` — the exact class RCA2's 13 wrongly-retired rows sat in. */
  exhaustedFields: Array<{ tableName: string; rowKey: string; fieldName: string }>;
  /**
   * #1498 (OD-171): rows a newer document record re-opened this walk, with the outcome the walk
   * recorded (`<state>` plus `+written` when a value was written -- a credited equal answer is the
   * bare state --, or `released` when the claim was
   * released unrecorded, or `not-claimed` when the walk stopped before reaching it). Present only
   * when the repository lists them (`listReceiptNewerRows`).
   */
  receiptReopened?: Array<{
    tableName: string;
    rowKey: string;
    fieldName: string;
    stateBefore: string;
    attemptsBefore: number;
    outcome: string;
  }>;
}

export type FieldFetcherAnswer =
  | {
      outcome: 'SUPPLIED';
      value: unknown;
      documentId?: string;
      documentType?: string;
      sha256?: string;
      page?: number;
      /** D36: the quote and page of the document's own record for this value; the merge write checks it. */
      proof?: FieldEvidence;
      /**
       * Item 38 (OD-161(a) "the document is credited, nothing is written"; OD-73; OD-76): the value is
       * ALREADY stored by its own writer (an IPO-level child-table answer read from the filing
       * persister's stored rows). The walk records SUPPLIED with this answer's evidence and makes NO
       * writer call and no witness-verdict write (`isCreditedAnswer`); its `value` is null and its
       * per-rank answers stay on `ipo_field_plan.answers` (OD-137). Generic: any fetcher may set it.
       */
      credited?: CreditedMarker;
      /** Item 38: stored rows carrying the asked column, for a credited answer. Evidence, never a value. */
      rowCount?: number;
      /**
       * Item 41 (OD-161(b)): the document's value replaces a lower-ranked website value. The walk lists it
       * for the admin ONLY when the write is accepted (a refused write replaced nothing).
       */
      adminListing?: DocAdminListing;
      /** D48: when the fetcher returned this answer, stamped by the walk; the web/API write gate needs it. */
      fetchedAt?: string;
      /** A provenance remark recorded as the answer's cause (e.g. OD-167 "RoNW used for ROE"). */
      cause?: string;
    }
  | { outcome: 'NOT_PRINTED' }
  | {
      outcome: 'NOT_AVAILABLE_YET';
      /**
       * The source's OWN record for this IPO was found and this field on it was blank (requirement 8.3).
       * Never set for a record that was not found, not matched or not read: those stay unknown (OD-145).
       */
      recordBlank?: true;
    }
  | {
      outcome: 'CHECK_FAILED';
      reason: string;
      /**
       * Is this failure a fact about THIS MINUTE rather than about the field?
       *
       * A fetcher knows which of the two it hit; the walk cannot tell from a
       * free-text `reason` without guessing, and guessing at the meaning of a
       * free-text label is how this repo has produced confident wrong answers
       * before. So the fetcher DECLARES it.
       *
       * DEFAULT (omitted) is `true` -- transient -- because the two mistakes
       * are not symmetric. Treating a definitive failure as transient costs a
       * re-ask next data slot. Treating a transient failure as
       * definitive retires the field forever. An adapter author who has not
       * thought about it gets the recoverable error.
       */
      transient?: boolean;
      /**
       * #884 review round 1 (MINOR-3): set when this failure is a GAP in our
       * own configuration or code (closed list, `FIELD_PLAN_GAP_CODES`), never
       * a fact about the field. The walk classifies on THIS, never on `reason`.
       */
      gap?: FieldPlanGapCode;
      /** Item 41 (OD-161(b), OD-61): a kept document difference the walk lists for the admin. */
      adminListing?: DocAdminListing;
    };

/**
 * Item 41 (OD-161(b), OD-61, §9.4): one document-versus-stored-value difference for the admin queue,
 * deduped to one row per (IPO, field, document) by the writer (`listDocDifferenceForAdmin`).
 * `REPLACED` = the document's text-page value was written over the website value; `KEPT` = the
 * stored value was kept (OCR, MIXED or unknown mark, or a value that does not decode).
 */
export interface DocAdminListing {
  ipoId: string;
  tableName: string;
  rowKey: string;
  /** camelCase, as field_sources / data_conflicts store it. */
  fieldName: string;
  documentId: string;
  documentType: string;
  /** field_sources.source of the stored value (scraper_source enum). */
  storedSource: string;
  storedValue: string | null;
  documentValue: string;
  /** OD-97 mark of the document's receipt; null = unknown. */
  mark: string | null;
  /** `FAILED_VALIDATION` = the document's text value failed the field's checks at the write; the stored value stays (§3.2). */
  outcome: 'REPLACED' | 'KEPT' | 'FAILED_VALIDATION';
  /** FAILED_VALIDATION only: the failed check's reason as the write door gave it (OD-62, §2.4). */
  failedCheck?: string;
}

/**
 * §9.2 item 9: what the walk tells a fetcher about THIS ask. `held` is set only on the read of an
 * admin-held field (`readHeldField`): the column then holds the admin's value, so a source that
 * answers from our own stored rows (DOC) must answer with what the document itself printed
 * (its receipt), never the column. Every other ask passes nothing and is unchanged.
 */
export interface FieldFetcherContext {
  held?: boolean;
  /**
   * Item 41 (OD-161): this field's rank list for this IPO (manifest codes, rank order), so a source that
   * answers from its own record (DOC) can tell whether it outranks the source that owns the stored value.
   */
  ranks?: ReadonlyArray<string | null>;
}

export type FieldFetcher = (
  ipoId: string,
  tableName: string,
  rowKey: string,
  fieldName: string,
  context?: FieldFetcherContext
) => Promise<FieldFetcherAnswer>;

/**
 * True when an admin holds this field (§2.7). A held field is still ASKED at the reads the walk
 * already schedules and its answers are stored as witnesses, but it is never WRITTEN and stores no
 * plan state (§2.4 clarification: "'skip' ... means 'never WRITE', not 'never read'"). `rowKey` is
 * the plan row's key ('' on a one-row table), so a row-keyed hold is found too.
 */
export type ProtectionFilter = (
  ipoId: string,
  tableName: string,
  fieldName: string,
  rowKey?: string
) => Promise<boolean>;

/** One ranked answer for an admin-held field, in the witness shape (rank order). */
export type HeldFieldAnswers = Witness[];

/**
 * What a held-field hook did. `holdReleased: true` (OD-106: a newer exchange value replaced the
 * admin value and released the hold) makes the walk release the claim WITHOUT stamping the held
 * read, so the now-unheld row is walked normally on its next claim instead of waiting for the next
 * stage change or document.
 */
export type HeldFieldHookOutcome = { holdReleased: boolean } | void;

/**
 * The seam for §9.2 item 9 (a newer source value becomes a suggestion in the admin queue) and
 * OD-106/OD-117 (a newer, different exchange date on an E-1 field replaces the admin value).
 * Called once per held field the walk read, after its witnesses were recorded, with this pass's
 * ranked answers. The default does nothing; production wires item 9 here
 * (`buildFieldPlanWalkHoldDeps` -> `recordNewerDocumentSuggestions`).
 */
export async function onHeldFieldAnswers(
  _ipoId: string,
  _tableName: string,
  _rowKey: string,
  _fieldName: string,
  _answers: HeldFieldAnswers
): Promise<HeldFieldHookOutcome> {
  // Deliberately empty: see the doc comment.
}

/**
 * A real interface, not `Record<string, unknown>` (S1a review CRITICAL-1):
 * an untyped bag let `policyOrigin` be passed at every call site and silently
 * dropped by `recordOutcome`'s SQL. The field is optional; the guard that it
 * reaches the SQL is tests/integration/field-plan-walk-resume.integration.test.ts.
 */
export interface RecordOutcomeCallParams {
  planRowId: string;
  claimToken: string;
  writeHappened: boolean;
  skipReason?: string;
  state?: string;
  chosen?: {
    source?: string | null;
    rank?: number | null;
    documentId?: string | null;
    documentType?: string | null;
    sha256?: string | null;
    page?: number | null;
  };
  /** Requirement 1.16: the chosen value is shown although the row stays open — see `RecordOutcomeParams`. */
  chosenShown?: boolean;
  /** 'registry:<version>' | 'override:<id>' — see `RecordOutcomeParams` in the shared repository. */
  policyOrigin?: string | null;
  /** S4 (#779): the classification of why this attempt did not end SUPPLIED — see `classifyFailure`. */
  reasonCode?: string | null;
  /** S4 (#779): the raw cause the classification was derived from. */
  cause?: string | null;
  /** #884: set only when every rank failed with a structured gap code (see RecordOutcomeParams.gapKey). */
  gapKey?: string | null;
  /** OD-137: this pass's per-rank answers (no value stored) or null (a value stored) -- see `planRowAnswers`. */
  answers?: Witness[] | null;
}

/** The slice of item 5's repository the walk uses. */
export interface FieldPlanWalkRepository {
  claimNextDueField(params: {
    ipoId?: string;
    excludeIds?: string[];
    gapKeys?: Record<string, readonly string[]>;
    receiptDocTypes?: Record<string, readonly string[]>;
    fetcherChange?: { since: Date; currentVersionFloors: Record<string, string>; readerChanges?: Record<string, string> };
  }): Promise<any | null>;
  recordOutcome(
    params: RecordOutcomeCallParams
  ): Promise<{ written: boolean; reason?: string; skipped?: boolean }>;
  releaseClaimUnrecorded(params: {
    planRowId: string;
    claimToken: string;
  }): Promise<{ released: boolean; reason?: string }>;
  /** §2.4 clarification: settle a held field's read -- stamp the read, keep the state (optional;
   *  absent, the claim is released unrecorded as before). */
  recordHeldFieldRead?(params: {
    planRowId: string;
    claimToken: string;
  }): Promise<{ released: boolean; reason?: string }>;
  /** #968 (OD-95): end an override reopen -- back to SUPPLIED (evidence untouched) stamped with the
   *  order it was tried under, or handed to supersession when `supersededBy` is given. */
  /** OD-142/OD-144: the new rank-1 plan code of this field's open "source no longer first" item,
   *  or null when none is open. Optional so a mock without it walks exactly as before. */
  openSourceNoLongerFirstNewRank1?(params: {
    ipoId: string;
    tableName: string;
    rowKey: string;
    fieldName: string;
  }): Promise<string | null>;
  /** #1498 (OD-171): this IPO's rows a newer document record makes due (read only). Optional so a
   *  mock without it walks exactly as before. */
  listReceiptNewerRows?(params: {
    ipoId: string;
    receiptDocTypes?: Record<string, readonly string[]>;
    fetcherChange?: { since: Date; currentVersionFloors: Record<string, string>; readerChanges?: Record<string, string> };
  }): Promise<Array<{ id: string; tableName: string; rowKey: string; fieldName: string; state: string; attempts: number }>>;
  /** #1498 review MINOR 3: stamp last_attempt_at on a receipt-re-opened row a settle did not stamp. */
  stampReceiptReopenAttempt?(params: { planRowId: string }): Promise<{ stamped: boolean }>;
  restoreSettledAfterReopen?(params: {
    planRowId: string;
    claimToken: string;
    cause: string;
    tried: { policyOrigin: string; rank1Source: string | null; rank2Source: string | null; rank3Source: string | null };
    supersededBy?: string | null;
  }): Promise<{ restored: boolean; handedToSupersession?: boolean }>;
}

/** The slice of item 1's orchestrator the walk uses. */
export interface FieldPlanWalkOrchestrator {
  /**
   * `preResolvedIPO` (review round 2, RCA1): `consolidatedUpsertIPO`
   * unconditionally calls `computeIpoIdentitySlug(scrapedIPO)` before it even
   * looks at this argument, so the payload MUST carry real identity fields
   * (companyName at minimum) even when a pre-resolved row is supplied. The
   * walk's `runWrite` builds that payload from the row `preResolvedIPO`
   * itself names — see `identityFieldsFor` below.
   *
   * `onlyFields` (review round 3, MAJOR): those SAME spread-in identity
   * fields would otherwise enter consolidation as this write's OWN claim
   * under `source`/`confidence` — fabricated provenance for fields the walk
   * never fetched. The walk always passes exactly `[camelField]`, the one
   * field it actually supplied.
   */
  consolidatedUpsertIPO(
    scraped: any,
    source: any,
    confidence?: number,
    preResolvedIPO?: any,
    onlyFields?: string[],
    options?: { planRankWinnerFields?: readonly string[]; evidence?: Record<string, FieldEvidence | undefined>; incomingLineage?: Record<string, unknown> }
  ): Promise<any>;
  consolidatedUpsertChildRows(
    ipoId: string,
    tableName: any,
    rows: any[],
    source: any,
    docType?: string,
    confidence?: number,
    options?: { planRankWinnerFields?: readonly string[]; writeRow?: boolean; keepUntrackedStoredValue?: boolean }
  ): Promise<any>;
}

/** The slice of IPORepository the walk needs to pre-resolve identity for a singleton write. */
export interface FieldPlanWalkIPORepository {
  findById(ipoId: string): Promise<any | null>;
}

export interface FieldPlanWalkDeps {
  /** OD-311: a value another writer already saved, read only when no ranked source supplied. */
  storedValueReader?: StoredValueReader;
  /** Test seam for the source-order switch; production reads the rank table and the IPO row. */
  rankOrderDeps?: RankOrderDeps;
  fieldPlanRepository: FieldPlanWalkRepository;
  orchestrator: FieldPlanWalkOrchestrator;
  /** One fetcher per rank-eligible source name, keyed as the manifest names it. */
  sourceFetchers: Record<string, FieldFetcher>;
  /**
   * #884 review round 2: `buildFieldPlanGapKeySource()` for THIS cycle,
   * resolved once per IPO walk into per-field keys (the field's own manifest
   * entry content + fetcher coverage + extractor version, and a variant with
   * the IPO's COMPLETED documents for NO_DOCUMENT_PROVENANCE). A row whose
   * every rank failed with a gap code is recorded under its field's key and
   * not re-offered until that key changes. Omitted (or unresolvable for this
   * IPO), gap failures are charged as ordinary attempts (the bounded pre-#884
   * behaviour) — never an unbounded re-ask.
   */
  gapKeys?: FieldPlanGapKeySource;
  /**
   * #1498 (OD-171): `table.field` -> the document types the DOC rank reads for it (the manifest
   * document type's family). Absent, a newer document record re-opens nothing (fail closed).
   */
  receiptDocTypes?: Record<string, readonly string[]>;
  /**
   * OD-171 amended (#1498 follow-up): the DOC fetcher's logic-change marker (`DOC_FETCHER_LOGIC_SINCE`)
   * and per-type current-version floors (`buildDocFetcherChangeReask`). A DOC-ranked row attempted before
   * the marker, with a current record, is re-opened once by the same receipt leg. Absent: never.
   */
  fetcherChange?: { since: Date; currentVersionFloors: Record<string, string>; readerChanges?: Record<string, string> };
  protectionFilter?: ProtectionFilter;
  /**
   * §2.4 clarification / §9.2 item 9: refreshes ONLY witnesses + verdict on a held field's existing
   * field_sources row (`FieldSourcesRepository.updateWitnessesOnly`): never inserts, never touches
   * the ADMIN row's source, value lineage, author or time. The stored witnesses are merged per
   * source (`mergeHeldWitnesses`), read and written under one row lock. Absent, a held field's answers are
   * logged and handed to `onHeldFieldAnswers` only.
   */
  trackHeldFieldWitnesses?: (input: {
    ipoId: string;
    tableName: string;
    rowKey: string;
    fieldName: string;
    /** Given the row's stored witnesses, the merged witnesses + verdict to store, or null to write nothing. */
    merge: (existing: unknown) => { witnesses: Witness[]; verdict: Verdict } | null;
  }) => Promise<{ updated: boolean }>;
  /** Overrides the exported no-op `onHeldFieldAnswers` seam (items 9, OD-106 plug in here). */
  onHeldFieldAnswers?: typeof onHeldFieldAnswers;
  /**
   * Review round 2, RCA1: the walk's own write path needs the SAME existing
   * row the DOC fetcher already reads (findById is Redis-cached, so this is
   * not a second query pattern) — `consolidatedUpsertIPO({ id, [field]: value
   * })` alone has no companyName/symbol/isin, so it can never resolve to an
   * existing row and falls into a CREATE that throws on NOT NULL columns.
   */
  ipoRepository: FieldPlanWalkIPORepository;
  /** Closed-IPO run only: true when the IPO has closed with no anchor row and no anchor report to read. */
  hasNoAnchorToRead?: (ipoId: string) => Promise<boolean>;
  /**
   * The one resolver (item 3 slice S1a). Both `attemptOneField` and
   * `tryProvisional` build their ask order from ONE call to this per field
   * per walk (`policy.ranks`), never from the plan row's own rank columns —
   * those stay the generator's record; S2 reconciles them when they drift.
   * Defaulted to the real `resolveFieldSourcePolicy` so production callers
   * need not wire it; tests stub it to prove the walk follows it.
   */
  resolvePolicy?: (query: {
    table: string;
    column: string;
    ipoType: string;
    ipoId?: string;
  }) => FieldSourcePolicy | Promise<FieldSourcePolicy>;
  /**
   * CRITICAL-1 fix (S4 review round 2): layer 2 (active `field_source_overrides` rows), consulted
   * by `defaultResolvePolicy` via `resolveFieldSourcePolicyAsync`. Optional and defaulted to
   * undefined in production callers that have not wired a repository yet — `resolveFieldSourcePolicyAsync`
   * with no `overrides` behaves exactly like the sync registry-only resolver (safe when the table
   * is absent, per the resolver's own contract). A caller that supplies an explicit `resolvePolicy`
   * (as every existing test does) bypasses this entirely — this field only affects the DEFAULT path.
   */
  overrides?: OverrideReader;
  /**
   * S3b-2 (docs/design/s3b2-verdict-writer-plan.md): writes the computed verdict + witnesses onto
   * the SAME field_sources row `runWrite` already wrote this pass — a second CALL, not a second
   * writer (`trackFieldUpdate`, field-sources-repository.ts, stays the single insertion point).
   * Narrow function dependency (matching `resolvePolicy`'s shape above), not the whole
   * repository, so a test stubs exactly what it needs. Defaulted (via field-plan-walk-deps.ts) to
   * `FieldSourcesRepository.trackFieldUpdate`; only ever called when
   * `FEATURE_FLAGS.ENABLE_VERDICT_WRITER` is true AND the field's `comparisonFamily !== 'ABSTAIN'`.
   */
  trackWitnessVerdict?: (input: {
    ipoId: string;
    tableName: string;
    rowKey: string;
    fieldName: string;
    source: string;
    witnesses: Witness[];
    verdict: Verdict;
  }) => Promise<unknown>;
  /**
   * #968 fix round 1, finding 3 (OD-91): before a reopened settled row is restored, the OD-91
   * supersession rule is run for it (`findSupersessorForReopenedRow`, plan-supersession.ts), so a
   * better document that completed while the row was reopened is not lost. Optional: absent, the
   * row is restored as before.
   */
  supersessionForReopened?: (ipoId: string, planRowId: string) => Promise<{ supersededBy: string; cause: string } | null>;
  /**
   * #968 fix round 1, finding 2 (OD-61, OD-75 shape): the admin conflicts list writer
   * (`DataConflictsRepository.upsertConflict`). Used when an override's higher source answered and
   * the priority matrix kept the settled value (reason OVERRIDE_SOURCE_LOST_TO_PRIORITY).
   */
  logAdminConflict?: (input: {
    ipoId: string;
    tableName: string;
    rowKey?: string;
    fieldName: string;
    source1: any;
    value1: string | null;
    source2: any;
    value2: string | null;
    resolutionReason: string;
    severity?: 'INFO' | 'WARNING' | 'CRITICAL';
  }) => Promise<unknown>;
  /**
   * Item 41 (OD-161(b), OD-61): lists a document-versus-stored-value difference in the admin queue
   * (data_conflicts, one row per IPO/field/document). Absent: nothing is listed (the answer is unchanged).
   */
  listDocDifferenceForAdmin?: (row: DocAdminListing) => Promise<unknown>;
}

/**
 * Default `resolvePolicy` — CRITICAL-1 fix (S4 review round 2): now the override-aware async
 * resolver, not the registry-only sync one. `overrides` is threaded from `FieldPlanWalkDeps` by
 * `resolvePolicyForPlan` below; when it is undefined (no repository wired), this is byte-for-byte
 * the old registry-only behaviour (`resolveFieldSourcePolicyAsync` with no `deps.overrides` falls
 * straight through to `resolveFieldSourcePolicy`).
 */
function defaultResolvePolicy(
  query: { table: string; column: string; ipoType: string; ipoId?: string },
  overrides?: OverrideReader
): Promise<FieldSourcePolicy> {
  return resolveFieldSourcePolicyAsync(query, { overrides });
}

/**
 * Resolve one IPO's type key ONCE per walk run (S1a review MINOR-2), never
 * once per field: `findById` is Redis-cached so a repeat call is cheap, but
 * `resolvePolicyForPlan` used to call it for every field on the IPO — N
 * reads for an N-field walk when the type cannot change mid-walk. Memoized
 * by closing over a single promise the first caller creates; every
 * subsequent field in the same `walkFieldPlanForIPO` call awaits the SAME
 * promise instead of issuing its own read.
 *
 * Returns `null` when the IPO row cannot be read at all — a real gap
 * `deps.ipoRepository` already tolerates elsewhere in this file. The caller
 * (`resolvePolicyForPlan`) treats that as "policy cannot be resolved", never
 * as a silent MAINBOARD guess (S1a review MINOR-1).
 */
function makeIpoTypeResolver(
  ipoId: string,
  deps: FieldPlanWalkDeps
): () => Promise<ReturnType<typeof resolveIpoTypeKey> | null> {
  let cached: Promise<ReturnType<typeof resolveIpoTypeKey> | null> | undefined;
  return () => {
    if (!cached) {
      cached = deps.ipoRepository.findById(ipoId).then((existing) =>
        existing
          ? resolveIpoTypeKey({
              id: ipoId,
              segment: (existing.segment as PlanIpo['segment']) ?? null,
              listingExchanges: (existing.listingExchanges as PlanIpo['listingExchanges']) ?? null,
            })
          : null
      );
    }
    return cached;
  };
}

/**
 * Resolve one field's policy for the walk: use the walk-scoped memoized IPO
 * type (see `makeIpoTypeResolver`), then ask the resolver. When the IPO row
 * cannot be read at all, returns `ipoRowNotFound: true` instead of guessing
 * MAINBOARD ranks for what might be an SME issue (S1a review MINOR-1) — the
 * caller records the field as CHECK_FAILED rather than walking wrong ranks.
 */
async function resolvePolicyForPlan(
  plan: any,
  deps: FieldPlanWalkDeps,
  resolveIpoType: () => Promise<ReturnType<typeof resolveIpoTypeKey> | null>
): Promise<{ outcome: 'IPO_ROW_NOT_FOUND' } | { outcome: 'RESOLVED'; policy: FieldSourcePolicy }> {
  // A string-literal discriminant, not a boolean one: with this project's
  // `strict: false` (no `strictNullChecks`), TS fails to narrow a
  // `{ x: true } | { x: false; ... }` union after an `if (r.x)` check — a
  // real compiler quirk reproduced standalone while fixing this finding —
  // but narrows correctly on a string-literal `outcome` tag either way.
  // CRITICAL-1 fix (S4 review round 2): the default path closes over `deps.overrides` so the walk
  // consults layer 2 without changing the `deps.resolvePolicy` override's 1-arg call signature —
  // every existing test that stubs `resolvePolicy` is untouched; only the production default changes.
  const resolvePolicy = deps.resolvePolicy ?? ((query: { table: string; column: string; ipoType: string; ipoId?: string }) =>
    defaultResolvePolicy(query, deps.overrides));
  const ipoType = await resolveIpoType();
  if (ipoType === null) {
    return { outcome: 'IPO_ROW_NOT_FOUND' };
  }
  const policy = await resolvePolicy({ table: plan.tableName, column: plan.fieldName, ipoType, ipoId: plan.ipoId });
  return { outcome: 'RESOLVED', policy };
}

export interface FieldPlanWalkBudget {
  /** Absolute deadline on the CALLER's clock, exactly like PASS 2's. */
  deadlineMs: number;
  now: () => number;
}

/**
 * Review round 5, item A: `runWrite` returning `{ happened: true }` used to
 * be trusted as "the consolidator stored our value" — but the write path is
 * a CONSOLIDATED writer (item 1), not a dumb setter: when a higher-priority
 * source's value is already stored (e.g. CHITTORGARH outranks BSE for
 * issue_size, T-453), `consolidatedUpsertIPO` KEEPS the existing value and
 * still returns `skipped: false` — the write "happened" in the sense that no
 * lock/create error occurred, but OUR value never landed. Recording SUPPLIED
 * from that return alone put 7 false rows on staging (review round 5): the
 * plan said "sourced from BSE", `field_sources` said CHITTORGARH.
 *
 * `happened` and `accepted` are now separate questions. `accepted: false`
 * means the write reached the consolidator without a lock/create/DB error,
 * but the consolidator's OWN result disagrees that OUR source/value won —
 * this is a settled, re-askable fact (CHECK_FAILED, transient), never a
 * PENDING drop (this write did not fail to happen; it happened and lost).
 */
type WriteVerdict =
  | { happened: true; accepted: true }
  /** `refused`: #1379 -- the write door REFUSED this value (an OD-21 validation rule, or the #1229
   *  merged-record date rule), as opposed to keeping a better-ranked source's value. */
  | { happened: true; accepted: false; reason: string; refused?: boolean; refusalKind?: RefusalKind }
  | { happened: false; skipReason: string };

/** OD-161 (round 3 fix): `VALIDATION` = the write door's field-check refusal (OD-21 rule / matrix bounds), the only
 *  refusal the admin queue lists as FAILED_VALIDATION. Set from the outcome-code table, never from message text. */
type RefusalKind = 'VALIDATION';

/**
 * Evidence is ALL-OR-NOTHING (item 5's contract): `chosen` provided at all
 * replaces every one of the six columns from THAT object, so a key omitted
 * here would silently become NULL rather than keeping a previous source's
 * value. Building the complete six-key object in one place is what stops a
 * partial evidence write reintroducing the false-provenance defect item 5
 * fixed in review.
 */
function evidenceFor(
  source: string,
  rank: number,
  answer: Extract<FieldFetcherAnswer, { outcome: 'SUPPLIED' }>
) {
  return {
    source,
    rank,
    documentId: answer.documentId ?? null,
    documentType: answer.documentType ?? null,
    sha256: answer.sha256 ?? null,
    page: answer.page ?? null,
  };
}

/**
 * Run §2.4's loop for ONE IPO until its due fields are drained or the shared
 * budget is spent. The budget is the CALLER's remaining wake budget — this
 * function never computes its own.
 */
export async function walkFieldPlanForIPO(
  ipoId: string,
  deps: FieldPlanWalkDeps,
  budget: FieldPlanWalkBudget
): Promise<FieldPlanWalkResult> {
  const result: FieldPlanWalkResult = {
    ipoId,
    fieldsAttempted: 0,
    fieldsSupplied: 0,
    fieldsExhausted: 0,
    fieldsCheckFailed: 0,
    fieldsSourceUnreached: 0,
    fieldsSkippedProtected: 0,
    fieldsWriteSkipped: 0,
    fieldsNotAvailableYet: 0,
    fieldsProvisional: 0,
    outcomesRefused: 0,
    outcomesFailed: 0,
    stoppedReason: 'NO_DUE_FIELDS',
    droppedWrites: [],
    exhaustedFields: [],
  };

  /**
   * Rows this walk has already settled.
   *
   * TWO of the walk's branches deliberately leave a row IMMEDIATELY
   * re-claimable — a dropped write (PENDING, attempts untouched) and an
   * admin-protection skip (claim released, nothing recorded). That is correct
   * for the NEXT cycle and a livelock inside THIS one: `claimNextDueField`
   * orders by `next_due_at NULLS FIRST`, so the row this walk just released
   * is the very next row it claims, forever. Found by the integration test
   * against the real claim SQL; a stubbed repository handing rows out of an
   * array cannot expose it, because its queue empties.
   *
   * So the walk remembers what it has settled and stops when the only rows
   * left due are ones it already handled this pass. The table is untouched by
   * this — the rows really are due, and the next cycle really should re-ask
   * them.
   */
  const settledThisWalk = new Set<string>();

  // #1498 (OD-171): name every row a newer document record re-opens and the outcome recorded for
  // it. Read once per walk; a failed read only loses the identity line (the claim leg itself does
  // the re-opening), so it is logged and the walk goes on.
  if (deps.fieldPlanRepository.listReceiptNewerRows) {
    deps = trackReceiptReopened(ipoId, deps, result);
  }

  // #884 review round 2: this IPO's per-field gap keys, resolved ONCE per walk
  // (the documents part reads the IPO's documents). Unresolvable → null: gap
  // rows are not offered and a gap failure is charged (bounded), never unkeyed.
  let ipoGapKeys: FieldPlanIpoGapKeys | null = null;
  if (deps.gapKeys) {
    try {
      ipoGapKeys = await deps.gapKeys.forIpo(ipoId);
    } catch (err) {
      logger.warn(
        { ipoId, err: (err as Error).message, cause: (err as { cause?: { message?: string } }).cause?.message },
        'PASS 3: gap keys unresolvable for this IPO — gap rows not offered, gap failures charged this walk'
      );
    }
  }
  const claimGapKeys = ipoGapKeys ? fieldPlanClaimGapKeys(ipoGapKeys) : null;

  // One IPO-type read for the whole walk (S1a review MINOR-2) — every field
  // on this IPO shares the same memoized resolver rather than each paying
  // its own `findById`.
  const resolveIpoType = makeIpoTypeResolver(ipoId, deps);

  for (;;) {
    // Checked BEFORE the claim, so the walk never takes a claim it has no
    // budget to settle — a claimed-but-unsettled row is exactly the stuck
    // `claimed_at` the staging proof reads as a crash.
    if (budget.now() >= budget.deadlineMs) {
      result.stoppedReason = 'BUDGET_EXHAUSTED';
      logger.info(
        { ipoId, ...countsOf(result) },
        'PASS 3 field-plan walk stopped: shared wake budget exhausted — remaining fields resume next cycle'
      );
      return result;
    }

    // #762 review round 2 CRITICAL fix: exclude ids this walk has ALREADY
    // settled (released-but-still-due rows -- a dropped write left PENDING,
    // or an admin-protection skip) so the claim query cannot hand the SAME
    // row back. Before this, `pri = 0` guaranteed a released PENDING row
    // outranked every reclaim/verify leg, so the very next claim WAS that
    // row again -- and the `settledThisWalk.has(plan.id)` branch below then
    // stopped the WHOLE walk, discarding every other due row on the IPO.
    // Reproduced live: 180 PENDING rows on one staging IPO would have hit
    // this on the first cycle after deploy.
    const plan = await deps.fieldPlanRepository.claimNextDueField({
      ipoId,
      excludeIds: Array.from(settledThisWalk),
      ...(claimGapKeys ? { gapKeys: claimGapKeys } : {}),
      ...(deps.receiptDocTypes ? { receiptDocTypes: deps.receiptDocTypes } : {}),
      ...(deps.fetcherChange ? { fetcherChange: deps.fetcherChange } : {}),
    });
    if (!plan) {
      result.stoppedReason = 'NO_DUE_FIELDS';
      return result;
    }

    // Everything still due is something this walk already handled — see
    // `settledThisWalk`. Release the claim (it is this walk's own, taken one
    // line ago) and stop, rather than spinning on it until the budget dies.
    if (settledThisWalk.has(plan.id)) {
      await deps.fieldPlanRepository.releaseClaimUnrecorded({
        planRowId: plan.id,
        claimToken: plan.claimToken,
      });
      result.stoppedReason = 'NO_DUE_FIELDS';
      return result;
    }
    settledThisWalk.add(plan.id);

    // §2.7 + the §2.4 clarification: an admin-held field is never WRITTEN and stores NO plan
    // state, but it is still ASKED at this (already scheduled) read: its sources' answers become
    // witnesses and reach `onHeldFieldAnswers` (§9.2 item 9, OD-106). No attempt is charged: the
    // read is stamped (`recordHeldFieldRead`) so the row comes back at the next slot, not every wake.
    if (deps.protectionFilter) {
      let isProtected = false;
      let protectionCheckFailed = false;
      try {
        isProtected = await deps.protectionFilter(ipoId, plan.tableName, plan.fieldName, plan.rowKey ?? '');
      } catch (error) {
        // A protection gate that cannot answer must not be read as "not
        // protected" — that would let the walk overwrite an admin value.
        // Treat it as protected and skip.
        isProtected = true;
        protectionCheckFailed = true;
        logger.warn(
          { ipoId, field: plan.fieldName, error: causeOf(error) },
          'PASS 3: field-protection check failed — skipping the field rather than risking an admin overwrite'
        );
      }
      if (isProtected) {
        result.fieldsSkippedProtected += 1;
        // A gate that could not answer is not a known hold: nothing is asked (the read only exists
        // to serve a real hold), and the claim is released unrecorded exactly as before.
        // A throw from the read itself (policy resolution, the witness merge) releases the claim
        // on the way out, as every other settle path does, so the row is not stranded claimed.
        let heldRead: false | 'READ' | 'HOLD_RELEASED' = false;
        if (!protectionCheckFailed) {
          try {
            heldRead = await readHeldField(ipoId, plan, deps, resolveIpoType);
          } catch (error) {
            result.outcomesFailed += 1;
            result.fieldsSkippedProtected -= 1;
            logger.error(
              { ipoId, table: plan.tableName, rowKey: plan.rowKey, field: plan.fieldName, error: causeOf(error) },
              'PASS 3: reading an admin-held field THREW; the claim is released and the error propagated'
            );
            await releaseQuietly(
              deps,
              { planRowId: plan.id, claimToken: plan.claimToken } as RecordOutcomeCallParams,
              'held-field read threw'
            );
            throw error;
          }
        }
        // F4: this release IS this branch's settle, so a throw here strands
        // the claim exactly as a throwing `recordOutcome` would. There is no
        // second repair to attempt (the repair and the settle are the same
        // call), so it is counted, logged with its cause, and propagated --
        // never swallowed into a walk that looks like it skipped cleanly.
        let released: { released: boolean; reason?: string };
        try {
          released =
            // OD-106 released the hold: no held-read stamp, so the row is walked normally next time.
            heldRead === 'READ' && deps.fieldPlanRepository.recordHeldFieldRead
              ? await deps.fieldPlanRepository.recordHeldFieldRead({ planRowId: plan.id, claimToken: plan.claimToken })
              : await deps.fieldPlanRepository.releaseClaimUnrecorded({
                  planRowId: plan.id,
                  claimToken: plan.claimToken,
                });
        } catch (error) {
          result.outcomesFailed += 1;
          result.fieldsSkippedProtected -= 1;
          logger.error(
            { ipoId, field: plan.fieldName, error: causeOf(error) },
            'PASS 3: releasing a protected field THREW — the claim stays set until the staleness window reclaims it'
          );
          throw error;
        }
        if (!released.released) {
          result.outcomesRefused += 1;
          result.stoppedReason = 'CLAIM_SUPERSEDED';
          logger.warn(
            { ipoId, field: plan.fieldName, reason: released.reason },
            'PASS 3: claim superseded while skipping a protected field — another walker owns this plan; stopping'
          );
          return result;
        }
        continue;
      }
    }

    result.fieldsAttempted += 1;
    const settled = await attemptOneField(ipoId, plan, deps, result, resolveIpoType, ipoGapKeys);
    if (settled === 'SUPERSEDED') {
      result.stoppedReason = 'CLAIM_SUPERSEDED';
      return result;
    }
  }
}

/**
 * Ask every rank the field's policy lists ONCE, with the existing fetchers, and return each answer
 * in OD-103 shape (outcome + cause; a credited answer keeps its marker and a null value). Writes
 * nothing. Shared by the admin-held read (§2.4 clarification) and the OD-163(b) answers-only round
 * (field-plan-answers-round.ts). A missing fetcher or a throwing one is a FAILED answer with its
 * cause, never SUPPLIED (fail closed). Returns null when the IPO row cannot be read.
 */
export async function askEveryListedRank(
  ipoId: string,
  plan: { tableName: string; rowKey?: string | null; fieldName: string; ipoId?: string },
  deps: FieldPlanWalkDeps,
  resolveIpoType: () => Promise<ReturnType<typeof resolveIpoTypeKey> | null>,
  context: FieldFetcherContext = {}
): Promise<{ policy: FieldSourcePolicy; answers: RankAnswer[] } | null> {
  const resolution = await resolvePolicyForPlan(plan, deps, resolveIpoType);
  if (resolution.outcome === 'IPO_ROW_NOT_FOUND') return null;
  const policy = resolution.policy;
  const answers: RankAnswer[] = [];
  for (const [i, source] of policy.ranks.entries()) {
    if (!source) continue;
    const rank = i + 1;
    const fetcher = deps.sourceFetchers[source];
    if (!fetcher) {
      answers.push(
        rankAnswer(rank, source, 'FAILED', { cause: `rank${rank}:${source}:NO_FETCHER_REGISTERED ${fieldPlanGapToken('NO_FETCHER')}` })
      );
      continue;
    }
    let answer: FieldFetcherAnswer;
    try {
      answer = await fetcher(ipoId, plan.tableName, plan.rowKey, plan.fieldName, context);
      stampFetchTime(answer);
    } catch (error) {
      answers.push(rankAnswer(rank, source, 'FAILED', { cause: `rank${rank}:${source}:THROWN:${causeOf(error)}` }));
      continue;
    }
    if (answer.outcome === 'SUPPLIED') {
      answers.push(suppliedRankAnswer(rank, source, answer));
    } else if (answer.outcome === 'CHECK_FAILED') {
      answers.push(rankAnswer(rank, source, 'CHECK_FAILED', { cause: `rank${rank}:${source}:CHECK_FAILED:${answer.reason}` }));
    } else if (answer.outcome === 'NOT_PRINTED') {
      answers.push(rankAnswer(rank, source, 'NOT_PRINTED'));
    } else if (answer.outcome === 'NOT_AVAILABLE_YET') {
      answers.push(rankAnswer(rank, source, 'NOT_AVAILABLE_YET', { recordBlank: answer.recordBlank }));
    } else {
      // B4(c) fail closed: an answer this code cannot classify is FAILED with its cause, never SUPPLIED.
      const unknown = (answer as { outcome?: unknown })?.outcome;
      answers.push(rankAnswer(rank, source, 'FAILED', { cause: `rank${rank}:${source}:UNCLASSIFIED_ANSWER:${String(unknown)}` }));
    }
  }
  return { policy, answers };
}

/** The ipo-type resolver the walk uses, memoized per IPO (exported for the answers-only round). */
export const ipoTypeResolverFor = makeIpoTypeResolver;

/**
 * §2.4 clarification ("'skip' ... means 'never WRITE', not 'never read'"), §9.2 items 9 and 19,
 * OD-103, OD-106: ask every ranked source of an admin-held field ONCE, as `attemptOneField` would
 * at this read, and write NOTHING -- no value, no plan state, no evidence. Each answer is a
 * witness; they refresh ONLY witnesses + verdict on the field's existing field_sources row (the
 * ADMIN row keeps its source, value lineage, author and time), then go to `onHeldFieldAnswers`.
 *
 * Returns true when the sources were asked (the caller stamps the read), false when nothing was
 * asked (IPO row unreadable). A throwing fetcher is a FAILED witness, never a walk failure. The
 * witness and hook writes are best-effort: a failure there is logged with its cause and the read
 * is still settled, because the hold itself (what protects the reader) is unaffected.
 */
async function readHeldField(
  ipoId: string,
  plan: any,
  deps: FieldPlanWalkDeps,
  resolveIpoType: () => Promise<ReturnType<typeof resolveIpoTypeKey> | null>
): Promise<false | 'READ' | 'HOLD_RELEASED'> {
  const asked = await askEveryListedRank(ipoId, plan, deps, resolveIpoType, { held: true });
  if (asked === null) return false;
  const { policy, answers } = asked;

  let witnessesStored: boolean | 'not-attempted' = 'not-attempted';
  try {
    const family = loadFieldManifest().fields[`${plan.tableName}.${plan.fieldName}`]?.comparisonFamily;
    if (FEATURE_FLAGS.ENABLE_VERDICT_WRITER && deps.trackHeldFieldWitnesses && family && family !== 'ABSTAIN') {
      const incoming = witnessShape(answers);
      const capable = policy.ranks.length;
      const rankOrder: string[] = policy.ranks.flatMap((s) => (s ? [String(s)] : []));
      // No rank answered (every ask FAILED or CHECK_FAILED): nothing new is known, so the stored
      // witnesses -- what the admin picks from -- are left exactly as they were.
      const stored = heldReadAnsweredAny(incoming)
        ? await deps.trackHeldFieldWitnesses({
            ipoId,
            tableName: plan.tableName,
            rowKey: plan.rowKey ?? '',
            // field_sources.fieldName is camelCase (lesson field-sources-field-name-is-camelCase).
            fieldName: columnToCamelCase(plan.fieldName),
            merge: (existing) => {
              const merged = mergeHeldWitnesses(existing, incoming, rankOrder);
              if (merged === null) return null;
              const computed = computeVerdict(
                merged.map((w) => ({ ...w, rank: rankOrder.indexOf(w.source) + 1 })),
                capable,
                family
              );
              return { witnesses: computed.witnesses, verdict: computed.verdict };
            },
          })
        : { updated: false };
      witnessesStored = stored.updated;
    }
  } catch (error) {
    witnessesStored = false;
    logger.warn(
      { ipoId, table: plan.tableName, rowKey: plan.rowKey, field: plan.fieldName, error: causeOf(error) },
      'PASS 3: storing an admin-held field witnesses FAILED; the hold is unaffected, the answers are in this line'
    );
  }
  let holdReleased = false;
  try {
    const outcome = await (deps.onHeldFieldAnswers ?? onHeldFieldAnswers)(
      ipoId,
      plan.tableName,
      plan.rowKey ?? '',
      plan.fieldName,
      witnessShape(answers)
    );
    holdReleased = typeof outcome === 'object' && outcome !== null && outcome.holdReleased === true;
  } catch (error) {
    logger.warn(
      { ipoId, table: plan.tableName, rowKey: plan.rowKey, field: plan.fieldName, error: causeOf(error) },
      'PASS 3: the held-field answers hook threw; the hold is unaffected'
    );
  }
  logger.info(
    { ipoId, table: plan.tableName, rowKey: plan.rowKey, field: plan.fieldName, witnessesStored, answers: answerLog(answers) },
    witnessesStored === false
      ? 'PASS 3: admin-held field read, nothing written; its witnesses were NOT stored (no field_sources row, or the write failed)'
      : 'PASS 3: admin-held field read, nothing written (§2.4 clarification: never WRITE, not never read)'
  );
  return holdReleased ? 'HOLD_RELEASED' : 'READ';
}

/**
 * MAJOR-2 (Tier A review): how strong one source's answer is, for merging a held field's witnesses.
 * A witness with no `outcome` (written before OD-103) was always SUPPLIED.
 */
const HELD_WITNESS_STRENGTH: Record<WitnessOutcome, number> = {
  SUPPLIED: 4,
  NOT_PRINTED: 3,
  NOT_AVAILABLE_YET: 2,
  CHECK_FAILED: 1,
  FAILED: 0,
};

function heldWitnessStrength(w: { outcome?: WitnessOutcome }): number {
  return HELD_WITNESS_STRENGTH[w.outcome ?? 'SUPPLIED'] ?? 0;
}

/** True when at least one source gave a real answer (not a failure) at this held read. */
export function heldReadAnsweredAny(incoming: readonly Witness[]): boolean {
  return incoming.some((w) => heldWitnessStrength(w) >= HELD_WITNESS_STRENGTH.NOT_AVAILABLE_YET);
}

/**
 * MAJOR-2 (Tier A review): merge a held field's witnesses PER SOURCE. The admin picks a value from
 * these witnesses (§9.3), so a read where a source failed must not erase what that source said
 * before: a source's stored entry is replaced only by a newer answer of the same kind or a
 * stronger one (SUPPLIED > NOT_PRINTED > NOT_AVAILABLE_YET > CHECK_FAILED > FAILED). A source with
 * no stored entry takes whatever it answered now. Stored entries for sources no longer ranked are
 * kept after the ranked ones. Returns null when nothing would change (the caller skips the write).
 */
export function mergeHeldWitnesses(
  existing: unknown,
  incoming: readonly Witness[],
  rankOrder: readonly string[]
): Witness[] | null {
  const prior = Array.isArray(existing)
    ? (existing.filter((w) => w && typeof w === 'object' && typeof (w as Witness).source === 'string') as Witness[])
    : [];
  const bySource = new Map<string, Witness>(prior.map((w) => [w.source, w]));
  let changed = false;
  for (const w of incoming) {
    const old = bySource.get(w.source);
    if (!old || heldWitnessStrength(w) >= heldWitnessStrength(old)) {
      // The same answer again (only its time moved) is not a change: writing it would move the
      // admin editor's version token and refuse an open editor's save for no new information.
      const sameAnswer =
        !!old &&
        (old.outcome ?? 'SUPPLIED') === (w.outcome ?? 'SUPPLIED') &&
        JSON.stringify(old.value ?? null) === JSON.stringify(w.value ?? null) &&
        !!old.recordBlank === !!w.recordBlank &&
        ((old as { cause?: unknown }).cause ?? null) === ((w as { cause?: unknown }).cause ?? null);
      if (!sameAnswer) {
        bySource.set(w.source, w);
        changed = true;
      }
    }
  }
  if (!changed) return null;
  const ordered: Witness[] = [];
  for (const source of rankOrder) {
    const w = bySource.get(source);
    if (w) {
      ordered.push(w);
      bySource.delete(source);
    }
  }
  return [...ordered, ...bySource.values()];
}

/** The witness shape of a pass's answers (rank order), independent of the verdict-writer flag. */
export function witnessShape(answers: readonly RankAnswer[]): Witness[] {
  return answers.map(storedAnswerShape);
}

/**
 * #968 (OD-95): end an override reopen and release the claim.
 *
 * `triedOrigin` / `triedRanks` are the FULL effective order the row was just
 * tried under (before narrowing). They are stamped on the row so the next plan
 * pass under the same override decides NONE: one reopen per distinct override
 * (fix round 1, finding 1). Before restoring, the OD-91 supersession rule is run
 * for the row (finding 3); a better document that completed during the reopen
 * takes the row instead of the outranked evidence coming back.
 *
 * A repository without the method (an old mock) releases the claim unrecorded
 * instead: the row stays reopened and narrowed, never overwritten by a lower source.
 */
async function restoreReopened(
  ipoId: string,
  plan: any,
  deps: FieldPlanWalkDeps,
  cause: string,
  triedOrigin: string,
  triedRanks: ReadonlyArray<string | null>
): Promise<'SETTLED' | 'SUPERSEDED'> {
  if (deps.fieldPlanRepository.restoreSettledAfterReopen) {
    const supersession = deps.supersessionForReopened ? await deps.supersessionForReopened(ipoId, plan.id) : null;
    logger.info(
      { ipoId, table: plan.tableName, rowKey: plan.rowKey, field: plan.fieldName, cause, triedOrigin, supersession },
      supersession
        ? 'PASS 3: override-reopened row handed to supersession, a better document completed during the reopen (OD-91, OD-95)'
        : 'PASS 3: override-reopened settled row restored to SUPPLIED, stamped with the order it was tried under (OD-95)'
    );
    const { restored, handedToSupersession } = await deps.fieldPlanRepository.restoreSettledAfterReopen({
      planRowId: plan.id,
      claimToken: plan.claimToken,
      cause: supersession ? supersession.cause : cause,
      tried: {
        policyOrigin: triedOrigin,
        rank1Source: triedRanks[0] ?? null,
        rank2Source: triedRanks[1] ?? null,
        rank3Source: triedRanks[2] ?? null,
      },
      supersededBy: supersession?.supersededBy ?? null,
    });
    return restored || handedToSupersession ? 'SETTLED' : 'SUPERSEDED';
  }
  const { released } = await deps.fieldPlanRepository.releaseClaimUnrecorded({
    planRowId: plan.id,
    claimToken: plan.claimToken,
  });
  return released ? 'SETTLED' : 'SUPERSEDED';
}

/**
 * OD-311: closes a row whose value another writer saved, after every ranked source failed to supply.
 * Nothing is written. `null` when nothing is stored or it cannot be read, so the row stays as before.
 */
async function creditStoredValue(
  ipoId: string,
  plan: any,
  deps: FieldPlanWalkDeps,
  result: FieldPlanWalkResult,
  policyOrigin: string,
  ranks: ReadonlyArray<string | null>,
  answers: readonly RankAnswer[],
  unsettledRanks: readonly number[]
): Promise<'SETTLED' | 'SUPERSEDED' | null> {
  if (!deps.storedValueReader || (plan.rowKey ?? '') !== '') return null;
  let stored: Awaited<ReturnType<StoredValueReader>>;
  try {
    stored = await deps.storedValueReader(ipoId, plan.tableName, columnToCamelCase(plan.fieldName), plan.fieldName);
  } catch (error) {
    logger.warn(
      { ipoId, table: plan.tableName, field: plan.fieldName, cause: causeOf(error) },
      'PASS 3: the stored value could not be read — the row is left as the sources answered'
    );
    return null;
  }
  if (!stored.present || !stored.source) return null;
  const rank = ranks.indexOf(stored.source) + 1;
  // A source the field does not rank, or a rank at or above it that may still answer (a timeout, a
  // refused value), leaves the row open so it is asked again.
  if (rank === 0 || unsettledRanks.some((r) => r <= rank)) return null;
  const answer = {
    outcome: 'SUPPLIED' as const,
    value: null,
    credited: 'STORED_BY_WRITER' as const,
    documentId: stored.documentId,
    documentType: stored.documentType,
    sha256: stored.sha256,
  };
  result.fieldsSupplied += 1;
  return recordAndClassify(deps, result, {
    planRowId: plan.id,
    claimToken: plan.claimToken,
    policyOrigin,
    writeHappened: true,
    state: 'SUPPLIED',
    chosen: evidenceFor(stored.source, rank, answer),
    cause: `STORED_BY_WRITER:${stored.source}`,
    ...planRowAnswers(answers),
  });
}

/**
 * One field: walk ranks 1..3, write on the first SUPPLIED answer, and record
 * an outcome in EVERY branch. Returns 'SUPERSEDED' when `recordOutcome`
 * refused — the signal that another walker has taken this plan over.
 */
async function attemptOneField(
  ipoId: string,
  plan: any,
  deps: FieldPlanWalkDeps,
  result: FieldPlanWalkResult,
  resolveIpoType: () => Promise<ReturnType<typeof resolveIpoTypeKey> | null>,
  ipoGapKeys: FieldPlanIpoGapKeys | null
): Promise<'SETTLED' | 'SUPERSEDED'> {
  const policyResolution = await resolvePolicyForPlan(plan, deps, resolveIpoType);
  if (policyResolution.outcome === 'IPO_ROW_NOT_FOUND') {
    // S1a review MINOR-1: the IPO row could not be read at all, so there is
    // no type key to resolve ranks from — never guess MAINBOARD for what may
    // be an SME issue. This is a fact about THIS MINUTE (the row may be
    // readable next pass), so CHECK_FAILED/transient, never a terminal state
    // and no ranks are walked.
    result.fieldsCheckFailed += 1;
    logger.warn(
      { ipoId, table: plan.tableName, rowKey: plan.rowKey, field: plan.fieldName },
      'PASS 3: ipo row not found for policy resolution — CHECK_FAILED, re-asked next data slot (no ranks guessed)'
    );
    return recordAndClassify(deps, result, {
      planRowId: plan.id,
      claimToken: plan.claimToken,
      writeHappened: true,
      state: 'CHECK_FAILED',
    });
  }
  let policy = policyResolution.policy;
  const policyOrigin = policyOriginString(policy.origin);
  // The owner's source order (D63), when its switch is on. An admin's override of the order wins over it.
  if (policy.origin.kind === 'registry') {
    policy = { ...policy, ranks: await orderWalkRanks({ ipoId, fieldName: plan.fieldName, ranks: policy.ranks }, deps.rankOrderDeps) };
  }
  // The full effective order, before any #968 narrowing: what a restore records as tried.
  const fullRanks: ReadonlyArray<string | null> = [...policy.ranks];

  // #968 (spec §2.3.5, OD-73, OD-95): a SETTLED row an override reopened. Only the
  // sources ranked ABOVE the settling source in the current effective order are
  // asked (a prefix, so rank numbers are unchanged), so a source at or below it can
  // never overwrite the settled value. The narrowing is the stored
  // `reopened_under_policy`, so it holds on every pass. If that override is no
  // longer the effective order (expired or replaced) or nothing ranks above the
  // settling source any more, the row goes back to SUPPLIED with its value.
  const reopenedUnder: string | null = plan.reopenedUnderPolicy ?? null;
  if (reopenedUnder) {
    const narrowed = plan.chosenSource ? narrowRanksForReopen(policy.ranks, plan.chosenSource) : [...policy.ranks];
    if (policyOrigin !== reopenedUnder || narrowed.length === 0) {
      return restoreReopened(
        ipoId,
        plan,
        deps,
        policyOrigin !== reopenedUnder
          ? `OVERRIDE_RESTORED: ${reopenedUnder} is no longer the effective order (now ${policyOrigin}); settled value kept (OD-95)`
          : `OVERRIDE_RESTORED: no source ranks above ${plan.chosenSource} under ${reopenedUnder}; settled value kept (OD-95)`,
        policyOrigin,
        fullRanks
      );
    }
    policy = { ...policy, ranks: narrowed as typeof policy.ranks };
  }
  const ranks: [number, string | null][] = policy.ranks.map((source, i) => [i + 1, source]);

  const planRanks = [plan.rank1Source, plan.rank2Source, plan.rank3Source].filter(Boolean);
  const policyRanksDiffer =
    planRanks.length !== policy.ranks.length || planRanks.some((s, i) => s !== policy.ranks[i]);
  if (policyRanksDiffer) {
    logger.warn(
      { ipoId, table: plan.tableName, field: plan.fieldName, policyRanks: policy.ranks, planRanks },
      'PASS 3: policy ranks differ from plan row'
    );
  }
  logger.info(
    { ipoId, table: plan.tableName, field: plan.fieldName, policyOrigin, ranks: policy.ranks.join(',') },
    `PASS 3: policy origin=${policyOrigin} ranks=${policy.ranks.join(',')}`
  );

  const failures: string[] = [];
  /**
   * Did any rank fail for a reason that might not fail again?
   *
   * F1 (Tier A review): every all-ranks fallthrough used to record EXHAUSTED,
   * which is in the repository's TERMINAL_STATES -- `next_due_at` is nulled
   * and NOTHING reopens the row. So three network timeouts in one pass
   * permanently retired a field. Nobody decided to retire it; a flaky minute
   * did.
   *
   * The distinction that fixes it is not "how many times has this failed" but
   * "did every source actually ANSWER". A definitive answer (NOT_PRINTED --
   * this source never carries this field; a structural CHECK_FAILED -- the
   * page parsed and the field is not in it) is a fact about the world that
   * will read the same next pass. A throw, a timeout, or a source with no
   * adapter registered is a fact about THIS MINUTE.
   *
   * Chosen over an attempts-cap deliberately: a cap still retires a field
   * permanently once N transient failures accumulate, so a genuinely flaky
   * source is retired on a slower clock rather than not at all, and the row
   * that gets retired is the one whose source is WORST, not the one whose
   * answer is settled. Classification makes EXHAUSTED mean what it says --
   * every source gave a definitive answer. The transient path is re-asked
   * once per OD-19 data slot (F-152 removed the 15m -> 6h elapsed-time
   * backoff) and bounded by FIELD_PLAN_RECLAIM_MAX_ATTEMPTS at claim time, so
   * a permanently-broken adapter degrades to at most one re-ask per slot,
   * never a hot loop.
   */
  let sawTransientFailure = false;
  /** Ranks that failed for this minute's reason only (no structural gap): they may answer later. */
  const unsettledRanks: number[] = [];

  /**
   * S3a (docs/design/s3a-collect-witnesses-plan.md): every SUPPLIED answer in
   * this pass, in rank order. The rank loop below no longer RETURNS on the
   * first SUPPLIED answer -- it keeps asking lower ranks so all of them can
   * be logged together. The WRITE still happens exactly once, with the
   * lowest-rank SUPPLIED answer, which is exactly what the old find-first
   * loop returned -- see the `winner` write-out after the loop. The other
   * answers go nowhere yet: S2's `witnesses` column is filled by S3b, not
   * here (trap 1: `tryProvisional` overlaps this collection but is NOT
   * deleted in S3a -- deleting it would change the NOT_AVAILABLE_YET
   * behaviour, which is a different slice with its own proof).
   */
  const suppliedAnswers: Array<{
    rank: number;
    source: string;
    answer: Extract<FieldFetcherAnswer, { outcome: 'SUPPLIED' }>;
  }> = [];
  let winner: { rank: number; source: string; answer: Extract<FieldFetcherAnswer, { outcome: 'SUPPLIED' }> } | null =
    null;
  /** OD-103: EVERY ranked answer this pass (value, abstention or failure), in rank order. */
  const answers: RankAnswer[] = [];

  for (const [rank, source] of ranks) {
    // No source at this rank for this IPO's type (§2.3.5 capability) — not a
    // failure, just nothing to ask here.
    if (!source) continue;

    const fetcher = deps.sourceFetchers[source];
    if (!fetcher) {
      // A source named in the plan with no fetcher registered is a real
      // configuration gap, but it is this RANK's failure, not the field's —
      // ranks 2 and 3 may still answer. Named in the cause so the gap is
      // identifiable from the log line (signal-ownership R6).
      // TRANSIENT: a missing adapter is a deployment/config state, not the
      // source answering "this field is not here". Registering the adapter
      // must be enough to make the field askable again -- retiring it
      // terminally would mean a config gap silently outlived its own fix.
      failures.push(`rank${rank}:${source}:NO_FETCHER_REGISTERED ${fieldPlanGapToken('NO_FETCHER')}`);
      answers.push(rankAnswer(rank, source, 'FAILED', { cause: failures[failures.length - 1] }));
      sawTransientFailure = true;
      continue;
    }

    let answer: FieldFetcherAnswer;
    try {
      answer = await fetcher(ipoId, plan.tableName, plan.rowKey, plan.fieldName, { ranks: policy.ranks });
      stampFetchTime(answer);
    } catch (error) {
      // TRANSIENT: a throw is a socket, a timeout, a 503 -- this minute's
      // fact, not the field's. Never an abandoned claim either: falling out
      // of the walk here would strand `claimed_at`. Tagged `:THROWN:` so
      // `classifyFailure` (#785) can tell "the source could not even be
      // asked" apart from a transient CHECK_FAILED reason string, which
      // shares the same `rank<N>:<source>:...` shape but means something
      // different (the source WAS reached and answered).
      failures.push(`rank${rank}:${source}:THROWN:${causeOf(error)}`);
      answers.push(rankAnswer(rank, source, 'FAILED', { cause: failures[failures.length - 1] }));
      sawTransientFailure = true;
      unsettledRanks.push(rank);
      continue;
    }

    if (answer.outcome === 'NOT_PRINTED') {
      // §2.4: no retry, no error — this source never carries this field.
      answers.push(rankAnswer(rank, source, 'NOT_PRINTED'));
      continue;
    }

    if (answer.outcome === 'CHECK_FAILED') {
      // `transient` defaults to TRUE when the fetcher does not say: see the
      // field's doc comment for why the two mistakes are not symmetric.
      const isTransient = answer.transient !== false;
      // Tagged `:CHECK_FAILED:` (definitive suffix unchanged) so a transient
      // instance is unambiguously distinguishable from a thrown error above
      // (#785) — both otherwise share the same `rank<N>:<source>:...` shape.
      failures.push(
        `rank${rank}:${source}:CHECK_FAILED:${answer.reason}${isTransient ? '' : DEFINITIVE_SUFFIX}${
          answer.gap ? ` ${fieldPlanGapToken(answer.gap)}` : ''
        }`
      );
      answers.push(rankAnswer(rank, source, 'CHECK_FAILED', { cause: failures[failures.length - 1] }));
      if (isTransient) sawTransientFailure = true;
      if (isUnsettledAnswer('CHECK_FAILED', failures[failures.length - 1])) unsettledRanks.push(rank);
      if (answer.adminListing) await listDocDifference(deps, answer.adminListing);
      continue;
    }

    if (answer.outcome === 'NOT_AVAILABLE_YET' && winner) {
      // A LOWER rank than the winner has not published yet: an abstention witness (OD-60), never a
      // provisional ask. Before S3a's collect-all the loop had already returned at the winner, so
      // this rank was never reached; without this branch the walk dropped the winner's value and
      // recorded NOT_AVAILABLE_YET against a field a higher rank had just supplied.
      answers.push(rankAnswer(rank, source, 'NOT_AVAILABLE_YET', { recordBlank: answer.recordBlank }));
      continue;
    }

    if (answer.outcome === 'NOT_AVAILABLE_YET') {
      // The authoritative source has not published this field yet.
      //
      // F3 (Tier A review): the first version returned here immediately, on
      // the reasoning that "a later-ranked source cannot know it earlier".
      // That was an assumption, never verified, and the card says the
      // opposite in §2.4's own words: try rank+1 for a PROVISIONAL value. It
      // is right and the assumption was wrong -- a lower-ranked aggregator
      // routinely carries an indicative figure before the exchange posts the
      // authoritative one (expected listing dates are the obvious
      // case). Publishing that value while the ask stays open is strictly
      // better than publishing nothing.
      //
      // The state recorded is NOT_AVAILABLE_YET either way, whether or not a
      // provisional value was found: it is non-terminal, so the field keeps
      // being re-asked until the authoritative source answers, and the
      // provisional value is replaced the moment it does. Recording SUPPLIED
      // here would close the ask against a value we already know is
      // second-best.
      result.fieldsNotAvailableYet += 1;
      answers.push(rankAnswer(rank, source, 'NOT_AVAILABLE_YET', { recordBlank: answer.recordBlank }));
      // #1379: a refused lower-rank value is remembered on the cause (token) so the next slot's
      // reclaim does not write the same bytes again; the next lower rank is tried in this pass.
      const provisionalRefusals: string[] = [];
      const provisional = await tryProvisional(ipoId, plan, rank, deps, failures, policy, answers, {
        validationKey: ipoGapKeys ? fieldPlanValidationKeyFor(ipoGapKeys, plan.tableName, plan.fieldName) : null,
        prior: priorRefusalTokens(plan.cause),
        refusals: provisionalRefusals,
      });
      if (provisional) {
        result.fieldsProvisional += 1;
        // OD-103: the provisional write created/updated the field_sources row, so this pass's
        // answers (the authoritative NOT_AVAILABLE_YET plus every lower rank) are its witnesses.
        if (!provisional.credited) await writeWitnessVerdict(ipoId, plan, provisional.source, answers, policy, deps);
        logger.info(
          {
            ipoId,
            table: plan.tableName,
            field: plan.fieldName,
            authoritativeSource: source,
            provisionalSource: provisional.source,
            provisionalRank: provisional.rank,
            answers: answerLog(answers),
          },
          'PASS 3: authoritative source has not published this field yet — wrote a PROVISIONAL value from a lower rank; the ask stays open'
        );
      } else {
        // No value stored, so no field_sources row and no witness write (#684): the answers go onto
        // the plan row with the outcome below (OD-137) and into this log line.
        logger.info(
          { ipoId, table: plan.tableName, field: plan.fieldName, authoritativeSource: source, answers: answerLog(answers) },
          'PASS 3: authoritative source has not published this field yet and no lower rank supplied a provisional value; the ask stays open'
        );
      }
      return recordAndClassify(
        deps,
        result,
        holdOpenForUnanswered(
          {
            planRowId: plan.id,
            claimToken: plan.claimToken,
            policyOrigin,
            writeHappened: true,
            state: 'NOT_AVAILABLE_YET' as const,
            reasonCode: 'NOT_PUBLISHED_YET' as const,
            cause: [`rank${rank}:${source}:NOT_AVAILABLE_YET`, ...provisionalRefusals].join('; '),
            // A provisional value was stored -> its witnesses hold the answers; none (or a credited one,
            // which writes no witness) -> the plan row does (OD-137, item 38).
            ...planRowAnswers(provisional && !provisional.credited ? null : answers),
          },
          unansweredAbove(failures, rank)
        )
      );
    }

    // SUPPLIED. The §1 per-field check already ran INSIDE the fetcher (the
    // filing-persister's `check.passed` gate, or the website scraper's own
    // validation) — a plan-level re-check is not this item's job.
    //
    // S3a: collect this answer and KEEP GOING instead of writing+returning
    // here. The first SUPPLIED answer found (lowest rank, loop order) is
    // still the one written — `winner` is set once and never overwritten —
    // so the value/source/state recorded below is byte-identical to the old
    // find-first return. Only lower-ranked witnesses that answer AFTER the
    // winner is already known are new: they are logged, never written
    // (S2's `witnesses` column is S3b's job).
    suppliedAnswers.push({ rank, source, answer });
    answers.push(suppliedRankAnswer(rank, source, answer));
    if (!winner) {
      winner = { rank, source, answer };
    }
    continue;
  }

  if (winner) {
    if (suppliedAnswers.length > 1) {
      if (policy.origin.kind === 'registry') {
        const supplied = suppliedAnswers.map((a) => ({ source: a.source, value: a.answer.value }));
        await reportWalkValues({ ipoId, table: plan.tableName, fieldName: plan.fieldName, supplied }, deps.rankOrderDeps);
      }
      logger.info(
        {
          ipoId,
          table: plan.tableName,
          field: plan.fieldName,
          answers: suppliedAnswers.map((a) => ({ rank: a.rank, source: a.source, outcome: 'SUPPLIED' as const })),
        },
        `PASS 3: collected ${suppliedAnswers.length} answers for ${plan.fieldName} [${suppliedAnswers
          .map((a) => `rank${a.rank}:${a.source}=SUPPLIED`)
          .join(', ')}]`
      );
    }

    // #1379 (spec §5.3 rule 4, OD-21): a value REFUSED at the write is dropped and the NEXT SUPPLIED
    // answer of this same pass (every rank was already asked above, OD-103 -- no second ask, no
    // separate path) is written instead, in rank order. Only a refusal moves on: a priority loss, a
    // dropped write or an unverifiable result is handled below exactly as before (fail closed).
    const validationKey = ipoGapKeys ? fieldPlanValidationKeyFor(ipoGapKeys, plan.tableName, plan.fieldName) : null;
    const priorRefusals = priorRefusalTokens(plan.cause);
    const refusals: string[] = [];
    let chosenAnswer: (typeof suppliedAnswers)[number] | null = null;
    let verdict: WriteVerdict | null = null;
    for (const candidate of suppliedAnswers) {
      const token = refusalToken(candidate.source, candidate.answer.value, validationKey);
      if (token && priorRefusals.has(token)) {
        const cause = refusalCause('', candidate.rank, candidate.source, 'same value refused before', token, true);
        refusals.push(cause);
        markAnswerRefused(answers, candidate.rank, candidate.source, cause);
        unsettledRanks.push(candidate.rank);
        continue;
      }
      // OD-144 (§2.8): a value kept and queued under OD-142 is replaced by the answer of the plan's
      // rank-1 source for the IPO's CURRENT type, whatever the global matrix ranks higher. Only
      // that source, and only while the field's item is open and names it as the new rank 1.
      const candidateRankWins =
        candidate.source === plan.rank1Source && deps.fieldPlanRepository.openSourceNoLongerFirstNewRank1
          ? (await deps.fieldPlanRepository.openSourceNoLongerFirstNewRank1({
              ipoId,
              tableName: plan.tableName,
              rowKey: plan.rowKey ?? '',
              fieldName: plan.fieldName,
            })) === candidate.source
          : false;
      const candidateVerdict = await runWrite(ipoId, plan, candidate.source, candidate.answer, deps, candidateRankWins);
      if (candidateVerdict.happened === true && candidateVerdict.accepted === false && candidateVerdict.refused === true) {
        const cause = refusalCause('', candidate.rank, candidate.source, candidateVerdict.reason, token, false);
        refusals.push(cause);
        markAnswerRefused(answers, candidate.rank, candidate.source, cause);
        unsettledRanks.push(candidate.rank);
        if (candidate.answer.adminListing && candidateVerdict.refusalKind === 'VALIDATION') await listRefusedDocValue(deps, candidate.answer.adminListing, candidateVerdict.reason);
        logger.warn(
          { ipoId, table: plan.tableName, rowKey: plan.rowKey, field: plan.fieldName, source: candidate.source, rank: candidate.rank, reason: candidateVerdict.reason },
          'PASS 3: the write door REFUSED this value (OD-21) -- dropped, the next rank answer of this pass is tried'
        );
        continue;
      }
      chosenAnswer = candidate;
      verdict = candidateVerdict;
      break;
    }

    if (!chosenAnswer || !verdict) {
      return recordAllRefused(ipoId, plan, deps, result, {
        refusals,
        failures,
        answers,
        policyOrigin,
        sawTransientFailure,
        validationKey,
      });
    }

    const { rank, source, answer } = chosenAnswer;
    // A refusal earlier in this pass rides on every outcome's cause, so its token is remembered.
    const withRefusals = (cause: string | null | undefined): string | null =>
      refusals.length === 0 ? cause ?? null : [...refusals, ...(cause ? [cause] : [])].join('; ');
    // Every ending below goes through this: a source above the writer that did not answer keeps the row open.
    const unanswered = unansweredAbove(failures, rank);
    const record = (params: RecordOutcomeCallParams) => recordAndClassify(deps, result, holdOpenForUnanswered(params, unanswered));

    if (verdict.happened === false && STRUCTURAL_WRITE_SKIP_REASONS.has(verdict.skipReason)) {
      // OD-99: the writer refused for a STRUCTURAL reason -- it will refuse
      // the same way on every wake (OD-78: same cause, same outcome, no
      // retry). Re-queuing it PENDING (the branch below) looped 26 staging
      // gmp_records.gmp rows forever, claimed first on every wake with no
      // state naming the cause. Recorded instead: CHECK_FAILED, the skip
      // reason in `cause`, under a gap key that carries the writer's
      // capability for the table, so the row is asked again only when that
      // key changes. Like every configuration gap it is NOT charged as an
      // attempt (#923): a charged row would reach the attempts cap and never
      // be reopened, even after the writer is fixed.
      result.fieldsCheckFailed += 1;
      if (sourceDidNotAnswer(failures)) result.fieldsSourceUnreached += 1;
      const gap: FieldPlanGapCode = 'WRITER_CANNOT_ACCEPT';
      const cause = withRefusals(`rank${rank}:${source}:WRITE_REFUSED:${verdict.skipReason} ${fieldPlanGapToken(gap)}`)!;
      // No per-field key (no keys this cycle, or the field left the manifest):
      // park it under the writer's capability alone. The next cycle that has
      // keys reads that as a changed key, asks once, and re-parks it under the
      // full key -- never an every-slot re-ask.
      const gapKey =
        (ipoGapKeys ? fieldPlanGapKeyFor(ipoGapKeys, plan.tableName, plan.fieldName, [gap]) : null) ??
        writerOnlyGapKey(plan.tableName);
      logger.warn(
        { ipoId, table: plan.tableName, rowKey: plan.rowKey, field: plan.fieldName, source, rank, skipReason: verdict.skipReason, gapKey },
        'PASS 3: the writer REFUSED this write structurally — CHECK_FAILED under its writer gap key, not charged, re-asked when the key changes (OD-99)'
      );
      return record({
        planRowId: plan.id,
        claimToken: plan.claimToken,
        policyOrigin,
        writeHappened: true,
        state: 'CHECK_FAILED',
        reasonCode: 'COVERAGE_GAP',
        cause,
        gapKey,
        ...planRowAnswers(answers),
      });
    }

    // The same refusal on every wake, so it is recorded, never re-queued (the OD-99 rule). Nothing is
    // filled. While the IPO is open the row can still arrive on its own, so the ask stays open; once it
    // has closed the field is closed with this reason, and reopened by the closed-IPO job if the row comes.
    if (
      verdict.happened === false &&
      verdict.skipReason.endsWith(CHILD_ROW_MISSING_REASON) &&
      SINGLETON_ROW_CHILD_TABLES.has(plan.tableName)
    ) {
      const closed = unanswered.length === 0 && hasClosed((await deps.ipoRepository.findById(ipoId))?.closeDate);
      const params = {
        planRowId: plan.id,
        claimToken: plan.claimToken,
        policyOrigin,
        writeHappened: true,
        state: closed ? ('EXHAUSTED' as const) : ('NOT_AVAILABLE_YET' as const),
        reasonCode: 'COVERAGE_GAP',
        cause: withRefusals(`rank${rank}:${source}:WRITE_REFUSED:${CHILD_ROW_MISSING_REASON} no ${plan.tableName} row`),
        ...planRowAnswers(answers),
      };
      if (closed) {
        result.fieldsExhausted += 1;
        result.exhaustedFields.push({ tableName: plan.tableName, rowKey: plan.rowKey, fieldName: plan.fieldName });
      } else {
        result.fieldsNotAvailableYet += 1;
      }
      const recorded = await record(params);
      if (closed && recorded === 'SETTLED') result.fieldsClosedNoRow = (result.fieldsClosedNoRow ?? 0) + 1;
      return recorded;
    }

    if (verdict.happened === false) {
      // THE FALSE-CLEAN-STATE GUARD. The write was dropped, so NOTHING about
      // the ask changed: PENDING, `attempts` untouched, claim released, and
      // the field is immediately re-claimable.
      result.fieldsWriteSkipped += 1;
      result.droppedWrites.push({
        tableName: plan.tableName,
        rowKey: plan.rowKey,
        fieldName: plan.fieldName,
        source,
        skipReason: verdict.skipReason,
      });
      logger.warn(
        {
          ipoId,
          table: plan.tableName,
          rowKey: plan.rowKey,
          field: plan.fieldName,
          source,
          rank,
          skipReason: verdict.skipReason,
        },
        'PASS 3: the write was DROPPED — plan row left PENDING with attempts untouched, NOT recorded as SUPPLIED'
      );
      // A hold found only by the write (IPO-level lock) repeats on every wake: settle it as a held read (OD-99).
      if (verdict.skipReason.startsWith(HELD_WRITE_SKIP_REASON) && deps.fieldPlanRepository.recordHeldFieldRead) {
        const claim = { planRowId: plan.id, claimToken: plan.claimToken };
        let stamped: { released: boolean };
        try {
          stamped = await deps.fieldPlanRepository.recordHeldFieldRead(claim);
        } catch (error) {
          result.outcomesFailed += 1;
          await releaseQuietly(deps, claim as RecordOutcomeCallParams, 'held-write stamp threw');
          throw error;
        }
        if (stamped.released) return 'SETTLED';
        result.outcomesRefused += 1;
        return 'SUPERSEDED';
      }
      return record({
        planRowId: plan.id,
        claimToken: plan.claimToken,
        policyOrigin,
        writeHappened: false,
        skipReason: verdict.skipReason,
      });
    }

    if (
      verdict.accepted === false &&
      reopenedUnder &&
      unanswered.length === 0 &&
      verdict.reason !== NO_FIELD_RESULT_REASON &&
      verdict.refused !== true && // #1379: a validation refusal is not a priority loss
      !verdict.reason.startsWith(DATE_REFUSED_REASON) // #1229: a refusal, not a priority loss
    ) {
      // #968 fix round 1, finding 2: an override-reopened settled row whose higher
      // source answered but LOST to the field-priority matrix. For THIS override
      // that is a definitive no: re-asking every slot changes nothing. The page
      // keeps the settled value, the refused value goes to the admin conflicts
      // list under its own named reason (OD-61, OD-75 shape; admin-only, no
      // alert), and the row is restored, tried once under this override.
      logger.warn(
        { ipoId, table: plan.tableName, rowKey: plan.rowKey, field: plan.fieldName, source, rank, reason: verdict.reason },
        'PASS 3: override source answered but the priority matrix kept the settled value; admin conflict logged, row restored (OD-95)'
      );
      if (deps.logAdminConflict && plan.chosenSource) {
        await deps.logAdminConflict({
          ipoId,
          tableName: plan.tableName,
          rowKey: plan.rowKey ?? '',
          fieldName: columnToCamelCase(plan.fieldName),
          source1: mapManifestSourceToScraperSource(source),
          value1: answer.value === undefined || answer.value === null ? null : String(answer.value),
          source2: mapManifestSourceToScraperSource(plan.chosenSource),
          value2: null,
          resolutionReason: OVERRIDE_SOURCE_LOST_TO_PRIORITY,
          severity: 'INFO',
        });
      }
      return restoreReopened(
        ipoId,
        plan,
        deps,
        `OVERRIDE_SOURCE_LOST_TO_PRIORITY: ${source} answered under ${reopenedUnder} but the priority matrix kept ${plan.chosenSource} [${verdict.reason}] (OD-95)`,
        policyOrigin,
        fullRanks
      );
    }

    if (verdict.accepted === false) {
      // Review round 5, item A: the write REACHED the consolidator, but the
      // consolidator's OWN result says a DIFFERENT source's value won
      // (matrix priority) — recording SUPPLIED here is exactly the false-
      // clean-state class this walk exists to guard against, just from a
      // NEW direction (round 2 covered `skipped: true`; this covers
      // `skipped: false` with a losing value). Settled and re-askable, never
      // a PENDING drop: the write DID happen, it simply did not win.
      result.fieldsCheckFailed += 1;
      if (sourceDidNotAnswer(failures)) result.fieldsSourceUnreached += 1;
      logger.warn(
        {
          ipoId,
          table: plan.tableName,
          rowKey: plan.rowKey,
          field: plan.fieldName,
          source,
          rank,
          reason: verdict.reason,
        },
        'PASS 3: the write reached the consolidator but LOST to a higher-priority source — CHECK_FAILED, re-asked next data slot, NOT recorded as SUPPLIED'
      );
      const rejection = classifyValidationRejection(verdict.reason);
      return record({
        planRowId: plan.id,
        claimToken: plan.claimToken,
        policyOrigin,
        writeHappened: true,
        state: 'CHECK_FAILED',
        reasonCode: rejection.reasonCode,
        cause: withRefusals(rejection.cause),
        ...planRowAnswers(answers),
      });
    }

    // Item 41 (OD-161(b)): an accepted replacement of a website value is listed for the admin.
    if (answer.adminListing) await listDocDifference(deps, answer.adminListing);
    if (!isCreditedAnswer(answer)) await writeWitnessVerdict(ipoId, plan, source, answers, policy, deps);

    result.fieldsSupplied += 1;
    return record({
      planRowId: plan.id,
      claimToken: plan.claimToken,
      policyOrigin,
      writeHappened: true,
      state: 'SUPPLIED',
      chosen: evidenceFor(source, rank, answer),
      // Item 38 (OD-103/OD-137): a credited answer writes no witness, so the plan row keeps every rank's answer.
      ...planRowAnswers(isCreditedAnswer(answer) ? answers : null),
    });
  }

  // #968 (OD-95): a reopened settled row where every higher source gave a
  // definitive no keeps its settled value -- back to SUPPLIED, never EXHAUSTED
  // (which would leave a settled field looking unsupplied). A transient failure
  // falls through below: the row stays open, narrowed, and is re-asked next slot.
  if (reopenedUnder && !sawTransientFailure) {
    return restoreReopened(
      ipoId,
      plan,
      deps,
      `OVERRIDE_RESTORED: no source above ${plan.chosenSource} under ${reopenedUnder} has this field [${failures.join('; ')}]; settled value kept (OD-95)`,
      policyOrigin,
      fullRanks
    );
  }

  // OD-311: the value is already stored by its own writer (tables this walk cannot read).
  if (!reopenedUnder) {
    const credited = await creditStoredValue(ipoId, plan, deps, result, policyOrigin, policy.ranks, answers, unsettledRanks);
    if (credited) return credited;
  }

  // Every rank fell through. Which of the two fallthroughs this is decides
  // whether the field is ever asked again, so it is decided explicitly.
  //
  // §2.6 holds either way: the field's existing value in `ipos`/the child
  // table is untouched, because the walk never called a writer on this path.
  if (sawTransientFailure) {
    // CHECK_FAILED is deliberately NOT in the repository's TERMINAL_STATES,
    // so the field is never retired here. What re-asks it depends on WHY
    // every rank failed (F-152):
    //  - every failure a STRUCTURAL gap (no mapping, no document provenance,
    //    no fetcher, no documentType, no column read -- FIELD_PLAN_GAP_CODES,
    //    declared by the fetcher, never parsed from text): a settled fact
    //    under the field's gap key. Recorded as definitive: no next-due time,
    //    re-asked only when the key changes (OD-78, §2.3). Staging 2026-09-24
    //    logged 320 such fields as "TRANSIENT".
    //  - at least one genuine failure (throw, timeout, 5xx, an unflagged
    //    CHECK_FAILED): re-asked in the next OD-19 data slot, never on an
    //    elapsed-time backoff (OD-21, §2.5 "never on a backoff timer").
    const classified = classifyWalkFailures(failures);
    const structural = classified?.allGaps === true;
    // Only a document can answer these anchor fields and none is named for them, so for a closed IPO with
    // no anchor row and no anchor report the gap never closes and would keep the IPO from ever being DONE.
    if (
      structural &&
      plan.tableName === 'anchor_investors' &&
      classified.gapCodes.every((c) => c === 'NO_DOCUMENT_TYPE') &&
      (await deps.hasNoAnchorToRead?.(ipoId))
    ) {
      result.fieldsExhausted += 1;
      result.exhaustedFields.push({ tableName: plan.tableName, rowKey: plan.rowKey, fieldName: plan.fieldName });
      const recorded = await recordAndClassify(deps, result, {
        planRowId: plan.id,
        claimToken: plan.claimToken,
        policyOrigin,
        writeHappened: true,
        state: 'EXHAUSTED',
        reasonCode: 'COVERAGE_GAP',
        cause: NO_ANCHOR_ROW_CAUSE,
        ...planRowAnswers(answers),
      });
      if (recorded === 'SETTLED') result.fieldsClosedNoRow = (result.fieldsClosedNoRow ?? 0) + 1;
      return recorded;
    }
    result.fieldsCheckFailed += 1;
    if (sourceDidNotAnswer(failures)) result.fieldsSourceUnreached += 1;
    const gapKey =
      classified?.allGaps && ipoGapKeys
        ? fieldPlanGapKeyFor(ipoGapKeys, plan.tableName, plan.fieldName, classified.gapCodes)
        : null;
    // Round 2 MINOR: the log says what the write below actually does. A
    // structural failure with no gap key (no ipoGapKeys for this IPO) is NOT
    // recorded under a key; it takes the charged next-slot path like a
    // transient one, so it must not be logged as "re-asked only when the key changes".
    logger.warn(
      { ipoId, table: plan.tableName, rowKey: plan.rowKey, field: plan.fieldName, failures, gapKey, answers: answerLog(answers) },
      structural && gapKey
        ? 'PASS 3: every rank failed with a STRUCTURAL gap — CHECK_FAILED recorded as definitive under its gap key, re-asked only when the key changes (NOT transient, NOT retired)'
        : structural
          ? 'PASS 3: every rank failed with a STRUCTURAL gap but no gap key could be computed — CHECK_FAILED, re-asked next data slot (NOT retired)'
          : 'PASS 3: every rank failed for this field, at least one TRANSIENTLY — CHECK_FAILED, re-asked next data slot (NOT retired)'
    );
    return recordAndClassify(deps, result, {
      planRowId: plan.id,
      claimToken: plan.claimToken,
      policyOrigin,
      writeHappened: true,
      state: 'CHECK_FAILED',
      reasonCode: classified?.reasonCode ?? null,
      // Requirement 1.16: a source that did not answer is asked again, by the closed-IPO job too.
      cause: [classified?.cause, sourceDidNotAnswer(failures) ? NO_ANSWER_MARKER : null].filter(Boolean).join('; ') || null,
      ...(gapKey ? { gapKey } : {}),
      ...planRowAnswers(answers),
    });
  }

  // Every rank ANSWERED, and every answer was "not here". That is a settled
  // fact about the field, so EXHAUSTED (terminal, `next_due_at` nulled) is
  // the honest record of it.
  result.fieldsExhausted += 1;
  result.exhaustedFields.push({ tableName: plan.tableName, rowKey: plan.rowKey, fieldName: plan.fieldName });
  logger.warn(
    { ipoId, table: plan.tableName, rowKey: plan.rowKey, field: plan.fieldName, failures, answers: answerLog(answers) },
    'PASS 3: every rank gave a DEFINITIVE no for this field — EXHAUSTED (the stored value is kept, never blanked)'
  );
  // `failures` may be empty here (every rank answered NOT_PRINTED, which
  // pushes nothing) or may hold a definitive CHECK_FAILED cause — either
  // way `classifyFailure` returns the right thing: null, or EXTRACTION_FAILED.
  const exhaustedCause = classifyFailure(failures);
  return recordAndClassify(deps, result, {
    planRowId: plan.id,
    claimToken: plan.claimToken,
    policyOrigin,
    writeHappened: true,
    state: 'EXHAUSTED',
    reasonCode: exhaustedCause?.reasonCode ?? null,
    cause: exhaustedCause?.cause ?? null,
    ...planRowAnswers(answers),
  });
}

/**
 * #1379 (spec §5.3 rules 4-5, OD-21, OD-62): every SUPPLIED answer of this pass was REFUSED at the
 * write, and no other rank supplied. The stored value is untouched (§2.6: never blanked) and the row
 * records CHECK_FAILED / FAILED_VALIDATION with every refusal in its cause (each carrying its token).
 *
 *  - another rank failed GENUINELY (a throw, a timeout, an unflagged check failure): that rank may
 *    answer next time, so the row is re-asked in the next OD-19 data slot (charged, bounded by
 *    FIELD_PLAN_RECLAIM_MAX_ATTEMPTS, never a timer) -- and the refused bytes are not re-written then.
 *  - otherwise (no other rank, NOT_PRINTED, NOT_AVAILABLE_YET, a definitive or structural failure):
 *    FAILED_VALIDATION means the extractor needs fixing (OD-62), so the row is parked under the
 *    field's validation key and offered again only when that key changes (a stage change, a new
 *    document, an extractor/rules/manifest change). No key for this IPO: charged next-slot (bounded).
 */
async function recordAllRefused(
  ipoId: string,
  plan: any,
  deps: FieldPlanWalkDeps,
  result: FieldPlanWalkResult,
  ctx: {
    refusals: string[];
    failures: string[];
    answers: RankAnswer[];
    policyOrigin: string;
    sawTransientFailure: boolean;
    validationKey: string | null;
  }
): Promise<'SETTLED' | 'SUPERSEDED'> {
  result.fieldsCheckFailed += 1;
  if (sourceDidNotAnswer(ctx.failures)) result.fieldsSourceUnreached += 1;
  const classified = classifyWalkFailures(ctx.failures);
  const genuineTransient = ctx.sawTransientFailure && (classified === null || !classified.allGaps);
  const cause = [
    ...ctx.refusals,
    ...(genuineTransient && classified ? [classified.cause] : []),
    // Requirement 1.16: a source that did not answer is asked again, by the closed-IPO job too.
    ...(sourceDidNotAnswer(ctx.failures) ? [NO_ANSWER_MARKER] : []),
  ].join('; ');
  const gapKey = genuineTransient ? null : ctx.validationKey;
  logger.warn(
    { ipoId, table: plan.tableName, rowKey: plan.rowKey, field: plan.fieldName, refusals: ctx.refusals, gapKey, answers: answerLog(ctx.answers) },
    gapKey
      ? 'PASS 3: every answer of this pass was REFUSED at the write and no other rank supplied -- CHECK_FAILED/FAILED_VALIDATION, parked under the validation key (re-asked on a stage change or a new document, never by slot)'
      : 'PASS 3: every answer of this pass was REFUSED at the write -- CHECK_FAILED/FAILED_VALIDATION, re-asked next data slot (another rank failed transiently, or no key), the refused bytes are not re-written'
  );
  return recordAndClassify(deps, result, {
    planRowId: plan.id,
    claimToken: plan.claimToken,
    policyOrigin: ctx.policyOrigin,
    writeHappened: true,
    state: 'CHECK_FAILED',
    reasonCode: 'FAILED_VALIDATION',
    cause,
    ...(gapKey ? { gapKey } : {}),
    ...planRowAnswers(ctx.answers),
  });
}

/**
 * S3b-2 + OD-103: writes the computed verdict + EVERY ranked answer of this pass (in rank order) as
 * witnesses onto the SAME field_sources row the value write just created/updated -- a second CALL,
 * never a second writer (trackWitnessVerdict defaults to FieldSourcesRepository.trackFieldUpdate).
 *
 * Called ONLY after this pass stored a value on the field (the SUPPLIED winner, or a PROVISIONAL
 * value under NOT_AVAILABLE_YET). A field with no stored value gets no call at all: a field_sources
 * row asserts a source supplied a stored value, and one without a value is the
 * r_provenance_parent_not_null class (#684).
 *
 * Flag OFF (default) returns before any manifest read, computeVerdict or trackWitnessVerdict call,
 * so behaviour is byte-identical. ABSTAIN fields (and fields with no manifest entry) are filtered
 * here, never passed to computeVerdict -- ABSTAIN is absent from areEquivalent's family union (#786).
 */
async function writeWitnessVerdict(
  ipoId: string,
  plan: any,
  source: string,
  answers: readonly RankAnswer[],
  policy: FieldSourcePolicy,
  deps: FieldPlanWalkDeps
): Promise<void> {
  if (!FEATURE_FLAGS.ENABLE_VERDICT_WRITER || !deps.trackWitnessVerdict) return;
  const family = loadFieldManifest().fields[`${plan.tableName}.${plan.fieldName}`]?.comparisonFamily;
  if (!family || family === 'ABSTAIN') return;
  const { verdict, witnesses } = computeVerdict(
    answers.map((a) => ({
      rank: a.rank,
      source: a.source,
      value: a.outcome === 'SUPPLIED' ? a.value : null,
      at: a.at,
      docType: a.docType,
      outcome: a.outcome,
      cause: a.cause,
      // #1459 point 2: the marker travels, so a credited answer is stored as credited and never votes.
      ...(a.credited !== undefined ? { credited: a.credited } : {}),
      ...(a.rowCount !== undefined ? { rowCount: a.rowCount } : {}),
    })),
    policy.ranks.length,
    family
  );
  await deps.trackWitnessVerdict({
    ipoId,
    tableName: plan.tableName,
    rowKey: plan.rowKey,
    // field_sources.fieldName is camelCase (lesson field-sources-field-name-is-camelCase).
    fieldName: columnToCamelCase(plan.fieldName),
    // The TOP-LEVEL field_sources.source is the scraper_source enum (no 'DOC' member); each
    // witness's own `source` stays the raw manifest code (jsonb, not enum constrained).
    source: mapManifestSourceToScraperSource(source),
    witnesses,
    verdict,
  });
}

/**
 * §2.4's provisional fetch: after the authoritative source says NOT_AVAILABLE_YET,
 * ask the REMAINING lower ranks for an indicative value and write the first one
 * offered.
 *
 * Deliberately best-effort. Everything here is a bonus on top of an ask that
 * is staying open regardless, so a failure at any step -- a throw, a dropped
 * write, a source that also has nothing -- costs the provisional value and
 * NOTHING else. It must never turn a clean NOT_AVAILABLE_YET into an error,
 * and it never touches the plan row: the caller records the state.
 */
async function tryProvisional(
  ipoId: string,
  plan: any,
  authoritativeRank: number,
  deps: FieldPlanWalkDeps,
  failures: string[],
  policy: FieldSourcePolicy,
  answers: RankAnswer[],
  refusalCtx: { validationKey: string | null; prior: ReadonlySet<string>; refusals: string[] } = {
    validationKey: null,
    prior: new Set(),
    refusals: [],
  }
): Promise<{ source: string; rank: number; credited: boolean } | null> {
  // Same resolver call `attemptOneField` already made for this field this walk — passed in
  // rather than re-resolved, so this stays ONE `resolvePolicy` call per field per walk.
  const lowerRanks: [number, string | null][] = policy.ranks
    .map((source, i): [number, string | null] => [i + 1, source])
    .filter(([r]) => r > authoritativeRank);

  // OD-103: EVERY lower rank is asked once and its answer recorded as a witness. Only the FIRST
  // SUPPLIED answer whose write lands becomes the provisional value -- the same value the old
  // stop-at-first loop wrote; ranks after it are asked for their answer and never written.
  let provisional: { source: string; rank: number; credited: boolean } | null = null;
  const supplied: { source: string; value: unknown }[] = [];
  for (const [rank, source] of lowerRanks) {
    if (!source) continue;
    const fetcher = deps.sourceFetchers[source];
    if (!fetcher) {
      answers.push(rankAnswer(rank, source, 'FAILED', { cause: `provisional-rank${rank}:${source}:NO_FETCHER_REGISTERED` }));
      continue;
    }
    let answer: FieldFetcherAnswer;
    try {
      answer = await fetcher(ipoId, plan.tableName, plan.rowKey, plan.fieldName, { ranks: policy.ranks });
      stampFetchTime(answer);
    } catch (error) {
      // TAGGED `:THROWN:` like the main loop's catch (#785 review): a throw here
      // is the same socket/timeout/5xx fact. Untagged, a genuine network failure
      // on the provisional path recorded UNCLASSIFIED instead of
      // SOURCE_UNREACHABLE — a regression against the pre-#785 behaviour.
      failures.push(`provisional-rank${rank}:${source}:THROWN:${causeOf(error)}`);
      answers.push(rankAnswer(rank, source, 'FAILED', { cause: failures[failures.length - 1] }));
      continue;
    }
    if (answer.outcome === 'NOT_PRINTED' || answer.outcome === 'NOT_AVAILABLE_YET') {
      answers.push(rankAnswer(rank, source, answer.outcome));
      continue;
    }
    if (answer.outcome === 'CHECK_FAILED') {
      answers.push(
        rankAnswer(rank, source, 'CHECK_FAILED', { cause: `provisional-rank${rank}:${source}:CHECK_FAILED:${answer.reason}` })
      );
      if (answer.adminListing) await listDocDifference(deps, answer.adminListing);
      continue;
    }
    // SUPPLIED: always a witness; written only while no provisional value has landed yet.
    answers.push(suppliedRankAnswer(rank, source, answer));
    supplied.push({ source, value: answer.value });
    if (provisional) continue;
    const token = refusalToken(source, answer.value, refusalCtx.validationKey);
    if (token && refusalCtx.prior.has(token)) {
      const cause = refusalCause('provisional-', rank, source, 'same value refused before', token, true);
      refusalCtx.refusals.push(cause);
      markAnswerRefused(answers, rank, source, cause);
      continue;
    }
    try {
      const verdict = await runWrite(ipoId, plan, source, answer, deps);
      if (verdict.happened === true && verdict.accepted === false && verdict.refused === true) {
        // #1379 (§5.3 rule 4): refused, so the next lower rank is tried -- never the priority-loss tag.
        const cause = refusalCause('provisional-', rank, source, verdict.reason, token, false);
        refusalCtx.refusals.push(cause);
        markAnswerRefused(answers, rank, source, cause);
        if (answer.adminListing && verdict.refusalKind === 'VALIDATION') await listRefusedDocValue(deps, answer.adminListing, verdict.reason);
        continue;
      }
      if (verdict.happened === false) {
        // The provisional write was dropped. The field is re-asked anyway, so
        // this is noted and abandoned -- never escalated.
        // TAGGED `:CHECK_FAILED:` like the main loop's push site (#785 review):
        // a dropped write is a this-pass coverage/config fact, not "the source
        // could not be asked". Untagged it fell through to UNCLASSIFIED.
        failures.push(`provisional-rank${rank}:${source}:CHECK_FAILED:${verdict.skipReason}`);
        continue;
      }
      if (verdict.accepted === false) {
        // Review round 5, item A: a provisional write that LOST to a
        // higher-priority source is the same "abandon, never escalate" shape
        // as a dropped one -- the ask stays open regardless (this function's
        // whole contract), so a losing provisional value costs nothing but
        // itself.
        // TAGGED `:LOST_TO_PRIORITY:` (#785 review): this branch is BY
        // DEFINITION a priority loss — the comment above says so — which is the
        // exact thing #785 gave its own code. Untagged it read as UNCLASSIFIED.
        failures.push(`provisional-rank${rank}:${source}:LOST_TO_PRIORITY:${verdict.reason}`);
        continue;
      }
      provisional = { source, rank, credited: isCreditedAnswer(answer) };
      if (answer.adminListing) await listDocDifference(deps, answer.adminListing);
    } catch (error) {
      // A throw from the WRITE (not the fetch): same best-effort contract as before this slice --
      // the provisional value is lost, the ask stays open.
      failures.push(`provisional-rank${rank}:${source}:THROWN:${causeOf(error)}`);
      continue;
    }
  }
  // The source-order report: a field still waiting on its first source is compared too (E-W-plan-gaps).
  const written = supplied.find((a) => a.source === provisional?.source);
  if (written && policy.origin.kind === 'registry') {
    const inShownOrder = [written, ...supplied.filter((a) => a !== written)];
    await reportWalkValues({ ipoId, table: plan.tableName, fieldName: plan.fieldName, supplied: inShownOrder }, deps.rankOrderDeps);
  }
  return provisional;
}

/**
 * The identity fields `computeIpoIdentitySlug` and `resolveIpoRow` read off a
 * `ScrapedIPO`-shaped payload (data-consolidation-orchestrator.ts:158-231,
 * data-persister.ts's `computeIpoIdentitySlug`) — read STRAIGHT off the
 * existing row so the walk's write is never a guess at what the row's
 * identity is. `computeIpoIdentitySlug` runs BEFORE the pre-resolved-row
 * short-circuit (it is the distributed-lock key), so `companyName` is
 * REQUIRED even though `preResolvedIPO` will make `resolveIpoRow` itself
 * unreachable.
 *
 * `offeringTypeExplicit` is deliberately NOT set: that flag exists to guard
 * an INCOMING scrape's classification against downgrading an existing
 * corporate-action row (see `resolveOfferingTypeKeepingClassification` in
 * the orchestrator) — this write is not a new scrape, it already resolved to
 * `existing`, and OFS-slug-year still reads `offeringType`/open/close dates
 * off the existing row when the OFS branch applies.
 */
function identityFieldsFor(existing: Record<string, unknown>): Record<string, unknown> {
  return {
    companyName: existing.companyName,
    symbol: existing.symbol ?? null,
    isin: existing.isin ?? null,
    offeringType: existing.offeringType,
    openDate: existing.openDate ?? null,
    closeDate: existing.closeDate ?? null,
    priceRangeMin: existing.priceRangeMin ?? null,
    segment: existing.segment ?? null,
  };
}

/**
 * The manifest names sources `DOC`/`BSE`/`CHITTORGARH`; `consolidateIPOData`'s
 * `FieldConsolidationResult.chosenSource` is a `scraper_source` ENUM value
 * (`field-priority-matrix.ts`'s `ScraperSource`) — every filing document type
 * writes as `DRHP` (filing-persister.ts's SOURCE ENUM NOTE;
 * `scraperSourceForDocType` always returns `'DRHP'`). This mapping is used
 * ONLY for the agreement check below; `chosen_source` on the plan row still
 * stores the manifest word (`'DOC'`), matching `evidenceFor` and the proof
 * tool's own DOC<->DRHP mapping (review round 5, item B) — one canonical
 * mapping, referenced from both places rather than duplicated.
 *
 * Moved to `field-source-codes.ts` (stage 3 S0c); re-exported here so this
 * module's own use below and its existing importers keep working.
 */
export { mapManifestSourceToScraperSource } from '../config/field-source-codes.js';

/**
 * Does the consolidator's OWN field result say OUR source/value won? Reads
 * `fieldResults` (both write shapes carry it — the singleton path via
 * `ConsolidatedUpsertResult.consolidation.fieldResults`, the child-row path
 * via the per-row `fieldResults` review round 5 added to
 * `ChildRowConsolidationResult`) and compares `chosenSource` (mapped) and
 * `finalValue` against what THIS write supplied. No result found for the
 * field at all (the fallback/degenerate path, which does not populate
 * `fieldResults`) is its own explicit "cannot verify" answer, never treated
 * as agreement.
 */
/** The consolidator returned no result for the field: the write could not be verified. A failed
 *  write (transient CHECK_FAILED), never a priority-matrix loss (#968 final review, MINOR). */
const NO_FIELD_RESULT_REASON = 'no field result returned';
/** #1229: the write door's merged-record date rule refused the value (stored row + this write incoherent). */
export const DATE_REFUSED_REASON = 'date refused on the merged record (#1229)';
export const LOT_REFUSED_REASON = 'lot refused by the spec §1.2 row 4 lot-economics rule (#721)';
export const GATE_REFUSED_REASON = 'refused by the write gate on the main merge door (D50)';
/** #1376 (OD-62/OD-99): another row of the same offering already holds this CIN / ISIN / symbol. */
export const IDENTIFIER_REFUSED_REASON = IDENTIFIER_HELD_RULE;

/**
 * #1379 round 3 (§9.2 item 23, OD-151): the write was not attempted because an admin HID the IPO. A
 * dropped write (PENDING, attempts untouched, claim released), never a refusal: the claim query no longer
 * offers a hidden row, so it is asked again only after the admin unhides it, and no lower rank is tried.
 */
export const HELD_WRITE_SKIP_REASON = 'WRITE_HELD';
export const IPO_HIDDEN_SKIP_REASON = 'IPO_HIDDEN (§9.2 item 23): the scraper writes nothing to a hidden row';


type ConsolidatorFieldResult = {
  fieldName: string;
  finalValue: unknown;
  chosenSource: string;
  rejectedSources?: Array<{ source: string; value?: unknown; reason: string }>;
};

function checkConsolidatorAgreed(
  fieldResults: ConsolidatorFieldResult[] | undefined,
  camelFieldName: string,
  source: string,
  suppliedValue: unknown
): { accepted: true } | { accepted: false; reason: string; refused?: boolean; refusalKind?: RefusalKind } {
  const result = fieldResults?.find((f) => f.fieldName === camelFieldName);
  if (!result) {
    return { accepted: false, reason: NO_FIELD_RESULT_REASON };
  }
  const wantedSource = mapManifestSourceToScraperSource(source);
  // Review round 6, item 2 (MAJOR): a raw `!==` compares a JS value
  // (`suppliedValue`) against a pg round-trip (`result.finalValue` — NUMERIC
  // reads back as a STRING "6800000000.00", a date column as a `Date`), so a
  // genuine win read as LOST and the row re-asked forever. Reuse the SAME
  // normalize+areEquivalent pair data-consolidation-service.ts already uses
  // for its own write-suppression decision (S-02 §5) — imported, not
  // re-implemented, so the two files can never disagree on "did this change".
  const rules = getFieldRules(camelFieldName);
  const normalizedFinal = normalizeChosen(camelFieldName, result.finalValue, rules);
  const normalizedSupplied = normalizeChosen(camelFieldName, suppliedValue, rules);
  if (result.chosenSource !== wantedSource || !areEquivalent(normalizedFinal, normalizedSupplied)) {
    // #1379 (round 2): the write did not land. WHY? The consolidator's own rejection entry for THIS write's
    // source says: a genuine priority loss (isPriorityLossReason) keeps LOST_TO_HIGHER_PRIORITY; ANY other
    // reason -- an OD-21 rule, matrix bounds (VALIDATION_FAILED, incl. NaN #1368), an incapable source, a
    // degenerate band, an implausible issue size, or a code nobody listed -- is a REFUSAL (fail closed), so
    // the walk moves to rank 2 instead of re-asking the same refused value. Checked only AFTER the
    // agreement test, so a same-source win (whose rejection entry names the OLD value) is never a refusal.
    // A rejection recorded for another source is not this write's (falls through to the priority message).
    const rejection = result.rejectedSources?.find((r) => r.source === wantedSource);
    if (rejection && !isPriorityLossReason(rejection.reason)) {
      const codeName = outcomeCodeNameOf(rejection.reason);
      const validation = codeName === 'VALIDATION_RULE_FAILED' || codeName === 'VALIDATION_FAILED';
      return { accepted: false, reason: String(rejection.reason), refused: true, ...(validation ? { refusalKind: 'VALIDATION' as const } : {}) };
    }
    return {
      accepted: false,
      reason: `consolidator kept ${result.chosenSource} value ${JSON.stringify(result.finalValue)} over ${wantedSource} ${JSON.stringify(suppliedValue)} (matrix priority; PULL-WRITE)`,
    };
  }
  return { accepted: true };
}

/**
 * Call the EXISTING consolidated writer for this row shape and reduce its
 * return to a THREE-way verdict (review round 5, item A). A dropped write
 * (lock/create/DB error) is detected from the RESULT, never assumed from the
 * absence of a throw. A write that reached the consolidator but LOST to a
 * higher-priority source's stored value (matrix priority, e.g. CHITTORGARH
 * outranking BSE for issue_size, T-453) is a SEPARATE, settled fact — never
 * conflated with "happened" the way it used to be, which is what recorded
 * SUPPLIED against 7 rows on staging whose value the consolidator did not
 * actually accept.
 */
/** W11-02: the document a DOC answer was read from, recorded on the provenance so a later document can be ordered against it. */
function documentLineage(writerSource: string, answer: Extract<FieldFetcherAnswer, { outcome: 'SUPPLIED' }>): Record<string, unknown> | undefined {
  if (writerSource !== 'DRHP' || !answer.documentId || !answer.documentType) return undefined;
  return { method: 'FIELD_PLAN_WALK', docType: answer.documentType, documentId: answer.documentId, sourceSha: answer.sha256 ?? null, page: answer.page ?? null };
}

/** D48: the write runs inside a scope holding the fetcher's URL and the time it answered. */
function runWrite(
  ipoId: string,
  plan: any,
  source: string,
  answer: Extract<FieldFetcherAnswer, { outcome: 'SUPPLIED' }>,
  deps: FieldPlanWalkDeps,
  planRankWins = false
): Promise<WriteVerdict> {
  const provenance = { sourceUrl: defaultSourceUrl(mapManifestSourceToScraperSource(source)), fetchedAt: answer.fetchedAt ?? null };
  return withFetchProvenance(provenance, () => runWriteInner(ipoId, plan, source, answer, deps, planRankWins));
}

/** D48: records the time a fetcher answered, so a write made from the answer carries its true fetch time. */
function stampFetchTime(answer: FieldFetcherAnswer): void {
  if (answer.outcome === 'SUPPLIED' && !answer.fetchedAt) answer.fetchedAt = new Date().toISOString(); // app-clock-ok: the time the fetcher answered, a provenance note for the log-only gate, never ordered against a database time
}

async function runWriteInner(
  ipoId: string,
  plan: any,
  source: string,
  answer: Extract<FieldFetcherAnswer, { outcome: 'SUPPLIED' }>,
  deps: FieldPlanWalkDeps,
  planRankWins = false
): Promise<WriteVerdict> {
  // Item 38: a credited answer is already stored by its own writer -- crediting it is the whole act.
  if (isCreditedAnswer(answer)) return { happened: true, accepted: true };
  try {
    const camelFieldName = columnToCamelCase(plan.fieldName);
    const writeOptions = planRankWins ? { planRankWinnerFields: [camelFieldName] } : undefined;
    const ipoWriteOptions = answer.proof ? { ...writeOptions, evidence: { [camelFieldName]: answer.proof } } : writeOptions;
    // The manifest's `source` vocabulary (DOC, RHP, PRICE_BAND_AD, ...) is wider than the
    // writer's `ScraperSource` enum — every filing document-type code collapses to DRHP
    // (field-source-codes.ts; `field_sources.source` is a Postgres enum with no 'DOC' member).
    // `checkConsolidatorAgreed` below already maps `source` before comparing against
    // `chosenSource`; the call to the orchestrator itself must pass the SAME mapped value, not
    // the raw manifest code — a raw 'DOC' passed as `ScraperSource` writes a value Postgres
    // cannot store under that column, and the provenance write fails silently (caught in
    // `trackFieldSource`'s own try/catch), which is what made a real DOC-sourced write always
    // read back as "LOST to a higher-priority source" against the REAL orchestrator (surfaced by
    // this slice's own real-data proof, docs/design/s3b2-verdict-writer-plan.md).
    const writerSource = mapManifestSourceToScraperSource(source);
    const lineage = documentLineage(writerSource, answer);
    if (SINGLETON_IPO_TABLES.has(plan.tableName)) {
      // D52 / OD-262: the same document-only refusal the child-table door applies.
      if (writerSource === 'CHITTORGARH' && isDocumentOnlyField('ipos', camelFieldName)) {
        return { happened: true, accepted: false, reason: `DOCUMENT_ONLY_FIELD: ${camelFieldName}`, refused: true };
      }
      // Review round 2, RCA1: never write `{ id, [field]: value }` alone —
      // computeIpoIdentitySlug needs companyName even with a pre-resolved
      // row, and resolveIpoRow (skipped here) is what a missing
      // preResolvedIPO would fall back to, landing in a CREATE that throws.
      const existing = await deps.ipoRepository.findById(ipoId);
      if (!existing) {
        return { happened: false, skipReason: 'ipo row missing' };
      }
      // #1379 round 3 (§9.2 item 23, OD-151): a row an admin HID is neither a refusal nor a priority
      // loss -- the scraper writes nothing to it, so no rank (1, 2, ...) is written and nothing moves on.
      if (isHiddenIpo(existing)) return { happened: false, skipReason: IPO_HIDDEN_SKIP_REASON };
      const r = await deps.orchestrator.consolidatedUpsertIPO(
        { id: ipoId, ...identityFieldsFor(existing), [camelFieldName]: answer.value },
        writerSource as any,
        100,
        existing,
        // Review round 3 (MAJOR): the identity fields above are for the lock
        // slug / resolveIpoRow ONLY, never a claim this write is making —
        // consolidate exactly the one field this write actually supplied.
        [camelFieldName],
        lineage ? { ...ipoWriteOptions, incomingLineage: lineage } : ipoWriteOptions
      );
      if (r?.skipped) return { happened: false, skipReason: r.skipReason ?? 'SKIPPED' };
      // #1229: the orchestrator's merged-record date rule refused this value
      // (e.g. a listing date before the stored open date). Say so, rather than
      // the generic "no field result returned" the missing field result implies.
      if (Array.isArray(r?.refusedDateFields) && r.refusedDateFields.includes(camelFieldName)) {
        return { happened: true, accepted: false, reason: `${DATE_REFUSED_REASON}: ${camelFieldName}`, refused: true, refusalKind: 'VALIDATION' };
      }
      // #721: the orchestrator's spec §1.2 row 4 lot rule refused this value (never written, no
      // provenance). A refusal, recorded as such, the same as the #1229 date refusal above.
      if (Array.isArray(r?.refusedLotFields) && r.refusedLotFields.includes(camelFieldName)) {
        return { happened: true, accepted: false, reason: `${LOT_REFUSED_REASON}: ${camelFieldName}`, refused: true, refusalKind: 'VALIDATION' };
      }
      // D50: the gate refused this value; recorded as a refusal so the walk asks the next source.
      if (Array.isArray(r?.refusedGateFields) && r.refusedGateFields.includes(camelFieldName)) {
        return { happened: true, accepted: false, reason: `${GATE_REFUSED_REASON}: ${camelFieldName}`, refused: true, refusalKind: 'VALIDATION' };
      }
      // An admin hold dropped it inside the write: not stored, so never recorded as supplied.
      if (Array.isArray(r?.heldFields) && r.heldFields.includes(camelFieldName)) {
        return { happened: false, skipReason: `${HELD_WRITE_SKIP_REASON}: ${camelFieldName}` };
      }
      if (Array.isArray(r?.refusedIdentifierFields) && r.refusedIdentifierFields.includes(camelFieldName)) {
        return { happened: true, accepted: false, reason: `${IDENTIFIER_REFUSED_REASON}: ${camelFieldName}`, refused: true };
      }
      const verdict = checkConsolidatorAgreed(
        r?.consolidation?.fieldResults as ConsolidatorFieldResult[] | undefined,
        camelFieldName,
        source,
        answer.value
      );
      if (verdict.accepted === false) return { happened: true, ...verdict };
      return { happened: true, accepted: true };
    }

    // #1379 round 3: the same hidden-row block for a child row (its IPO is the row an admin hid).
    if (isHiddenIpo(await deps.ipoRepository.findById(ipoId))) {
      return { happened: false, skipReason: IPO_HIDDEN_SKIP_REASON };
    }
    // #1419: the walk holds no repository for any child table, so the consolidated writer lands the
    // row itself (`writeRow`). Without it provenance was filed and the column never written.
    const r = await deps.orchestrator.consolidatedUpsertChildRows(
      ipoId,
      plan.tableName as any,
      [{ rowKey: plan.rowKey, data: { [camelFieldName]: answer.value }, ...(lineage ? { lineage } : {}) }],
      writerSource as any,
      answer.documentType,
      undefined,
      // F-233 / OD-168: on financial_data (one row per IPO) an answer from below the plan's rank-1 source
      // never replaces a stored value whose owner is unknown (no field_sources row) -- it may be the offer
      // document's; a differing answer is listed for the admin. Other child tables keep the M-1 rule.
      {
        ...(writeOptions ?? {}),
        writeRow: true,
        keepUntrackedStoredValue: plan.tableName === 'financial_data' && source !== plan.rank1Source,
      }
    );
    // A child-row call returns per-row outcomes; the one row we sent is the
    // only one that can answer for this field.
    const row = r?.rows?.[0];
    if (!row || row.skipped) {
      return { happened: false, skipReason: row?.skipReason ?? 'NO_ROW_RETURNED' };
    }
    // D56: the new-field check refused this value, so nothing was filed or written; ask the next source.
    if ((row as { refusedGateFields?: string[] }).refusedGateFields?.includes(camelFieldName)) {
      return { happened: true, accepted: false, reason: `${GATE_REFUSED_REASON}: ${camelFieldName}`, refused: true, refusalKind: 'VALIDATION' };
    }
    // #1419: a row write that did not land is a dropped write, never SUPPLIED -- fail closed when the
    // writer did not report one at all.
    const rowWrite = (row as { rowWrite?: { written: boolean; reason?: string } }).rowWrite;
    if (!rowWrite) return { happened: false, skipReason: 'CHILD_ROW_WRITE_NOT_REPORTED' };
    if (!rowWrite.written) return { happened: false, skipReason: `CHILD_ROW_NOT_WRITTEN:${rowWrite.reason ?? 'UNKNOWN'}` };
    const verdict = checkConsolidatorAgreed(
      (row as { fieldResults?: ConsolidatorFieldResult[] }).fieldResults,
      camelFieldName,
      source,
      answer.value
    );
    if (verdict.accepted === false) return { happened: true, ...verdict };
    return { happened: true, accepted: true };
  } catch (error) {
    // A THROWING write is a dropped write too — the same rule applies, and
    // the cause travels with it (signal-ownership R6).
    return { happened: false, skipReason: causeOf(error) };
  }
}

/**
 * Item 38 (OD-161(a), OD-73, OD-76): an answer whose value is already stored by its own writer. The walk
 * credits it (SUPPLIED, chosen evidence, chosen_confirmed_at) and never calls the writer -- an IPO-level
 * answer on a multi-row child table could not be written anyway (the writer refuses row_key '' with
 * MISSING_ROW_KEY; one-row-per-IPO tables such as financial_data take '' since F-233).
 */
export function isCreditedAnswer(
  answer: FieldFetcherAnswer
): answer is Extract<FieldFetcherAnswer, { outcome: 'SUPPLIED' }> & { credited: CreditedMarker } {
  return answer.outcome === 'SUPPLIED' && (answer.credited === 'DOCUMENT_ROWS_STORED' || answer.credited === 'DOCUMENT_VALUE_STORED' || answer.credited === 'STORED_BY_WRITER');
}

/**
 * The credited kinds. Item 38: "the document supplied rows already stored by the filing persister".
 * Item 41 (OD-161(a)): "the document prints the value already stored" -- equal value, nothing written.
 */
export type CreditedMarker = 'DOCUMENT_ROWS_STORED' | 'DOCUMENT_VALUE_STORED' | 'STORED_BY_WRITER';

/** OD-161 + OD-62/OD-63: the document's text value failed the field's checks -- list it under FAILED_VALIDATION with the check. */
async function listRefusedDocValue(deps: FieldPlanWalkDeps, row: DocAdminListing, failedCheck: string): Promise<void> {
  await listDocDifference(deps, { ...row, outcome: 'FAILED_VALIDATION', failedCheck });
}

/** Item 41: list a document difference for the admin; a failed listing never fails the walk. */
async function listDocDifference(deps: FieldPlanWalkDeps, row: DocAdminListing): Promise<void> {
  if (!deps.listDocDifferenceForAdmin) return;
  try {
    await deps.listDocDifferenceForAdmin(row);
  } catch (error) {
    logger.warn(
      { ipoId: row.ipoId, table: row.tableName, field: row.fieldName, documentId: row.documentId, outcome: row.outcome, cause: causeOf(error) },
      'PASS 3: listing a document difference for the admin FAILED (OD-161); the walk outcome is unaffected'
    );
  }
}

/**
 * Record an outcome and READ THE RETURN. `recordOutcome` refuses silently
 * when the claim token was superseded; a caller that ignores that counts work
 * the table does not contain.
 */
async function recordAndClassify(
  deps: FieldPlanWalkDeps,
  result: FieldPlanWalkResult,
  params: RecordOutcomeCallParams
): Promise<'SETTLED' | 'SUPERSEDED'> {
  // F4 (Tier A review): `recordOutcome` wraps any driver error in a
  // DatabaseError and RETHROWS. Unwrapped, that propagates out of
  // `walkFieldPlanForIPO` into document-cycle's per-IPO catch -- which logs
  // and moves on, leaving `claimed_at` and `claim_token` SET with no outcome.
  // The row is then invisible for the full 30-minute staleness window: not
  // claimable by the next walk, not settled, not counted anywhere. The claim
  // that was supposed to make the walk resumable is what strands it.
  //
  // So a throwing settle is caught here and the claim is RELEASED before the
  // error propagates. Release is the right repair rather than a retry: the
  // attempt's result is lost either way, and a released row is immediately
  // re-claimable, which is exactly the dropped-write branch's own contract.
  let recorded: { written: boolean; reason?: string; skipped?: boolean };
  try {
    recorded = await deps.fieldPlanRepository.recordOutcome(params);
  } catch (error) {
    result.outcomesFailed += 1;
    unwind(result, params);
    logger.error(
      { planRowId: params.planRowId, error: causeOf(error) },
      'PASS 3: recordOutcome THREW — releasing the claim so the row is re-claimable now rather than stranded for the staleness window'
    );
    await releaseQuietly(deps, params, 'recordOutcome threw');
    throw error;
  }
  if (!recorded.written) {
    result.outcomesRefused += 1;
    // Undo the optimistic tally: nothing was persisted, so nothing happened.
    unwind(result, params);
    logger.warn(
      { planRowId: params.planRowId, reason: recorded.reason },
      'PASS 3: recordOutcome REFUSED (claim superseded) — this attempt is NOT in the plan; another walker owns it. Stopping this IPO.'
    );
    return 'SUPERSEDED';
  }
  return 'SETTLED';
}

/**
 * Release a claim on the error path, swallowing a SECOND failure.
 *
 * The caller is already propagating the first error; a throw from the repair
 * would replace the real cause with the repair's cause and still leave the
 * claim set. Losing the release is survivable -- the staleness window
 * reclaims the row -- so this is the one place a failure is logged and not
 * raised.
 */
async function releaseQuietly(
  deps: FieldPlanWalkDeps,
  params: RecordOutcomeCallParams,
  why: string
): Promise<void> {
  try {
    await deps.fieldPlanRepository.releaseClaimUnrecorded({
      planRowId: params.planRowId as string,
      claimToken: params.claimToken as string,
    });
  } catch (releaseError) {
    logger.error(
      { planRowId: params.planRowId, why, error: causeOf(releaseError) },
      'PASS 3: could not release the claim after a failed settle — the row stays claimed until the staleness window reclaims it'
    );
  }
}

/** True when the close date is before today in IST. An unread date counts as not closed. */
function hasClosed(closeDate: unknown, now: Date = new Date()): boolean {
  if (!closeDate) return false;
  const day = closeDate instanceof Date ? istDayIso(closeDate) : String(closeDate).slice(0, 10);
  return day < istDayIso(now);
}

/** A refused write means the counter that was just incremented is fiction. */
function unwind(result: FieldPlanWalkResult, params: RecordOutcomeCallParams): void {
  if (params.writeHappened === false) {
    result.fieldsWriteSkipped = Math.max(0, result.fieldsWriteSkipped - 1);
    // The identity this same branch just pushed is fiction too (review round 2).
    result.droppedWrites.pop();
    return;
  }
  if (params.state === 'SUPPLIED') result.fieldsSupplied = Math.max(0, result.fieldsSupplied - 1);
  else if (params.state === 'EXHAUSTED') {
    result.fieldsExhausted = Math.max(0, result.fieldsExhausted - 1);
    result.exhaustedFields.pop();
  } else if (params.state === 'CHECK_FAILED')
    result.fieldsCheckFailed = Math.max(0, result.fieldsCheckFailed - 1);
  else if (params.state === 'NOT_AVAILABLE_YET')
    result.fieldsNotAvailableYet = Math.max(0, result.fieldsNotAvailableYet - 1);

  // `fieldsProvisional` is DELIBERATELY NOT unwound, and this is the one
  // counter here that is not a plan-row state.
  //
  // Every other counter above describes something the PLAN row was going to
  // say; when the record is refused or throws, the plan says nothing, so the
  // count was fiction and is removed. A provisional value is different: it was
  // written to the DATA table by item 1's writer before the plan row was ever
  // touched, and that write is still there. Decrementing would under-report a
  // write that really happened, which is the opposite of the false-clean-state
  // problem this walk exists to avoid.
  //
  // THE READING TRAP, named because the number invites it: after a refusal
  // `fieldsProvisional` can exceed `fieldsNotAvailableYet`, which looks
  // impossible if you read one as the parent of the other. They are NOT parent
  // and child. `fieldsNotAvailableYet` counts plan rows SETTLED in that state;
  // `fieldsProvisional` counts DATA WRITES that landed. A refused settle
  // removes the first and leaves the second, so provisional > notAvailableYet
  // means exactly "a provisional value was written and its plan row was then
  // taken over by another walker" -- unusual, worth noticing, not corrupt.
}

/**
 * Every counter, so the budget-exhaustion line is a COMPLETE reading of the
 * partial pass rather than a flattering subset of it. Omitting
 * `fieldsCheckFailed`/`outcomesFailed` here would hide exactly the two states
 * that say the pass went badly (signal-ownership R1/R3).
 */
/**
 * #1498 (OD-171): wraps the repository so the outcome of every receipt-re-opened row is recorded on
 * `result.receiptReopened` whichever settle path the walk takes (recordOutcome, a held read, an
 * unrecorded release). The rows are listed lazily on the first claim so a walk with nothing due
 * pays nothing beyond the one read.
 */
function trackReceiptReopened(ipoId: string, deps: FieldPlanWalkDeps, result: FieldPlanWalkResult): FieldPlanWalkDeps {
  const repo = deps.fieldPlanRepository;
  const byId = new Map<string, NonNullable<FieldPlanWalkResult['receiptReopened']>[number]>();
  let listed: Promise<void> | null = null;
  const list = () =>
    (listed ??= repo.listReceiptNewerRows!({
      ipoId,
      receiptDocTypes: deps.receiptDocTypes ?? {},
      ...(deps.fetcherChange ? { fetcherChange: deps.fetcherChange } : {}),
    }).then(
      (rows) => {
        result.receiptReopened = [];
        for (const r of rows) {
          const entry = {
            tableName: r.tableName,
            rowKey: r.rowKey,
            fieldName: r.fieldName,
            stateBefore: r.state,
            attemptsBefore: r.attempts,
            outcome: 'not-claimed',
          };
          byId.set(r.id, entry);
          result.receiptReopened.push(entry);
        }
      },
      (err: unknown) => {
        logger.warn(
          { ipoId, err: causeOf(err) },
          'PASS 3: listing receipt-reopened rows failed — the rows are still offered, only their identity line is lost'
        );
      }
    ));
  const mark = (planRowId: string, outcome: string) => {
    const e = byId.get(planRowId);
    if (e) e.outcome = outcome;
  };
  const wrapped: FieldPlanWalkRepository = Object.create(repo);
  wrapped.claimNextDueField = async (params) => {
    await list();
    return repo.claimNextDueField(params);
  };
  // Review MINOR 3: a dropped write (skipped) keeps last_attempt_at by design and a throw writes
  // nothing, so the same re-read would offer the row again every walk; stamp the attempt here.
  const stamp = async (planRowId: string) => {
    if (!byId.has(planRowId) || !repo.stampReceiptReopenAttempt) return;
    try {
      await repo.stampReceiptReopenAttempt({ planRowId });
    } catch (err) {
      logger.warn({ ipoId, planRowId, err: causeOf(err) }, 'PASS 3: stamping a receipt re-open attempt failed');
    }
  };
  wrapped.recordOutcome = async (params) => {
    let res: Awaited<ReturnType<FieldPlanWalkRepository['recordOutcome']>>;
    try {
      res = await repo.recordOutcome(params);
    } catch (err) {
      mark(params.planRowId, 'record-failed');
      await stamp(params.planRowId);
      throw err;
    }
    if (res.skipped) {
      mark(params.planRowId, 'write-dropped');
      await stamp(params.planRowId);
      return res;
    }
    if (res.written !== false) {
      // A value was written only when the walk records no per-rank answers (OD-137: `answers` null =
      // the value's witnesses hold them); a credited equal answer (OD-161(a)) keeps its answers.
      const written = params.writeHappened && params.answers === null;
      mark(params.planRowId, `${params.state ?? (params.writeHappened ? 'SUPPLIED' : 'PENDING')}${written ? '+written' : ''}`);
    }
    return res;
  };
  wrapped.releaseClaimUnrecorded = async (params) => {
    const res = await repo.releaseClaimUnrecorded(params);
    if (byId.get(params.planRowId)?.outcome === 'not-claimed') mark(params.planRowId, 'released');
    return res;
  };
  if (repo.recordHeldFieldRead) {
    wrapped.recordHeldFieldRead = async (params) => {
      const res = await repo.recordHeldFieldRead!(params);
      mark(params.planRowId, 'held-read');
      return res;
    };
  }
  return { ...deps, fieldPlanRepository: wrapped };
}

function countsOf(r: FieldPlanWalkResult) {
  return {
    fieldsAttempted: r.fieldsAttempted,
    fieldsSupplied: r.fieldsSupplied,
    fieldsExhausted: r.fieldsExhausted,
    fieldsCheckFailed: r.fieldsCheckFailed,
    fieldsNotAvailableYet: r.fieldsNotAvailableYet,
    fieldsProvisional: r.fieldsProvisional,
    fieldsWriteSkipped: r.fieldsWriteSkipped,
    fieldsSkippedProtected: r.fieldsSkippedProtected,
    outcomesRefused: r.outcomesRefused,
    outcomesFailed: r.outcomesFailed,
  };
}

/**
 * OD-62's reason codes (S4, #779; remapped #785): why a plan row did not end SUPPLIED.
 *
 * `SOURCE_UNREACHABLE` — the source could not even be asked: no fetcher
 *   registered for it, or the ask itself threw (socket/timeout/5xx). A fact
 *   about this minute/this deployment, not about the field.
 * `EXTRACTION_FAILED` — a document was held and read, but the field could
 *   not be gotten out of it: a DEFINITIVE CHECK_FAILED (`transient: false`).
 * `FAILED_VALIDATION` — a value was read but FAILED ITS SHAPE CHECK (OD-62,
 *   verbatim) — e.g. a 7-digit phone number, a CIN that is not 21 characters.
 *   The value itself was bad. NEVER assigned to a priority loss — see
 *   `LOST_TO_HIGHER_PRIORITY` below. `field_extraction_failures.ruleId`
 *   already exists for the shape-check path this code names.
 * `NOT_PUBLISHED_YET` — the authoritative source has not printed this field
 *   yet (NOT_AVAILABLE_YET); not a failure at all, just not time yet.
 * `LOST_TO_HIGHER_PRIORITY` (#785) — a value WAS produced, reached
 *   consolidation, and was FINE, but the field-priority matrix kept a
 *   different source's value instead. A healthy, expected outcome — the
 *   system working as designed — never something to "fix".
 * `COVERAGE_GAP` (#785) — a TRANSIENT CHECK_FAILED where a document WAS held
 *   and the fetcher WAS reached, but it returned a real reason (e.g. "no
 *   documentType in manifest", "no document provenance"). A config/manifest
 *   gap, not a network/deployment fact — resolves with a manifest fix, not
 *   by waiting for the network to recover.
 * `UNCLASSIFIED` (#785) — the cause did not match any named shape above. The
 *   raw cause is still recorded in `cause`, so this is a VISIBLE, countable
 *   gap rather than a confident wrong answer silently defaulted into one of
 *   the other codes.
 */
export const FIELD_PLAN_REASON_CODES = [
  'SOURCE_UNREACHABLE',
  'EXTRACTION_FAILED',
  'FAILED_VALIDATION',
  'NOT_PUBLISHED_YET',
  'LOST_TO_HIGHER_PRIORITY',
  'COVERAGE_GAP',
  'UNCLASSIFIED',
  // OD-77 (OD-62's fifth code): no source we read supplies this field for this offering.
  // Written by the one-time repair (scripts/lib/od77-issue-size-zeros.ts), never by the walk.
  'NOT_SOURCED',
] as const;
export type FieldPlanReasonCode = (typeof FIELD_PLAN_REASON_CODES)[number];

/**
 * Classify the LAST entry of `failures[]` — the most recent (highest-rank)
 * cause tried this pass. The array can hold several ranks' worth of
 * different causes (a timeout on rank 1, a definitive CHECK_FAILED on rank
 * 2); the reason code records one classification per row, so the most
 * recent attempt — the one that decided the fallthrough — is the one whose
 * cause is kept. Returns `null` when `failures` is empty (the EXHAUSTED
 * fallthrough on an all-NOT_PRINTED pass pushes nothing).
 *
 * Exported for unit testing the UNCLASSIFIED fallback directly (#785) — no
 * live push site in this file currently produces an untagged cause (every
 * real shape is tagged `:NO_FETCHER_REGISTERED`, `:THROWN:` or
 * `:CHECK_FAILED:`), so the fallback is deliberately tested at this level
 * rather than contorting the integration test to fabricate an impossible one.
 */
export function classifyFailure(failures: readonly string[]): { reasonCode: FieldPlanReasonCode; cause: string } | null {
  const cause = failures[failures.length - 1];
  if (cause === undefined) return null;

  if (cause.includes(':NO_FETCHER_REGISTERED')) {
    return { reasonCode: 'SOURCE_UNREACHABLE', cause };
  }
  // A definitive CHECK_FAILED is tagged by the walk's own `isTransient`
  // branch above (` (definitive)` suffix) — a document was held and read,
  // and the field genuinely was not extractable from it.
  if (cause.endsWith(' (definitive)')) {
    return { reasonCode: 'EXTRACTION_FAILED', cause };
  }
  // #1379: a value refused at the write (OD-62's FAILED_VALIDATION), tagged at the push site.
  if (cause.includes(':VALIDATION_REFUSED:')) {
    return { reasonCode: 'FAILED_VALIDATION', cause };
  }
  // A transient CHECK_FAILED is tagged `:CHECK_FAILED:` at the push site
  // (#785) — a document WAS held and the fetcher WAS reached; it just could
  // not resolve the field from what it found (a manifest/config gap, e.g.
  // "no documentType in manifest"). This is NOT the same fact as "the
  // source could not be asked" (a throw, or NO_FETCHER_REGISTERED).
  if (cause.includes(':CHECK_FAILED:')) {
    return { reasonCode: 'COVERAGE_GAP', cause };
  }
  // A thrown error's cause is tagged `:THROWN:` at the push site (#785) — a
  // genuine this-minute fact: socket, timeout, 5xx — the source could not
  // even be asked.
  if (cause.includes(':THROWN:')) {
    return { reasonCode: 'SOURCE_UNREACHABLE', cause };
  }
  // The provisional path's own priority loss, tagged `:LOST_TO_PRIORITY:`
  // (#785 review). Same fact as `classifyValidationRejection`'s branch — a
  // value was produced and a better-ranked source already had one — so it gets
  // the same code rather than being left to the UNCLASSIFIED fallback.
  if (cause.includes(':LOST_TO_PRIORITY:')) {
    return { reasonCode: 'LOST_TO_HIGHER_PRIORITY', cause };
  }
  // Nothing above recognised this shape. Recording it as SOURCE_UNREACHABLE
  // (or any other named code) would be a confident wrong answer that is
  // invisible forever; UNCLASSIFIED keeps the raw cause and makes the gap
  // countable (#785 defect 2's "visible gap" fix).
  return { reasonCode: 'UNCLASSIFIED', cause };
}

/**
 * #884: the cause a transient CHECK_FAILED row records, and whether it was a
 * GAP. `allGaps` is true only when EVERY rank's failure carries a structured
 * gap token (`[gap:<code>]`, written by the walk from the fetcher's `gap`
 * field or its own no-fetcher branch) — so a genuine failure on any rank is
 * still charged. `classifyFailure` alone keeps the LAST failure, which let a
 * trailing gap (rank 3: no fetcher) mask a real failure on rank 1; so the
 * most recent GENUINE failure is classified when there is one.
 */
export function classifyWalkFailures(
  failures: readonly string[]
): { reasonCode: FieldPlanReasonCode; cause: string; allGaps: boolean; gapCodes: FieldPlanGapCode[] } | null {
  const genuine = failures.filter((f) => fieldPlanGapCodeOf(f) === null);
  const classified = classifyFailure(genuine.length > 0 ? genuine : failures);
  if (!classified) return null;
  const gapCodes = [...new Set(failures.map(fieldPlanGapCodeOf).filter((c): c is FieldPlanGapCode => c !== null))];
  return { ...classified, allGaps: genuine.length === 0, gapCodes };
}

/**
 * #1379 (spec §5.3 rule 4/5, OD-21): a value REFUSED at the write is remembered on the plan row's
 * `cause` as `[refused:<token>]`, the token a hash of (source, value, validation key). The next pass
 * that gets the SAME bytes from the SAME source under the SAME key treats that answer as refused
 * without writing it again -- no second failure row, no write door call -- and moves on to the next
 * rank. A changed key (stage, new document, extractor, rules, manifest, provenance, override) or
 * changed bytes give a different token, so the value is validated again. No key (gap keys
 * unresolvable for this IPO), no token: the value is re-validated, bounded by the attempts cap.
 */
const REFUSAL_TOKEN_RE = /\[refused:([0-9a-f]{12})\]/g;

function refusalToken(source: string, value: unknown, validationKey: string | null): string | null {
  if (!validationKey) return null;
  let bytes: string;
  try {
    bytes = JSON.stringify(value ?? null);
  } catch {
    return null; // unserialisable: never skipped, always re-validated
  }
  return createHash('sha256').update(`${source}|${bytes}|${validationKey}`).digest('hex').slice(0, 12);
}

function priorRefusalTokens(cause: unknown): Set<string> {
  const out = new Set<string>();
  if (typeof cause !== 'string') return out;
  for (const m of cause.matchAll(REFUSAL_TOKEN_RE)) out.add(m[1]);
  return out;
}

function refusalCause(prefix: string, rank: number, source: string, reason: string, token: string | null, unchanged: boolean): string {
  return `${prefix}rank${rank}:${source}:VALIDATION_REFUSED:${reason}${unchanged ? ' (unchanged since refused; not re-written)' : ''}${
    token ? ` [refused:${token}]` : ''
  }`;
}

/** A refused value is not a SUPPLIED answer (OD-60): its witness becomes CHECK_FAILED with the refusal as cause. */
function markAnswerRefused(answers: RankAnswer[], rank: number, source: string, cause: string): void {
  const a = answers.find((x) => x.rank === rank && x.source === source && x.outcome === 'SUPPLIED');
  if (!a) return;
  a.outcome = 'CHECK_FAILED';
  a.value = null;
  a.cause = cause;
}

/**
 * The write REACHED consolidation but was NOT accepted. Two different facts
 * share this codepath and must never share a reason code (#785):
 *
 *   - the field-priority matrix kept a DIFFERENT source's value instead —
 *     the value itself was FINE, just outranked. `LOST_TO_HIGHER_PRIORITY`.
 *   - a genuine shape-check rejected the value itself. `FAILED_VALIDATION`,
 *     exactly as OD-62 defines it. `checkConsolidatorAgreed`'s `reason`
 *     string for a priority loss always contains "matrix priority" (see the
 *     fixture at `consolidatedUpsertResultFixture`/`checkConsolidatorAgreed`)
 *     — anything else on this path is treated as a shape-check rejection.
 */
function classifyValidationRejection(reason: string): { reasonCode: FieldPlanReasonCode; cause: string } {
  if (reason.includes('matrix priority')) {
    return { reasonCode: 'LOST_TO_HIGHER_PRIORITY', cause: reason };
  }
  return { reasonCode: 'FAILED_VALIDATION', cause: reason };
}

/** Failures carry their cause, wrapped ones included (signal-ownership R6). */
function causeOf(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = (error as { cause?: unknown }).cause;
  if (cause instanceof Error) return `${error.message} <- ${cause.message}`;
  return error.message;
}
