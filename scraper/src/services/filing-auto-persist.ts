/**
 * Automatic filing extraction + persistence (S-02).
 *
 * THE GAP THIS CLOSES. Before S-02 the document cycle downloaded a Red Herring
 * Prospectus, verified it, stored the bytes and wrote a `documents` row — and
 * then stopped. Turning those bytes into `ipos.issue_size`, financials,
 * promoters, peers and risk factors required a human to run
 * `scripts/persist-filing.ts` by hand, per document, per IPO. So for a new IPO
 * nobody had personally attended to, every filing-sourced field stayed empty
 * however many times the cron ran.
 *
 * WHAT IT DOES, per IPO, once the `ENABLE_FILING_AUTO_PERSIST` flag is on:
 *   1. Find documents that have stored bytes and have not been extracted by the
 *      CURRENT extractor version.
 *   2. Mark each IN_PROGRESS, spawn the deterministic python extractor
 *      (`scripts/extract_filing.py`), parse its JSON.
 *   3. Record E1..E10 (and D6 when the OCR route ran) from the extraction.
 *   4. Persist through `persistFilingExtraction` — the SAME door the CLI uses,
 *      with the admin field-protection filter and, when both a price-band ad and
 *      an RHP were extracted this run, the W-45 cross-document agreement gate.
 *   5. Record G1..G5 from the persist summary, stamp the document COMPLETED,
 *      and invalidate the IPO's caches (J1).
 *
 * WHAT IT DELIBERATELY DOES NOT DO:
 *   - It never writes `ipos` itself. Every field goes through
 *     `persistFilingExtraction` -> `upsertIPO` -> consolidation, so the field-
 *     priority matrix and the admin locks still decide the outcome.
 *   - It never fails the cycle. An extractor crash, a malformed JSON, a missing
 *     python — each becomes a FAILED document row and E-step ledger rows with
 *     the error. #959: NO backoff timer — the document is read again only on a
 *     new extractor version or a new document (spec §2 "One download, one
 *     read", OD-33, OD-21); an UNFINISHED read (killed, interrupted, pages left
 *     unread, persist threw) is re-read at the next data-job pass, bounded by a COUNT per
 *     (extractor version, file sha256) (§2.2), then parked FAILED (UNFINISHED_READ_CAPS).
 *   - It never re-extracts a document that the current extractor version has
 *     already extracted, so a steady-state cycle spawns no python at all.
 *   - It never spawns more than `maxSpawnsPerCycle` python processes across
 *     the WHOLE document cycle (all IPOs, not per IPO), and never runs two
 *     overlapping cycles' extractions at once — see `document-cycle.ts` and
 *     the `filing-auto-persist:cycle` Redis lock (MAJOR-1).
 *
 * RETRY GATE IS PER DOCUMENT, NOT PER IPO (MAJOR-A, round 3).
 *
 * The gate lives on the `documents` row itself, one gate per document, using
 * the columns that already exist for exactly this purpose: `retry_count`,
 * `extraction_status`, `extraction_error`, `extracted_at`, `updated_at`.
 *
 * THE COMPLETE STATE MACHINE (round 4). Every status write goes through the
 * ONE pure function `buildExtractionStatePatch(transition, ctx, now)`, which
 * returns the exact `documents` column patch, and `setDocumentExtractionState`
 * applies it with `db.update(documents).set(patch)`. The patch ALWAYS
 * includes `updatedAt: now` (round-3 review MAJOR-1: `documents.updated_at`
 * has no `$onUpdate` and no trigger; #959: `updated_at` is audit only — the
 * gate never reads elapsed time).
 *
 *  1. select -> IN_PROGRESS: `{status IN_PROGRESS, retryCount: prev+1,
 *     updatedAt}`. The attempt is counted HERE, at the stamp — a process
 *     killed mid-extraction (row left IN_PROGRESS) still consumes an attempt
 *     (round-3 MINOR-6). An IN_PROGRESS row is resumed at the next pass
 *     (crash recovery, §2.2); the resume stamp records `INTERRUPTED:<n>@<since>:`,
 *     and at its interruption cap it is parked FAILED + BLOCKED (#959).
 *  2. extractor ok + persist ok -> COMPLETED: `{status COMPLETED, retryCount:
 *     0, extractionError: null, extractedAt: now, updatedAt}`.
 *  3. extractor failure OR persist throw OR a W-45 cross-document
 *     disagreement -> FAILED: `{status FAILED, extractionError: <reason>,
 *     updatedAt}`; `retryCount` is left UNCHANGED — it was already counted at
 *     the IN_PROGRESS stamp (1). Round-3 MAJOR-4/MINOR-5: neither a W-45
 *     refusal nor a persist throw is MANUAL_REVIEW or PENDING any more.
 *     #959: every FAILED error ends ` @failed-at:<version>#<sha16>`.
 *  4. Selection gate (#959, `documentExtractionBlocked`): skip a FAILED or
 *     IN_PROGRESS row while the version and bytes it failed on are the current
 *     ones, except the one resume of a single unfinished read. No timer.
 *     Skip when COMPLETED at the current `EXTRACTOR_VERSION`.
 *  5. When the retryCount the IN_PROGRESS stamp (1) already wrote has reached
 *     `MAX_EXTRACTION_ATTEMPTS` (10), a subsequent failure (3) writes
 *     MANUAL_REVIEW instead of FAILED, with `extractionError:
 *     "blocked_after_10_attempts@<EXTRACTOR_VERSION>"` — the version lives
 *     INSIDE the error string, no schema change.
 *  6. MANUAL_REVIEW gate: blocked ONLY while the version encoded in
 *     `extraction_error` equals the CURRENT `EXTRACTOR_VERSION` (round-3
 *     MAJOR-2: a permanent block was a lie the comment told). On a version
 *     bump the document is eligible again, and its NEXT IN_PROGRESS stamp
 *     resets `retryCount` to 1 rather than incrementing from 10.
 *
 * The E1..E10 ledger rows are WRITTEN on every extraction attempt (with
 * `attemptsBefore` taken from the document's own `retry_count`), but
 * `ipo_pipeline_steps` holds ONE row per (ipo, step), so each attempt
 * OVERWRITES the last: the ledger is a last-attempt snapshot, not an attempt
 * history (#634). They are not READ to decide whether this cycle may spawn
 * python. The attempt history is `document_extraction_attempts`: every
 * FAILED / MANUAL_REVIEW write appends one row (attempt number, cause, time)
 * in the same transaction as the status write, so a document at the retry
 * ceiling can answer "the same fault ten times, or ten different faults?".
 */

import { dropForeignReturns, refusedReturns, writeReturnReceipts, type ReturnReceipt } from './return-receipt-settle.js';
import { isThirdPartySiteUrl } from '@ipodhan/shared/utils/third-party-hosts';
import { noteThirdPartyCopy } from '../../config/document-field-order.mjs';
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { pageRowsFromExtraction, type DocumentPageRow } from './document-page-text.js';
import { fieldAnswersFromExtraction, type DocumentFieldAnswers } from './document-field-answers.js';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { eq, sql } from 'drizzle-orm';
import { db, getRedisClient, DocumentRepository } from '@ipodhan/shared';
import {
  documents as documentsTable,
  ipos as iposTable,
  documentPages as documentPagesTable,
  documentFieldStates as documentFieldStatesTable,
  documentExtractionAttempts as documentExtractionAttemptsTable,
} from '@ipodhan/shared/db/schema';
import type { DocumentFetchStateRow } from '@ipodhan/shared/repositories/document-fetch-state-repository';
import logger from '../utils/logger.js';
import { FEATURE_FLAGS } from '../config/feature-flags.js';
import { getStoreDir, documentPath } from './document-store.js';
import {
  persistFilingExtraction,
  documentOwnerOtherThan,
  parseFilingUnit,
  type FilingDocType,
  type FilingExtraction,
  type FilingPersisterDeps,
  type PersistFilingSummary,
} from './filing-persister.js';
import { buildFilingPersistDeps } from './filing-persist-deps.js';
import type { RelaunchClearSummary } from '@ipodhan/shared/services/relaunch-admin-clear';
import {
  checkCrossDocumentAgreement,
  comparableSeries,
  decidePairedPersist,
  withholdDisagreeingMetrics,
} from './cross-document-agreement.js';
import {
  planExtractionSteps,
  planExtractionFailureSteps,
  planPersistSteps,
  recordLiveStep,
  writeSteps,
} from './step-ledger-recorders.js';
import { CacheInvalidator } from '../scheduler/cache-invalidator.js';
import { runAnchorAutoPersist, type AnchorAutoOutcome } from './anchor-auto-persist.js';
import {
  CORRIGENDUM_DOC_TYPE,
  buildCorrigendumSuggestionRunner,
  isCorrigendumReaderBusy,
  type CorrigendumSuggestionRunner,
} from './corrigendum-reader.js';
import { SIDECAR_TIMEOUT_MS } from '../scrapers/anchor-investors-scraper.js';
import type { ExtractionStatus, ExtractionStatePatchContext } from './extraction-state-patch.js';
import { buildExtractionStatePatch, buildExtractionAttemptRow } from './extraction-state-patch.js';

export {
  EXTRACTOR_VERSION,
  REREAD_SINCE_DEFAULT,
  EXTRACTOR_VERSION_CHANGES,
  REREAD_SINCE_BY_TYPE,
  rereadSinceFor,
  versionAtLeast,
} from './extractor-version-floors.js';
import { readCoversSwitches, switchesReadWith } from './document-read-switches.js';
import { FINAL_FILING_TYPES } from './reread-pending.js';
import { inRereadWindow, loadRequestedRereads, settleRereadRequest } from './reread-window.js';
import { EXTRACTOR_VERSION, REREAD_SINCE_DEFAULT, rereadSinceFor, versionAtLeast } from './extractor-version-floors.js';

/**
 * #771 round 3 review (MAJOR): a document that has never been read to
 * COMPLETED. It is spawned before any version re-read, whatever its IPO's
 * lifecycle rank: a new RHP for an UPCOMING IPO must not wait behind re-reads
 * of already-published documents of OPEN IPOs.
 */
export function isNeverRead(doc: Pick<CandidateDocument, 'extractionStatus' | 'extractedAt'>): boolean {
  return !(doc.extractionStatus === 'COMPLETED' && doc.extractedAt);
}

/** Doc types `scripts/extract_filing.py` understands. Anything else is skipped. */
import {
  AUTO_PERSIST_DOC_TYPES,
  isExtractableDocType,
  NOT_EXTRACTABLE_STATUS,
  resolveAdmissionExtractionStatus,
} from '../config/document-admission-status.js';

export const EXTRACTABLE_DOC_TYPES: readonly FilingDocType[] = [
  'PRICE_BAND_AD',
  'RHP',
  'DRHP',
  'PROSPECTUS',
];

/**
 * W-142. The anchor allocation report is auto-persistable but is NOT an
 * `extract_filing.py` doc type — it has its own extractor
 * (`scripts/anchor_report_text.py`) and its own write door
 * (`anchor-persister.ts`). Keeping it out of `EXTRACTABLE_DOC_TYPES` and out
 * of `FilingDocType` is deliberate: those two say "the python filing extractor
 * parses this", and teaching them otherwise would make `runExtractor` spawn a
 * script that answers `unknown doc type ANCHOR_ALLOCATION_REPORT`.
 */
export const ANCHOR_DOC_TYPE = 'ANCHOR_ALLOCATION_REPORT';

/**
 * Every doc type the automatic door will CONSIDER — the filing extractor's
 * four plus the anchor report. This, not `EXTRACTABLE_DOC_TYPES`, is the
 * selection gate; the branch inside `processPendingFilings` decides which
 * extractor each one goes to.
 */
// Imported AND re-exported from ../config/document-admission-status.js, which OWNS this
// list so the DISCOVERY layer can read it too (§7.6: discovery is the bottom layer and may
// not import this module). One list, so the admission stamp and this module's dispatch can
// never disagree about which types have an extractor — the mechanism of #869's fix.
//
// `export ... from` alone would NOT work: it re-exports without binding the name in this
// module's scope, and this file calls isExtractableDocType internally. Caught by the type
// checker ("Cannot find name 'isExtractableDocType'") and by 74 red tests.
import { storeType, withRatiosAdverts } from './nse-ratios-advert.js';
export { AUTO_PERSIST_DOC_TYPES, isExtractableDocType, NOT_EXTRACTABLE_STATUS, resolveAdmissionExtractionStatus };

/**
 * NOT_APPLICABLE reporting (lane B item, 2026-09-16). Whether a document type
 * has any extractor at all — the single source of truth `selectPendingFilings`
 * uses to skip a row, and the same predicate the audit's not-applicable
 * reporter (`scripts/lib/not-applicable-documents.mjs`) mirrors so a document
 * type outside this list is never read as "stuck", only as "not applicable".
 */
// (isExtractableDocType is re-exported above, from the config module that owns the list.)

/**
 * The skip/registry reason for a PENDING document whose type has no
 * extractor by design (see `isExtractableDocType`). Distinct from a genuine
 * extraction failure — this document was never a candidate to extract.
 */
export const NOT_APPLICABLE_EXTRACTION_REASON = 'no_extractor_for_doc_type';

/**
 * #869 — re-exported from `../config/document-admission-status.js`, which is where
 * these live so the DISCOVERY layer can read them too. Discovery is the bottom of
 * the §7.6 layer order and may not import this module (consolidation); defining
 * them here made `document-discovery-runner -> filing-auto-persist` an upward edge
 * that `scripts/ci/check-module-boundaries.mjs` correctly refused.
 *
 * Re-exported rather than moved outright so existing importers of this module keep
 * working, and `resolveAdmissionExtractionStatus` is wrapped to supply this module's
 * own `isExtractableDocType` — the predicate the consumer dispatches on — so the
 * admission stamp cannot drift from what actually gets processed.
 */


/**
 * OD-55 (owner, 2026-09-11): there is NO per-document extraction budget.
 * `EXTRACT_TIMEOUT_MS` (10 minutes) was removed, not raised — the owner
 * rejected the timed cap outright, not its size: *"Let the scraper take
 * whatever time it needs to scrape each of the documents ... Who set up that
 * ten-minute limit? I never approved that."* A prospectus whose financials are
 * drawn pages (ESDS: 555 pages, ~60 needing OCR at ~46 s/page, 3028 s measured
 * end to end) has to be read completely in the first pass.
 *
 * What remains is a HUNG-PROCESS CEILING — a crash guard, not a budget. It
 * exists to catch a genuinely stuck process (a hung PDF library, a corrupt
 * file that never returns), never to cap a slow but progressing OCR pass.
 *
 * THE CEILING IS EXTERNAL TO THIS PROCESS, and this constant is only its
 * CHILD HALF. Extraction is a blocking `spawnSync`: while it runs, this
 * process cannot execute a timer, a signal handler, or a lock release. So a
 * ceiling implemented ONLY as the spawn's own timeout cannot catch the case
 * the ceiling exists for — a parent wedged around its child. The authoritative
 * ceiling is a supervisor OUTSIDE the document-job process (the wake wrapper's
 * timer / a pm2-level max runtime); `CHILD_HUNG_CEILING_MS` is the inner half
 * that stops a hung child while the parent is still healthy enough to record
 * what happened.
 *
 * The child half is deliberately set slightly BELOW the external ceiling, so
 * that on a genuinely hung child the inner timeout fires FIRST and the parent
 * still gets to write the PARTIAL_OCR envelope. If the outer one wins the race
 * there is no envelope at all — only the supervisor's own record.
 */
export const HUNG_PROCESS_CEILING_MS = 2 * 60 * 60 * 1000;

/**
 * The inner (child) half of the 2-hour ceiling, below it by
 * `CEILING_RECORD_MARGIN_MS` so the parent survives the child's death by long
 * enough to write the envelope naming every unread page.
 */
export const CEILING_RECORD_MARGIN_MS = 5 * 60 * 1000;
export const CHILD_HUNG_CEILING_MS = HUNG_PROCESS_CEILING_MS - CEILING_RECORD_MARGIN_MS;

export const MAX_EXTRACTION_ATTEMPTS = 10;
export const EXTRACTION_BLOCKED_ERROR = 'blocked_after_10_attempts';

/**
 * #583: the 10-attempt block KEEPS the failure kind and the last cause instead
 * of overwriting `extraction_error` with the bare marker. Before this, 4 of the
 * 6 documents parked on staging (2026-09-26) carried no cause at all, so nobody
 * could tell a box that could not run the extractor from a document the
 * extractor cannot read (signal-ownership R6).
 *
 * Shape: `blocked_after_10_attempts kind=<kind> last=<cause> @<version>`. The
 * version stays the LAST token (`withBlockedVersion`), so `parseBlockedVersion`
 * still reads it and the version-change unblock (transition 6) is unchanged.
 * A legacy `blocked_after_10_attempts@<version>` row still parses too.
 *
 * `kind` is `transient:<spawn_timeout|spawn_resource|sidecar_timeout|...>`,
 * `hard` (killed / memory ceiling), `persist_error` or `deterministic`. It is
 * RECORDED only: every kind counts toward the attempt limit, and a blocked
 * document recovers only by the spec's own triggers (§5.3 step 5), never on a
 * timer (OD-21).
 */
export function buildBlockedMarker(version: string, kind: string, lastCause: string): string {
  const cause = lastCause.replace(/\s+/g, ' ').trim();
  return withBlockedVersion(`${EXTRACTION_BLOCKED_ERROR} kind=${kind} last=${cause}`, version);
}

/** Reads `{ kind, lastCause }` back off a block marker; `null` for a legacy
 * bare marker or anything else. The version is `parseBlockedVersion`'s job. */
export function parseBlockedMarker(error: string | null | undefined): { kind: string; lastCause: string } | null {
  if (!error) return null;
  const m = new RegExp(`^${EXTRACTION_BLOCKED_ERROR} kind=(\\S+) last=(.*) @\\S+$`, 's').exec(error);
  return m ? { kind: m[1], lastCause: m[2] } : null;
}

export { classifySpawnErrorCode, isTransientSpawnError } from '../utils/transient-spawn-error.js';

/**
 * W-137: the python extractor's own "the memory ceiling tripped" exit code
 * (`memory_guard.EXIT_MEMORY_CEILING`) — a HARD failure, same bucket as a
 * signal-killed process (`result.status === null`, logged as "extractor
 * exited null"). A 400-page prospectus PDF held pdfplumber's per-page cache
 * alive for the whole document, growing the process to 3.9-4.7 GB RSS on the
 * VPS; the kernel OOM-killer then killed the extractor AND the pm2 daemon
 * supervising it, restarting every app on the box. The fix streams pages
 * (scripts side) and caps RLIMIT_AS so a runaway trips this exit code
 * instead — but the node side must still stop retrying that SAME document
 * hourly, since streaming does not guarantee every prospectus fits.
 */
export const EXTRACTOR_MEMORY_CEILING_EXIT = 3;

/**
 * W-137 memory-abort stderr detection. The definitions moved to
 * `memory-abort-stderr.ts` (see that file for why) and are re-exported here
 * unchanged — every existing importer of `MEMORY_ABORT_STDERR_RE`,
 * `MEMORY_ABORT_KILLED_RE` and `isMemoryAbortStderr` keeps working.
 */
import { isMemoryAbortStderr } from './memory-abort-stderr.js';
import { withLowPriority, EXTRACTOR_BUSY_EXIT_CODE } from '../utils/low-priority-spawn.js';
import { readerNeverStarted, READER_NEVER_STARTED_CAP, resolvePythonBin } from '../utils/python-bin.js';
import { classifySpawnErrorCode, type SpawnFailureKind } from '../utils/transient-spawn-error.js';
export {
  MEMORY_ABORT_STDERR_RE,
  MEMORY_ABORT_KILLED_RE,
  isMemoryAbortStderr,
} from './memory-abort-stderr.js';

/** Marks a FAILED row's `extraction_error` as a HARD failure (killed/OOM),
 * with the count of consecutive unfinished attempts embedded — read back by
 * `documentExtractionBlocked`. Format: `HARD_FAILURE:<n>:<original error>`. */
export const HARD_FAILURE_MARKER = 'HARD_FAILURE';

/**
 * #959 round 1 (supervisor decision under OD-95): the "unfinished read" markers.
 * An attempt that did not FINISH reading the document — the extractor was
 * killed or hit the memory ceiling, the previous run died mid-extraction, the
 * read was stopped with pages unread, or the persist threw — is not a verdict
 * on the document. §2.2: "a 2-vCPU box can still lose a process to an OOM
 * kill, a deploy or a crash mid-extraction", and OD-32 keeps the stored file
 * "for a week so that we re-read it if previous reads were not successful".
 * So an unfinished read is re-read at the NEXT data-job pass (the job's own
 * slot is the trigger: no due time, no exponential wait, no clock read) and the
 * number of such re-reads is bounded by a COUNT, never by elapsed time (#959
 * round 3, built on the independent review of 2026-09-27). The count `<n>` is
 * carried across every unfinished marker at the SAME (extractor version, file
 * sha256) and restarts when either changes - that change is the spec's own
 * trigger that readmits the document. At the cap for the cause of the latest
 * ending (`UNFINISHED_READ_CAPS`) the row is parked FAILED with
 * `UNFINISHED_EXHAUSTED:` and becomes version/hash-gated like any structural
 * failure. A deterministic refusal or an extractor error exit on the same
 * bytes is structural and never enters this path. A box-busy skip (exit 75)
 * is not a read and is never counted (the busy revert restores the row).
 *
 * OD-32's week is how long the FILE is kept after its last successful read (so
 * a failed read can be retried); it is a storage rule, not a retry window.
 *
 * Format: `<MARKER>:<n>[@<epoch ms, informational only>]:<raw error>`.
 */
export const INTERRUPTED_MARKER = 'INTERRUPTED';
export const PERSIST_FAILURE_MARKER = 'PERSIST_FAILURE';
export const INCOMPLETE_PAGES_MARKER = 'INCOMPLETE_PAGES';
/**
 * A read that stopped with pages unread ONLY because the environment could not read them (the OCR
 * backend was missing from the interpreter, not a property of the document). It is an unfinished
 * read with its own count cap, and the gate re-admits it at the next data-job pass, so the
 * documents heal on their own once the environment works (A18). No clock is read.
 */
export const ENV_UNAVAILABLE_MARKER = 'ENV_UNAVAILABLE';
/** #1420: the persisted read's clear of older stored values threw; the document is re-read (count-capped). */
export const REREAD_CLEAR_FAILED_MARKER = 'REREAD_CLEAR_FAILED';
/**
 * E-anchor-names-cut: the anchor reader ran out of time (its own reading limit, or the spawn limit
 * that kills it). Nothing was read, so it is an unfinished read, not a verdict on the letter.
 */
