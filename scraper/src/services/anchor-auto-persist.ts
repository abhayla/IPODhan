/**
 * W-142 — the anchor allocation report's route through the AUTOMATIC door.
 *
 * THE GAP THIS CLOSES. `filing-auto-persist.ts` only ever considered the four
 * doc types `scripts/extract_filing.py` understands, so every
 * `ANCHOR_ALLOCATION_REPORT` row — 7 SME and 7 MAINBOARD on production, all
 * `PENDING` — was dropped by `selectPendingFilings` as "not an extractable doc
 * type" before anything ran. The only way anchor data ever reached the database
 * was a human typing `scripts/persist-filing.ts --doc-type
 * ANCHOR_ALLOCATION_REPORT`, per IPO.
 *
 * WHAT THIS DOES NOT DO. It does NOT teach `extract_filing.py` to parse anchor
 * tables. Anchor extraction already exists and works
 * (`scripts/anchor_report_text.py`'s word-coordinate reconstruction ->
 * `anchor-report-parser.ts` -> `anchor-persister.ts`, with its arithmetic gates
 * and the W-81 garbled-name floor). This module is a THIN ROUTE to that same
 * path, wired with the same dependency set the CLI uses — one extraction path,
 * one write door, nothing duplicated.
 */

import { db, getRedisClient, filterProtectedFields } from '@ipodhan/shared';
import {
  persistAnchorReport,
  type AnchorPersistSummary,
  type AnchorRefusalKind,
} from './anchor-persister.js';
import {
  scrapeAnchorInvestorsDetailed,
  ANCHOR_EMPTY_PAGES_REASON,
  ANCHOR_PASSWORD_PROTECTED_REASON,
  type AnchorScrapeFailureKind,
  type PinnedAnchorDocument,
} from '../scrapers/anchor-investors-scraper.js';
import { AnchorInvestorRepository } from '../repositories/anchor-investor-repository.js';
import type { FilingPersisterDeps } from './filing-persister.js';

/**
 * What the automatic door must do with this document afterwards.
 *
 *  - `persisted`      -> `documents.extraction_status = COMPLETED`
 *  - `manual_review`  -> MANUAL_REVIEW **with the reason** (a human has to look
 *                        at the scan; retrying changes nothing). Never FAILED,
 *                        never silent.
 *  - `hard_failure`   -> the W-137 path: FAILED, marked so the second such
 *                        failure blocks it until a new extractor version (#959).
 *  - `failed`         -> FAILED, re-read only on a new extractor version or new bytes (#959).
 */
export type AnchorAutoOutcome =
  | { kind: 'persisted'; reason: null; summary: AnchorPersistSummary }
  | { kind: 'manual_review'; reason: string; summary?: AnchorPersistSummary }
  | { kind: 'hard_failure'; reason: string }
  /** W-178c: the box lock timed out — another extractor holds it. NOT a
   * failure: no retry-count bump, no deterministic-repeat key touched, the
   * document reverts to PENDING unchanged. */
  | { kind: 'busy'; reason: string }
  | {
      kind: 'failed';
      reason: string;
      summary?: AnchorPersistSummary;
      /**
       * W-168: true when this failure came from a DETERMINISTIC parser
       * refusal (`AnchorScrapeFailureKind === 'parse_failed'`) — the same
       * scan will refuse identically on every retry, so the caller escalates
       * to MANUAL_REVIEW after the 2nd identical failure instead of the
       * ordinary 10-attempt backoff. Never set for a transient failure
       * (timeout/OOM/network/sidecar error), which keeps its existing path.
       *
       * W-168b: also true when this failure came from a PERSISTER refusal
       * (e.g. `refusedKind === 'arithmetic'`) that reaches the catch-all
       * FAILED branch below. A persister refusal is a verdict on the file's
       * CONTENT — same PDF, same OCR result, same refusal — so it deserves
       * the same "retry once, then MANUAL_REVIEW" treatment as a scraper
       * parse failure, not an unbounded 10-attempt backoff.
       */
      deterministic?: boolean;
      /**
       * W-168 round 2 (HOLE 3): the structural `AnchorScrapeFailureKind`
       * this failure came from (e.g. `'parse_failed'`), carried alongside
       * `reason` so the caller's "is this the SAME failure as last time"
       * identity check can key on (kind, sha256) — a structural signal — and
       * NOT on the reason text, which an OCR pass can render with cosmetic
       * variation (different whitespace/rounding) between two runs that are
       * otherwise the identical deterministic refusal.
       *
       * W-168b: also carries an `AnchorRefusalKind` (e.g. `'arithmetic'`)
       * when this failure is a PERSISTER refusal rather than a scraper
       * failure — see the `deterministic` doc below.
       */
      sourceKind?: AnchorScrapeFailureKind | AnchorRefusalKind;
      /**
       * #583: set when the failure says nothing about the report (the sidecar
       * hit its own spawn timeout, or could not be started). Recorded as the
       * block marker's kind only; it counts toward the attempt limit like any
       * other failure.
       */
      transientKind?: 'sidecar_timeout' | 'spawn_resource';
    };

/**
 * The whole outcome mapping, as ONE pure function.
 *
 * Nothing here reads prose: the scrape reports a `kind`, the persister reports
 * a `refusedKind`, and this maps those two enumerations onto the four document
 * states. A refusal whose kind is unknown is treated as retryable FAILED — the
 * conservative direction, since MANUAL_REVIEW stops all further attempts.
 */
export function classifyAnchorAutoOutcome(input: {
  failure?: { kind: AnchorScrapeFailureKind; reason: string };
  summary?: AnchorPersistSummary;
}): AnchorAutoOutcome {
  const { failure, summary } = input;

  if (failure) {
    // W-178c: classified BEFORE `hard_failure`/deterministic handling — busy
    // is neither. It never reached the parser, so it carries no content
    // verdict at all.
    if (failure.kind === 'busy') {
      return { kind: 'busy', reason: `anchor: ${failure.reason}` };
    }
    if (failure.kind === 'hard_failure') {
      return { kind: 'hard_failure', reason: `anchor: ${failure.reason}` };
    }
    if (failure.kind === 'empty_pages') {
      // W-139 shape: the letter is a scan, the text layer gave nothing and the
      // OCR heuristic did not fire. Retrying is guaranteed to do exactly this
      // again, so it goes to a human rather than round the backoff loop.
      return { kind: 'manual_review', reason: `anchor: ${ANCHOR_EMPTY_PAGES_REASON}`, summary };
    }
    if (failure.kind === 'password_protected') {
      // OD-36 round 2: same terminal treatment as `empty_pages` above — no
      // retry can ever supply the missing password, so this must never round
      // the ordinary FAILED/backoff loop (#959 stays out of scope).
      return { kind: 'manual_review', reason: `anchor: ${ANCHOR_PASSWORD_PROTECTED_REASON}`, summary };
    }
    // W-168: `parse_failed` is the anchor-report-parser's own structural
    // refusal (no bid price derivable / no amount consistent with the
    // derived bid price / too few investor rows read) — a deterministic
    // verdict on the file's content, not a transient error.
    return {
      kind: 'failed',
      reason: `anchor: ${failure.reason}`,
      summary,
      deterministic: failure.kind === 'parse_failed',
      sourceKind: failure.kind,
      transientKind:
        failure.kind === 'sidecar_timeout'
          ? 'sidecar_timeout'
          : failure.kind === 'sidecar_spawn_resource'
            ? 'spawn_resource'
            : undefined,
    };
  }

  if (!summary) {
    return { kind: 'failed', reason: 'anchor: persister returned no summary' };
  }
  if (summary.refusedReason === null) {
    return { kind: 'persisted', reason: null, summary };
  }
  // The W-81 garbled-name floor (and its all-blank-names sibling): the
  // arithmetic checked out but the NAME column did not read, so publishing
  // would show garbled investors. That is a scan-quality problem no retry
  // fixes — MANUAL_REVIEW with the persister's own reason, never a silent
  // FAILED that looks like a transient error.
  if (summary.refusedKind === 'name_quality' || summary.refusedKind === 'blank_names') {
    return { kind: 'manual_review', reason: `anchor: ${summary.refusedReason}`, summary };
  }
  // W-168b: this refusal reached the catch-all because it is neither
  // "arithmetic checked out" (persisted) nor name/blank-name garbling
  // (manual_review above). Only SOME of these `refusedKind`s are a verdict
  // on the document's CONTENT — `arithmetic` (shares x price mismatch) and
  // `protected_field` (an admin-protected column blocked the write; that
  // protection does not clear itself on retry) refuse the same way every
  // time on the same file/DB row, so they earn the "2nd identical refusal ->
  // MANUAL_REVIEW" treatment, same as a scraper parse failure.
  //
  // `scraper_write_blocked` (the extraction lock is transiently held), `ipo_missing`
  // (the IPO row may simply not exist YET), and `no_report` (a report may be
  // uploaded later) are NOT content verdicts — they can clear themselves with
  // no change to the document at all, so they MUST stay retryable FAILED.
  // Marking those deterministic would send an ordinary lock collision to
  // MANUAL_REVIEW forever after two unlucky collisions.
  const CONTENT_VERDICT_KINDS = new Set(['arithmetic', 'protected_field', 'field_check']);
  return {
    kind: 'failed',
    reason: `anchor: ${summary.refusedReason}`,
    summary,
    deterministic: summary.refusedKind != null && CONTENT_VERDICT_KINDS.has(summary.refusedKind),
    sourceKind: summary.refusedKind ?? undefined,
  };
}