export const SIDECAR_TIMEOUT_MARKER = 'SIDECAR_TIMEOUT';
/** Written when a document's unfinished reads reach their count cap; NOT an unfinished marker. */
export const UNFINISHED_EXHAUSTED_MARKER = 'UNFINISHED_EXHAUSTED';
const UNFINISHED_RE = new RegExp(
  `^(${HARD_FAILURE_MARKER}|${INTERRUPTED_MARKER}|${PERSIST_FAILURE_MARKER}|${INCOMPLETE_PAGES_MARKER}|${ENV_UNAVAILABLE_MARKER}|${REREAD_CLEAR_FAILED_MARKER}|${SIDECAR_TIMEOUT_MARKER}):(\\d+)(?:@(\\d+))?:`
);

/**
 * #959 round 3: how many unfinished reads of the same (extractor version, file sha256) are
 * allowed, keyed by the cause of the LATEST ending. A killed/memory-ceiling read (what takes the
 * 2-vCPU box down) and a read stopped with pages unread get 2; an IN_PROGRESS row left by an
 * unknown cause gets 3, because a deploy restart is innocent; a save failure gets 3.
 */
export const UNFINISHED_READ_CAPS: Readonly<Record<string, number>> = {
  [HARD_FAILURE_MARKER]: 2,
  [INCOMPLETE_PAGES_MARKER]: 2,
  // A18: the document is fine, the environment was not. More tries than a document-caused stop, still
  // bounded, because every try is a full text pass over the PDF while the backend is still missing.
  [ENV_UNAVAILABLE_MARKER]: 4,
  [INTERRUPTED_MARKER]: 3,
  [PERSIST_FAILURE_MARKER]: 3,
  // #1420: like a save failure - the rows were read and written, one step after them failed.
  [REREAD_CLEAR_FAILED_MARKER]: 3,
  // A slow read can be a loaded box; a letter that is always too slow stops after three tries.
  [SIDECAR_TIMEOUT_MARKER]: 3,
};

/** Reads the consecutive-hard-failure count off a `HARD_FAILURE:<n>[@<ms>]:...`
 * marked error string. Returns 0 for anything else (including null/undefined
 * or an ordinary error) — never throws on malformed input. */