export interface AnchorAutoPersistArgs {
  ipoId: string;
  companyName: string;
  /**
   * MAJOR-1 (round 2): the document row the door SELECTED and the store path
   * it already proved exists. Required — without it the scrape would re-select
   * "the newest active anchor row" and could stamp a different row than the
   * one extracted, and could fall through to an HTTP download inside the
   * deadline-checked extract loop.
   */
  document: PinnedAnchorDocument;
  /** The document was COMPLETED before this run: a version re-read. */
  reread?: boolean;
}

/**
 * Run the anchor extraction + persist for one IPO and classify the outcome.
 *
 * `persisterDeps` is threaded in so this reuses the SAME `IPORepository` and
 * `protectionFilter` instances the filing door already built (the
 * s02-step-ledger-wiring test forbids a second `IPORepository` here), exactly
 * as `scripts/persist-filing.ts` does for the manual door.
 */
export async function runAnchorAutoPersist(
  args: AnchorAutoPersistArgs,
  persisterDeps: FilingPersisterDeps,
  redis: ReturnType<typeof getRedisClient> = getRedisClient()
): Promise<AnchorAutoOutcome> {
  let failure: { kind: AnchorScrapeFailureKind; reason: string } | undefined;
  const summary = await persistAnchorReport(
    args.ipoId,
    { companyName: args.companyName, apply: true, reread: args.reread },
    {
      scrapeAnchorReport: async (id, name) => {
        const outcome = await scrapeAnchorInvestorsDetailed(db, id, name, args.document);
        failure = outcome.failure;
        return outcome.data;
      },
      anchorInvestorRepository: new AnchorInvestorRepository(db),
      ipoRepository: persisterDeps.ipoRepository,
      // Item 1 slice s7c: the SAME consolidator and field-sources repository
      // the filing door already built, threaded here for the same reason the
      // IPORepository and protectionFilter are — a second instance would be a
      // second cache and a second set of connections.
      childRowConsolidator: persisterDeps.childRowConsolidator,
      fieldSources: persisterDeps.fieldSources,
      protectionFilter:
        persisterDeps.protectionFilter ??
        ((id: string, table: string, data: Record<string, unknown>, scraperName: string) =>
          filterProtectedFields(id, table, data, scraperName, db, redis)),
    }
  );
  return classifyAnchorAutoOutcome({ failure, summary });
}