export function parseHardFailureCount(error: string | null | undefined): number {
  if (!error) return 0;
  const match = new RegExp(`^${HARD_FAILURE_MARKER}:(\\d+)(?:@\\d+)?:`).exec(error);
  if (!match) return 0;
  const n = Number(match[1]);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** #959: the unfinished-attempt count off any of the four unfinished markers; 0 otherwise. */
export function parseUnfinishedCount(error: string | null | undefined): number {
  if (!error) return 0;
  const match = UNFINISHED_RE.exec(error);
  if (!match) return 0;
  const n = Number(match[2]);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** #959 round 3: which unfinished marker (the cause of the latest ending) an error carries, or null. */
export function parseUnfinishedMarker(error: string | null | undefined): string | null {
  if (!error) return null;
  return UNFINISHED_RE.exec(error)?.[1] ?? null;
}

/** #959: the epoch ms recorded on the FIRST unfinished attempt, or null. Informational only - the
 * gate never reads it (round 3: no clock). */
export function parseUnfinishedSince(error: string | null | undefined): number | null {
  if (!error) return null;
  const match = UNFINISHED_RE.exec(error);
  if (!match || match[3] === undefined) return null;
  const ms = Number(match[3]);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * #959 round 3: true when `previousError` was written against the SAME read identity - the same
 * extractor version (an untagged, pre-#959 row counts as the same: the build it failed at is
 * unknown, and an unknown version is not a change) and the same bytes (unknown on either side is
 * not a change). A change of either restarts the count.
 */
export function sameReadIdentity(
  previousError: string | null | undefined,
  version: string | undefined,
  sha256: string | null | undefined
): boolean {
  const failedAt = parseFailedVersion(previousError);
  const sameVersion = version === undefined || failedAt === null || failedAt === version;
  const failedSha = parseFailedSha(previousError);
  const sameBytes = !failedSha || !sha256 || sha256.slice(0, 16) === failedSha;
  return sameVersion && sameBytes;
}

/**
 * #959 round 3: the park decision for an error carrying an unfinished marker - its count against
 * the cap for its cause. null when the error carries no unfinished marker.
 */
export function unfinishedReadExhausted(
  error: string | null | undefined
): { exhausted: boolean; count: number; cause: string; cap: number } | null {
  const body = stripFailedVersion(error);
  const cause = parseUnfinishedMarker(body);
  if (!cause) return null;
  const count = parseUnfinishedCount(body);
  const cap = UNFINISHED_READ_CAPS[cause];
  return { exhausted: count >= cap, count, cause, cap };
}

/** #959 round 3: the parked row's error - `UNFINISHED_EXHAUSTED: <count>/<cap> <cause>: <last error>`. */
export function unfinishedExhaustedError(
  lastError: string | null | undefined,
  version: string,
  sha256?: string | null,
  facts?: { count: number; cause: string; cap: number }
): string {
  const body = stripFailedVersion(lastError) ?? 'no error recorded';
  const f = facts ?? unfinishedReadExhausted(lastError);
  const head = f ? `${f.count}/${f.cap} ${f.cause}` : 'unfinished';
  return withFailedVersion(`${UNFINISHED_EXHAUSTED_MARKER}: ${head}: ${body}`, version, sha256);
}

/** #959: `<marker>:<n>@<since>:<raw error>`. The count is carried from ANY earlier unfinished
 * marker at the SAME read identity (`sameReadIdentity`); at a new version or new bytes it
 * restarts (that change is the trigger that readmitted the document). */
export function markUnfinished(
  marker: string,
  previousError: string | null | undefined,
  rawError: string,
  version?: string,
  sha256?: string | null,
  now: Date = new Date()
): string {
  const previousBody = stripFailedVersion(previousError);
  const carry = sameReadIdentity(previousError, version, sha256);
  const previous = carry ? parseUnfinishedCount(previousBody) : 0;
  const since = (carry ? parseUnfinishedSince(previousBody) : null) ?? now.getTime();
  return `${marker}:${previous + 1}@${since}:${rawError}`;
}

/** Wraps a hard-failure's raw error with the marker and the carried count. */
export function markHardFailure(
  previousError: string | null | undefined,
  rawError: string,
  version?: string,
  sha256?: string | null,
  now?: Date
): string {
  return markUnfinished(HARD_FAILURE_MARKER, previousError, rawError, version, sha256, now);
}

/** #959: the error a resumed IN_PROGRESS row is stamped with — the interruption is recorded as an
 * unfinished attempt BEFORE the resume runs, so a resume that is killed too is already counted. */
export function interruptedResumeError(
  previousError: string | null | undefined,
  version: string,
  sha256?: string | null,
  now?: Date
): string {
  return withFailedVersion(
    markUnfinished(
      INTERRUPTED_MARKER,
      previousError,
      'the previous run stopped mid-extraction (process killed or restarted)',
      version,
      sha256,
      now
    ),
    version,
    sha256
  );
}

/**
 * #959: every FAILED (and every resumed IN_PROGRESS) `extraction_error` ends with the extractor
 * version it happened at, ` @failed-at:<version>`, so the gate can tell "nothing changed" from
 * "the extractor changed" — the spec's only re-read trigger for the same bytes. No schema change,
 * same approach as the MANUAL_REVIEW `@<version>` suffix. Truncated FIRST so the tag survives the
 * 1000-char column cap.
 */
export const FAILED_AT_VERSION_TAG = ' @failed-at:';
const FAILED_AT_VERSION_RE = / @failed-at:([^\s#]+)(?:#([0-9a-f]+))?$/;
/** `sha256`, when known, is recorded too (`#<first 16 hex>`): `documents.sha256` is refreshed
 * in place when the bytes at a URL change (document-repository upsert), and new bytes are a new
 * document — the other spec trigger — even though the row id is the same. */
export function withFailedVersion(error: string, version: string, sha256?: string | null, max = 1000): string {
  const base = stripFailedVersion(error) ?? '';
  const suffix = `${FAILED_AT_VERSION_TAG}${version}${sha256 ? `#${sha256.slice(0, 16)}` : ''}`;
  return `${base.slice(0, Math.max(0, max - suffix.length))}${suffix}`;
}
export function parseFailedVersion(error: string | null | undefined): string | null {
  if (!error) return null;
  const match = FAILED_AT_VERSION_RE.exec(error);
  return match ? match[1] : null;
}
export function parseFailedSha(error: string | null | undefined): string | null {
  if (!error) return null;
  const match = FAILED_AT_VERSION_RE.exec(error);
  return match?.[2] ?? null;
}
export function stripFailedVersion(error: string | null | undefined): string | null | undefined {
  if (!error) return error;
  return error.replace(FAILED_AT_VERSION_RE, '');
}

/**
 * #959: the version a STRUCTURAL FAILED row WITHOUT a ` @failed-at:` tag is read against - every
 * such row was written before #959 (staging's 6 timer rows were last tried 2026-09-24..26).
 * Pinned (never `EXTRACTOR_VERSION` itself) so a version bump revives them, as the spec says.
 * Rows carrying an UNFINISHED marker do not use this: their count is read as-is at the current
 * version (`sameReadIdentity`), so a legacy `HARD_FAILURE:4..8` row is parked, not re-read.
 */
export const UNTAGGED_FAILURE_VERSION = 'extract_filing.py@2026-09-03';

/** #959: the one sentence every skip of a parked failure carries (signal-ownership R6). */
export const UNFINISHED_READS_EXHAUSTED_REASON =
  'unfinished reads reached their count cap — waits for a new extractor version or a new document';

/**
 * A18: true when every reason a read left pages unread is an ENVIRONMENT cause. Today that is
 * `ocr_backend_unavailable:<backend>` (the extractor could not import the OCR engine); a reason
 * about the page itself (corrupt page, ceiling reached) is not environmental.
 */
export function unreadReasonsAreEnvironmental(reasons: readonly string[]): boolean {
  return reasons.length > 0 && reasons.every((r) => r.startsWith('ocr_backend_unavailable'));
}

/**
 * A18: a row parked by the OLD rule (`UNFINISHED_EXHAUSTED: n/n INCOMPLETE_PAGES: ... (ocr_backend_unavailable...)`),
 * before environment causes had their own marker. Its bytes were never read, so it is re-admitted
 * once at the same identity; the re-read then carries the `ENV_UNAVAILABLE` marker and its cap.
 */
export function parkedByEnvironmentUnderOldRule(error: string | null | undefined): boolean {
  const body = stripFailedVersion(error);
  if (!body) return false;
  if (!new RegExp(`^${UNFINISHED_EXHAUSTED_MARKER}: \\d+/\\d+ ${INCOMPLETE_PAGES_MARKER}:`).test(body)) return false;
  const reasons = unreadReasonsFromError(body);
  // A row whose reason text was cut off by the 1000-character cap cannot be told apart: it stays parked.
  return reasons !== null && unreadReasonsAreEnvironmental(reasons);
}

/**
 * A18: the reasons an `INCOMPLETE_PAGES` / `ENV_UNAVAILABLE` error names. Reads both layouts:
 * `N page(s) never read (<reasons>) pages [..]` (current) and `N page(s) never read [..] (<reasons>)`
 * (rows written before A18; the tail may be truncated mid-reason). null when no reason text survived.
 */
export function unreadReasonsFromError(body: string): string[] | null {
  const current = /page\(s\) never read \(([^)]*)\) pages \[/.exec(body);
  const legacy = /page\(s\) never read \[[^\]]*\] \(([^)]*)\)?/.exec(body);
  const text = current?.[1] ?? legacy?.[1];
  if (text === undefined || text === '') return null;
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '[') depth++;
    else if (c === ']') depth = Math.max(0, depth - 1);
    else if (c === ',' && depth === 0) {
      parts.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(text.slice(start).trim());
  const reasons = parts.filter((r) => r.length > 0);
  return reasons.length > 0 ? reasons : null;
}

export const WAITS_FOR_TRIGGER =
  'waits for a new extractor version or a new document (#959; OD-33, §2 "One download, one read": never on a timer)';

/**
 * The per-document gate. Pure, so it is testable without a database. `doc` is
 * the subset of `documents` columns the gate reads.
 */
export interface DocumentGate {
  extractionStatus: string | null;
  extractionError?: string | null;
  retryCount: number;
  updatedAt: Date | null;
  /** #959: the row's CURRENT bytes; differs from the tagged sha when a new document replaced them. */
  sha256?: string | null;
}

/**
 * `"blocked_after_10_attempts@<version>"` -> `"<version>"`, or `null` when the
 * string does not match (round-3 MAJOR-2: the version lives IN the error
 * string, not a column, so this is the only place that reads it back out).
 */
export function parseBlockedVersion(error: string | null | undefined): string | null {
  if (!error) return null;
  const match = new RegExp(`^${EXTRACTION_BLOCKED_ERROR}@(.+)$`).exec(error);
  if (match) return match[1];
  // Round-2 MINOR-1: a MANUAL_REVIEW written for a REASON other than
  // "10 attempts" (the anchor door's scan-quality refusals) still has to say
  // which extractor build parked it, or `documentExtractionBlocked` reads it
  // as an operator-set/legacy row and blocks it FOREVER — even after an
  // extractor bump that would fix it. Such rows end with ` @<version>`.
  const suffix = / @(\S+)$/.exec(error);
  return suffix ? suffix[1] : null;
}

/**
 * Stamp an extractor version onto a MANUAL_REVIEW reason (round-2 MINOR-1).
 *
 * The reason is truncated FIRST so the version suffix always survives the
 * 1000-char `extraction_error` cap — a truncated-off version is exactly the
 * permanent block this fixes.
 */
export function withBlockedVersion(reason: string, version: string, max = 1000): string {
  const suffix = ` @${version}`;
  return `${reason.slice(0, Math.max(0, max - suffix.length))}${suffix}`;
}

/**
 * True when this pass must not spawn the extractor for THIS document. Scoped
 * to the one document, never to the whole IPO (MAJOR-A).
 *
 * #959 — NO TIMER. The spec reads a stored document once, on arrival, and
 * again only when "(a) a newer document type arrives for that IPO, (b) the
 * extractor version changes, or (c) the re-read loop of §3 asks for it. There
 * is no interval, no backoff timer" (§2 "One download, one read", OD-33; §5.3
 * rule 5; OD-21). The re-read loop (c) was withdrawn by OD-65, and a newer
 * document arrives as its OWN `documents` row (sha256 identity), which this
 * gate admits as PENDING. So for the SAME bytes the only trigger left is the
 * extractor version, and `updatedAt`/elapsed time is never read here.
 *
 *  - MANUAL_REVIEW: blocked while the version encoded in `extractionError`
 *    equals `version`; a different encoded version revives it; no encoded
 *    version at all (operator-set / legacy) stays blocked (F6).
 *  - FAILED / IN_PROGRESS that is UNFINISHED (an IN_PROGRESS row a killed or
 *    restarted run never finished, or a FAILED row carrying an unfinished
 *    marker: killed, memory ceiling, pages left unread, save threw): a new
 *    extractor version or new bytes readmit it with the count restarted. At the
 *    same identity it is re-read at the next pass while the COUNT is under the
 *    cap for its cause (`UNFINISHED_READ_CAPS`; an IN_PROGRESS row counts the
 *    interruption it represents, so its count is the recorded one + 1), and at
 *    the cap it is returned with `park: true` so the caller stamps it FAILED +
 *    BLOCKED with 0 more reads (#959 round 3; OD-32 §2.2: a kill is resumable,
 *    but not forever). No clock is read.
 *  - any other FAILED row - a structural refusal (the extractor read the file
 *    and could not use it) - is read against the version it failed at
 *    (` @failed-at:<v>`, or `UNTAGGED_FAILURE_VERSION`): blocked with
 *    `WAITS_FOR_TRIGGER` until the version or bytes change.
 */
export function documentExtractionBlocked(
  doc: DocumentGate,
  version: string
): {
  blocked: boolean;
  reason?: string;
  park?: boolean;
  /** #959 round 3: with `park`, the count, cause and cap the park is for. */
  unfinished?: { count: number; cause: string; cap: number };
} {
  if (doc.extractionStatus === 'MANUAL_REVIEW') {
    const blockedVersion = parseBlockedVersion(doc.extractionError);
    if (blockedVersion === version) {
      return {
        blocked: true,
        reason: `extraction blocked after ${doc.retryCount} failed attempts (${EXTRACTION_BLOCKED_ERROR}@${version})`,
      };
    }
    // F6 (S-02 round 6): a MANUAL_REVIEW row whose extraction_error carries NO
    // `@<version>` at all (an operator set MANUAL_REVIEW by hand, or a legacy
    // row predating this encoding) is NOT the same as "blocked at an older
    // build" — there is no version to compare against, so treating it as
    // revivable silently un-blocks a row a human deliberately parked. Only a
    // DIFFERENT, encoded version is grounds for revival.
    if (blockedVersion === null) {
      return {
        blocked: true,
        reason: 'extraction blocked — MANUAL_REVIEW with no encoded extractor version in extraction_error (operator-set or legacy row)',
      };
    }
    return { blocked: false };
  }
  if (doc.extractionStatus === 'FAILED' || doc.extractionStatus === 'IN_PROGRESS') {
    const body = stripFailedVersion(doc.extractionError);
    const recorded = unfinishedReadExhausted(doc.extractionError);
    if (doc.extractionStatus === 'IN_PROGRESS' || recorded) {
      // Unfinished read (§2.2, see INTERRUPTED_MARKER). A new version or new bytes readmit it.
      if (!sameReadIdentity(doc.extractionError, version, doc.sha256)) return { blocked: false };
      const facts =
        doc.extractionStatus === 'IN_PROGRESS'
          ? // The row IS an interruption not yet counted: the resume stamp would write count + 1.
            {
              count: (recorded?.count ?? 0) + 1,
              cause: INTERRUPTED_MARKER,
              cap: UNFINISHED_READ_CAPS[INTERRUPTED_MARKER],
            }
          : { count: recorded!.count, cause: recorded!.cause, cap: recorded!.cap };
      if (facts.count < facts.cap) return { blocked: false };
      return {
        blocked: true,
        park: true,
        unfinished: facts,
        reason: `${facts.count} unfinished read(s) of these bytes at ${version}, cap ${facts.cap} for ${facts.cause}: ${UNFINISHED_READS_EXHAUSTED_REASON} (#959)`,
      };
    }
    // OD-194: the reader's program never started, so these bytes were never read. Re-admitted at the
    // next pass, bounded by a count (no clock); at the cap the row waits like any structural failure.
    if (readerNeverStarted(body) && doc.retryCount < READER_NEVER_STARTED_CAP) return { blocked: false };
    // A18: rows the old rule parked for an environment cause heal on their own (same identity only;
    // a new version or new bytes readmit through the structural check below).
    if (parkedByEnvironmentUnderOldRule(doc.extractionError) && sameReadIdentity(doc.extractionError, version, doc.sha256)) {
      return { blocked: false };
    }
    const failedAt = parseFailedVersion(doc.extractionError) ?? UNTAGGED_FAILURE_VERSION;
    if (failedAt !== version) return { blocked: false };
    const failedSha = parseFailedSha(doc.extractionError);
    if (failedSha && doc.sha256 && doc.sha256.slice(0, 16) !== failedSha) return { blocked: false };
    const cause = (body ?? 'no error recorded').slice(0, 200);
    return {
      blocked: true,
      reason: `extraction failed at ${version}: ${cause} — ${WAITS_FOR_TRIGGER}`,
    };
  }
  return { blocked: false };
}

/**
 * W-168: a deterministic parser refusal (`AnchorScrapeFailureKind ===
 * 'parse_failed'` — "no bid price could be derived", "no amount consistent
 * with the derived bid price", "N investor rows could be read") will refuse
 * the SAME way on every retry: the scan/table shape does not change between
 * cycles, so the ordinary 10-attempt exponential backoff just burns a spawn
 * every cycle for up to 10 cycles before finally parking it. This classifies
 * such a refusal to MANUAL_REVIEW after the SECOND identical failure on the
 * SAME source file, stamped with the extractor version exactly like the
 * `blocked_after_10_attempts` floor refusal — so a later extractor version
 * bump revives it via the existing `parseBlockedVersion` mechanism.
 *
 * W-168 round 2 (HOLE 3): "identical" is keyed on the STRUCTURAL identity
 * `(kind, sha256)`, both encoded in the previous `extraction_error` as
 * `<reason> @id:<kind>:<sha16>` — never on the reason TEXT. `reason` is kept
 * only for the human-readable message; comparing it would let a cosmetic OCR
 * variation between two runs (different whitespace, a re-rounded number) read
 * as "a different failure" and defeat the 2-strike rule even though the
 * underlying refusal (same kind, same file) is identical. A DIFFERENT sha
 * (the document row was re-fetched with new bytes) is treated as a fresh
 * first occurrence — a new file may not fail the same way — never a match.
 */
export function classifyDeterministicAnchorParseFailure(
  kind: string,
  reason: string,
  sha256: string | null | undefined,
  previousError: string | null | undefined,
  version: string
): { status: 'FAILED' | 'MANUAL_REVIEW'; error: string } {
  const shaTag = sha256 ? sha256.slice(0, 16) : 'unknown';
  const prevMatch = /@id:([a-z0-9_]+):([0-9a-f]+|unknown)\s*$/i.exec(stripFailedVersion(previousError) ?? '');
  if (prevMatch && prevMatch[1] === kind && prevMatch[2] === shaTag) {
    return { status: 'MANUAL_REVIEW', error: withBlockedVersion(reason, version) };
  }
  return { status: 'FAILED', error: withFailedVersion(`${reason} @id:${kind}:${shaTag}`, version, sha256) };
}

/**
 * `ExtractionStatus`, `ExtractionStatePatchContext` and `buildExtractionStatePatch` now live in
 * `./extraction-state-patch.js` (build-hygiene split, PR #1017 follow-up) — that module has zero
 * imports of its own, so a script that needs only the pure patch function doesn't drag this
 * file's whole import graph into `tsconfig.scripts.json`'s stricter program. Re-exported here so
 * every existing import site (this file's own callers below, and `filing-auto-persist.js`
 * importers elsewhere) is unaffected.
 */
export type { ExtractionStatus, ExtractionStatePatchContext };
export { buildExtractionStatePatch };

/**
 * #1159: the catch for every extraction-status write in `processPendingFilings`. A status write
 * that throws has rolled back (a FAILED / MANUAL_REVIEW write rolls back WITH its
 * `document_extraction_attempts` row, `writeStatusWithAttempt`), so the document keeps its previous
 * status and the cause would otherwise be lost (signal-ownership R6). The cycle still continues: one
 * document's lost write must not fail the others. Logged at error with the wrapped cause.
 */
export function logStatusWriteFailure(documentId: string, status: string | null | undefined) {
  return (error: unknown): undefined => {
    const wrapped = error instanceof Error ? error.cause : undefined;
    logger.error(
      {
        documentId,
        status,
        error: error instanceof Error ? error.message : String(error),
        ...(wrapped !== undefined ? { cause: wrapped instanceof Error ? wrapped.message : String(wrapped) } : {}),
      },
      'Extraction status write failed and rolled back: the document keeps its previous status (#1159)'
    );
    return undefined;
  };
}

/**
 * #634: a failed extraction attempt's status write AND its append to
 * `document_extraction_attempts`, in one transaction, so the status can never say FAILED without
 * the cause being on record (and vice versa). The attempt number is the row's own `retry_count`
 * after the write, read back with RETURNING (the attempt was counted at its IN_PROGRESS stamp).
 * Exported so the integration test drives this exact code on ipodhan_test.
 */
export async function writeStatusWithAttempt(
  dbx: typeof db,
  documentId: string,
  status: ExtractionStatus,
  error: string | null | undefined,
  patch: Record<string, unknown>,
  now: Date = new Date()
): Promise<Array<{ ipoId: string; retryCount: number }>> {
  const updated = await dbx.transaction(async (tx) => {
    const updated = await tx
      .update(documentsTable)
      .set(patch as never)
      .where(eq(documentsTable.id, documentId))
      .returning({ ipoId: documentsTable.ipoId, retryCount: documentsTable.retryCount });
    const attempt = updated[0]
      ? buildExtractionAttemptRow(documentId, status, error, Number(updated[0].retryCount ?? 0), now)
      : null;
    if (attempt) await tx.insert(documentExtractionAttemptsTable).values(attempt);
    return updated;
  });
  // #676: invalidate `documents:<ipoId>` AFTER commit, never inside the tx — a
  // rollback leaving a cleared cache is harmless (re-caches on next read), but
  // a commit must always be followed by one, or `findByIPO`'s 1h cache-aside
  // keeps serving the pre-write row (same class as `setDocumentExtractionState`
  // above). Fail-open on a Redis error, matching that handler.
  const ipoId = updated[0]?.ipoId;
  if (ipoId) {
    try {
      const repo = new DocumentRepository(dbx, getRedisClient());
      await repo.invalidateForIpo(ipoId);
    } catch (cacheError) {
      logger.warn(
        { documentId, ipoId, error: cacheError instanceof Error ? cacheError.message : String(cacheError) },
        'Could not invalidate documents cache after a transactional status write (non-fatal)'
      );
    }
  }
  return updated;
}

export interface AutoPersistIpo {
  id: string;
  companyName: string;
  slug?: string | null;
  segment?: string | null;
  /**
   * W-129 review: `ipos.issue_size` (rupees), when the caller already has it
   * on hand. `processPendingFilings` uses this directly when present and
   * falls back to `deps.loadIssueSizeRupees` otherwise — the document-cycle
   * candidate query does not currently select this column.
   */
  issueSize?: number | null;
}

/** One document as this service needs to see it. */
export interface CandidateDocument {
  id: string;
  type: string;
  /** Set when `type` is the type it is read as and the row carries another (nse-ratios-advert.ts). */
  storedType?: string;
  sha256: string | null;
  extractionStatus: string | null;
  extractedAt: Date | null;
  /** MAJOR-A: attempts so far — the per-document retry counter the gate reads. */
  retryCount: number;
  /** MAJOR-A: when this document's extraction state was last written — the backoff anchor. */
  updatedAt: Date | null;
  /** Round 4: read by the gate to decode a `MANUAL_REVIEW` block's `EXTRACTOR_VERSION`. */
  extractionError?: string | null;
  /** false = set aside (foreign-document repair). */
  isActive?: boolean | null;
}

export interface AutoPersistResult {
  ipoId: string;
  considered: number;
  extracted: number;
  persisted: number;
  failed: number;
  skipped: string[];
  spawned: number;
  /** MAJOR-1: pending docs left unextracted this cycle because the spawn budget ran out. */
  skippedBudget: number;
  /** #771 r3 review: version re-reads held back by the 'fresh' pass, for the cycle's second pass. */
  rereadsDeferred?: number;
  /** D177: already read documents left alone because the IPO is outside the re-read window. */
  rereadsOutsideWindow?: number;
  /** D177: already read documents this call set out to read again, and every document it finished. */
  rereadTargets?: string[];
  completedDocumentIds?: string[];
  rereadAwaitingFile?: string[];
  /**
   * W-168: anchor allocation report counts for this call, kept separate from
   * the filing-doc-type counters above (`extracted`/`persisted`/`failed`
   * still include anchors too, for backward compatibility with existing
   * callers) so `document-cycle.ts` can log ONE
   * "anchors considered/spawned/persisted/manual_review/failed" line per cycle.
   */
  anchorsConsidered: number;
  anchorsSpawned: number;
  anchorsPersisted: number;
  anchorsManualReview: number;
  anchorsFailed: number;
  /** Item 9 (OD-90): corrigenda read this call, and the suggestion rows they added. */
  corrigendaRead: number;
  corrigendumSuggestions: number;
  /**
   * #648: `PersistFilingSummary.marker_write_failed` / `AnchorPersistSummary.markerWriteFailed`
   * summed across every filing and anchor persist this call made — how many
   * `unresolved:<reason>` provenance markers themselves failed to write.
   */
  markerWriteFailed: number;
  /**
   * #1247 r1 review (MINOR-1): true when this call ended a pass early
   * because the box lock was busy (filing, anchor, or corrigendum). A busy
   * box is a signal about the WHOLE box, not this one IPO — the caller
   * (`document-cycle.ts`) ends the WHOLE extraction pass for this cycle on
   * this flag, instead of moving on to the next IPO and hitting the same
   * lock again (a busy IPO previously ended only its own call, so a cycle
   * with 13 IPOs could wait ~90s at each one).
   */
  boxBusy?: boolean;
}

/**
 * MAJOR-1 fix. Before this, one document cycle could spawn UNBOUNDED python
 * processes: 20 IPOs x 2 filings x up to the per-document extraction budget
 * (then `EXTRACT_TIMEOUT_MS`, 10 min; removed by OD-55 — see
 * `HUNG_PROCESS_CEILING_MS`) each
 * could run for hours, and nothing stopped a SECOND cycle from starting
 * extraction on the same IN_PROGRESS rows while the first was still running.
 *
 * `SpawnBudget` is a single mutable counter object created ONCE per document
 * cycle in `document-cycle.ts` (never per IPO) and threaded through every
 * `processPendingFilings` call for that cycle, so the cap is enforced ACROSS
 * the whole cycle, not per IPO.
 */
export interface SpawnBudget {
  remaining: number;
  /**
   * #771 round 3 review (MAJOR): which filing documents this pass may spawn.
   * 'fresh' - only never-read documents (the cycle's first pass over every
   * candidate); 'rereads' - only version re-reads (a second pass, run only
   * with budget left). Unset = both, never-read first (direct callers/tests).
   */
  phase?: 'fresh' | 'rereads';
  /** Re-reads only: spawn the final offer documents alone; drafts and adverts wait for a later pass. */
  finalsOnly?: boolean;
  /** Cycle slots outside `remaining` that a due RHP and its price-band ad may borrow one of. */
  pairOverdraw?: number;
}

/** Re-read order inside one IPO: the final offer documents before an advert or a draft. */
const REREAD_TYPE_RANK: Readonly<Record<string, number>> = { PROSPECTUS: 0, RHP: 1, PRICE_BAND_AD: 2 };
const rereadRank = (d: { type: string }): number => REREAD_TYPE_RANK[d.type] ?? 3;

/** Default cap on python spawns per document cycle, across every IPO. */
export const DEFAULT_MAX_SPAWNS_PER_CYCLE = 3;

/**
 * W-168. Before this, the anchor allocation report shared the SAME cycle-wide
 * `spawnBudget` as the four `extract_filing.py` doc types. Live evidence
 * (2026-09-06, two staging cycles): every SME anchor letter tried failed
 * deterministically in the parser, and each failing anchor consumed one of
 * the cycle's `DEFAULT_MAX_SPAWNS_PER_CYCLE` (3) slots, retried across BOTH
 * cycles by the ordinary exponential backoff — three failing anchors can eat
 * the WHOLE extraction budget and starve real filings (RHP/ads) for cycles.
 *
 * Anchors now get their OWN per-cycle spawn budget (`anchorSpawnBudget`,
 * separate `SpawnBudget` instance), attempted in their OWN pass AFTER every
 * filing document this call — never drawn from the filing budget, and never
 * blocking a filing document behind it.
 */
export const DEFAULT_ANCHOR_MAX_SPAWNS_PER_CYCLE = 1;

/**
 * W-168 round 2 (HOLE 1). The lock-TTL static test only ever asserted the
 * DEFAULT anchor budget against the TTL — an operator setting
 * `ANCHOR_MAX_SPAWNS_PER_CYCLE` high enough (8, at the sidecar's 120s each)
 * pushes the combined worst case (filing pass + anchor pass + slack) PAST
 * `FILING_EXTRACTION_LOCK_TTL_MS` without the code (or the static test,
 * which only checked the const) ever noticing. `anchorMaxSpawnsPerCycle()`
 * now clamps its own return value to the largest count that still keeps
 * `filingWorstMs + n * SIDECAR_TIMEOUT_MS + LOCK_SLACK_MS < FILING_EXTRACTION_LOCK_TTL_MS`,
 * derived from the same constants the static test checks — never hard-coded
 * — and warns once per call when it had to clamp.
 */
/**
 * OD-55 leaves the ANCHOR sidecar's own 120s cap untouched — it removed the
 * per-document budget for FILINGS (prospectuses that legitimately take an
 * hour), not for a small anchor-allocation letter. The lock TTL therefore has
 * to cover the filing ceiling PLUS the anchor pass that runs after it, or
 * `maxAnchorSpawnsWithinLockTtl` computes a NEGATIVE budget and silently
 * clamps every anchor spawn to zero — extraction that looks healthy while no
 * anchor row is ever written again.
 *
 * Sized at `DEFAULT_ANCHOR_MAX_SPAWNS_PER_CYCLE` sidecars; an operator raising
 * `ANCHOR_MAX_SPAWNS_PER_CYCLE` past what this reserve covers is still clamped
 * by `maxAnchorSpawnsWithinLockTtl`, exactly as before.
 */
export const ANCHOR_PASS_RESERVE_MS = 10 * 60 * 1000;

/** Same 60s slack the F3 static test already reserves for the filing side. */
export const LOCK_SLACK_MS = 60_000;

/**
 * OD-55: sized to the hung-process ceiling PLUS slack, never to
 * `spawns x per-document timeout` — that product no longer exists, because
 * there is no per-document timeout to multiply. The document job reads ONE
 * document at a time, so the worst case a lock must cover is one document
 * running to the ceiling, not `DEFAULT_MAX_SPAWNS_PER_CYCLE` of them.
 *
 * The old value (45 min) was derived from 3 spawns x 10 min + slack. Keeping
 * it while removing the budget would be the actual danger: extraction could
 * run for two hours while the lock protecting it from a second overlapping
 * cycle expired at 45 minutes.
 */
export const FILING_EXTRACTION_LOCK_TTL_MS =
  HUNG_PROCESS_CEILING_MS + ANCHOR_PASS_RESERVE_MS + LOCK_SLACK_MS;

/**
 * The largest anchor spawn count that still leaves the filing worst case +
 * that many anchor sidecars + slack under the lock TTL. Exported so the
 * static test can assert against THIS derivation instead of a re-typed copy.
 */
export function maxAnchorSpawnsWithinLockTtl(sidecarTimeoutMs: number): number {
  // OD-55: one document at the ceiling, not `spawns x a per-document budget`.
  // The document job is sequential and the ceiling bounds ONE document's read.
  const filingWorstMs = HUNG_PROCESS_CEILING_MS;
  const budgetForAnchors = FILING_EXTRACTION_LOCK_TTL_MS - filingWorstMs - LOCK_SLACK_MS;
  // Strict "<", not "<=": a count whose worst case lands EXACTLY on the
  // budget still leaves zero margin against the TTL, so floor() alone (which
  // can land exactly on it when the division is even) is one spawn too many.
  let n = Math.max(0, Math.floor(budgetForAnchors / sidecarTimeoutMs));
  while (n > 0 && n * sidecarTimeoutMs >= budgetForAnchors) n--;
  return n;
}

/**
 * `ANCHOR_MAX_SPAWNS_PER_CYCLE` env override, read at call time (not module
 * load) so tests can flip it without re-importing the module — same pattern
 * as the other numeric env knobs in `config/feature-flags.ts`. Falls back to
 * `DEFAULT_ANCHOR_MAX_SPAWNS_PER_CYCLE` on anything non-finite or <= 0, and
 * is then CLAMPED (HOLE 1) to whatever `maxAnchorSpawnsWithinLockTtl` allows
 * for the anchor sidecar's own timeout — a raw env value is never trusted
 * past the point where it would let the anchor pass outlive the cycle lock.
 */
export function anchorMaxSpawnsPerCycle(): number {
  const raw = Number(process.env.ANCHOR_MAX_SPAWNS_PER_CYCLE);
  const requested = Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_ANCHOR_MAX_SPAWNS_PER_CYCLE;
  const sidecarTimeoutMs = SIDECAR_TIMEOUT_MS;
  const cap = maxAnchorSpawnsWithinLockTtl(sidecarTimeoutMs);
  if (requested > cap) {
    logger.warn(
      { requested, cap, sidecarTimeoutMs, FILING_EXTRACTION_LOCK_TTL_MS },
      'ANCHOR_MAX_SPAWNS_PER_CYCLE clamped — the requested value would let the anchor pass outlive the extraction lock TTL (W-168 round 2)'
    );
    return cap;
  }
  return requested;
}

/** OD-155 (#1245 item 2): the marker `classifyFailure` is given when the W-45 paired gate refuses a pair. */
export const W45_REFUSAL_MARKER = 'w45_disagreement';
const W45_PAIR_TYPES = ['PRICE_BAND_AD', 'RHP'] as const;

type W45PairDoc = { id: string; type?: string | null; sha256?: string | null; extractionStatus?: string | null; extractionError?: string | null };

/**
 * OD-155 round 2: the members of a W-45-refused pair that has an arrival event. `changed` = refused
 * documents whose bytes differ from the sha they were refused at; `counterparts` = the other refused
 * documents of the pair (readmitted only so the pair can be read together). Both empty with no event.
 */
export function w45PairGroup(docs: W45PairDoc[]): { changed: Set<string>; counterparts: Set<string> } {
  const refused = docs.filter(
    (d) => d.extractionStatus === 'FAILED' && !!d.extractionError && d.extractionError.startsWith(W45_REFUSAL_MARKER) && (W45_PAIR_TYPES as readonly string[]).includes(String(d.type ?? '').toUpperCase())
  );
  const changed = new Set<string>();
  const changedTypes = new Set<string>();
  for (const d of refused) {
    const failedSha = parseFailedSha(d.extractionError);
    if (failedSha && d.sha256 && d.sha256.slice(0, 16) !== failedSha) {
      changed.add(d.id);
      changedTypes.add(String(d.type).toUpperCase());
    }
  }
  const counterparts = new Set<string>();
  if (changedTypes.size === 0) return { changed, counterparts };
  for (const d of refused) if (!changedTypes.has(String(d.type).toUpperCase())) counterparts.add(d.id);
  return { changed, counterparts };
}

/**
 * OD-155: a W-45-refused pair (price band ad + RHP that disagree about one restated figure, neither
 * series written) is re-read as a PAIR when EITHER file changes. A refused document whose bytes
 * differ from the sha it was refused at is re-admitted by its own gate already; its counterpart
 * carries the same old sha and stays blocked, so the pair gate (which needs both) could never run.
 * Returns the ids of the refused counterparts to admit for one read. An arrival event only:
 * no clock, no count (OD-33). Once re-read, a fresh refusal is tagged with the current shas, so
 * a second pass with no change returns nothing.
 */
export function w45PairReadmissions(
  docs: W45PairDoc[]
): Set<string> {
  return w45PairGroup(docs).counterparts;
}

/**
 * Which stored documents still need extracting.
 *
 * PURE, so the "a second cycle spawns no python" guarantee is testable without a
 * database, a store directory or a python interpreter.
 *
 * A document is a candidate when ALL of:
 *   - its type is one the extractor understands;
 *   - it has a sha256 (no hash means we cannot name the file on disk, and an
 *     un-hashed row predates the store — re-fetching it is the runner's job);
 *   - a file for that hash exists in the store;
 *   - it has not already been extracted BY THIS EXTRACTOR VERSION;
 *   - its OWN per-document gate (`documentExtractionBlocked`) does not block it
 *     (MAJOR-A) — MANUAL_REVIEW, or FAILED and still within its backoff window.
 *
 * The "already extracted" clause reads BOTH tables on purpose.
 * `documents.extraction_status` says whether we have tried; `document_fetch_
 * state.extractor_version` says which build produced the result. Either alone
 * is insufficient: status alone would never re-extract after a version bump,
 * version alone would re-extract a document that failed for a reason a new
 * build does not fix.
 */
export function selectPendingFilings(
  ipoId: string,
  docs: CandidateDocument[],
  states: (Pick<DocumentFetchStateRow, 'docType' | 'documentId' | 'extractedAt' | 'extractorVersion'> & { readSwitches?: string | null })[],
  options: {
    storeDir?: string;
    version?: string;
    fileExists?: (p: string) => boolean;
  } = {}
): {
  pending: CandidateDocument[];
  skipped: string[];
  /** #959: unfinished reads at their count cap, to be parked FAILED + BLOCKED by the caller (0 reads). */
  parked: ParkedUnfinished[];
  /** D177: already read final filings on an old reader whose stored file is gone, so they are not pending. */
  awaitingFile: string[];
} {
  const storeDir = options.storeDir ?? getStoreDir();
  const version = options.version ?? EXTRACTOR_VERSION;
  const fileExists = options.fileExists ?? existsSync;

  const versionByDocumentId = new Map<string, string | null>();
  const versionByDocType = new Map<string, string | null>();
  const switchesByDocumentId = new Map<string, string | null>();
  const switchesByDocType = new Map<string, string | null>();
  for (const s of states) {
    if (s.documentId) {
      versionByDocumentId.set(s.documentId, s.extractorVersion ?? null);
      switchesByDocumentId.set(s.documentId, s.readSwitches ?? null);
    }
    versionByDocType.set(s.docType, s.extractorVersion ?? null);
    switchesByDocType.set(s.docType, s.readSwitches ?? null);
  }

  const pending: CandidateDocument[] = [];
  const skipped: string[] = [];
  const parked: ParkedUnfinished[] = [];
  const awaitingFile: string[] = [];
  const pairReadmit = w45PairReadmissions(docs);

  for (const doc of docs) {
    const type = String(doc.type ?? '').toUpperCase();
    if (!isExtractableDocType(type)) {
      skipped.push(`${type}: not an extractable doc type`);
      continue;
    }
    // The version stamp is per type, so reading a switched-off report would also mark the right one done.
    if (type === ANCHOR_DOC_TYPE && doc.isActive === false) {
      skipped.push(`${type}: switched off`);
      continue;
    }
    if (!doc.sha256) {
      skipped.push(`${type}: no sha256 on the document row`);
      continue;
    }
    // The read stamps the row of the document's own type, so that row is asked first: a row of
    // another type still pointing at this document would keep it pending after every read.
    const recordedVersion =
      versionByDocType.get(type) ?? versionByDocumentId.get(doc.id) ?? versionByDocType.get(storeType(doc)) ?? null;
    // Item 9 (OD-33, OD-90): a corrigendum is read ONCE per document — its reader records
    // suggestions and keeps no document_fetch_state version, so COMPLETED alone means done.
    const alreadyDone =
      doc.extractionStatus === 'COMPLETED' &&
      doc.extractedAt &&
      (type === CORRIGENDUM_DOC_TYPE ||
        ((recordedVersion === version || versionAtLeast(recordedVersion, rereadSinceFor(type, version))) &&
          readCoversSwitches(switchesByDocType.get(type) ?? switchesByDocumentId.get(doc.id) ?? switchesByDocType.get(storeType(doc)), type)));
    if (!fileExists(documentPath(ipoId, doc.storedType ?? type, doc.sha256, storeDir))) {
      skipped.push(`${type}: no stored file for ${doc.sha256.slice(0, 8)}`);
      if (!alreadyDone && !isNeverRead(doc) && doc.isActive !== false && FINAL_FILING_TYPES.has(type)) awaitingFile.push(doc.id);
      continue;
    }
    if (alreadyDone) {
      skipped.push(`${type}: already extracted by ${version}`);
      continue;
    }
    // MAJOR-A: per-document gate — MANUAL_REVIEW at this version, or FAILED /
    // crash-recovered IN_PROGRESS at the same version and bytes (#959: no
    // timer). Never reads any other document's state, so one
    // permanently-unparseable file can no longer block its siblings.
    const gate = documentExtractionBlocked(
      {
        extractionStatus: doc.extractionStatus,
        extractionError: doc.extractionError,
        retryCount: doc.retryCount ?? 0,
        updatedAt: doc.updatedAt,
        sha256: doc.sha256,
      },
      version
    );
    if (gate.blocked && pairReadmit.has(doc.id)) {
      logger.info({ ipoId, docType: type }, 'OD-155: counterpart of a W-45-refused pair has new bytes — re-reading both');
    } else if (gate.blocked) {
      skipped.push(`${type}: ${gate.reason}`);
      if (gate.park && gate.unfinished) {
        parked.push({ doc: { ...doc, type }, reason: gate.reason ?? UNFINISHED_READS_EXHAUSTED_REASON, facts: gate.unfinished });
      }
      continue;
    }
    if (doc.extractionStatus === 'IN_PROGRESS') {
      // A row left IN_PROGRESS means a previous cycle died mid-extract (§2.2).
      // Resume it (the gate above parks it at its interruption cap, #959) —
      // the extractor is deterministic and the persist door is idempotent, so
      // a duplicate run costs time, not correctness.
      logger.warn({ ipoId, docType: type }, 'Document left IN_PROGRESS by an earlier run — retrying');
    }
    pending.push({ ...doc, type });
  }

  return { pending, skipped, parked, awaitingFile };
}

export interface ParkedUnfinished {
  doc: CandidateDocument;
  reason: string;
  facts: { count: number; cause: string; cap: number };
}

/**
 * #959: park a document whose unfinished reads reached their count cap (including a legacy row
 * whose recorded count is already at or past it, and an IN_PROGRESS row whose next interruption
 * would reach it). The row becomes FAILED (never left IN_PROGRESS with no signal) with
 * `UNFINISHED_EXHAUSTED:` + the count, cause and last error, and the failed-at tag, so from here
 * on it is version/hash-gated like a structural failure and is not parked again; the ledger gets
 * a BLOCKED row naming what revives it (signal-ownership R6). Nothing is spawned for it.
 */
async function parkExhaustedUnfinishedReads(
  ipoId: string,
  parked: ParkedUnfinished[],
  deps: AutoPersistDeps,
  version: string
): Promise<void> {
  for (const { doc, reason, facts } of parked) {
    const error = unfinishedExhaustedError(doc.extractionError, version, doc.sha256, facts);
    logger.warn(
      { ipoId, docType: doc.type, documentId: doc.id, count: facts.count, cause: facts.cause, cap: facts.cap, reason },
      'Unfinished extraction parked (#959: count cap reached; waits for a new extractor version or new bytes)'
    );
    try {
      await deps.setDocumentExtractionState({ documentId: doc.id, status: 'FAILED', error });
    } catch (writeError) {
      logStatusWriteFailure(doc.id, 'FAILED')(writeError);
    }
    if (doc.type === ANCHOR_DOC_TYPE) {
      await recordLiveStep(ipoId, 'H3', { status: 'BLOCKED', source: ANCHOR_DOC_TYPE, error: `${error} — ${reason}` }).catch(
        () => undefined
      );
    } else {
      await writeSteps(
        ipoId,
        planExtractionFailureSteps(error, {
          docType: doc.type,
          documentId: doc.id,
          sourceSha: doc.sha256,
          version,
          blockedReason: UNFINISHED_READS_EXHAUSTED_REASON,
        })
      );
    }
  }
}

/** Where `extract_filing.py` lives, resolved from this module rather than cwd. */
export function extractorScriptPath(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  // src/services -> scraper/scripts
  return path.join(here, '..', '..', 'scripts', 'extract_filing.py');
}

/**
 * `ok: false` carries the error; `ok: true` carries the extraction.
 *
 * Declared as two named types with a `isExtractorFailure` guard rather than
 * relying on `if (!run.ok)` to narrow: this workspace compiles with
 * `strict: false` (shared-package-build.md — the asymmetry is deliberate), and
 * without `strictNullChecks` a boolean discriminant does NOT narrow a union.
 * The same trap already bit `document-discovery-runner.ts`; a type-predicate
 * function narrows in both modes.
 */
export type ExtractorFailure = {
  ok: false;
  error: string;
  /** W-137: true when the extractor was killed by a signal (OOM) or exited
   * with `EXTRACTOR_MEMORY_CEILING_EXIT` — a HARD failure the caller must
   * back off much longer than an ordinary parse/validation failure. */
  hardFailure?: boolean;
  /** W-178c: true when the box lock could not be acquired within the wait
   * window (another extractor — prod or staging — holds it). NOT a failure
   * of this document: no backoff, no retry-count increment, no FAILED row —
   * the caller reverts the IN_PROGRESS stamp and retries next cycle
   * unchanged. Mutually exclusive with `hardFailure`. */
  busy?: boolean;
  /** OD-36 (item 22 slice 22-5): true when the python extractor's envelope
   * carried `extraction_status: "PDF_PASSWORD_PROTECTED"` — the one blank-
   * password attempt failed. TERMINAL, never `hardFailure`: no clock-driven
   * backoff will ever open this document, so the caller writes MANUAL_REVIEW
   * immediately instead of counting it toward the 10-attempt floor. */
  passwordProtected?: boolean;
  /** #583: set when the failure says nothing about THIS document — the
   * process could not start, or was stopped by our own spawn clock
   * (`classifySpawnErrorCode`). Recorded as the block marker's `kind` only;
   * the attempt counts toward the limit exactly like any other failure. */
  transientKind?: SpawnFailureKind;
};
export type ExtractorSuccess = { ok: true; extraction: FilingExtraction };
export type ExtractorResult = ExtractorSuccess | ExtractorFailure;

export function isExtractorFailure(result: ExtractorResult): result is ExtractorFailure {
  return result.ok === false;
}

export interface ExtractorRunner {
  (args: {
    pdfPath: string;
    docType: string;
    sme: boolean;
    /**
     * W-129 review: the python extractor's net_worth_vs_issue_size /
     * unit_matches_magnitude plausibility checks report `passed: None` (not
     * evaluated) unless this is supplied — without it they are dead in
     * production. `null`/`undefined`/non-finite/non-positive all mean "no
     * known issue size"; the flag is simply omitted.
     */
    issueSizeRupees?: number | null;
  }): ExtractorResult;
}

/**
 * A GNU-coreutils `nice` that cannot exec its target prints
 * `nice: 'python': No such file or directory` (or the BusyBox/POSIX
 * equivalent) to stderr and exits 127 — the shell "command not found"
 * convention. `spawnSync`'s own `result.error` only reports an ENOENT for
 * the DIRECTLY-spawned binary, which under `withLowPriority` is `nice`
 * itself (already PATH-checked, so effectively never ENOENT) — a missing
 * `python`/`PYTHON_BIN` inside the wrapper would otherwise look like an
 * ordinary nonzero exit and silently break `defaultExtractorRunner`'s
 * ENOENT-retry (W-111) and its "PYTHON_BIN explicitly set but missing"
 * hard-fail (W-111 round 2). This re-synthesizes the same
 * `NodeJS.ErrnoException`-shaped `result.error` those callers already
 * check, so the retry logic below needs no awareness that `nice` is
 * involved at all.
 */
function remapNiceExecFailure(
  result: SpawnSyncReturns<string>,
  originalBin: string
): SpawnSyncReturns<string> {
  if (result.error || result.status !== 127) return result;
  const stderr = String(result.stderr ?? '');
  // W-178 round 2 MINOR-1: also require the GNU-coreutils `nice: ` line
  // prefix (anchored to the start of a line, since stderr can carry other
  // output before it). Without this, a python traceback that happens to
  // mention "No such file or directory" (a plain FileNotFoundError, nothing
  // to do with the `nice` wrapper failing to exec) and coincidentally
  // contains the bin name would be misclassified as a missing-binary ENOENT
  // and wrongly trigger the python3 retry.
  const looksLikeMissingExec =
    stderr.includes(originalBin) &&
    /no such file or directory|not found/i.test(stderr) &&
    /^\s*nice:/m.test(stderr);
  if (!looksLikeMissingExec) return result;
  const enoent = new Error(`spawnSync ${originalBin} ENOENT`) as NodeJS.ErrnoException;
  enoent.code = 'ENOENT';
  enoent.path = originalBin;
  return { ...result, error: enoent };
}

/**
 * The one `spawnSync` call, factored so the ENOENT-retry can call it twice
 * with a different binary.
 *
 * W-178: wrapped through `withLowPriority` so the extractor never contends
 * for CPU at nice-0 against nginx/Next on the VPS. This wraps the OUTSIDE
 * of the call (which binary + argv `spawnSync` execs) — `memory_guard.py`'s
 * `RLIMIT_AS` ceiling still applies INSIDE the python process exactly as
 * before; the two are independent and compose in either order (see
 * `low-priority-spawn.ts`'s module comment). `remapNiceExecFailure` keeps
 * a missing `python`/`PYTHON_BIN` detectable as ENOENT the same way it was
 * before `nice` sat in front of it, so the ENOENT-retry/hard-fail logic in
 * `defaultExtractorRunner` below is unchanged and still re-wraps correctly
 * on the python3 retry (each retry calls this function again, which wraps
 * the NEW bin the same way).
 */
function spawnExtractor(
  bin: string,
  script: string,
  pdfPath: string,
  docType: string,
  sme: boolean,
  issueSizeRupees?: number | null
) {
  const args = [script, pdfPath, '--doc-type', docType];
  if (sme) args.push('--sme');
  if (typeof issueSizeRupees === 'number' && Number.isFinite(issueSizeRupees) && issueSizeRupees > 0) {
    args.push('--issue-size', String(Math.round(issueSizeRupees)));
  }
  // W-178c round 2: the box lock now lives INSIDE `extract_filing.py`
  // (`box_lock.acquire`, `fcntl.flock`) — no outer `flock` wrapper anymore.
  // See `low-priority-spawn.ts`'s `EXTRACTOR_BUSY_EXIT_CODE` doc comment and
  // `scripts/box_lock.py`'s module comment for the round-1 gaps this closes
  // (orphan lock holder on a killed extractor, a second wait-timeout clock,
  // an opaque exit code).
  const wrapped = withLowPriority(bin, args);
  const result = spawnSync(wrapped.bin, wrapped.args, {
    encoding: 'utf8',
    timeout: CHILD_HUNG_CEILING_MS,
    maxBuffer: 64 * 1024 * 1024,
    cwd: path.dirname(script),
  });
  // The ENOENT remap only ever concerns `nice` failing to exec its target.
  return wrapped.bin === 'nice' ? remapNiceExecFailure(result, bin) : result;
}

/**
 * A31c-W2 (signal-ownership R6): the extractor exits 0 when its bank reader drops a piece of a sponsor / escrow /
 * public-issue bank line, so the dropped text only ever reached stderr, which a clean exit discarded. Name each dropped
 * piece with its cause in a warn so a missing bank is traceable to the text the reader refused.
 */
export function logDroppedBankPieces(stderr: unknown): string[] {
  const dropped = String(stderr ?? '')
    .split('\n')
    .filter((line) => line.startsWith('issue_banks: dropped'))
    .map((line) => line.slice('issue_banks: dropped '.length).trim());
  if (dropped.length > 0) logger.warn({ dropped }, 'extractor dropped bank-name pieces: each has a cause named in its text');
  return dropped;
}

/**
 * Spawn the python extractor and parse its stdout.
 *
 * `spawnSync` matches the existing python-spawn idiom in
 * `scrapers/anchor-investors-scraper.ts`; the cycle is already sequential per
 * IPO, so there is nothing to gain from making this concurrent and a real cost
 * (several hundred MB of pdfplumber/OCR per parallel process) to pay for it.
 *
 * MINOR-1: the binary name is `PYTHON_BIN` when set (some hosts, notably
 * several Linux distros, ship no `python` symlink — only `python3`), else
 * `'python'`. If that first spawn returns ENOENT (`result.error.code`), retry
 * ONCE with `'python3'` before giving up — one extra spawn on a
 * misconfigured host beats a permanently FAILED document.
 *
 * W-111 round 2: the python3 retry is ONLY for the default-bin path (no
 * `PYTHON_BIN` set). When `PYTHON_BIN` IS explicitly set — the deploy sets
 * it to the deploy-managed venv's own python (deploy-linux.sh) — an ENOENT
 * there means that venv is missing or broken, and silently falling back to
 * whatever `python3` resolves to on the box is exactly the un-pinned,
 * drift-prone system install this venv exists to replace (W-112). Fail
 * loudly instead: no retry, error propagates as a normal extraction failure.
 *
 * W-111 round 3: `??` only falls back on null/undefined, not on an empty
 * string — `PYTHON_BIN=""` (set but empty) would compute `primaryBin = ''`
 * and spawn an invalid empty binary name before ever reaching the python3
 * retry. Trim and treat an empty/whitespace-only PYTHON_BIN the same as
 * unset, so both the primary-bin choice and the "explicitly set" branch
 * below see it consistently.
 */
export const defaultExtractorRunner: ExtractorRunner = ({ pdfPath, docType, sme, issueSizeRupees }) => {
  const script = extractorScriptPath();
  const resolved = resolvePythonBin();
  const pinnedBin = resolved.pinned ? resolved.bin : undefined;
  const primaryBin = resolved.bin;
  if (resolved.releaseWithoutVenv) {
    logger.warn('running from a deployed release but its slot venv python was not found: falling back to the system python, which has no OCR backend');
  }

  let result = spawnExtractor(primaryBin, script, pdfPath, docType, sme, issueSizeRupees);
  const isEnoent = result.error && (result.error as NodeJS.ErrnoException).code === 'ENOENT';
  if (isEnoent && pinnedBin) {
    logger.error(
      { triedBin: primaryBin },
      'pinned python (PYTHON_BIN or the deploy venv) not found (ENOENT) — this is the deploy-managed venv; not falling back to system python'
    );
  } else if (isEnoent && primaryBin !== 'python3') {
    logger.warn({ triedBin: primaryBin }, 'python binary not found — retrying once with python3');
    result = spawnExtractor('python3', script, pdfPath, docType, sme, issueSizeRupees);
    if (!result.error) logger.info({ usedBin: 'python3' }, 'extractor spawned with python3 fallback');
  }

  // W-178c: the box lock (outside `nice`, outside the ENOENT retry above —
  // both bins get the same lock) timed out. `flock -E` makes this exit code
  // unambiguous versus an ordinary python failure; classify it BEFORE the
  // generic non-zero-exit handling below so it never earns a backoff.
  if (!result.error && result.status === EXTRACTOR_BUSY_EXIT_CODE) {
    logger.warn('extractor skipped this cycle: another extractor holds the box lock (W-178c)');
    return {
      ok: false,
      error: 'extractor skipped this cycle: another extractor holds the box lock (W-178c)',
      busy: true,
    };
  }

  if (result.error) {
    // Staging incident (2026-09-06, ESDS Software RHP, 21.9 MB): a
    // `spawnSync` timeout (then `EXTRACT_TIMEOUT_MS`, 10 min; now
    // `CHILD_HUNG_CEILING_MS` per OD-55) does NOT always fall
    // through to the `result.status === null` branch below the way the
    // comment there used to claim — Node reports it as a top-level
    // `result.error` with `code === 'ETIMEDOUT'`, caught by THIS branch
    // instead. Missing `hardFailure` here meant a document that reliably
    // times out was retried on the ordinary (6h-capped) exponential curve
    // forever, never reaching the 24h hard-failure floor a 2nd consecutive
    // timeout is supposed to trigger — exactly as unsafe to retry hourly as
    // an OOM kill (see the `result.status === null` comment below).
    const code = (result.error as NodeJS.ErrnoException).code;
    const isTimeout = code === 'ETIMEDOUT';
    const transientKind = classifySpawnErrorCode(code);
    return {
      ok: false,
      error: `spawn failed: ${result.error.message}`,
      hardFailure: isTimeout,
      ...(transientKind ? { transientKind } : {}),
    };
  }
  if (result.status !== 0) {
    // W-137: `result.status === null` means the process was terminated by a
    // signal (`result.signal`, e.g. SIGKILL from the OOM killer) rather than
    // exiting normally — the "exited null" this incident is named for. Exit
    // code 3 is the extractor's OWN memory-ceiling report (memory_guard.py).
    // Both are HARD failures: retrying the same document hourly is exactly
    // what took the pm2 daemon down repeatedly.
    //
    // MINOR-1 (corrected 2026-09-06): a `spawnSync` timeout (then
    // `EXTRACT_TIMEOUT_MS`, 10 min; now `CHILD_HUNG_CEILING_MS` per OD-55)
    // does NOT reliably land here — Node
    // reports it as a top-level `result.error` (code `ETIMEDOUT`), handled by
    // the `if (result.error)` branch ABOVE, which now sets `hardFailure` for
    // that code directly. Accepted: two slow-network documents in a row earn
    // the 24h floor the same as two OOM kills — a document that reliably
    // times out is exactly as unsafe to retry hourly as one that is killed
    // for memory.
    // Round 4: OpenBLAS (loaded by numpy on the OCR route) can call abort()
    // at the C level under RLIMIT_AS — "OpenBLAS error: Memory allocation
    // still failed after 10 retries, giving up." — which no Python exception
    // handler can run. That leaves EMPTY stdout and an ORDINARY-looking
    // non-zero exit (1), indistinguishable from a real bug by exit code
    // alone. The node side is the only place left that can still tell:
    // scan the captured stderr tail for the known C-level abort/OOM
    // signatures, regardless of exit code.
    const stderrLooksLikeMemoryAbort = isMemoryAbortStderr(result.stderr || '');
    const hardFailure =
      result.status === null || result.status === EXTRACTOR_MEMORY_CEILING_EXIT || stderrLooksLikeMemoryAbort;
    return {
      ok: false,
      error: `extractor exited ${result.status}${result.signal ? ` (signal ${result.signal})` : ''}: ${(result.stderr || '').slice(-800)}`,
      hardFailure,
    };
  }
  logDroppedBankPieces(result.stderr);
  let parsed: FilingExtraction;
  try {
    parsed = JSON.parse(result.stdout) as FilingExtraction;
  } catch (error) {
    return {
      ok: false,
      error: `extractor stdout was not JSON: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if ((parsed as unknown as { error?: string }).error) {
    return { ok: false, error: String((parsed as unknown as { error: string }).error) };
  }
  // OD-36: the extractor's own terminal outcome for a password-protected
  // PDF. Checked before the generic success return so a document that could
  // not be opened never reads as a clean (empty) extraction.
  const status = (parsed as unknown as { extraction_status?: string }).extraction_status;
  if (status === 'PDF_PASSWORD_PROTECTED') {
    const cause = (parsed as unknown as { extraction_status_cause?: string }).extraction_status_cause;
    return {
      ok: false,
      error: `PDF_PASSWORD_PROTECTED${cause ? `: ${cause}` : ''}`,
      passwordProtected: true,
    };
  }
  return { ok: true, extraction: parsed };
};

export interface AutoPersistDeps {
  /** D177: may this IPO's already read documents be read again? Absent: yes (tests, one-off tools). */
  rereadAllowed?: (ipoId: string) => Promise<boolean>;
  /** D177: a named request is done after one finished read (`settleRereadRequest`). */
  settleRereadRequest?: (ipoId: string, targets: string[], completed: string[], reasons: () => Promise<Map<string, string>>) => Promise<void>;
  /** Documents for the IPO. Injected so the whole flow is testable without a DB. */
  loadDocuments: (ipoId: string) => Promise<CandidateDocument[]>;
  loadStates: (
    ipoId: string
  ) => Promise<
    Pick<DocumentFetchStateRow, 'id' | 'docType' | 'documentId' | 'extractedAt' | 'extractorVersion' | 'readSwitches'>[]
  >;
  runExtractor: ExtractorRunner;
  /**
   * W-142: the anchor route. Optional so every existing caller and test is
   * unaffected; when a candidate anchor document is selected and this is not
   * supplied, the document is reported as skipped rather than silently
   * dropped or run through the wrong extractor.
   */
  runAnchorPersist?: (args: {
    ipoId: string;
    companyName: string;
    /** The SELECTED row and its already-verified store path (round-2 MAJOR-1). */
    document: { documentId: string; pdfPath: string };
  }) => Promise<AnchorAutoOutcome>;
  /**
   * Item 9 (OD-90): the corrigendum's suggestion step. Optional like the anchor route: absent,
   * a selected corrigendum is reported as skipped, never run through the filing extractor.
   */
  runCorrigendumSuggestions?: CorrigendumSuggestionRunner;
  persistFiling: typeof persistFilingExtraction;
  persisterDeps: FilingPersisterDeps;
  /**
   * #1298 (§2.9, supervisor order 2026-09-30): runs BEFORE `persistFiling`. When this document is a
   * relaunch filing of a POSTPONED IPO (judged against the values stored before it writes anything),
   * the §2.9 invalidation commits first; the persist then answers the emptied fields. Optional: absent,
   * only the post-persist clear in `writeReceiptAndReopen` runs.
   */
  relaunchClearBeforePersist?: (
    ipoId: string,
    doc: { id: string; type: string },
    extraction: FilingExtraction
  ) => Promise<RelaunchClearSummary | null>;
  /**
   * W-129 review: fallback source for `ipos.issue_size` (rupees) when the
   * `AutoPersistIpo` passed in does not already carry it. Optional — existing
   * callers/tests that omit it simply get no `--issue-size` flag (the
   * python extractor's net_worth_vs_issue_size / unit_matches_magnitude
   * checks then report `passed: None`, never a false pass or fail).
   */
  loadIssueSizeRupees?: (ipoId: string) => Promise<number | null>;
  /**
   * Stamp `documents.extraction_status` + friends. `retryCount`, when given,
   * is written verbatim (MAJOR-A) — the caller has already computed the new
   * value (0 on success, `previous + 1` on failure); this deps function never
   * increments/decrements on its own, so the arithmetic stays in one place
   * (`processPendingFilings`) and is unit-testable without a database.
   */
  setDocumentExtractionState: (args: {
    documentId: string;
    status: ExtractionStatus;
    error?: string | null;
    retryCount?: number;
    /** Round 3 (MAJOR-1): busy-revert-only override, see `ExtractionStatePatchContext.updatedAt`. */
    updatedAt?: Date;
    /**
     * Item 18 slice 1b. The per-page text to store BEFORE this document is
     * marked COMPLETED. Written first and deliberately: the later purge keys on
     * pages-STORED, so the rows must exist before the status that will make the
     * PDF eligible for deletion. Empty or absent is normal - a scanned document
     * has no text - and simply means nothing is stored, which is exactly what
     * tells the purge to leave that PDF alone.
     */
    pageRows?: DocumentPageRow[];
    /**
     * Item 6 (OD-91): every field this document's extraction produced. On
     * COMPLETED it is written as document_field_receipts, and the plan rows
     * this document supersedes for those fields are reopened (spec §2.5) —
     * all in the SAME transaction as the status write.
     */
    receiptFields?: Array<{ tableName: string; rowKey: string; fieldName: string; value?: string | null }>;
    refusedReceipts?: Array<{ tableName: string; rowKey: string | null; fieldName: string | null }>;
    /** OD-358: every field's answer state, kept on COMPLETED only. */
    fieldAnswers?: DocumentFieldAnswers;
    /**
     * A read that saved its values and still ended unpassed. `whole` = every page was read, so a
     * return it did not print is gone; otherwise only a return it refused is.
     */
    savedRead?: { whole: boolean; receiptFields: ReturnReceipt[]; refusedReceipts: ReturnReceipt[] };
  }) => Promise<void>;
  /** Stamp `document_fetch_state.extracted_at` + `extractor_version`. */
  setFetchStateExtracted: (args: {
    stateId: string;
    extractedAt: Date | null;
    extractorVersion: string | null;
    /** OD-302: the field switches on at this read. */
    readSwitches?: string;
  }) => Promise<void>;
  /** J1. */
  invalidateCaches: (slug: string) => Promise<void>;
  /**
   * "Is this document's file actually on disk?" — injected rather than calling
   * `existsSync` inline so the whole service is drivable in a test without a
   * store directory (and without monkeypatching `node:fs`, which the module
   * registry refuses to redefine).
   */
  fileExists?: (path: string) => boolean;
  storeDir?: string;
  version?: string;
  /**
   * MAJOR-1: shared across the whole document cycle. `undefined` = unbounded
   * (existing callers/tests). W-168: this budget is for the four
   * `extract_filing.py` doc types ONLY — the anchor allocation report never
   * draws from it (see `anchorSpawnBudget`).
   */
  spawnBudget?: SpawnBudget;
  /**
   * W-168: the anchor allocation report's OWN cycle-wide spawn budget,
   * separate from `spawnBudget` — a `SpawnBudget` instance
   * `document-cycle.ts` creates once per cycle
   * (`{ remaining: anchorMaxSpawnsPerCycle() }`, default 1) and threads
   * through every `processPendingFilings` call for that cycle, exactly like
   * `spawnBudget`. `undefined` = unbounded (existing callers/tests).
   */
  anchorSpawnBudget?: SpawnBudget;
  /**
   * F3 (S-02 round 6): absolute epoch ms (per `now()`) after which no NEW
   * spawn may start. Checked BEFORE each spawn inside the extract loop —
   * never mid-extraction — so `document-cycle.ts`'s 25-minute extraction cap
   * is honoured PER DOCUMENT within an IPO, not only between IPOs.
   * `undefined` = no deadline (existing callers/tests are unaffected).
   */
  deadlineMs?: number;
  /** Clock used against `deadlineMs`. Defaults to `Date.now`. */
  now?: () => number;
  /**
   * #1247 item 4: `document-cycle.ts`'s reservation split (item 1) can call
   * `processPendingFilings` for the SAME IPO more than once in one cycle (a
   * reads-reservation pre-pass, the fresh pass, a re-read top-up pass) — the
   * anchor allocation report's pending list is NOT phase-filtered like
   * `filingPending` is, so without this flag a pending anchor already tried
   * on an earlier call this cycle would be tried again on every later call
   * for the same IPO. The caller sets this true on every call after the
   * first for a given IPO in a cycle; `undefined`/false = existing behaviour
   * (anchors run every call — direct callers/tests are unaffected).
   */
  skipAnchorPass?: boolean;
  /**
   * #1247 r1 review (MAJOR): a document ATTEMPTED this cycle, whatever the
   * outcome (spawned+persisted, spawned+failed/hard-failure, or spawned+box-
   * busy) — never a document merely CONSIDERED. `document-cycle.ts`'s
   * reservation split (item 1) can offer the same IPO to
   * `processPendingFilings` up to three times this cycle; without this set, a
   * pre-pass re-read that hard-fails (still `isNeverRead` — FAILED, not
   * COMPLETED) would be spawned AGAIN by the fresh pass minutes later, a
   * second OOM on the same 2-vCPU box. Shared, mutable, created ONCE per
   * cycle in `document-cycle.ts` — exactly like `spawnBudget`.
   * `undefined` = unbounded (existing callers/tests are unaffected).
   */
  attemptedDocumentIds?: Set<string>;
}

/** What a saved but unpassed read says about the returns. Unread pages make it partial. */
function savedRead(extraction: unknown, summary: PersistFilingSummary) {
  const unread = (extraction as { unread_pages?: unknown }).unread_pages;
  return {
    whole: !(Array.isArray(unread) && unread.length > 0),
    receiptFields: summary.receipt_fields ?? [],
    refusedReceipts: summary.refused_receipts ?? [],
  };
}

/**
 * The reader version is kept per document type, so a copy of the same type (another exchange's) loses
 * its return receipts too: otherwise an older read of it would count as read by the current reader.
 *
 * A re-read that no longer prints a return must not leave the earlier read's receipt behind: the page
 * shows a stored ROE or RoNW only beside a receipt of it (E-roe-tile-blank). The receipts this read
 * did print are written again right after.
 */
export async function dropReturnReceipts(tx: { execute: (q: any) => Promise<any> }, documentId: string): Promise<void> {
  const { sql } = await import('drizzle-orm');
  await tx.execute(sql`
    DELETE FROM document_field_receipts
    WHERE table_name = 'financial_statements' AND field_name IN ('roe', 'ronw')
      AND document_id IN (
        SELECT d.id FROM documents d JOIN documents r ON r.ipo_id = d.ipo_id AND r.type = d.type
        WHERE r.id = ${documentId}::uuid
      )
  `);
}

type ReceiptKey = { tableName: string; rowKey: string | null; fieldName: string | null };

/** The documents this read judges: the one read, and a copy that is the same file. */
const sameFile = (sql: typeof import('drizzle-orm').sql, documentId: string) => sql`(
  SELECT d.id FROM documents d JOIN documents r ON r.ipo_id = d.ipo_id AND r.type = d.type
  WHERE r.id = ${documentId}::uuid AND (d.id = r.id OR d.sha256 = r.sha256))`;

/** Every copy of this document type of the IPO. */
const sameType = (sql: typeof import('drizzle-orm').sql, documentId: string) => sql`(
  SELECT d.id FROM documents d JOIN documents r ON r.ipo_id = d.ipo_id AND r.type = d.type
  WHERE r.id = ${documentId}::uuid)`;

const keyMatch = (sql: typeof import('drizzle-orm').sql, k: ReceiptKey) => sql`table_name = ${k.tableName}
  ${k.rowKey === null ? sql`` : sql`AND row_key = ${k.rowKey}`}
  ${k.fieldName === null ? sql`` : sql`AND field_name = ${k.fieldName}`}`;

/**
 * A value this read refused must not be offered again with the quote an earlier read filed: its receipts
 * go, from the file this read judged and from any other copy of the type that holds the same figure. A
 * copy that read a different figure keeps it.
 */
export async function dropRefusedReceipts(
  tx: { execute: (q: any) => Promise<any> },
  documentId: string,
  refused: ReadonlyArray<ReceiptKey>
): Promise<void> {
  const { sql } = await import('drizzle-orm');
  for (const k of refused) {
    await tx.execute(sql`
      DELETE FROM document_field_receipts
      WHERE ${keyMatch(sql, k)}
        AND (document_id IN ${sameFile(sql, documentId)}
          OR (document_id IN ${sameType(sql, documentId)}
            AND value IN (SELECT value FROM document_field_receipts
                           WHERE ${keyMatch(sql, k)} AND document_id IN ${sameFile(sql, documentId)})))
    `);
  }
}

/**
 * A quote and page vouch for the LATEST read only. Cleared on the file read, before the read's own
 * receipts are written, so a value dropped by any check, named or not, keeps no proof. Another copy of
 * the type loses a proof only for a figure this file had and the read no longer gives.
 */
export async function clearReceiptProofs(
  tx: { execute: (q: any) => Promise<any> },
  documentId: string,
  read: ReadonlyArray<{ tableName: string; rowKey: string; fieldName: string }>
): Promise<void> {
  const { sql } = await import('drizzle-orm');
  const given = JSON.stringify(read.map((f) => ({ t: f.tableName, r: f.rowKey ?? '', f: f.fieldName })));
  await tx.execute(sql`
    UPDATE document_field_receipts s SET quote = NULL, page = NULL, derived_from = NULL
    FROM document_field_receipts mine
    WHERE mine.document_id IN ${sameFile(sql, documentId)}
      AND s.document_id IN ${sameType(sql, documentId)}
      AND s.table_name = mine.table_name AND s.row_key = mine.row_key AND s.field_name = mine.field_name
      AND s.value IS NOT DISTINCT FROM mine.value
      AND NOT EXISTS (SELECT 1 FROM jsonb_to_recordset(${given}::jsonb) AS g(t text, r text, f text)
                       WHERE g.t = s.table_name AND g.r = s.row_key AND g.f = s.field_name)
  `);
  await tx.execute(sql`
    UPDATE document_field_receipts SET quote = NULL, page = NULL, derived_from = NULL
    WHERE (quote IS NOT NULL OR page IS NOT NULL OR derived_from IS NOT NULL)
      AND document_id IN ${sameFile(sql, documentId)}
  `);
}

/**
 * Item 6 (OD-91): write this document's receipt, then reopen the plan rows it
 * supersedes for the fields in that receipt. Runs inside the COMPLETED
 * transaction (`tx`). A receipt is not provenance: nothing here touches
 * field_sources, so OD-73's identical-value rule is unchanged.
 */
export async function writeReceiptAndReopen(
  tx: { execute: (q: any) => Promise<any> },
  doc: { id: string; ipoId: string; type: string; filingDate: string | Date | null; sha256: string | null },
  receiptFields: ReadonlyArray<{
    tableName: string;
    rowKey: string;
    fieldName: string;
    value?: string | null;
    sourceText?: string | null;
    ocrConfidence?: number | null;
    quote?: string | null;
    page?: number | null;
    derivedFrom?: unknown;
  }>
): Promise<{ reopenedIds: string[]; relaunchCleared?: RelaunchClearSummary | null }> {
  const { sql } = await import('drizzle-orm');
  for (const f of receiptFields) {
    // OD-97: source_text / ocr_confidence say where this document read the value.
    const conf = f.ocrConfidence == null ? null : String(f.ocrConfidence);
    await tx.execute(sql`
      INSERT INTO document_field_receipts (document_id, table_name, row_key, field_name, value, source_text, ocr_confidence, quote, page, derived_from)
      VALUES (${doc.id}::uuid, ${f.tableName}, ${f.rowKey ?? ''}, ${f.fieldName}, ${f.value ?? null},
              ${f.sourceText ?? null}, ${conf}::numeric, ${f.quote ?? null}, ${f.page ?? null}::integer,
              ${f.derivedFrom ? JSON.stringify(f.derivedFrom) : null}::jsonb)
      ON CONFLICT (document_id, table_name, row_key, field_name) DO UPDATE
        SET value = EXCLUDED.value, source_text = EXCLUDED.source_text, ocr_confidence = EXCLUDED.ocr_confidence,
            quote = EXCLUDED.quote, page = EXCLUDED.page, derived_from = EXCLUDED.derived_from
    `);
  }
  // §2.9 + OD-120: on a POSTPONED IPO this document is the relaunch filing; admin values on its
  // document fields are cleared in this same transaction, before the supersession reopen below.
  const { clearAdminValuesForRelaunchFiling } = await import('./relaunch-clear.js');
  const relaunchCleared = await clearAdminValuesForRelaunchFiling(tx, { id: doc.id, ipoId: doc.ipoId, type: doc.type }, receiptFields);
  const { reopenPlanRowsForCompletedDocument } = await import('./plan-supersession.js');
  const filing =
    doc.filingDate == null ? null : doc.filingDate instanceof Date ? doc.filingDate.toISOString().slice(0, 10) : String(doc.filingDate).slice(0, 10);
  const reopened = await reopenPlanRowsForCompletedDocument(
    tx,
    { id: doc.id, ipoId: doc.ipoId, docType: doc.type, filingDate: filing, sha256: doc.sha256 },
    receiptFields
  );
  return { ...reopened, relaunchCleared };
}

/** The real dependency set, wired to the database and the filesystem. */
export function buildAutoPersistDeps(
  redis: ReturnType<typeof getRedisClient> = getRedisClient()
): AutoPersistDeps {
  const documentRepository = new DocumentRepository(db, redis);
  const invalidator = new CacheInvalidator(redis);
  // ONE filing write door (s02-step-ledger-wiring.test.ts): this service must
  // never instantiate its own `IPORepository` — it reuses the one the shared
  // `buildFilingPersistDeps` builder already constructs.
  const persisterDeps = buildFilingPersistDeps(redis);

  return {
    // W-129 review: the smallest read that fits the existing pattern — no new
    // repository, no new DB client — the document-cycle candidate query does
    // not select `ipos.issue_size`, so it is fetched here, once per IPO per call.
    async loadIssueSizeRupees(ipoId) {
      const row = await persisterDeps.ipoRepository.findById(ipoId);
      const raw = (row as { issueSize?: string | number | null } | null)?.issueSize;
      if (raw == null) return null;
      const n = Number(raw);
      return Number.isFinite(n) ? n : null;
    },
    async loadDocuments(ipoId) {
      const rows = withRatiosAdverts(await documentRepository.findByIPO(ipoId));
      // OD-375: rank a third-party hosted copy below every official final document.
      for (const r of rows as { id: string; url?: string | null }[]) if (r.url && isThirdPartySiteUrl(r.url)) noteThirdPartyCopy(r.id);
      return rows.map((r) => ({
        id: (r as { id: string }).id,
        type: (r as { type: string }).type,
        storedType: (r as { storedType?: string }).storedType,
        sha256: (r as { sha256?: string | null }).sha256 ?? null,
        isActive: (r as { isActive?: boolean | null }).isActive ?? null,
        extractionStatus: (r as { extractionStatus?: string | null }).extractionStatus ?? null,
        extractedAt: (r as { extractedAt?: Date | null }).extractedAt ?? null,
        retryCount: (r as { retryCount?: number | null }).retryCount ?? 0,
        updatedAt: (r as { updatedAt?: Date | null }).updatedAt ?? null,
        extractionError: (r as { extractionError?: string | null }).extractionError ?? null,
      }));
    },
    async rereadAllowed(ipoId) {
      if ((await loadRequestedRereads(redis)).has(ipoId)) return true;
      const [row] = await db
        .select({ status: iposTable.status, closeDate: iposTable.closeDate })
        .from(iposTable)
        .where(eq(iposTable.id, ipoId));
      return !!row && inRereadWindow(row, new Date());
    },
    async settleRereadRequest(ipoId, targets, completed, reasons) {
      await settleRereadRequest(redis, ipoId, targets, completed, reasons);
    },
    async loadStates(ipoId) {
      const { DocumentFetchStateRepository } = await import('@ipodhan/shared');
      const store = new DocumentFetchStateRepository(db, redis);
      return store.listForIpo(ipoId);
    },
    runExtractor: defaultExtractorRunner,
    // W-142: the anchor document's own extractor + write door, wired with the
    // SAME persister deps (one IPORepository, one protection filter) the
    // filing door uses — the shape `scripts/persist-filing.ts` already has.
    runAnchorPersist: (args) => runAnchorAutoPersist(args, persisterDeps, redis),
    runCorrigendumSuggestions: buildCorrigendumSuggestionRunner(),
    persistFiling: persistFilingExtraction,
    relaunchClearBeforePersist: (ipoId, doc, extraction) => relaunchClearBeforePersist(db as never, ipoId, doc, extraction, persisterDeps),
    persisterDeps,
    async setDocumentExtractionState({ documentId, status, error, retryCount, updatedAt, pageRows, receiptFields, refusedReceipts, fieldAnswers, savedRead }) {
      // Round 4: the REAL writer. It does not compute the patch itself — it
      // hands `buildExtractionStatePatch` (the ONE pure function every status
      // write goes through) the same args the caller already decided, and
      // applies whatever comes back unchanged. `error` is passed through as
      // given (including `undefined`, which leaves `extraction_error`
      // untouched — see `ExtractionStatePatchContext`); `retry_count` is
      // written verbatim when the caller supplies it (MAJOR-A) — the
      // increment/reset arithmetic lives at the call site (`processPendingFilings`),
      // never here. `updatedAt`, when given, overrides the real "now" —
      // round 3 (MAJOR-1) busy-revert only.
      // Item 18 slice 1b: the text lands BEFORE the status that will one day
      // make this PDF deletable. Order is the whole guarantee - if the insert
      // fails, COMPLETED is never written, so a later purge keyed on
      // pages-stored can never find a document it thinks is safe to delete.
      // onConflictDoNothing because a re-extraction of the same document must
      // not abort on the (document_id, page_number) unique constraint.
      if (status === 'COMPLETED' && pageRows && pageRows.length > 0) {
        await db.insert(documentPagesTable).values(pageRows as never).onConflictDoNothing();
      }
      const patch = buildExtractionStatePatch(status as ExtractionStatus, { error, retryCount, updatedAt }, new Date());
      // Staging incident (2026-09-06): this is a RAW `db.update`, so it never
      // goes through `DocumentRepository`'s own write methods and never hit
      // their `deleteCache(getDocumentsKey(ipoId))` calls — `findByIPO`'s
      // cache-aside listing (1h TTL) kept serving the PRE-write row on the
      // very next cycle, so the gate re-evaluated a stale retryCount/status
      // and re-stamped/re-spawned instead of backing off. EVERY status write
      // (IN_PROGRESS/FAILED/COMPLETED/MANUAL_REVIEW all funnel through this
      // one function) must invalidate that key. Fail-open on a Redis error —
      // a missed invalidation costs one stale read, not the cycle.
      // Item 6 (spec §2.5, OD-91): with a receipt, the status, the receipt and
      // the plan-row reopen commit together (one transaction); every other
      // status write keeps the single UPDATE below.
      const withReceipt = status === 'COMPLETED' && receiptFields !== undefined;
      // #634: a failed attempt (FAILED / MANUAL_REVIEW with a cause) also APPENDS its cause to
      // document_extraction_attempts in the same transaction, so the next attempt's overwrite of
      // `extraction_error` no longer erases it. The attempt number is the row's own retry_count
      // after the write (counted at the IN_PROGRESS stamp), read back with RETURNING.
      const recordsAttempt = buildExtractionAttemptRow(documentId, status as ExtractionStatus, error, 0) !== null;
      let relaunchCleared: RelaunchClearSummary | null = null;
      if (status !== 'COMPLETED') await dropForeignReturns(db as never, documentId, error);
      if (savedRead) {
        await db.transaction(async (tx) => {
          if (savedRead.whole) await dropReturnReceipts(tx as never, documentId);
          await dropRefusedReceipts(tx as never, documentId, refusedReturns(savedRead.refusedReceipts));
          if (savedRead.whole) await writeReturnReceipts(tx as never, documentId, savedRead.receiptFields);
        });
      }
      const rows = recordsAttempt
        ? await writeStatusWithAttempt(db as never, documentId, status as ExtractionStatus, error, patch)
        : withReceipt
        ? await db.transaction(async (tx) => {
            const updated = await tx.update(documentsTable).set(patch as never).where(eq(documentsTable.id, documentId))
              .returning({ ipoId: documentsTable.ipoId, type: documentsTable.type, filingDate: documentsTable.filingDate, sha256: documentsTable.sha256 });
            if (updated[0]) await dropReturnReceipts(tx as never, documentId);
            // Proofs first: the comparison needs this file's earlier receipts, which the delete removes.
            if (updated[0]) await clearReceiptProofs(tx as never, documentId, receiptFields);
            if (updated[0]) await dropRefusedReceipts(tx as never, documentId, refusedReceipts ?? []);
            if (updated[0] && receiptFields.length > 0) {
              const written = await writeReceiptAndReopen(tx as never, { id: documentId, ...updated[0] }, receiptFields);
              relaunchCleared = written.relaunchCleared ?? null;
            }
            return updated;
          })
        : await db
            .update(documentsTable)
            .set(patch as never)
            .where(eq(documentsTable.id, documentId))
            .returning({ ipoId: documentsTable.ipoId });
      const ipoId = rows[0]?.ipoId;
      if (ipoId) {
        try {
          await documentRepository.invalidateForIpo(ipoId);
        } catch (cacheError) {
          logger.warn(
            { documentId, ipoId, error: cacheError instanceof Error ? cacheError.message : String(cacheError) },
            'Could not invalidate documents cache after a status write (non-fatal)'
          );
        }
      }
      // Requirement 8.4: after the commit and non-fatal, so a suggestion failure never loses the read.
      if (ipoId && withReceipt) {
        try {
          // Lazy, as the walk's deps load it: the module pulls the schema in at import time.
          const { recordSuggestionsForDocumentRead } = await import('./newer-document-suggestions.js');
          await recordSuggestionsForDocumentRead(db as never, ipoId, receiptFields);
        } catch (suggestionError) {
          logger.error(
            { documentId, ipoId, error: suggestionError instanceof Error ? suggestionError.message : String(suggestionError), cause: (suggestionError as { cause?: { message?: string } })?.cause?.message },
            'Could not record admin suggestions for a document read (non-fatal; the walk retries held fields)'
          );
        }
      }
      // OD-358: after the commit, so a failure here can never undo a completed read.
      if (ipoId && status === 'COMPLETED' && fieldAnswers) {
        try {
          const record = { ...fieldAnswers, readAt: sql`now()` };
          await db
            .insert(documentFieldStatesTable)
            .values({ documentId, ...record })
            .onConflictDoUpdate({ target: documentFieldStatesTable.documentId, set: record });
        } catch (error) {
          const cause = (error as { cause?: { message?: string; code?: string } }).cause;
          logger.error(
            { event: 'field-answers-write-failed', documentId, ipoId, error: (error as Error).message, cause: cause?.message, code: cause?.code },
            'Could not keep the reader answers for this document'
          );
        }
      }
      // OD-120: the ONE alert for a relaunch clear goes out AFTER commit (a rolled-back clear alerts nothing).
      if (relaunchCleared && relaunchCleared.cleared.length > 0) {
        const { sendRelaunchClearedAlert } = await import('./admin-alerts.js');
        await sendRelaunchClearedAlert(relaunchCleared);
        try {
          await invalidator.invalidateAfterScrape('ALL', [relaunchCleared.slug]);
        } catch (cacheError) {
          logger.warn({ slug: relaunchCleared.slug, error: cacheError instanceof Error ? cacheError.message : String(cacheError) }, 'Could not drop caches after a relaunch clear (non-fatal)');
        }
      }
    },
    async setFetchStateExtracted({ stateId, extractedAt, extractorVersion, readSwitches }) {
      const { DocumentFetchStateRepository } = await import('@ipodhan/shared');
      const store = new DocumentFetchStateRepository(db, redis);
      await store.update(stateId, { extractedAt, extractorVersion, readSwitches });
    },
    async invalidateCaches(slug) {
      await invalidator.invalidateAfterScrape('ALL', slug ? [slug] : []);
    },
  };
}

/**
 * Transition 3 vs 5: a FAILED write (extractor / persist / W-45 disagreement)
 * becomes MANUAL_REVIEW instead when the retryCount already stamped at
 * IN_PROGRESS (transition 1) has reached `MAX_EXTRACTION_ATTEMPTS`. One
 * function so all three failure sites in `processPendingFilings` decide the
 * same way.
 *
 * #583: every failure kind counts and every kind is blocked at the limit (no
 * unbounded retry). The block records `kind` and the last cause
 * (`buildBlockedMarker`) so the parked row still says why it was parked.
 */
export function classifyFailure(
  retryCountAtStamp: number,
  version: string,
  rawError: string,
  opts: { kind?: string; sha256?: string | null; logContext?: Record<string, unknown> } = {}
): { status: 'FAILED' | 'MANUAL_REVIEW'; error: string; parked?: boolean } {
  if (retryCountAtStamp >= MAX_EXTRACTION_ATTEMPTS) {
    return { status: 'MANUAL_REVIEW', error: buildBlockedMarker(version, opts.kind ?? 'deterministic', rawError) };
  }
  // #959 round 3: an unfinished ending that reaches its count cap is parked NOW (FAILED + BLOCKED),
  // so the next pass spends 0 reads on it.
  const unfinished = unfinishedReadExhausted(rawError);
  if (unfinished?.exhausted) {
    logger.warn(
      { ...opts.logContext, count: unfinished.count, cause: unfinished.cause, cap: unfinished.cap, version },
      'Unfinished extraction parked (#959: count cap reached; waits for a new extractor version or new bytes)'
    );
    return { status: 'FAILED', error: unfinishedExhaustedError(rawError, version, opts.sha256, unfinished), parked: true };
  }
  // #959: the version goes ON the row, so the gate re-reads these bytes only
  // when the extractor changes — never on a timer.
  return { status: 'FAILED', error: withFailedVersion(rawError, version, opts.sha256) };
}

/**
 * One anchor document, from extraction to an honest `extraction_status` (W-142).
 *
 * THE OUTCOME MAP — the whole point of this function. Before it, the only two
 * outcomes an anchor document could have were "a human ran the CLI" and
 * "PENDING forever", so nothing had to be classified. Automatically, every
 * outcome must land somewhere a later cycle (and a human reading the row) can
 * act on:
 *
 *   persisted            -> COMPLETED, retry counter reset, fetch state stamped
 *   garbled-name floor   -> MANUAL_REVIEW **with the persister's own reason**
 *   all-blank names      -> MANUAL_REVIEW (same class: the name column failed)
 *   empty pages (W-139)  -> MANUAL_REVIEW, "no text and OCR heuristic did not fire"
 *   memory ceiling / OOM -> FAILED via the W-137 hard-failure marker (>=24h
 *                           re-read at the next pass up to its count cap, #959)
 *   anything else        -> FAILED, re-read only on a new extractor version or new bytes (#959)
 *
 * H3 (the anchor step) is recorded at the same sites the other doc types
 * record theirs: the success row is written by `anchor-persister.ts` itself on
 * the applied path, and every refusal writes an H3 with the reason here, so a
 * blocked anchor is visible in the ledger instead of being invisible.
 */
async function runAnchorDocument(
  ipo: AutoPersistIpo,
  doc: CandidateDocument,
  deps: AutoPersistDeps,
  ctx: {
    /** The store path `selectPendingFilings` already proved exists for THIS row. */
    pdfPath: string;
    version: string;
    result: AutoPersistResult;
    retryCountAtStamp: number;
    previousRetryCount: number;
    /** W-178c round 2: the row's status BEFORE this attempt's IN_PROGRESS
     * stamp — restored verbatim on a busy-box revert. */
    previousStatus: ExtractionStatus;
    /** Round 3 (MAJOR-1): the row's `updatedAt` BEFORE this attempt's
     * IN_PROGRESS stamp — restored verbatim on a busy-box revert so the
     * backoff clock (`documentExtractionBlocked`) does not advance on a skip. */
    previousUpdatedAt?: Date | null;
    /** #959: set when the stamp recorded an interruption; the busy revert restores this error. */
    previousError?: string | null;
    stateId?: string;
  }
): Promise<{ persisted: boolean; busy?: boolean }> {
  const { version, result, retryCountAtStamp } = ctx;

  if (!deps.runAnchorPersist) {
    result.skipped.push(`${ANCHOR_DOC_TYPE}: no anchor runner wired into these deps`);
    return { persisted: false };
  }

  let outcome: AnchorAutoOutcome;
  try {
    outcome = await deps.runAnchorPersist({
      ipoId: ipo.id,
      companyName: ipo.companyName ?? '',
      // MAJOR-1: pin the SELECTED row + its verified file. The scrape must not
      // re-select the newest anchor row (a second active row would be stamped
      // COMPLETED without having been extracted) and must not download.
      document: { documentId: doc.id, pdfPath: ctx.pdfPath },
    });
  } catch (error) {
    outcome = {
      kind: 'failed',
      reason: `anchor: ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  // #648: every kind that can carry a summary can carry this counter — the
  // consolidation-and-marker step runs before the persister's own refusal
  // gates, so a marker-write failure is not limited to the 'persisted' kind.
  if ('summary' in outcome && outcome.summary?.markerWriteFailed) {
    result.markerWriteFailed += outcome.summary.markerWriteFailed;
  }

  if (outcome.kind === 'persisted') {
    result.extracted++;
    result.persisted++;
    result.anchorsPersisted++;
    (result.completedDocumentIds ??= []).push(doc.id);
    await deps
      .setDocumentExtractionState({ documentId: doc.id, status: 'COMPLETED', error: null, retryCount: 0 })
      .catch(logStatusWriteFailure(doc.id, 'COMPLETED'));
    if (ctx.stateId) {
      await deps
        .setFetchStateExtracted({
          stateId: ctx.stateId,
          extractedAt: new Date(),
          extractorVersion: version,
          readSwitches: switchesReadWith(ANCHOR_DOC_TYPE),
        })
        .catch(() => undefined);
    }
    // MINOR-2: a blank-name row is KEPT in the write with its shares and amount,
    // not a refusal — the rest of the letter is real, checked data and publishing
    // it is right. But a silent COMPLETED would hide the fact that some names are
    // blank, so the count is logged here and is already carried in the H3 evidence
    // `anchor-persister.ts` writes on the applied path.
    if (outcome.summary.skippedBlankNames > 0) {
      logger.warn(
        {
          ipoId: ipo.id,
          company: ipo.companyName,
          skippedBlankNames: outcome.summary.skippedBlankNames,
          investorsWritten: outcome.summary.investorsWritten,
        },
        'Anchor report persisted with some investor names left blank — see the H3 evidence (W-142)'
      );
    }
    logger.info(
      {
        ipoId: ipo.id,
        company: ipo.companyName,
        investors: outcome.summary.investorsWritten,
        skippedBlankNames: outcome.summary.skippedBlankNames,
      },
      'Anchor allocation report extracted and persisted automatically (W-142)'
    );
    return { persisted: true };
  }

  // W-178c round 2: box busy is NOT a failure — revert to the row's EXACT
  // pre-attempt state (status, retryCount, error, AND updatedAt untouched —
  // round 3 MAJOR-1 added updatedAt to the restore, since the backoff gate
  // anchors on it), same shape as the filing-loop busy branch above, and
  // refund both the shared and anchor-specific spawn budgets this attempt
  // consumed.
  if (outcome.kind === 'busy') {
    result.skipped.push(`${ANCHOR_DOC_TYPE}: another extractor holds the box lock (W-178c)`);
    logger.warn({ ipoId: ipo.id }, 'extractor skipped this cycle: another extractor holds the box lock (W-178c)');
    result.spawned--;
    result.anchorsSpawned--;
    if (deps.anchorSpawnBudget) deps.anchorSpawnBudget.remaining++;
    await deps
      .setDocumentExtractionState({
        documentId: doc.id,
        status: ctx.previousStatus,
        retryCount: ctx.previousRetryCount,
        ...(ctx.previousUpdatedAt ? { updatedAt: ctx.previousUpdatedAt } : {}),
        ...(ctx.previousError !== undefined ? { error: ctx.previousError } : {}),
      })
      .catch(logStatusWriteFailure(doc.id, ctx.previousStatus));
    // Round 3 (MINOR-4): the filing-loop busy branch restores `doc.retryCount`
    // in-place so a later re-read of this same object in the SAME cycle sees
    // the pre-attempt value, not the in-flight IN_PROGRESS stamp — the anchor
    // branch must do the same.
    doc.retryCount = ctx.previousRetryCount;
    if (ctx.previousError !== undefined) doc.extractionError = ctx.previousError;
    return { persisted: false, busy: true };
  }

  result.failed++;

  // MANUAL_REVIEW: a scan-quality problem no retry fixes. Written with the
  // REASON, and with the retry count, so the row says why a human is needed.
  if (outcome.kind === 'manual_review') {
    // MINOR-1: the version goes ON the row. Without it
    // `documentExtractionBlocked` treats this as an operator-parked row and
    // never revives it, not even after an extractor bump.
    const parked = withBlockedVersion(outcome.reason, version);
    logger.warn(
      { ipoId: ipo.id, reason: outcome.reason, version },
      'Anchor allocation report needs a human — recorded MANUAL_REVIEW with the reason (W-142)'
    );
    result.anchorsManualReview++;
    await deps
      .setDocumentExtractionState({
        documentId: doc.id,
        status: 'MANUAL_REVIEW',
        error: parked,
        retryCount: retryCountAtStamp,
      })
      .catch(logStatusWriteFailure(doc.id, 'MANUAL_REVIEW'));
    await recordLiveStep(ipo.id, 'H3', {
      status: 'BLOCKED',
      source: ANCHOR_DOC_TYPE,
      error: parked,
    }).catch(() => undefined);
    return { persisted: false };
  }

  // W-137: an OOM-killed / memory-ceiling sidecar carries the incrementing
  // hard-failure marker, so the SECOND such failure on this document widens
  // its backoff to >= 24h instead of retrying it every cycle.
  //
  // W-168: a DETERMINISTIC parser refusal (`outcome.deterministic`, i.e.
  // `AnchorScrapeFailureKind === 'parse_failed'`) takes a SEPARATE path —
  // MANUAL_REVIEW after the 2nd identical failure on the same file, never
  // the ordinary 10-attempt backoff (which would just retry the same
  // unparseable letter for up to 10 cycles first). Timeout/OOM/network
  // failures are NOT `outcome.deterministic` and keep their existing paths.
  let classified: { status: 'FAILED' | 'MANUAL_REVIEW'; error: string; parked?: boolean };
  if (outcome.kind === 'hard_failure') {
    const rawError = markHardFailure(doc.extractionError, outcome.reason, version, doc.sha256);
    classified = classifyFailure(retryCountAtStamp, version, rawError, {
      kind: 'hard',
      sha256: doc.sha256,
      logContext: { ipoId: ipo.id, documentId: doc.id, docType: ANCHOR_DOC_TYPE },
    });
  } else if (outcome.deterministic) {
    classified = classifyDeterministicAnchorParseFailure(
      outcome.sourceKind ?? 'parse_failed',
      outcome.reason,
      doc.sha256,
      doc.extractionError,
      version
    );
  } else if (outcome.kind === 'failed' && outcome.transientKind === 'sidecar_timeout') {
    const rawError = markUnfinished(SIDECAR_TIMEOUT_MARKER, doc.extractionError, outcome.reason, version, doc.sha256);
    classified = classifyFailure(retryCountAtStamp, version, rawError, {
      kind: `transient:${outcome.transientKind}`,
      sha256: doc.sha256,
      logContext: { ipoId: ipo.id, documentId: doc.id, docType: ANCHOR_DOC_TYPE },
    });
  } else {
    classified = classifyFailure(retryCountAtStamp, version, outcome.reason, {
      kind:
        outcome.kind === 'failed' && outcome.transientKind
          ? `transient:${outcome.transientKind}`
          : 'deterministic',
      sha256: doc.sha256,
    });
  }
  if (classified.status === 'MANUAL_REVIEW') result.anchorsManualReview++;
  else result.anchorsFailed++;
  logger.error(
    {
      ipoId: ipo.id,
      reason: outcome.reason,
      hardFailure: outcome.kind === 'hard_failure',
      deterministic: outcome.kind === 'failed' && outcome.deterministic === true,
      transientKind: outcome.kind === 'failed' ? outcome.transientKind : undefined,
      retryCount: retryCountAtStamp,
      status: classified.status,
    },
    classified.status !== 'MANUAL_REVIEW'
      ? outcome.kind === 'failed' && outcome.transientKind === 'sidecar_timeout' && !classified.parked
        ? 'Anchor allocation report ran out of time — recorded FAILED; re-read at the next data-job pass, up to the unfinished-read cap'
        : `Anchor allocation report failed (non-fatal) — recorded FAILED; ${WAITS_FOR_TRIGGER}`
      : outcome.kind === 'failed' && outcome.deterministic === true
        ? 'Anchor allocation report failed the same deterministic way twice — recorded MANUAL_REVIEW (W-168)'
        : `Anchor allocation report failed for the ${MAX_EXTRACTION_ATTEMPTS}th time — blocked until EXTRACTOR_VERSION changes (kind and last cause kept in extraction_error)`
  );
  await deps
    .setDocumentExtractionState({
      documentId: doc.id,
      status: classified.status,
      error: classified.error.slice(0, 1000),
      ...(classified.status === 'MANUAL_REVIEW' ? { retryCount: retryCountAtStamp } : {}),
    })
    .catch(logStatusWriteFailure(doc.id, classified.status));
  await recordLiveStep(ipo.id, 'H3', {
    // #959: a parked unfinished read is BLOCKED too - it waits for a new version or new bytes.
    status: classified.status === 'MANUAL_REVIEW' || classified.parked ? 'BLOCKED' : 'FAILED',
    source: ANCHOR_DOC_TYPE,
    error: classified.error.slice(0, 1000),
  }).catch(() => undefined);
  return { persisted: false };
}

/**
 * Item 9 (OD-90): read each selected CORRIGENDUM once and record its suggestions for admin
 * review. Draws on no spawn budget (a corrigendum is a few pages, and exists because a published
 * number is wrong, section 2.5.5) and writes NO field. Runs for SME and MAINBOARD alike: the
 * SME extraction gate (D-15) is about an extractor writing values, and this step writes none.
 */
async function runCorrigendumPass(
  ipo: AutoPersistIpo,
  corrigendumPending: CandidateDocument[],
  deps: AutoPersistDeps,
  result: AutoPersistResult
): Promise<void> {
  for (const doc of corrigendumPending) {
    if (!deps.runCorrigendumSuggestions) {
      result.skipped.push(`${CORRIGENDUM_DOC_TYPE}: no corrigendum reader wired into these deps`);
      continue;
    }
    const pdfPath = documentPath(ipo.id, storeType(doc), doc.sha256 as string, deps.storeDir ?? getStoreDir());
    // #1247 r1 review (MINOR-3): attempted now — a busy box below leaves the
    // row PENDING (never marked), so without this it would be re-read again
    // by a later call this same cycle, up to 3x with the reservation split.
    deps.attemptedDocumentIds?.add(doc.id);
    try {
      const rec = await deps.runCorrigendumSuggestions({ ipoId: ipo.id, documentId: doc.id, pdfPath });
      result.corrigendaRead++;
      result.corrigendumSuggestions += rec.inserted;
      await deps.setDocumentExtractionState({ documentId: doc.id, status: 'COMPLETED', error: null, retryCount: 0 });
      logger.info(
        { ipoId: ipo.id, documentId: doc.id, parsed: rec.parsed, inserted: rec.inserted, duplicates: rec.duplicates },
        '[OD-90] corrigendum read: suggestions recorded for admin review'
      );
    } catch (error) {
      // #151 round 3 (W-178c): a busy box is not a failure of this corrigendum. Leave the row
      // exactly as it was (no FAILED, no retry count, no stamp) and end the pass for this cycle,
      // the same as the filing loop's busy branch: every remaining reader would wait and hit the
      // same lock.
      if (isCorrigendumReaderBusy(error)) {
        result.skipped = [...result.skipped, `${CORRIGENDUM_DOC_TYPE}: another extractor holds the box lock (W-178c)`];
        logger.warn({ ipoId: ipo.id, documentId: doc.id }, 'box busy: ending the corrigendum pass for this cycle (W-178c)');
        result.boxBusy = true;
        break;
      }
      const cause = error instanceof Error ? error.message : String(error);
      result.failed++;
      try {
        await deps.setDocumentExtractionState({
          documentId: doc.id,
          status: 'FAILED',
          // #959: read once per document; the version tag lets the gate hold it until the build changes.
          error: withFailedVersion(`corrigendum_read_failed: ${cause}`, deps.version ?? EXTRACTOR_VERSION, doc.sha256),
          retryCount: (doc.retryCount ?? 0) + 1,
        });
      } catch (writeError) {
        logStatusWriteFailure(doc.id, 'FAILED')(writeError);
      }
      logger.warn({ ipoId: ipo.id, documentId: doc.id, cause }, '[OD-90] corrigendum read failed');
    }
  }
}

/**
 * D177: an IPO outside the re-read window keeps its already read documents as they are (not read, not
 * stamped), on every path. One fetch-state row holds the reader version of all documents of a type, so the
 * held types are returned too: a first read of that type must not stamp the row. First reads are untouched, and so is a W-45 pair, which is read both or
 * neither (OD-155): dropping its read half would hold back the new half.
 */
async function withoutRereadsOutsideWindow(
  ipoId: string,
  pending: CandidateDocument[],
  docs: CandidateDocument[],
  deps: AutoPersistDeps,
  result: AutoPersistResult
): Promise<{ pending: CandidateDocument[]; heldTypes: Set<string> }> {
  const unheld = { pending, heldTypes: new Set<string>() };
  if (!deps.rereadAllowed) return unheld;
  const pair = w45PairGroup(docs);
  const paired = new Set([...pair.changed, ...pair.counterparts]);
  const isReread = (d: CandidateDocument) => !isNeverRead(d) && !paired.has(d.id);
  // All read copies, not only the pending ones: a copy whose file was purged is held on its old version too.
  const readCopies = docs.filter(isReread);
  if (pending.length === 0 || readCopies.length === 0) return unheld;
  let allowed = false;
  try {
    allowed = await deps.rereadAllowed(ipoId);
  } catch (error) {
    logger.warn(
      { ipoId, cause: error instanceof Error ? error.message : String(error) },
      'Re-read window could not be checked: re-reads are left for a later run, first reads continue'
    );
  }
  if (allowed) return unheld;
  result.rereadsOutsideWindow = pending.filter(isReread).length;
  return { pending: pending.filter((d) => !isReread(d)), heldTypes: new Set(readCopies.map((d) => String(d.type))) };
}

/**
 * Extract and persist every outstanding filing for ONE IPO.
 *
 * Returns a summary; never throws. The caller (the document cycle) treats this
 * as a best-effort post-write side effect (`non-fatal-side-effects.md`).
 */
export async function processPendingFilings(
  ipo: AutoPersistIpo,
  deps: AutoPersistDeps
): Promise<AutoPersistResult> {
  const result = await readPendingFilings(ipo, deps);
  await settleNamedReread(ipo.id, result, deps);
  return result;
}

async function settleNamedReread(ipoId: string, result: AutoPersistResult, deps: AutoPersistDeps): Promise<void> {
  const awaitingFile = result.rereadAwaitingFile ?? [];
  const targets = [...(result.rereadTargets ?? []), ...awaitingFile];
  const completed = result.completedDocumentIds ?? [];
  if (!deps.settleRereadRequest || (targets.length === 0 && completed.length === 0)) return;
  try {
    await deps.settleRereadRequest(ipoId, targets, completed, async () =>
      new Map([
        ...(await deps.loadDocuments(ipoId)).flatMap((d) => (d.extractionError ? [[d.id, d.extractionError] as [string, string]] : [])),
        ...awaitingFile.map((id) => [id, 'no stored file yet'] as [string, string]),
      ])
    );
  } catch (error) {
    logger.warn(
      { ipoId, cause: error instanceof Error ? error.message : String(error) },
      'Named re-read request could not be updated (non-fatal): it stays and expires on its own'
    );
  }
}

async function readPendingFilings(
  ipo: AutoPersistIpo,
  deps: AutoPersistDeps
): Promise<AutoPersistResult> {
  const version = deps.version ?? EXTRACTOR_VERSION;
  const result: AutoPersistResult = {
    ipoId: ipo.id,
    considered: 0,
    extracted: 0,
    persisted: 0,
    failed: 0,
    skipped: [],
    spawned: 0,
    skippedBudget: 0,
    anchorsConsidered: 0,
    anchorsSpawned: 0,
    anchorsPersisted: 0,
    anchorsManualReview: 0,
    anchorsFailed: 0,
    corrigendaRead: 0,
    corrigendumSuggestions: 0,
    markerWriteFailed: 0,
  };

  // D-15: automatic extract+persist ran ONLY for MAINBOARD IPOs until the SME
  // walk passed in production (W-128 financials exact, W-129 plausibility with
  // issue-size wiring, W-130 subscription, W-132 anchors — Qualiance
  // International, 2026-09-04). The lift is flag-controlled
  // (`ENABLE_SME_FILING_AUTO_PERSIST`, default OFF): with the flag off, an SME
  // candidate still spawns no python, persists nothing, and gets one E1
  // ledger row explaining why, instead of silently being treated like a
  // MAINBOARD row. With the flag on, it falls through to the same code below
  // that already handles it (the `sme` bool + `issueSizeRupees` resolution
  // just past the budget gate) — same write door, same W-45/W-129 gates, no
  // second path. Checked before the spawn-budget gate (below) so an
  // SME IPO never consumes cycle-wide spawn budget either, while the flag is off.
  if (String(ipo.segment ?? '').toUpperCase() === 'SME' && !smeAutoPersistEnabled()) {
    // Item 9 (OD-90): corrigenda are still read for an SME — suggestions only, no write.
    // Only when a reader is wired: without one this branch still loads nothing (D-15).
    if (deps.runCorrigendumSuggestions) try {
      const smeDocs = await deps.loadDocuments(ipo.id);
      const smeStates = await deps.loadStates(ipo.id);
      const { pending: smePending } = selectPendingFilings(ipo.id, smeDocs, smeStates, {
        storeDir: deps.storeDir,
        version,
        fileExists: deps.fileExists,
      });
      await runCorrigendumPass(ipo, smePending.filter((d) => d.type === CORRIGENDUM_DOC_TYPE), deps, result);
    } catch (error) {
      logger.warn(
        { ipoId: ipo.id, error: error instanceof Error ? error.message : String(error) },
        'Could not run the corrigendum pass for an SME IPO (non-fatal)'
      );
    }
    try {
      await writeSteps(ipo.id, [
        {
          stepId: 'E1',
          status: 'NOT_AVAILABLE_YET',
          evidence: { reason: 'sme_not_validated' },
        },
      ]);
    } catch (error) {
      logger.warn(
        { ipoId: ipo.id, error: error instanceof Error ? error.message : String(error) },
        'Could not record sme_not_validated E1 ledger row (non-fatal)'
      );
    }
    return result;
  }

  // F5 (S-02 round 6): the budget is a CYCLE-wide counter (MAJOR-1) — once it
  // is spent, every remaining candidate IPO is guaranteed to be all-skipped-
  // budget regardless of what documents it has. Loading documents + fetch
  // states for it first was pure waste (two DB round trips per candidate,
  // every cycle, for data that gets thrown away unread). Check BEFORE any
  // read.
  // W-168: the filing budget alone being spent no longer skips this IPO's
  // load — the anchor report has its OWN budget now and must still get a
  // chance to run. Only skip the load when EVERY budget that is actually
  // configured for this call is exhausted; an unconfigured (`undefined`)
  // budget is unbounded and never counts as "exhausted" here.
  const filingBudgetExhausted = deps.spawnBudget !== undefined && deps.spawnBudget.remaining <= 0;
  const anchorBudgetAvailable = deps.anchorSpawnBudget === undefined || deps.anchorSpawnBudget.remaining > 0;
  if (filingBudgetExhausted && !anchorBudgetAvailable) {
    logger.info(
      { ipoId: ipo.id },
      'Spawn budget already exhausted this cycle — skipping document load for this IPO (non-fatal)'
    );
    return result;
  }

  let docs: CandidateDocument[];
  let states: Awaited<ReturnType<AutoPersistDeps['loadStates']>>;
  try {
    docs = await deps.loadDocuments(ipo.id);
    states = await deps.loadStates(ipo.id);
  } catch (error) {
    logger.error(
      { ipoId: ipo.id, error: error instanceof Error ? error.message : String(error) },
      'Could not load documents for auto-persist (non-fatal)'
    );
    return result;
  }

  const { pending: selected, skipped, parked, awaitingFile } = selectPendingFilings(ipo.id, docs, states, {
    storeDir: deps.storeDir,
    version,
    fileExists: deps.fileExists,
  });
  const { pending, heldTypes } = await withoutRereadsOutsideWindow(ipo.id, selected, docs, deps, result);
  result.considered = docs.length;
  result.skipped = skipped;
  const targets = pending.filter((d) => !isNeverRead(d) && d.type !== CORRIGENDUM_DOC_TYPE).map((d) => d.id);
  if (targets.length > 0) result.rereadTargets = targets;
  if (awaitingFile.length > 0) result.rereadAwaitingFile = awaitingFile;
  await parkExhaustedUnfinishedReads(ipo.id, parked, deps, version);

  // W-168: the anchor allocation report is split OUT of the filing pending
  // list here, before either budget is applied — it never draws from the
  // filing spawn budget, and a filing document never waits behind an anchor.
  // #1247 r1 review (MAJOR/MINOR-3): a document already ATTEMPTED earlier
  // this cycle (any outcome — success, failure, hard failure, box-busy) is
  // never offered again, whatever pass or call re-selects it. Applied here,
  // before the type split, so it covers filing, anchor AND corrigendum
  // documents alike.
  const notAlreadyAttempted = (d: CandidateDocument) => !deps.attemptedDocumentIds?.has(d.id);
  const corrigendumPending = pending.filter((d) => d.type === CORRIGENDUM_DOC_TYPE && notAlreadyAttempted(d));
  const filingPending = pending.filter(
    (d) => d.type !== ANCHOR_DOC_TYPE && d.type !== CORRIGENDUM_DOC_TYPE && notAlreadyAttempted(d)
  );
  // #1247 item 4: `skipAnchorPass` (set by the caller on every call after the
  // first for a given IPO this cycle) treats the anchor list as empty here —
  // not just budgeted to zero later — so `anchorsConsidered` also reads 0 on
  // a repeat call, instead of re-reporting the same pending anchor as
  // "considered" on every one of this IPO's calls this cycle.
  // OD-155 round 2: a W-45 pair is read BOTH or NEITHER. A counterpart readmitted on the changed side's
  // bytes is only safe if the changed side is extracted in the same run (else the lone old file is
  // persisted unchecked and the pair can never be re-checked). Keep the pair together here, and
  // again after the spawn-budget slice and after extraction.
  const pairGroupIds = (() => {
    const g = w45PairGroup(docs);
    return new Set([...g.changed, ...g.counterparts]);
  })();
  const pairChangedIds = w45PairGroup(docs).changed;
  const pairMembersIn = (list: CandidateDocument[]) => list.filter((d) => pairGroupIds.has(d.id));
  const pairComplete = (list: CandidateDocument[]) => {
    const m = pairMembersIn(list);
    return m.some((d) => d.type === 'PRICE_BAND_AD') && m.some((d) => d.type === 'RHP');
  };
  if (pairMembersIn(filingPending).length > 0 && !pairComplete(filingPending)) {
    for (let i = filingPending.length - 1; i >= 0; i--) {
      if (pairGroupIds.has(filingPending[i].id)) {
        result.skipped = [...result.skipped, `${filingPending[i].type}: W-45 pair partner not readable this run — pair held together (OD-155)`];
        filingPending.splice(i, 1);
      }
    }
  }
  const anchorPending = deps.skipAnchorPass
    ? []
    : pending.filter((d) => d.type === ANCHOR_DOC_TYPE && notAlreadyAttempted(d));
  result.anchorsConsidered = anchorPending.length;

  // Item 9 (OD-90): the corrigendum pass. Runs first and draws on no spawn budget.
  await runCorrigendumPass(ipo, corrigendumPending, deps, result);

  // MAJOR-1: apply the cross-cycle spawn budget BEFORE extracting anything.
  // Docs beyond the remaining budget are left PENDING (untouched) and reported
  // as skipped_budget — they are simply next cycle's (or a later IPO's, since
  // the same counter is shared) work, exactly like the wall-clock budget in
  // `runDocumentCycle` already treats unprocessed IPOs.
  // #771 round 3 review (MAJOR): never-read documents first; a version
  // re-read never takes a slot a never-read document could use this cycle.
  const phase = deps.spawnBudget?.phase;
  const freshPending = filingPending.filter((d) => isNeverRead(d));
  let rereadPending = filingPending.filter((d) => !isNeverRead(d)).sort((a, b) => rereadRank(a) - rereadRank(b));
  if (deps.spawnBudget?.finalsOnly) {
    // A due price-band ad comes with its RHP: only one call holding both runs the W-45 agreement check.
    const hasRhp = rereadPending.some((d) => d.type === 'RHP');
    rereadPending = rereadPending.filter((d) => rereadRank(d) < 2 || (hasRhp && d.type === 'PRICE_BAND_AD'));
  }
  let filingOrdered = [...freshPending, ...rereadPending];
  if (phase === 'fresh') {
    filingOrdered = freshPending;
    result.rereadsDeferred = rereadPending.length;
  } else if (phase === 'rereads') {
    filingOrdered = rereadPending;
  }
  let filingBudgeted = filingOrdered;
  if (deps.spawnBudget) {
    let allowed = Math.max(0, deps.spawnBudget.remaining);
    // A due RHP and its ad stay in one call, else the W-45 agreement check never sees both.
    const cutsPair = filingOrdered[allowed - 1]?.type === 'RHP' && filingOrdered[allowed]?.type === 'PRICE_BAND_AD';
    if (phase === 'rereads' && cutsPair && (deps.spawnBudget.pairOverdraw ?? 0) > 0) allowed += 1;
    if (filingOrdered.length > allowed) {
      filingBudgeted = filingOrdered.slice(0, allowed);
      result.skippedBudget = filingOrdered.length - allowed;
      result.skipped = [
        ...result.skipped,
        `${result.skippedBudget} document(s) left PENDING — spawn budget exhausted this cycle`,
      ];
    }
  }

  if (pairMembersIn(filingBudgeted).length > 0 && !pairComplete(filingBudgeted)) {
    filingBudgeted = filingBudgeted.filter((d) => !pairGroupIds.has(d.id));
    result.skipped = [...result.skipped, 'W-45 pair not fully inside the spawn budget — both left PENDING (OD-155)'];
  }

  // W-168: the anchor report's OWN budget, never the filing one above.
  let anchorBudgeted = anchorPending;
  if (deps.anchorSpawnBudget) {
    const allowed = Math.max(0, deps.anchorSpawnBudget.remaining);
    if (anchorPending.length > allowed) {
      anchorBudgeted = anchorPending.slice(0, allowed);
      const anchorSkippedBudget = anchorPending.length - allowed;
      result.skipped = [
        ...result.skipped,
        `${anchorSkippedBudget} anchor document(s) left PENDING — anchor spawn budget exhausted this cycle`,
      ];
    }
  }

  if (filingBudgeted.length === 0 && anchorBudgeted.length === 0) return result;
  const pendingForThisCall = filingBudgeted;

  const stateIdByDocType = new Map(states.map((s) => [s.docType, s.id]));
  const sme = String(ipo.segment ?? '').toUpperCase() === 'SME';
  const extractions: Array<{ doc: CandidateDocument; extraction: FilingExtraction }> = [];
  const pairPrior = new Map<string, { status: ExtractionStatus; error: string | null; retryCount: number; updatedAt: Date | null }>();

  // W-129 review: the same issue size backs every document extracted for this
  // IPO this call, so it is resolved ONCE here rather than per document. The
  // candidate object wins when it already carries `issueSize` (cheapest —
  // zero extra reads); otherwise fall back to the injected repository read.
  // Any failure here is non-fatal — extraction proceeds with no issue size,
  // which the extractor treats as "not evaluated", never a false pass/fail.
  let issueSizeRupees: number | null = ipo.issueSize ?? null;
  if (issueSizeRupees == null && deps.loadIssueSizeRupees) {
    try {
      issueSizeRupees = await deps.loadIssueSizeRupees(ipo.id);
    } catch (error) {
      logger.warn(
        { ipoId: ipo.id, error: error instanceof Error ? error.message : String(error) },
        'Could not load issue size for plausibility checks (non-fatal) — extracting without it'
      );
    }
  }

  // J1 runs whenever ANYTHING was written this call — including an anchor
  // report, which persists inside the extract loop below rather than in the
  // filing persist loop. Hoisted (and the J1 block factored into `finish`)
  // so an anchor-only run still invalidates the IPO's caches (W-142).
  let anyPersisted = false;

  const finish = async (): Promise<AutoPersistResult> => {
    if (!anyPersisted) return result;
    try {
      await deps.invalidateCaches(ipo.slug ?? '');
      await recordLiveStep(ipo.id, 'J1', {
        source: 'FILING_AUTO_PERSIST',
        evidence: { slug: ipo.slug ?? null, documents: result.persisted },
      });
    } catch (error) {
      logger.warn(
        { ipoId: ipo.id, error: error instanceof Error ? error.message : String(error) },
        'Cache invalidation after auto-persist failed (non-fatal)'
      );
    }
    return result;
  };

  // W-168: the anchor pass — a SEPARATE, later pass over `anchorBudgeted`,
  // run AFTER the filing extract+persist flow below (at every exit point of
  // this function, via the `await runAnchorPass()` calls), using its OWN
  // `anchorSpawnBudget` rather than `deps.spawnBudget`. Extracted to a
  // closure (not inlined into the filing loop, as it was before W-168) so it
  // still runs even on the "no filing extractions this call" and "W-45
  // refused" early exits — an anchor-only IPO must not be starved just
  // because it had no RHP/ad this cycle.
  const runAnchorPass = async (): Promise<void> => {
    for (let i = 0; i < anchorBudgeted.length; i++) {
      const doc = anchorBudgeted[i];

      // F3: same per-document deadline check as the filing loop. W-168 round
      // 2 (HOLE 2): anchors run AFTER the filing pass within one IPO call, so
      // a deadline that already elapsed during filing extraction must not
      // silently no-op the anchor pass — it has to show up the SAME way a
      // filing-side deadline skip does: `skippedBudget` incremented and a
      // skip reason recorded, both of which the cycle-summary log reads.
      if (deps.deadlineMs !== undefined && (deps.now ?? Date.now)() >= deps.deadlineMs) {
        const remaining = anchorBudgeted.length - i;
        result.skippedBudget += remaining;
        result.skipped = [
          ...result.skipped,
          `${remaining} anchor document(s) left PENDING — extraction deadline reached`,
        ];
        break;
      }

      const pdfPath = documentPath(ipo.id, storeType(doc), doc.sha256 as string, deps.storeDir ?? getStoreDir());
      const previousRetryCount = doc.retryCount ?? 0;
      const revivingAfterManualReview = doc.extractionStatus === 'MANUAL_REVIEW';
      // W-178c round 2: same "pre-attempt status" capture as the filing loop
      // above — `doc.extractionStatus` is never mutated here either.
      const previousStatus = (doc.extractionStatus as ExtractionStatus | null) ?? 'PENDING';
      // Round 3 (MAJOR-1): same "pre-attempt updatedAt" capture, restored
      // verbatim on a busy revert so the backoff clock does not advance.
      const previousUpdatedAt = doc.updatedAt ?? null;
      const newRetryCount = revivingAfterManualReview ? 1 : previousRetryCount + 1;
      doc.retryCount = newRetryCount;

      // #959: same interruption record as the filing loop's resume stamp.
      const previousError = doc.extractionError ?? null;
      const resumeError =
        doc.extractionStatus === 'IN_PROGRESS' ? interruptedResumeError(doc.extractionError, version, doc.sha256) : undefined;
      if (resumeError !== undefined) doc.extractionError = resumeError;

      try {
        await deps.setDocumentExtractionState({
          documentId: doc.id,
          status: 'IN_PROGRESS',
          retryCount: newRetryCount,
          ...(resumeError !== undefined ? { error: resumeError } : {}),
        });
      } catch (error) {
        // #1245: fail closed, same as the filing loop - an unstamped read is an uncounted read.
        const message = error instanceof Error ? error.message : String(error);
        logStatusWriteFailure(doc.id, 'IN_PROGRESS')(error);
        doc.retryCount = previousRetryCount;
        doc.extractionError = previousError;
        result.skipped = [...result.skipped, `${doc.type}: IN_PROGRESS stamp failed, not extracted this pass (#1245): ${message}`];
        continue;
      }

      result.spawned++;
      result.anchorsSpawned++;
      if (deps.anchorSpawnBudget) deps.anchorSpawnBudget.remaining--;
      // #1247 r1 review (MAJOR): attempted now, whatever the outcome below —
      // never undone on a busy/failure revert (a busy or failed attempt is
      // still an attempt this cycle for the purpose of "never spawn a
      // document twice per cycle").
      deps.attemptedDocumentIds?.add(doc.id);

      const outcome = await runAnchorDocument(ipo, doc, deps, {
        pdfPath,
        version,
        result,
        retryCountAtStamp: newRetryCount,
        previousRetryCount,
        previousStatus,
        previousUpdatedAt,
        ...(resumeError !== undefined ? { previousError } : {}),
        stateId: heldTypes.has(ANCHOR_DOC_TYPE) ? undefined : stateIdByDocType.get(ANCHOR_DOC_TYPE),
      });
      if (outcome.persisted) anyPersisted = true;
      // Round 3 (MAJOR-2): a busy box is a signal about the WHOLE box, not
      // this one document — every remaining candidate would just wait
      // `ANCHOR_LOCK_WAIT_S` and hit the same busy lock. End this cycle's
      // anchor pass on the FIRST busy instead of burning the wait on each.
      if (outcome.busy) {
        logger.warn(
          { ipoId: ipo.id },
          'box busy: ending the extraction pass for this cycle (W-178c)'
        );
        result.boxBusy = true;
        break;
      }
    }
  };

  // ---------------------------------------------------------------- extract
  for (let pendingIdx = 0; pendingIdx < pendingForThisCall.length; pendingIdx++) {
    const doc = pendingForThisCall[pendingIdx];

    // F3: the deadline is checked BEFORE starting a new spawn, never inside
    // one already running — an extraction in flight always finishes. Once
    // past the deadline, every remaining document in THIS call is left
    // PENDING and reported the same way the spawn-budget cutoff already is.
    if (deps.deadlineMs !== undefined && (deps.now ?? Date.now)() >= deps.deadlineMs) {
      const remaining = pendingForThisCall.length - pendingIdx;
      result.skippedBudget += remaining;
      result.skipped = [
        ...result.skipped,
        `${remaining} document(s) left PENDING — extraction deadline reached`,
      ];
      break;
    }

    const docType = doc.type as FilingDocType;
    const pdfPath = documentPath(ipo.id, storeType(doc), doc.sha256 as string, deps.storeDir ?? getStoreDir());

    // Transition 1 (select -> IN_PROGRESS). The attempt is counted HERE, at
    // the stamp — round-4 MINOR-6: a process killed mid-extraction leaves the
    // row IN_PROGRESS with this attempt already consumed, not free. Reviving a
    // document blocked at an OLD EXTRACTOR_VERSION (transition 6) resets to 1
    // rather than incrementing from MAX_EXTRACTION_ATTEMPTS — `documentExtractionBlocked`
    // only admits such a document once the encoded version no longer matches.
    const previousRetryCount = doc.retryCount ?? 0;
    const revivingAfterManualReview = doc.extractionStatus === 'MANUAL_REVIEW';
    // W-178c round 2: the document's own status BEFORE this attempt's
    // IN_PROGRESS stamp — `doc.extractionStatus` is never mutated in this
    // loop (only `doc.retryCount` is), so it still holds the pre-attempt
    // value when the busy-revert branch below reads it. A row revived from
    // MANUAL_REVIEW must go back to MANUAL_REVIEW on a busy box, not PENDING.
    const previousStatus = (doc.extractionStatus as ExtractionStatus | null) ?? 'PENDING';
    if (pairGroupIds.has(doc.id)) {
      pairPrior.set(doc.id, { status: previousStatus, error: doc.extractionError ?? null, retryCount: doc.retryCount ?? 0, updatedAt: doc.updatedAt ?? null });
    }
    // Round 3 (MAJOR-1): the document's own `updatedAt` BEFORE this attempt's
    // IN_PROGRESS stamp — restored verbatim on a busy revert (below) so the
    // backoff gate (`documentExtractionBlocked`, anchored on `updatedAt`)
    // does not treat a busy skip as a real attempt and push the row's next
    // eligible retry forward.
    const previousUpdatedAt = doc.updatedAt ?? null;
    const newRetryCount = revivingAfterManualReview ? 1 : previousRetryCount + 1;
    // Mutate the shared reference: the W-45 and persist failure paths below
    // read `doc.retryCount` for the SAME "already counted at the stamp" value
    // — one increment, read wherever this document is handled again this run.
    doc.retryCount = newRetryCount;

    // #959: a row still IN_PROGRESS is a read a killed/restarted run never
    // finished. Record that interruption on the stamp itself (the count carries it
    // as counted), so if THIS resume is killed too the gate can park
    // the document at its count cap instead of looping on it.
    const previousError = doc.extractionError ?? null;
    const resumeError =
      doc.extractionStatus === 'IN_PROGRESS' ? interruptedResumeError(doc.extractionError, version, doc.sha256) : undefined;
    if (resumeError !== undefined) doc.extractionError = resumeError;

    try {
      await deps.setDocumentExtractionState({
        documentId: doc.id,
        status: 'IN_PROGRESS',
        retryCount: newRetryCount,
        ...(resumeError !== undefined ? { error: resumeError } : {}),
      });
    } catch (error) {
      // #1245: fail closed. The attempt is counted AT this stamp (and an interrupted resume's
      // count is recorded on it), so extracting without it would run an uncounted read: a
      // repeated stamp failure plus a kill could loop past the unfinished-read cap. The row
      // keeps its previous state and is read at the next pass.
      const message = error instanceof Error ? error.message : String(error);
      logStatusWriteFailure(doc.id, 'IN_PROGRESS')(error);
      doc.retryCount = previousRetryCount;
      doc.extractionError = previousError;
      result.skipped = [...result.skipped, `${docType}: IN_PROGRESS stamp failed, not extracted this pass (#1245): ${message}`];
      continue;
    }

    result.spawned++;
    if (deps.spawnBudget) deps.spawnBudget.remaining--;
    // #1247 r1 review (MAJOR): see the matching comment in the anchor loop —
    // attempted now, never undone on a busy/hard-failure outcome.
    deps.attemptedDocumentIds?.add(doc.id);

    const run = deps.runExtractor({ pdfPath, docType, sme, issueSizeRupees });

    if (isExtractorFailure(run)) {
      // W-178c round 2 (round 3 MAJOR-1 corrected the false claim below —
      // `updatedAt` was NOT restored until now, so the backoff gate anchored
      // on it treated every busy skip as a real attempt): box busy is NOT a
      // failure of this document — revert the IN_PROGRESS stamp taken above
      // to EXACTLY the row's pre-attempt state, so the next cycle sees a
      // genuinely unchanged document:
      //  - status: `previousStatus` (never a hardcoded 'PENDING') — a row
      //    revived from MANUAL_REVIEW (`revivingAfterManualReview`) goes
      //    back to MANUAL_REVIEW, not PENDING, since a busy box told us
      //    nothing about whether the row still needs a human;
      //  - error: omitted (not `null`) — `buildExtractionStatePatch` only
      //    writes `extractionError` when the key is present at all, so
      //    omitting it (rather than passing `null`) leaves whatever error
      //    string the row already carried (e.g. a `HARD_FAILURE:N` marker on
      //    a FAILED row) untouched instead of clobbering it with NULL;
      //  - retryCount: `previousRetryCount`, as before;
      //  - updatedAt: `previousUpdatedAt` (round 3 MAJOR-1) — WITHOUT this,
      //    `setDocumentExtractionState` stamps `new Date()` on the revert
      //    write itself, which pushes `documentExtractionBlocked`'s backoff
      //    window (and the 24h HARD_FAILURE floor) forward on every busy
      //    skip, exactly as if the row had genuinely been retried.
      // Also refunds the per-cycle spawn budget this attempt consumed above
      // — a contended cycle must not burn a spawn slot on an attempt that
      // never actually ran.
      if (run.busy) {
        result.skipped = [
          ...result.skipped,
          `${docType}: another extractor holds the box lock (W-178c)`,
        ];
        result.spawned--;
        if (deps.spawnBudget) deps.spawnBudget.remaining++;
        try {
          await deps.setDocumentExtractionState({
            documentId: doc.id,
            status: previousStatus,
            retryCount: previousRetryCount,
            ...(previousUpdatedAt ? { updatedAt: previousUpdatedAt } : {}),
            // #959: undo the resume stamp's interruption record too — a busy box is not an attempt.
            ...(resumeError !== undefined ? { error: previousError } : {}),
          });
        } catch (writeError) {
          logStatusWriteFailure(doc.id, previousStatus)(writeError);
        }
        doc.retryCount = previousRetryCount;
        doc.extractionError = previousError;
        // Round 3 (MAJOR-2): a busy box is a signal about the WHOLE box, not
        // this one document — every remaining candidate in `pendingForThisCall`
        // would just wait `EXTRACTOR_LOCK_WAIT_S` (90s) each and hit the same
        // busy lock, burning up to ~16 waits inside the 25-minute cycle
        // budget. End the filing pass for this cycle on the FIRST busy
        // instead (the anchor pass below has its own, matching break).
        logger.warn(
          { ipoId: ipo.id },
          'box busy: ending the extraction pass for this cycle (W-178c)'
        );
        result.boxBusy = true;
        break;
      }
      result.failed++;
      // OD-36 (item 22 slice 22-5): a password-protected PDF is TERMINAL on
      // the FIRST occurrence — straight to MANUAL_REVIEW, never through
      // classifyFailure's 10-attempt floor (that floor exists for failures a
      // retry COULD fix; a retry never supplies the password). #959 (the
      // extraction-failure timer, now removed) is not needed here —
      // this document simply never re-enters that timer.
      let classified = run.passwordProtected
        ? { status: 'MANUAL_REVIEW' as const, error: withBlockedVersion(`extractor: ${run.error}`, version) }
        : classifyFailure(
            newRetryCount,
            version,
            run.hardFailure
              ? // W-137: a killed/memory-ceiling extractor is a HARD failure —
                // embed the (incrementing) hard-failure marker so the NEXT
                // pass's `documentExtractionBlocked` blocks (#959, was a 24h floor)
                // >= 24h once this has happened twice on the SAME document,
                // instead of retrying hourly.
                markHardFailure(doc.extractionError, `extractor: ${run.error}`, version, doc.sha256)
              : `extractor: ${run.error}`,
            {
              kind: run.transientKind ? `transient:${run.transientKind}` : run.hardFailure ? 'hard' : 'deterministic',
              sha256: doc.sha256,
              logContext: { ipoId: ipo.id, documentId: doc.id, docType },
            }
          );
      // OD-155 round 2: the changed side of a readmitted W-45 pair failed to extract, so its partner is
      // not persisted unchecked (below). Re-tag it as a W-45 hold at its current bytes so the next
      // byte change on either side re-pairs them.
      if (pairChangedIds.has(doc.id) && classified.status === 'FAILED' && !classified.error.startsWith(W45_REFUSAL_MARKER)) {
        classified = { ...classified, error: `${W45_REFUSAL_MARKER}: pair partner unread — ${classified.error}` } as typeof classified;
      }
      const blocked = classified.status === 'MANUAL_REVIEW';
      logger.error(
        {
          ipoId: ipo.id,
          docType,
          error: run.error,
          retryCount: newRetryCount,
          blocked,
          hardFailure: run.hardFailure === true,
          transientKind: run.transientKind,
          passwordProtected: run.passwordProtected === true,
        },
        run.passwordProtected
          ? 'Filing PDF is password-protected — the blank attempt failed, recorded MANUAL_REVIEW (OD-36), never retried on a clock'
          : blocked
            ? 'Filing extraction failed for the 10th time — blocked until EXTRACTOR_VERSION changes'
            : run.transientKind
              ? `Filing extraction failed for a transient reason (spawn timeout / box could not start it) — recorded FAILED; ${WAITS_FOR_TRIGGER}`
              : run.hardFailure
                ? 'Filing extractor was killed (OOM/memory ceiling) — recorded as FAILED; re-read at the next data-job pass, parked at the unfinished-read cap (#959)'
                : `Filing extraction failed (non-fatal) — recorded as FAILED; ${WAITS_FOR_TRIGGER}`
      );
      // #959: the ledger says what the gate will do next — BLOCKED with the
      // trigger that revives it, or FAILED and due at the next pass (one
      // resume of an unfinished read). No due TIME: nothing waits on a clock.
      const gateAfter = documentExtractionBlocked(
        { extractionStatus: classified.status, extractionError: classified.error, retryCount: newRetryCount, updatedAt: null },
        version
      );
      await writeSteps(
        ipo.id,
        planExtractionFailureSteps(classified.error, {
          docType,
          documentId: doc.id,
          sourceSha: doc.sha256,
          version,
          // MANUAL_REVIEW's own error already names its block and version.
          ...(gateAfter.blocked && !blocked
            ? { blockedReason: 'parked' in classified && classified.parked ? UNFINISHED_READS_EXHAUSTED_REASON : WAITS_FOR_TRIGGER }
            : {}),
        })
      );
      // MAJOR-A: the document's own extraction_status becomes FAILED (not
      // PENDING) — `documentExtractionBlocked` reads FAILED + retry_count +
      // the failed-at tag (#959) to hold this document, so the status
      // must say FAILED for the gate to hold it until a new version or new bytes.
      // retryCount is omitted here — it is unchanged from the IN_PROGRESS
      // stamp above, except for MANUAL_REVIEW where it is written again for
      // an auditable row (same value, no arithmetic).
      try {
        await deps.setDocumentExtractionState({
          documentId: doc.id,
          status: classified.status,
          error: classified.error.slice(0, 1000),
          ...(blocked ? { retryCount: newRetryCount } : {}),
        });
      } catch (writeError) {
        logStatusWriteFailure(doc.id, classified.status)(writeError);
      }
      continue;
    }

    const extraction = (run as ExtractorSuccess).extraction;
    result.extracted++;
    extractions.push({ doc, extraction });
    await writeSteps(
      ipo.id,
      planExtractionSteps(extraction, {
        docType,
        documentId: doc.id,
        sourceSha: doc.sha256,
        version,
      })
    );
  }

  // OD-155 round 2: a pair member whose partner was not extracted this run (deadline, box busy,
  // extractor failure) is NEVER persisted alone. It goes back to its pre-attempt state, so a later
  // byte change on either side re-pairs them.
  {
    const inRun = pendingForThisCall.filter((d) => pairGroupIds.has(d.id));
    const survivors = extractions.filter((e) => pairGroupIds.has(e.doc.id));
    if (survivors.length > 0 && survivors.length < inRun.length) {
      for (const { doc } of survivors) {
        const prior = pairPrior.get(doc.id);
        if (prior) {
          await deps
            .setDocumentExtractionState({
              documentId: doc.id,
              status: prior.status,
              retryCount: prior.retryCount,
              ...(prior.updatedAt ? { updatedAt: prior.updatedAt } : {}),
              error: prior.error as string,
            })
            .catch(logStatusWriteFailure(doc.id, prior.status));
          doc.extractionError = prior.error;
          doc.retryCount = prior.retryCount;
        }
        const at = extractions.findIndex((e) => e.doc.id === doc.id);
        if (at >= 0) extractions.splice(at, 1);
        result.extracted--;
        result.skipped = [...result.skipped, `${doc.type}: W-45 pair partner not extracted this run — not persisted alone (OD-155)`];
      }
    }
  }

  if (extractions.length === 0) {
    await runAnchorPass();
    return finish();
  }

  // ------------------------------------------------------- W-45 paired gate
  // When this run produced BOTH a price-band ad and an RHP, the same
  // cross-document agreement gate the CLI runs must run here: two documents from
  // the same issuer on the same day that disagree about a restated figure mean
  // one was mis-parsed, and there is no way to tell which — so neither series is
  // written. Skipping the gate here would make the automatic path LESS careful
  // than the manual one.
  // OD-177: a document that is another IPO's must not decide the pair. It stays in `extractions`,
  // so the persister refuses it by name; the pair is judged on this IPO's own documents only.
  const anotherIpos = new Set<string>();
  try {
    const ipoRow = await deps.persisterDeps?.ipoRepository?.findById?.(ipo.id);
    for (const e of ipoRow ? extractions : []) {
      if (await documentOwnerOtherThan(ipoRow as never, e.extraction, deps.persisterDeps.ipoRepository)) anotherIpos.add(e.doc.id);
    }
  } catch (error) {
    // The persister repeats this read and fails the document by name; the pair is then judged as before.
    logger.warn({ ipoId: ipo.id, error: error instanceof Error ? error.message : String(error) }, 'OD-177 owner lookup failed before the W-45 gate');
  }
  const ad = extractions.find((e) => e.doc.type === 'PRICE_BAND_AD' && !anotherIpos.has(e.doc.id));
  const rhp = extractions.find((e) => e.doc.type === 'RHP' && !anotherIpos.has(e.doc.id));
  let refusedReason: string | null = null;

  if (ad && rhp) {
    const agreement = checkCrossDocumentAgreement(
      comparableSeries(ad.extraction),
      comparableSeries(rhp.extraction),
      undefined,
      'PRICE_BAND_AD',
      'RHP',
      parseFilingUnit(ad.extraction.unit),
      parseFilingUnit(rhp.extraction.unit)
    );
    const decision = decidePairedPersist(agreement);
    if (!decision.proceed) {
      refusedReason = decision.reason;
      logger.error(
        { ipoId: ipo.id, reason: decision.reason },
        'W-45 cross-document agreement refused the paired persist — nothing written'
      );
    } else if (decision.withhold.length > 0) {
      ad.extraction = withholdDisagreeingMetrics(ad.extraction, decision.withhold);
      rhp.extraction = withholdDisagreeingMetrics(rhp.extraction, decision.withhold);
      logger.warn(
        { ipoId: ipo.id, withheld: decision.withhold },
        'W-45: disagreeing metric series withheld from both documents'
      );
    }
  }

  if (refusedReason) {
    result.failed += extractions.length;
    // Transition 3: a W-45 refusal is FAILED (held until a new version, #959), never MANUAL_REVIEW
    // or PENDING (round-3 MAJOR-4) — it is retried like any other extraction
    // failure. `doc.retryCount` already holds the value the IN_PROGRESS stamp
    // wrote for THIS document earlier in this run.
    for (const { doc } of extractions) {
      const classified = classifyFailure(doc.retryCount ?? 0, version, `${W45_REFUSAL_MARKER}: ${refusedReason}`, { sha256: doc.sha256 });
      await deps
        .setDocumentExtractionState({
          documentId: doc.id,
          status: classified.status,
          error: classified.error.slice(0, 1000),
          ...(classified.status === 'MANUAL_REVIEW' ? { retryCount: doc.retryCount } : {}),
        })
        .catch(logStatusWriteFailure(doc.id, classified.status));
    }
    await writeSteps(ipo.id, [
      {
        stepId: 'G1',
        status: 'BLOCKED',
        source: 'W-45',
        error: `cross-document agreement refused: ${refusedReason}`.slice(0, 1000),
        version,
      },
    ]);
    await runAnchorPass();
    return finish();
  }

  // ---------------------------------------------------------------- persist
  for (const { doc, extraction } of extractions) {
    const docType = doc.type as FilingDocType;
    let summary: PersistFilingSummary;
    try {
      // #1298: invalidate first (a relaunch filing), then persist the new terms.
      if (deps.relaunchClearBeforePersist) await deps.relaunchClearBeforePersist(ipo.id, { id: doc.id, type: doc.type }, extraction);
      summary = await deps.persistFiling(
        ipo.id,
        extraction,
        {
          docType,
          documentId: doc.id,
          sourceSha: doc.sha256,
          extractorVersion: EXTRACTOR_VERSION,
          apply: true,
        },
        deps.persisterDeps
      );
    } catch (error) {
      result.failed++;
      const message = error instanceof Error ? error.message : String(error);
      const cause = error instanceof Error ? (error.cause as { message?: string; code?: string } | undefined) : undefined;
      const code = cause?.code ?? (error as { code?: string } | undefined)?.code;
      logger.error(
        { ipoId: ipo.id, docType, error: message, cause: cause?.message, code },
        'Filing persist failed (non-fatal)'
      );
      // Transition 3: a persist throw is FAILED (PERSIST_FAILURE, one resume, #959), never PENDING
      // (round-3 MINOR-5 — PENDING would drop the document straight back to
      // the front of the queue with no backoff at all). `doc.retryCount`
      // already holds the value the IN_PROGRESS stamp wrote earlier this run.
      // #959: a persist throw is an UNFINISHED read (the document was read; the
      // write did not land) — resumable once, then blocked, never timed.
      const classified = classifyFailure(
        doc.retryCount ?? 0,
        version,
        markUnfinished(PERSIST_FAILURE_MARKER, doc.extractionError, `persist: ${message}`, version, doc.sha256),
        { kind: 'persist_error', sha256: doc.sha256, logContext: { ipoId: ipo.id, documentId: doc.id, docType } }
      );
      await writeSteps(ipo.id, [
        {
          stepId: 'G3',
          // #959: a save failure parked at its count cap waits for a new version or new bytes.
          status: classified.parked ? 'BLOCKED' : 'FAILED',
          source: docType,
          inputRef: doc.sha256 ?? doc.id,
          version,
          error: classified.error.slice(0, 1000),
        },
      ]);
      await deps
        .setDocumentExtractionState({
          documentId: doc.id,
          status: classified.status,
          error: classified.error.slice(0, 1000),
          ...(classified.status === 'MANUAL_REVIEW' ? { retryCount: doc.retryCount } : {}),
        })
        .catch(logStatusWriteFailure(doc.id, classified.status));
      continue;
    }

    result.persisted++;
    if (summary.marker_write_failed) result.markerWriteFailed += summary.marker_write_failed;
    anyPersisted = true;
    await writeSteps(
      ipo.id,
      planPersistSteps(summary, { docType, documentId: doc.id, sourceSha: doc.sha256, version })
    );

    // #1420 (signal-ownership R6): the clear of older stored values threw (the persister classified it
    // `REREAD_CLEAR_FAILED` and kept every value). The document is NOT recorded done at this extractor
    // version: it goes through the same count-capped unfinished path a save failure uses (#959), so the
    // next pass re-reads it and retries the clear, and at the cap (3, UNFINISHED_READ_CAPS) it is parked
    // until a new version or new bytes - never an endless loop.
    if (summary.reread_answers_error) {
      const classifiedClear = classifyFailure(
        doc.retryCount ?? 0,
        version,
        markUnfinished(REREAD_CLEAR_FAILED_MARKER, doc.extractionError, summary.reread_answers_error, version, doc.sha256),
        { kind: 'reread_clear_failed', sha256: doc.sha256, logContext: { ipoId: ipo.id, documentId: doc.id, docType } }
      );
      logger.error(
        { ipoId: ipo.id, docType, documentId: doc.id, errorClass: 'REREAD_CLEAR_FAILED', error: summary.reread_answers_error, status: classifiedClear.status, parked: classifiedClear.parked === true },
        'Re-read answer clear failed; document left re-readable so the clear is retried (#1420)'
      );
      await deps
        .setDocumentExtractionState({
          documentId: doc.id,
          status: classifiedClear.status,
          error: classifiedClear.error.slice(0, 1000),
          ...(classifiedClear.status === 'MANUAL_REVIEW' ? { retryCount: doc.retryCount } : {}),
          savedRead: savedRead(extraction, summary),
        })
        .catch(logStatusWriteFailure(doc.id, classifiedClear.status));
      continue;
    }

    const now = new Date();
    // OD-55 (Tier B review of #652): a read that was STOPPED before every page
    // was read must NOT be stamped COMPLETED, because `selectPendingFilings`'s
    // `alreadyDone` gate skips a COMPLETED document at the same
    // EXTRACTOR_VERSION forever — and bumping EXTRACTOR_VERSION is not an
    // option (it revives all 24 blocked documents). Without this branch the
    // extractor named the missing pages and the gate then guaranteed they were
    // never read again: a signal with no consumer, which is worse than no
    // signal, because the ledger row asserts the pages are re-readable while
    // the gate ensures they are not.
    //
    // The rows that WERE read are already persisted above (`result.persisted++`
    // has run) — the partial read is kept, exactly as the extractor swallowing
    // its interrupt intends. Only the "nothing left to do" stamp is withheld.
    //
    // FAILED (or MANUAL_REVIEW once attempts run out) rather than a sixth
    // status value, and the attempt count LEFT as stamped rather than reset.
    // #959: marked `INCOMPLETE_PAGES:<n>@<since>:` — an unfinished read, so the
    // gate re-reads it at the next pass up to its count cap of 2 (OD-55: the
    // recorded pages exist so a later pass can read them), then parks it.
    // Resetting the count to 0 while leaving the document eligible would
    // re-run a two-hour extraction every single cycle, forever.
    const unreadRaw: unknown = (extraction as unknown as Record<string, unknown>).unread_pages;
    const unreadPages: Array<Record<string, unknown>> = Array.isArray(unreadRaw)
      ? unreadRaw.filter((p): p is Record<string, unknown> => typeof p === 'object' && p !== null)
      : [];
    if (unreadPages.length > 0) {
      // The identities, never a count (signal-ownership.md R1): this string is
      // what a human and the next cycle read, and "40 pages unread" would tell
      // neither of them which pages to re-read.
      const pages = unreadPages
        .map((p) => p.page)
        .filter((p): p is number => typeof p === 'number');
      const reasons = [
        ...new Set(
          unreadPages
            .map((p) => p.reason)
            .filter((r): r is string => typeof r === 'string' && r.length > 0)
        ),
      ];
      // Through `classifyFailure`, exactly like the other three failure sites
      // in this function, for two reasons the Tier B review of the first
      // version of this fix proved by running the test rather than reading it:
      //
      //  1. `doc.retryCount` is ALREADY the count stamped at IN_PROGRESS
      //     (`doc.retryCount = newRetryCount` above), so adding 1 here counted
      //     the same attempt twice — a fresh document reported retryCount 2 on
      //     its FIRST ceiling trip and burned the 10-attempt budget in 5
      //     cycles. `retryCount` is therefore passed only when parking, which
      //     is what every other site here does.
      //  2. Writing `status: 'FAILED'` unconditionally meant a document that
      //     can NEVER read a page (a corrupt page, not a slow one) would back
      //     off on the capped 6h/24h cadence forever and never park:
      //     `documentExtractionBlocked` has no attempt cap of its own for a
      //     FAILED row — the cap lives in `classifyFailure`.
      // A18: pages left unread ONLY because the environment could not read them are not a verdict on
      // the document: they get the environment marker (own cap, re-admitted at the next pass).
      const unreadMarker = unreadReasonsAreEnvironmental(reasons) ? ENV_UNAVAILABLE_MARKER : INCOMPLETE_PAGES_MARKER;
      const incompleteError = markUnfinished(
        unreadMarker,
        doc.extractionError,
        // Reasons BEFORE the page list: the 1000-char cap on extraction_error cuts the tail, and a long
        // page list used to push the reason (the part the gate reads back) off the end (A18 review).
        `${pages.length} page(s) never read (${reasons.join(',')}) pages [${pages.join(',')}]`,
        version,
        doc.sha256
      );
      const classifiedIncomplete = classifyFailure(doc.retryCount ?? 0, version, incompleteError, {
        kind: 'incomplete_pages',
        sha256: doc.sha256,
        logContext: { ipoId: ipo.id, documentId: doc.id, docType },
      });
      logger.warn(
        {
          ipoId: ipo.id,
          docType,
          unreadPages: pages,
          reasons,
          retryCount: doc.retryCount ?? 0,
          status: classifiedIncomplete.status,
        },
        'Filing read was stopped before every page was read — rows persisted, document left re-readable (OD-55)'
      );
      await deps
        .setDocumentExtractionState({
          documentId: doc.id,
          status: classifiedIncomplete.status,
          error: classifiedIncomplete.error.slice(0, 1000),
          ...(classifiedIncomplete.status === 'MANUAL_REVIEW' ? { retryCount: doc.retryCount } : {}),
          savedRead: savedRead(extraction, summary),
          pageRows: pageRowsFromExtraction(doc.id, extraction as never),
        })
        .catch(logStatusWriteFailure(doc.id, classifiedIncomplete.status));
      continue;
    }

    // MAJOR-A: a successful extraction resets this document's own retry
    // counter to 0 — a document that failed nine times and then succeeded
    // must not carry that history into its next unrelated extraction attempt
    // (e.g. after a future EXTRACTOR_VERSION bump).
    const answers = fieldAnswersFromExtraction(extraction as never);
    (result.completedDocumentIds ??= []).push(doc.id);
    // A read whose COMPLETED write failed gets no version stamp: the stamp would vouch for receipts
    // this read never replaced.
    const completed = await deps
      .setDocumentExtractionState({
        documentId: doc.id,
        status: 'COMPLETED',
        error: null,
        retryCount: 0,
        ...(answers ? { fieldAnswers: { readerVersion: version, answers } } : {}),
        receiptFields: summary.receipt_fields ?? [],
        refusedReceipts: summary.refused_receipts ?? [],
        // Item 18 slice 1b. An empty list here is normal and meaningful: a
        // scanned filing yields no text, nothing is stored, and the purge must
        // therefore never delete its PDF.
        pageRows: pageRowsFromExtraction(doc.id, extraction as never),
      })
      .then(() => true)
      .catch((error) => {
        logStatusWriteFailure(doc.id, 'COMPLETED')(error);
        return false;
      });
    const stateId = stateIdByDocType.get(docType) ?? stateIdByDocType.get(storeType(doc));
    if (completed && stateId && !heldTypes.has(docType)) {
      await deps
        .setFetchStateExtracted({ stateId, extractedAt: now, extractorVersion: version, readSwitches: switchesReadWith(docType) })
        .catch(() => undefined);
    }

    logger.info(
      {
        ipoId: ipo.id,
        company: ipo.companyName,
        docType,
        written: summary.written,
        // F-51 / signal-ownership R1: the reconciliation outcome rides on the
        // line that already NAMES the IPO, so a cycle's "N unchecked" is
        // always resolvable to WHICH IPOs and WHY (stored_null vs the
        // stored_zero corruption marker) - never a bare tally.
        freshOfsReconciliation: summary.fresh_ofs_reconciliation,
      },
      'Filing extracted and persisted automatically (S-02)'
    );
  }

  // ---------------------------------------------------------------------- J1
  await runAnchorPass();
  return finish();
}

/** True when the automatic path is switched on. Read through the flag object. */
export function autoPersistEnabled(): boolean {
  return FEATURE_FLAGS.ENABLE_FILING_AUTO_PERSIST === true;
}

/**
 * D-15 lift: true when SME candidates are allowed through the same
 * auto-persist door as MAINBOARD. Read through the flag object. Independent
 * of `autoPersistEnabled()` — this only narrows/widens which segment the
 * already-on auto-persist path covers.
 */
export function smeAutoPersistEnabled(): boolean {
  return FEATURE_FLAGS.ENABLE_SME_FILING_AUTO_PERSIST === true;
}

/**
 * #1298 (§2.9 order, supervisor decision 2026-09-30): is this document a relaunch filing of a POSTPONED
 * IPO, judged against the values stored BEFORE it writes anything? If so the invalidation (item 27's
 * admin half and the non-admin half) commits here, then the caller persists the new terms, which
 * answer the emptied fields; nothing of the new filing exists yet to be wiped. The document's receipt
 * comes from a dry run of the persister (it writes nothing). Not one transaction with the persist: the
 * persister's `upsertIPO` writes through the process-wide pool, which would wait on this transaction's
 * `ipos` row lock. A persist that then fails leaves the fields empty and re-asked, and the document's
 * retry re-runs this idempotently (the relaunch start is the first relaunch record, so nothing newer
 * is cleared).
 */
export async function relaunchClearBeforePersist(
  dbh: { transaction: <T>(fn: (tx: unknown) => Promise<T>) => Promise<T>; execute: (q: any) => Promise<any> },
  ipoId: string,
  doc: { id: string; type: string },
  extraction: FilingExtraction,
  persisterDeps: FilingPersisterDeps
): Promise<RelaunchClearSummary | null> {
  const status = await dbh.execute(sql`SELECT status::text AS s FROM ipos WHERE id = ${ipoId}::uuid`);
  const st = ((status as { rows?: Array<{ s: string }> }).rows ?? (status as Array<{ s: string }>))[0]?.s;
  if (st !== 'POSTPONED') return null;
  const dry = await persistFilingExtraction(
    ipoId,
    extraction,
    { docType: doc.type as FilingDocType, documentId: doc.id, apply: false },
    persisterDeps
  );
  const receipt = (dry.receipt_fields ?? []).map((f) => ({
    tableName: f.tableName,
    rowKey: f.rowKey ?? '',
    fieldName: f.fieldName,
    value: f.value == null ? null : String(f.value),
  }));
  const { clearAdminValuesForRelaunchFiling } = await import('./relaunch-clear.js');
  const cleared = await dbh.transaction((tx) => clearAdminValuesForRelaunchFiling(tx as never, { id: doc.id, ipoId, type: doc.type }, receipt));
  if (cleared && cleared.cleared.length > 0) {
    const { sendRelaunchClearedAlert } = await import('./admin-alerts.js');
    await sendRelaunchClearedAlert(cleared);
  }
  return cleared;
}
