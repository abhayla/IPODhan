/**
 * Per-(IPO, document type) fetch state machine — T-403 WP B.
 *
 * The decision-matrix §7 rules, implemented as PURE functions: every one takes
 * plain rows plus a clock and returns a decision. No network, no database, no
 * `Date.now()` reached for implicitly. That is deliberate — the single most
 * important behaviour in this work package ("an IPO whose documents are all
 * accounted for costs ZERO network calls") is a property of these functions, and
 * it must be provable in a unit test rather than inferred from reading the runner.
 *
 * The defect being removed (RC3): discovery had NO memory. It re-fetched the
 * same NSE payload for every candidate IPO once a day, with a 15 s cap and no
 * retry, and forgot every failure. Skyways' filings were never fetched because
 * the one call it got timed out twice.
 *
 * NOT YET CALLED BY THE RUNNER, and deliberately so — stated here rather than
 * left to look live (`wire-or-retire`): `decideSupersession` and
 * `isStaleInProgress` are specified and unit-tested in this WP because the
 * contract requires the §7.1 transitions and R1-R13 in full, but both need data
 * this WP does not yet produce. Supersession orders by `filing_date`, which is
 * read OFF the document, and staleness only matters once a FOUND row can be
 * claimed for extraction. Both become live in WP C, against these tests.
 *
 * Companion modules: `document-classifier.ts` (what a link IS),
 * `document-download-verifier.ts` (whether a download is real),
 * `document-discovery-runner.ts` (the network/DB side that consumes this).
 */

import {
  DOCUMENT_PRECEDENCE,
  DOCUMENT_TYPES,
  SUPERSEDING_TYPES,
  isBandBearingOfferingType,
  isDocumentType,
  type DocumentType,
} from './document-types.js';
import type { LifecycleStage } from '../scheduler/stage-reconciler.js';
import {
  decidePlanRowSupersession as sharedPlanRowRule,
  isFixedPriceIssue as sharedIsFixedPrice,
  NON_REOPENING_TYPES as SHARED_NON_REOPENING_TYPES,
} from '../../config/plan-supersession-rule.mjs';
import { isDataJobSlotBoundary, nextDataJobSlotBoundary, getOnDemandRunStart } from '@ipodhan/shared/scheduler/data-job-slots';

export type DocumentFetchStateValue =
  | 'WANTED'
  | 'NOT_YET_FILED'
  // W-28: "we looked and could not find it" — NOT "the issuer has not filed it".
  // W-46: `document_fetch_status` gained a NOT_FOUND member (migration 0044) —
  // this state persists as itself now, no aliasing.
  | 'NOT_FOUND'
  | 'FOUND'
  | 'EXTRACTED'
  | 'EXTRACT_FAILED'
  | 'BLOCKED_ALL'
  | 'SUPERSEDED'
  | 'NOT_APPLICABLE';

/** The outcome of trying one document type in one cycle. */
export type AttemptOutcome =
  | 'found' // link present AND the download verified (matrix §3)
  | 'no_link' // the exchange ANSWERED and the field/title was empty — F3
  | 'all_sources_failed' // every source errored/timed out/served a bad file
  // T-403 r5 (4): the rung chain did not finish, so nothing was concluded. Not
  // a failure of the sources (BLOCKED_ALL would alert a P2 about an outage that
  // did not happen) and emphatically not "the company has not filed it" — which
  // is what the old `no_link` downgrade wrote. The row stays WANTED and retries.
  | 'chain_incomplete'
  | 'not_applicable'; // the type cannot exist for this issue — R9

/** The subset of a `document_fetch_state` row the pure rules reason over. */
export interface StateRow {
  docType: DocumentType;
  state: DocumentFetchStateValue;
  attempts: number;
  nextRetryAt: Date | null;
  blockedSinceAt: Date | null;
  filingDate: string | null;
  extractorVersion: string | null;
  lastAttemptAt: Date | null;
  /**
   * Stage at the last CONCLUDED attempt (`document_fetch_state.attempted_at_stage`).
   * Optional so callers/tests that predate it read as "not attempted at this stage".
   */
  attemptedAtStage?: string | null;
  /**
   * Item 44 / F-229: the row's LAST chain skipped the SEBI/company rungs as
   * `exchanges_settled_it`. Derived from `document_fetch_state.last_attempt` by
   * `toStateRow`; absent reads as false. Only `planIpoCycle` reads it, to give
   * a post-close publisher type concluded under the old rule one escalated try.
   */
  lastChainSettledByExchanges?: boolean;
  /**
   * PR #1464 fix round 1 (MINOR 2): the row's LAST chain already escalated a post-close no_link
   * past the exchanges (SEBI was asked). With `attemptedAtStage` it makes that escalation count
   * once per stage (OD-65): a CLOSED row is not re-escalated -- and SEBI's 12 MB file not
   * re-downloaded -- every data slot while it stays open. Absent reads as false.
   */
  lastChainEscalatedAfterClose?: boolean;
  /** OD-313: the row's last visit never got BSE's detail record. Derived by `toStateRow`; absent reads as false. */
  lastChainBseUnanswered?: boolean;
}

// ---------------------------------------------------------------------------
// Stage -> what is due
// ---------------------------------------------------------------------------

/**
 * Document types that BECOME due at each stage (non-cumulative), mirroring
 * decision-matrix §2 and lifecycle-plan §3. `dueDocTypesForStage` accumulates
 * them, so a late-discovered IPO (E1/F14) catches up on everything it missed in
 * one pass instead of only fetching what its current stage introduces.
 */
export const STAGE_DOCUMENT_TYPES: Record<LifecycleStage, DocumentType[]> = {
  // S0: the DRHP exists months before the IPO reaches an exchange board.
  UPCOMING: ['DRHP'],
  // S1/S2: RHP + price band ad + corrigendum, and the anchor report at T-1.
  PRE_OPEN: [
    'RHP',
    'PRICE_BAND_AD',
    'CORRIGENDUM',
    'RATIOS_BASIS_ISSUE_PRICE',
    'ANCHOR_ALLOCATION_REPORT',
  ],
  // S3: addenda appear while the issue is open.
  OPEN: ['ADDENDUM'],
  // S4: the final Prospectus and the basis-of-allotment advertisement.
  CLOSED: ['PROSPECTUS', 'BASIS_OF_ALLOTMENT_AD'],
  // S5: nothing new is filed. Listing data comes from the existing updater.
  LISTED: [],
};

const STAGE_ORDER: LifecycleStage[] = ['UPCOMING', 'PRE_OPEN', 'OPEN', 'CLOSED', 'LISTED'];

/**
 * Item 44 / F-229: the types filed once the issue has CLOSED (the final
 * Prospectus, the basis-of-allotment advertisement). The exchanges are not their
 * publisher: the issuer files the Prospectus with the RoC and SEBI publishes it
 * (F-125: NSE's own Prospectus is SEBI document 104637 while neither exchange
 * links it). So once the IPO is past its close, an exchange "no link" for one
 * of these is not an answer about whether it exists.
 */
export const POST_CLOSE_PUBLISHER_TYPES: readonly DocumentType[] = STAGE_DOCUMENT_TYPES.CLOSED;

/**
 * What an exchange `no_link` may conclude for this type at this stage (item 44).
 *
 * - `may_settle`: the exchanges may settle it (unchanged rule, B-1).
 *   FOLLOW-UP (PR #1464 MINOR 3, tracked in item 44): this includes RHP and PRICE_BAND_AD on a
 *   CLOSED/LISTED IPO, whose chains still record `exchanges_settled_it` -- only the post-close
 *   publisher types escalate here.
 * - `due_after_close`: a post-close publisher type on an IPO at CLOSED/LISTED —
 *   the exchanges cannot settle it; the SEBI and company rungs must be asked.
 * - `stage_unknown`: the stage is not one the machine knows. Fail closed: no
 *   new escalation spend on a guess, and the chain line says why.
 */
export type ExchangeNoLinkDecision = 'may_settle' | 'due_after_close' | 'stage_unknown';

export function exchangeNoLinkDecision(
  docType: DocumentType,
  stage: string | null | undefined
): ExchangeNoLinkDecision {
  if (!stage || !(STAGE_ORDER as string[]).includes(stage)) return 'stage_unknown';
  if (POST_CLOSE_PUBLISHER_TYPES.includes(docType) && (stage === 'CLOSED' || stage === 'LISTED')) {
    return 'due_after_close';
  }
  return 'may_settle';
}

/** Every document type due at or before `stage`. */
export function dueDocTypesForStage(stage: LifecycleStage): DocumentType[] {
  const idx = STAGE_ORDER.indexOf(stage);
  const out: DocumentType[] = [];
  for (let i = 0; i <= idx; i++) {
    for (const t of STAGE_DOCUMENT_TYPES[STAGE_ORDER[i]]) if (!out.includes(t)) out.push(t);
  }
  return out;
}

/**
 * Types due at `stage` for THIS issue (spec section 2.5.5, "terminal is not terminal for a fixed-price
 * issue"): a fixed-price issue has no RHP, and its Prospectus is filed before the issue opens, so
 * PROSPECTUS is due from PRE_OPEN rather than from CLOSED. Without this, BSE's `Prospectus_GID` file for a
 * fixed-price SME (named "Prospectus&GID_..") matched no due type until close and the issue showed no
 * document while it was open (E-fl-namebound, Meta Tech Ventures, BSE IPO_NO 8144). A book-built issue is
 * unchanged. Once PROSPECTUS is held, `supersededTypes` closes the RHP and DRHP hunts as before.
 */
export function dueTypesForIssue(stage: LifecycleStage, issue: IssueShape): DocumentType[] {
  const due = dueDocTypesForStage(stage);
  const preClose = stage === 'PRE_OPEN' || stage === 'OPEN';
  if (preClose && issue.isFixedPrice === true && !due.includes('PROSPECTUS')) return [...due, 'PROSPECTUS'];
  return due;
}

/**
 * Types an issuer MAY never file at all (W-28 / spec A6).
 *
 * A corrigendum or an addendum only exists if something needed correcting. Their
 * absence is never evidence of a discovery failure, so a miss on one of these
 * stays NOT_YET_FILED for as long as the issue can still produce one — and once
 * the IPO has LISTED, no further corrigendum or addendum can ever be filed, so
 * the row becomes NOT_APPLICABLE and the IPO stops generating fetches forever
 * (ledger W-40: a listed IPO was still burning a full rung chain every cycle).
 */
export const OPTIONAL_DOCUMENT_TYPES: DocumentType[] = ['CORRIGENDUM', 'ADDENDUM'];

export function isOptionalDocType(docType: DocumentType): boolean {
  return OPTIONAL_DOCUMENT_TYPES.includes(docType);
}

/** True once no further filing of `docType` can ever be made for this issue. */
export function isPermanentlyPastDue(docType: DocumentType, stage: LifecycleStage): boolean {
  return stage === 'LISTED' && isOptionalDocType(docType);
}

/**
 * W-143: has this row EVER been attempted? A never-attempted optional type
 * (no row at all, or a row still sitting at `attempts: 0` in its initial
 * `WANTED` state) must NOT be folded into `notApplicable` on first sight of
 * LISTED — that retires it with zero network calls, zero attempts, forever
 * (the 358-IPO / 0-CORRIGENDUM prod gap).
 *
 * The `attempts >= 1` check covers the ordinary case. The NOT_YET_FILED /
 * NOT_FOUND state check (round 2 review) is NOT what retires a type missed
 * WHILE the IPO is already at LISTED — that miss goes straight to
 * NOT_APPLICABLE inside `applyOutcome`'s `no_link` branch (it checks
 * `isPermanentlyPastDue` before this function is ever consulted again), and
 * a subsequent cycle retires it via `closedStates`, never reaching this
 * filter at all. What the state check DOES catch: a row that missed at an
 * EARLIER stage (e.g. a CORRIGENDUM miss at PRE_OPEN, which is NOT
 * permanently-past-due there and so is left at NOT_YET_FILED WITHOUT
 * `attempts` being bumped — see the `notYetFiled` branch above) and is only
 * now, on a later cycle, being evaluated for the first time against LISTED.
 * Without this branch that row would look never-attempted and get a spurious
 * extra due cycle it does not need.
 */
function hasBeenAttempted(row: StateRow | undefined): boolean {
  if (!row) return false;
  if ((row.attempts ?? 0) >= 1) return true;
  return row.state === 'NOT_YET_FILED' || row.state === 'NOT_FOUND';
}

/**
 * True when the stage says this filing is not DUE yet — the only honest reason
 * to write NOT_YET_FILED (W-28). Everything else that fails to find a filing is
 * a discovery miss, not a statement about what the issuer has done.
 */
export function isNotDueYet(docType: DocumentType, stage: LifecycleStage): boolean {
  return !dueDocTypesForStage(stage).includes(docType);
}

/** What we know about the issue that makes some document types impossible. */
export interface IssueShape {
  /** A fixed-price issue has no price band and no anchor round. */
  isFixedPrice?: boolean;
  withdrawn?: boolean;
  /**
   * Item 24 (#795): `ipos.offering_type`. Absent = 'IPO'. See the offering-type
   * guard in `notApplicableTypes`.
   */
  offeringType?: string | null;
}

/**
 * R9 — types that CANNOT exist for this issue, and so must be marked
 * NOT_APPLICABLE once and never retried. Retrying a price-band advertisement
 * on a fixed-price issue every 30 minutes forever is a self-inflicted
 * BLOCKED_ALL that would drown the real alerts.
 */
export function notApplicableTypes(issue: IssueShape): DocumentType[] {
  // A withdrawn issue will never file ANYTHING further, so every type is
  // permanently not applicable (matrix F15). Returning [] here — as the first
  // cut did — meant `planIpoCycle` merely SKIPPED the IPO, leaving any
  // BLOCKED_ALL row blocked forever and the nightly m_blocked_all_age check
  // failing every night with nothing anyone could do about it.
  if (issue.withdrawn === true) return [...DOCUMENT_TYPES];
  // Item 24 (#795): an EXPLICIT offering-type guard, checked BEFORE
  // `isFixedPrice`. `isFixedPrice` is derived from a price that is PRESENT
  // (min === max), so with a NULL band it is false and 24 measured rows
  // (19 OFS, 4 NCD, 1 RIGHTS) escape it — and once item 24 promotes on
  // open_date rather than on the band, those rows would be sent hunting a
  // price band ad that their offering type can never file: permanent
  // BLOCKED_ALL and the W-40 alert churn this repo already fought.
  // Measured: only offering_type='IPO' has ever held a PRICE_BAND_AD, 21/21.
  if (!isBandBearingOfferingType(issue.offeringType)) {
    return ['PRICE_BAND_AD', 'ANCHOR_ALLOCATION_REPORT'];
  }
  if (issue.isFixedPrice !== true) return [];
  // No band to advertise, and no anchor round in a fixed-price issue.
  return ['PRICE_BAND_AD', 'ANCHOR_ALLOCATION_REPORT'];
}

/**
 * Which types a filing we ALREADY HAVE replaces (F-3, matrix "a later filing
 * supersedes").
 *
 * The DRHP is the draft of the RHP and the RHP is the draft of the Prospectus.
 * Once the later one is in hand, chasing the earlier one is not merely wasted —
 * it is actively harmful, because it ends as BLOCKED_ALL and fires a P2 alert.
 * Observed live 2026-08-28: a CLOSED IPO whose RHP was FOUND alerted on its
 * DRHP, because SEBI's draft-filings list no longer shows a June-2026 draft. An
 * alert nobody can act on is noise, and noise is how real alerts get ignored.
 */
export const SUPERSEDED_BY: Partial<Record<DocumentType, DocumentType[]>> = {
  PROSPECTUS: ['RHP', 'DRHP'],
  RHP: ['DRHP'],
};

/**
 * States that mean "we hold this document".
 *
 * Item 24 round 2 (N1): EXPORTED, because the same three states were written out
 * by hand as an inline SQL string list in two query files with no import - the
 * `one-concept-several-definitions` class. A state added here but forgotten in a
 * query makes that query silently narrower than the rule it claims to implement.
 * Both queries now build their `IN (...)` from `heldStatesSqlList()` below.
 */
export const HELD_STATES: DocumentFetchStateValue[] = ['FOUND', 'EXTRACTED', 'EXTRACT_FAILED'];

/**
 * `HELD_STATES` as the body of a SQL `IN (...)` list: `'FOUND', 'EXTRACTED', ...`.
 *
 * Safe to interpolate: the values are a module-level literal array of enum
 * members, never user input, and every one is a bare identifier-shaped token.
 */
export function heldStatesSqlList(): string {
  return HELD_STATES.map((state) => `'${state}'`).join(', ');
}

/** Types made moot by a document this IPO already holds (F-3). */
export function supersededTypes(rows: StateRow[]): DocumentType[] {
  const byType = new Map(rows.map((r) => [r.docType, r]));
  const out = new Set<DocumentType>();
  for (const [later, earlier] of Object.entries(SUPERSEDED_BY) as [DocumentType, DocumentType[]][]) {
    const laterRow = byType.get(later);
    if (!laterRow || !HELD_STATES.includes(laterRow.state)) continue;
    for (const t of earlier) {
      const row = byType.get(t);
      // Only rows still being chased. A DRHP we actually hold stays FOUND —
      // supersession closes the HUNT, it does not discard a document.
      if (row && OPEN_STATES.includes(row.state)) out.add(t);
    }
  }
  return [...out];
}

// ---------------------------------------------------------------------------
// Which states are still open
// ---------------------------------------------------------------------------

export interface CycleOptions {
  /**
   * WP C wires the extractor. Until then FOUND is TERMINAL: the document is on
   * disk and there is nothing further this cycle can do with it, so an IPO whose
   * filings are all FOUND must cost zero network calls. Once extraction is
   * wired, FOUND becomes open again (it is waiting to be read) and the cycle
   * picks it up — no other code changes.
   */
  extractionEnabled?: boolean;
  /** Bumping this re-queues EXTRACTED rows built by an older extractor (R5). */
  extractorVersion?: string;
  now?: Date;
  /**
   * OD-81 event 2 / §2.5.1 trigger 3: the newest time a document for this IPO was
   * first seen (`documents.uploaded_at`, any writer). A LISTED row already
   * attempted at LISTED becomes due again only when a document for the IPO was
   * first seen AFTER that row's last attempt. Absent = no such event known.
   */
  newestDocumentSeenAt?: Date | null;
  /**
   * OD-313: the IPO row holds its BSE issue number, so BSE's detail record (the only route to a closed BSE
   * issue's filings) can be asked. A LISTED row whose last visit never got that record is due again.
   */
  bseNumberHeld?: boolean;
  /** OD-351: SEBI's final-prospectus list names this LISTED IPO, which holds no prospectus. */
  sebiListsFinal?: boolean;
}

/** The states from which a document may still be fetched. */
export const OPEN_STATES: DocumentFetchStateValue[] = [
  'WANTED',
  'NOT_YET_FILED',
  'NOT_FOUND',
  'BLOCKED_ALL',
];

/**
 * W-46: the `document_fetch_status` DB enum gained a NOT_FOUND member
 * (migration 0044), so every decided state now persists as itself. A
 * decided-vs-persisted split may return for a future state the enum still
 * lacks — `toPersistedState` stays as the single choke point for that
 * mapping (currently the identity function) so the runner's `state_intent`
 * lineage logic (`document-discovery-runner.ts`) needs no change either way.
 */
export type PersistedFetchStateValue = DocumentFetchStateValue;

/** Map a decided state onto a value the `document_fetch_status` enum accepts. */
export function toPersistedState(state: DocumentFetchStateValue): PersistedFetchStateValue {
  return state;
}

/** States that need no further work this cycle. */
export function closedStates(options: CycleOptions = {}): DocumentFetchStateValue[] {
  const closed: DocumentFetchStateValue[] = [
    'EXTRACTED',
    'SUPERSEDED',
    'NOT_APPLICABLE',
    // No automatic retry until extractor_version changes (§7.3) — handled by R5.
    'EXTRACT_FAILED',
  ];
  if (options.extractionEnabled !== true) closed.push('FOUND');
  return closed;
}

/**
 * R5 — an EXTRACTED row whose `extractor_version` is older than the current one
 * is re-queued for extraction exactly once. This is the ONLY case an EXTRACTED
 * row is reprocessed.
 */
export function needsReExtraction(row: StateRow, options: CycleOptions): boolean {
  if (options.extractionEnabled !== true) return false;
  if (!options.extractorVersion) return false;
  if (row.state !== 'EXTRACTED' && row.state !== 'EXTRACT_FAILED') return false;
  return row.extractorVersion !== options.extractorVersion;
}

// ---------------------------------------------------------------------------
// The per-cycle plan
// ---------------------------------------------------------------------------

export interface CyclePlan {
  /** Document types to look for this cycle, in stage order. */
  due: DocumentType[];
  /** Types with no state row yet — the runner creates them as WANTED. */
  missingRows: DocumentType[];
  /** Types to mark NOT_APPLICABLE once (R9). */
  toMarkNotApplicable: DocumentType[];
  /**
   * Types a LATER filing has already replaced, to mark SUPERSEDED once (F-3).
   */
  toMarkSuperseded: DocumentType[];
  /**
   * TRUE when this IPO must be skipped entirely, WITHOUT a single network call.
   * The whole point of the state table (§7.2, "found + read = don't touch").
   */
  skipIpo: boolean;
  reason: string;
}

/**
 * Decide what one IPO costs this cycle.
 *
 * Returns `skipIpo: true` — and an empty `due` — whenever nothing is
 * outstanding, whether that is because everything is accounted for or because
 * every open row was already attempted in the current data slot (F-151). The runner MUST make
 * no request at all in that case; that is what makes run 2 of the acceptance
 * run cost zero calls.
 */
export function planIpoCycle(params: {
  stage: LifecycleStage;
  rows: StateRow[];
  issue?: IssueShape;
  options?: CycleOptions;
}): CyclePlan {
  const options = params.options ?? {};
  const now = options.now ?? new Date();
  const issue = params.issue ?? {};

  const byType = new Map(params.rows.map((r) => [r.docType, r]));

  // R10 / F15: a withdrawn issue stops fetching entirely; documents are kept.
  // It must first CLOSE every still-open row, exactly once, or a BLOCKED_ALL row
  // stays blocked forever and the nightly age check fails permanently.
  if (issue.withdrawn === true) {
    const stillOpen = params.rows
      .filter((r) => OPEN_STATES.includes(r.state))
      .map((r) => r.docType);
    return {
      due: [],
      missingRows: [],
      toMarkNotApplicable: stillOpen,
      toMarkSuperseded: [],
      // Skip only once there is nothing left to close — so the marking pass
      // happens on the first cycle after withdrawal and never again.
      skipIpo: stillOpen.length === 0,
      reason:
        stillOpen.length === 0
          ? 'issue withdrawn — fetching stopped, documents retained (F15)'
          : `issue withdrawn — closing ${stillOpen.length} open row(s) as NOT_APPLICABLE (F15)`,
    };
  }
  const closed = new Set(closedStates(options));
  // W-40/A6: once the IPO has LISTED, no corrigendum or addendum can ever be
  // filed. Left out of this list they stayed due forever (they are cumulative
  // from PRE_OPEN/OPEN), so every listed IPO in the live window burned a full
  // four-rung chain per type per cycle for filings that cannot exist.
  const notApplicable = [
    ...notApplicableTypes(issue),
    // W-143: a never-attempted optional type gets ONE real due cycle before
    // being retired — `hasBeenAttempted` is what tells "genuinely never
    // filed" (attempted, came back empty) apart from "never even asked".
    ...dueDocTypesForStage(params.stage).filter(
      (t) => isPermanentlyPastDue(t, params.stage) && hasBeenAttempted(byType.get(t))
    ),
  ];

  const toMarkNotApplicable = notApplicable.filter(
    (t) => (byType.get(t)?.state ?? 'WANTED') !== 'NOT_APPLICABLE'
  );

  // F-3: a later filing in hand closes the hunt for its drafts, BEFORE anything
  // is called due — otherwise the superseded type is fetched, fails, and alerts.
  const superseded = supersededTypes(params.rows);

  const due: DocumentType[] = [];
  const missingRows: DocumentType[] = [];

  for (const docType of dueTypesForIssue(params.stage, issue)) {
    if (notApplicable.includes(docType)) continue;
    if (superseded.includes(docType)) continue;

    const row = byType.get(docType);
    if (!row) {
      missingRows.push(docType);
      due.push(docType);
      continue;
    }

    if (closed.has(row.state) && !needsReExtraction(row, options)) continue;

    // Still open — but was it already attempted in THIS data slot? (F-151,
    // spec §2.1 "The timed backoff retry is removed", OD-21, OD-33.)
    // OD-178: a staging wake started by hand tries it once more, unless this run already did.
    const onDemandStart = getOnDemandRunStart();
    const retriedOnDemand = onDemandStart !== null && (!row.lastAttemptAt || row.lastAttemptAt.getTime() < onDemandStart.getTime());
    if (attemptedThisSlot(row, now) && !retriedOnDemand) continue;

    // Round 2 (OD-56 "once per STAGE CHANGE, never more", §2.5.1 "never on a
    // backoff timer", OD-81): a LISTED IPO's open row is attempted ONCE after
    // the IPO entered LISTED. After that it is not due, so it neither holds the
    // data slot open nor spends a LISTED cap slot, until a NEW document for the
    // IPO is first seen after the row's last attempt (OD-81 event 2). A missing
    // row (a doc type first seen) is handled above: it is always due.
    // Item 44 / F-229: a post-close publisher type whose last chain was
    // "settled" by the exchanges was concluded under a rule that never asked
    // SEBI. It gets one more attempt; that attempt escalates, its chain no
    // longer reads settled, and the row falls back under OD-56 by itself.
    const reopenForPublisherRung =
      row.lastChainSettledByExchanges === true &&
      exchangeNoLinkDecision(docType, params.stage) === 'due_after_close';
    // PR #1464 fix round 1 (MINOR 2, OD-65 once per stage): at CLOSED, a post-close publisher
    // type whose chain already asked SEBI in THIS stage is not attempted again until the stage
    // changes (CLOSED -> LISTED is due again). LISTED already holds this through `listedRowDue`.
    if (
      params.stage === 'CLOSED' &&
      row.lastChainEscalatedAfterClose === true &&
      row.attemptedAtStage === 'CLOSED' &&
      exchangeNoLinkDecision(docType, params.stage) === 'due_after_close'
    ) {
      continue;
    }
    if (
      params.stage === 'LISTED' &&
      !reopenForPublisherRung &&
      !(options.sebiListsFinal === true && docType === 'PROSPECTUS') &&
      !listedRowDue(row, options.newestDocumentSeenAt ?? null, options.bseNumberHeld === true)
    ) {
      continue;
    }

    due.push(docType);
  }

  const skipIpo =
    due.length === 0 && toMarkNotApplicable.length === 0 && superseded.length === 0;
  return {
    due,
    missingRows,
    toMarkNotApplicable,
    toMarkSuperseded: superseded,
    skipIpo,
    reason: skipIpo
      ? 'nothing due — every document is found or already attempted this data slot (zero network calls)'
      : `${due.length} document type(s) due at stage ${params.stage}`,
  };
}

// ---------------------------------------------------------------------------
// Transitions
// ---------------------------------------------------------------------------

/**
 * How many consecutive NOT_FOUND attempts before the row is escalated to
 * BLOCKED_ALL and the owner is alerted (W-28). Since F-151 an open row is
 * attempted at most once per OD-19 data slot, so this counts SLOTS, not
 * 60-minute ticks: five slots (under two days at three slots a day) of "every
 * rung answered and nobody has it" is no longer a transient miss — either the
 * document is somewhere we do not look, or a source's shape changed.
 */
export const NOT_FOUND_MAX_ATTEMPTS = 5;

/**
 * When may this row be attempted again? The start of the NEXT OD-19 data slot
 * (00:00, 08:00, 14:00 IST) for an open state; null for a closed state, so a
 * closed row can never be scheduled by accident.
 *
 * F-151: this replaced a per-state elapsed-time ladder (30 min / 60 min /
 * 6 h). With wakes every 30 minutes that ladder made the same open documents
 * due on every continuation wake, so the discovery pass never finished and
 * the data slot never logged `complete`. The value written here is a slot
 * boundary, never `now + N minutes` (spec §2.1, OD-21, OD-33, §2.5.1: "never
 * on a backoff timer").
 */
export function nextAttemptSlotStart(state: DocumentFetchStateValue, now: Date): Date | null {
  switch (state) {
    case 'WANTED':
    case 'NOT_YET_FILED':
    case 'NOT_FOUND':
    case 'BLOCKED_ALL':
      return nextDataJobSlotBoundary(now);
    default:
      return null;
  }
}

/**
 * True when an open row was already attempted in the data slot `now` falls in.
 *
 * `next_retry_at` may hold ONLY a slot start (`nextAttemptSlotStart`). A value
 * that is not a slot boundary was written by the removed elapsed-time ladder
 * (rows on staging/prod before F-151); it is not honoured, so such a row is
 * due on its first wake after deploy and gets a slot value from then on.
 */
export function attemptedThisSlot(row: Pick<StateRow, 'nextRetryAt'>, now: Date): boolean {
  const next = row.nextRetryAt;
  if (!next) return false;
  if (!isDataJobSlotBoundary(next)) return false;
  return next.getTime() > now.getTime();
}

/**
 * Is an OPEN row of a LISTED IPO due (round 2 of #943)? Due when it has not had
 * a concluded attempt since the IPO entered LISTED (`attemptedAtStage` is not
 * LISTED), when a document for the IPO was first seen after its last attempt, or
 * when the IPO now holds its BSE issue number and that attempt never got BSE's detail record (OD-313).
 * Never due merely because time passed: that is the timer F-151 removed.
 */
export function listedRowDue(
  row: Pick<StateRow, 'attemptedAtStage' | 'lastAttemptAt' | 'lastChainBseUnanswered'>,
  newestDocumentSeenAt: Date | null,
  bseNumberHeld = false
): boolean {
  if (row.attemptedAtStage !== 'LISTED') return true;
  if (bseNumberHeld && row.lastChainBseUnanswered) return true;
  if (!newestDocumentSeenAt) return false;
  if (!row.lastAttemptAt) return true;
  return newestDocumentSeenAt.getTime() > row.lastAttemptAt.getTime();
}

/** A pure outage (every source failed) is visited at most this many times before the stage is stamped (E1688). */
export const OUTAGE_MAX_ATTEMPTS = 3;

/** The CHAIN line a still-due outage visit leaves in `last_attempt`, so the next visit can count this stage's visits. */
export function outageVisitMarker(stage: string, visit: number): string {
  return `outage_visit[${stage}]: ${visit}`;
}

/**
 * How many outage visits at `stage` the row's last attempt already made. Only a row that is still
 * BLOCKED_ALL carries a count; any other state, an earlier stage or a concluded visit reads 0.
 * The count lives in the existing `last_attempt` log (no column), scoped to the stage so a row
 * blocked at OPEN starts its LISTED outage at 0.
 */
export function priorOutageVisits(
  lastAttempt: readonly { source?: string; outcome?: string }[] | null | undefined,
  stage: string,
  priorState: string | null | undefined
): number {
  if (priorState !== 'BLOCKED_ALL' || !Array.isArray(lastAttempt)) return 0;
  const prefix = `outage_visit[${stage}]: `;
  const line = lastAttempt.find((a) => a?.source === 'CHAIN' && String(a.outcome ?? '').startsWith(prefix));
  const n = line ? Number.parseInt(String(line.outcome).slice(prefix.length), 10) : 0;
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * E1688 (OD-56): `all_sources_failed` is an outage, not a concluded read, so its first
 * OUTAGE_MAX_ATTEMPTS - 1 visits at a stage must not stamp `attempted_at_stage` (that would lock a
 * LISTED row out through `listedRowDue`). The row stays due on the next data slots; the
 * OUTAGE_MAX_ATTEMPTS-th visit stamps and the row then waits for the normal OD-56 events. Counted in
 * visits at this stage, never a timer.
 */
export function outageStaysDue(outcome: AttemptOutcome, priorVisits: number): boolean {
  return outcome === 'all_sources_failed' && priorVisits + 1 < OUTAGE_MAX_ATTEMPTS;
}

/** The CHAIN line kept while a reopened visit made WITH the number has not concluded (OD-313). */
export function bseUnansweredMarker(visit: number): string {
  return `bse_unanswered: ${visit}`;
}

type AttemptLine = { source?: string; outcome?: string };

/**
 * OD-313: did the last visit end without BSE's detail record? Either it held no number (`not_on_board`,
 * `board_unavailable`) or a visit with the number did not conclude (the marker). CANDIDATE_IPOS_SQL reads the same lines.
 */
export function chainBseUnanswered(lastAttempt: readonly AttemptLine[] | null | undefined): boolean {
  if (!Array.isArray(lastAttempt)) return false;
  return lastAttempt.some(
    (a) =>
      (a?.source === 'BSE' && (a.outcome === 'not_on_board' || a.outcome === 'board_unavailable')) ||
      (a?.source === 'CHAIN' && String(a.outcome ?? '').startsWith('bse_unanswered: '))
  );
}

/**
 * OD-313 with OD-226's limit: after a visit made with the number, the marker to keep (the row stays due), or
 * null when the visit concluded, nothing was owed, or this was the OUTAGE_MAX_ATTEMPTS-th open visit. A visit is
 * open when BSE's detail record did not answer, or the chain ended in an outage (a failed download) or incomplete.
 */
export function nextBseUnansweredMarker(
  before: readonly AttemptLine[] | null | undefined,
  thisVisit: readonly AttemptLine[],
  bseNumberHeld: boolean,
  outcome: AttemptOutcome
): string | null {
  if (!bseNumberHeld || !chainBseUnanswered(before)) return null;
  const answered = thisVisit.some((a) => a.source === 'BSE' && (a.outcome === 'ok' || a.outcome === 'no_detail_row'));
  if (answered && outcome !== 'all_sources_failed' && outcome !== 'chain_incomplete') return null;
  const line = before?.find((a) => a?.source === 'CHAIN' && String(a.outcome ?? '').startsWith('bse_unanswered: '));
  const prior = line ? Number.parseInt(String(line.outcome).slice('bse_unanswered: '.length), 10) || 0 : 0;
  return prior + 1 < OUTAGE_MAX_ATTEMPTS ? bseUnansweredMarker(prior + 1) : null;
}

export interface Transition {
  state: DocumentFetchStateValue;
  nextRetryAt: Date | null;
  blockedSinceAt: Date | null;
  /** True the first time BLOCKED_ALL is entered — the P2 alert trigger (§7.3). */
  alert: boolean;
  reason: string;
}

/**
 * Apply one cycle's outcome to one row.
 *
 * NOT_YET_FILED is emphatically NOT a failure: `attempts` still counts the try
 * (it is a record of work done) but nothing is alerted and the row goes back on
 * the once-per-data-slot schedule (F-151). Treating "the company has not filed it yet" as an error
 * is what would fill the audit with noise and hide the real BLOCKED_ALL rows.
 */
export interface OutcomeContext {
  /** The IPO's lifecycle stage — decides what a miss MEANS (W-28). */
  stage?: LifecycleStage;
}

export function applyOutcome(
  row: StateRow,
  outcome: AttemptOutcome,
  now: Date = new Date(),
  context: OutcomeContext = {}
): Transition {
  switch (outcome) {
    case 'found':
      return {
        state: 'FOUND',
        nextRetryAt: null,
        blockedSinceAt: null,
        alert: false,
        reason: 'link found and download verified',
      };

    case 'not_applicable':
      return {
        state: 'NOT_APPLICABLE',
        nextRetryAt: null,
        blockedSinceAt: null,
        alert: false,
        reason: 'document type cannot exist for this issue (R9)',
      };

    case 'chain_incomplete':
      return {
        state: 'WANTED',
        nextRetryAt: nextAttemptSlotStart('WANTED', now),
        // r6 (4): PRESERVED, not cleared. `blockedSinceAt` is the outage clock —
        // the owner's alert and the nightly
        // `m_blocked_all_age` check ages rows by it. A chain that concluded
        // nothing has learned nothing about the outage either, so resetting the
        // clock here would make a document that has been unreachable for a week
        // look freshly blocked on every cycle it fails to finish.
        blockedSinceAt: row.blockedSinceAt ?? null,
        alert: false,
        reason: 'the rung chain ran short — nothing was concluded, retry (G4)',
      };

    case 'no_link': {
      // W-28. "Every rung answered and none of them had it" is TWO different
      // facts depending on the stage, and the old code wrote the flattering one
      // for both. A DRHP missing on an UPCOMING IPO is a DISCOVERY MISS — the
      // issuer filed it months ago — yet the row said NOT_YET_FILED, which the
      // E12 badge renders as "not filed yet" and the scheduler reads as "just
      // wait". NOT_YET_FILED is now reserved for the two cases where it is true:
      // the stage says the filing is not due yet, and an optional filing the
      // issue may still produce.
      const stage = context.stage;

      if (stage && isPermanentlyPastDue(row.docType, stage)) {
        return {
          state: 'NOT_APPLICABLE',
          nextRetryAt: null,
          blockedSinceAt: null,
          alert: false,
          reason: `${row.docType} can no longer be filed once the IPO has LISTED (A6/W-40) — terminal, no further fetches`,
        };
      }

      const notYetFiled =
        !stage || isNotDueYet(row.docType, stage) || isOptionalDocType(row.docType);
      if (notYetFiled) {
        return {
          state: 'NOT_YET_FILED',
          nextRetryAt: nextAttemptSlotStart('NOT_YET_FILED', now),
          blockedSinceAt: null,
          alert: false,
          reason: stage
            ? `${row.docType} is not due (or is optional) at stage ${stage} — not filed yet (F3), not a failure`
            : 'exchange answered with an empty field — not filed yet (F3), not a failure',
        };
      }

      // Due at this stage and still not found: a miss, tried once per data slot, with
      // an escalation to BLOCKED_ALL so the owner eventually hears about it
      // rather than the row sitting in a permanently reassuring state.
      const attempts = (row.attempts ?? 0) + 1;
      if (attempts >= NOT_FOUND_MAX_ATTEMPTS) {
        const blockedSinceAt = row.blockedSinceAt ?? now;
        return {
          state: 'BLOCKED_ALL',
          nextRetryAt: nextAttemptSlotStart('BLOCKED_ALL', now),
          blockedSinceAt,
          alert: row.state !== 'BLOCKED_ALL',
          reason: `${row.docType} is due at stage ${stage} and was not found in ${attempts} attempts — escalated (W-28)`,
        };
      }
      return {
        state: 'NOT_FOUND',
        nextRetryAt: nextAttemptSlotStart('NOT_FOUND', now),
        // The outage clock is not ours to reset: every rung ANSWERED here, so we
        // learned nothing about any prior outage this row was carrying.
        blockedSinceAt: row.blockedSinceAt ?? null,
        alert: false,
        reason: `${row.docType} is due at stage ${stage} but no source carried it — discovery miss, attempt ${attempts}/${NOT_FOUND_MAX_ATTEMPTS} (W-28)`,
      };
    }

    case 'all_sources_failed': {
      // Keep the ORIGINAL blockedSinceAt so the outage age is measured from the outage,
      // not the time since the most recent attempt. r7: read it regardless of
      // the row's PRIOR state, not only when that state was already
      // BLOCKED_ALL — a row that passed through `chain_incomplete` (WANTED)
      // still carries a `blockedSinceAt` clock from before it entered that
      // state (chain_incomplete preserves it too, per the case above), and
      // that clock must survive into BLOCKED_ALL rather than being reset here.
      const blockedSinceAt = row.blockedSinceAt ?? now;
      return {
        state: 'BLOCKED_ALL',
        nextRetryAt: nextAttemptSlotStart('BLOCKED_ALL', now),
        blockedSinceAt,
        alert: row.state !== 'BLOCKED_ALL', // P2 once on entry, not every cycle
        reason: 'every source failed',
      };
    }
    default: {
      // Not reachable through the type system, but `strict: false` lets an
      // unassigned `outcome` arrive here as undefined — which previously made
      // this function return undefined and the caller throw on `.state`, three
      // frames away from the actual mistake. Fail where the mistake is.
      throw new Error(`applyOutcome: unknown outcome ${String(outcome)}`);
    }
  }
}

// ---------------------------------------------------------------------------
// Supersession
// ---------------------------------------------------------------------------

export interface SupersessionCandidate {
  docType: DocumentType;
  filingDate: string | null;
  sha256?: string | null;
}

export type SupersessionDecision =
  | { action: 'none'; reason: string }
  | { action: 'update_url_only'; reason: string }
  | { action: 'supersede'; supersededTypes: DocumentType[]; reason: string };

/**
 * Decide what an incoming document does to what we already hold.
 *
 * Ordering is by `filing_date`, NEVER by fetch order (lifecycle-plan E1/E8): a
 * late-discovered IPO fetches its filings newest-first, so "the one that arrived
 * second" is routinely the OLDER document and must not overwrite the newer one.
 *
 * R3 is handled here too: an identical sha256 means the same bytes reached us by
 * a different URL, so nothing is superseded and nothing is re-extracted — only
 * the URL list on the existing row grows.
 *
 * NOT YET WIRED — WP C consumes this (see the module header). Implemented and
 * tested now because the ordering rule is the part that is easy to get wrong
 * later and expensive to notice: it decides which of two filings wins.
 */
export function decideSupersession(
  existing: { docType: DocumentType; filingDate: string | null; sha256?: string | null } | null,
  incoming: SupersessionCandidate,
  alsoHeld: DocumentType[] = []
): SupersessionDecision {
  if (existing && incoming.sha256 && existing.sha256 && existing.sha256 === incoming.sha256) {
    return {
      action: 'update_url_only',
      reason: 'identical sha256 — same document via a different URL (R3): no re-download, no re-extract',
    };
  }

  if (existing && existing.docType === incoming.docType) {
    // R4 — same type, different bytes (a re-uploaded RHP). Newer filing wins.
    if (!isStrictlyNewer(incoming.filingDate, existing.filingDate)) {
      return {
        action: 'none',
        reason: `incoming filing_date ${incoming.filingDate ?? '(none)'} is not newer than ${existing.filingDate ?? '(none)'} — kept as-is`,
      };
    }
    return {
      action: 'supersede',
      supersededTypes: [existing.docType],
      reason: 'newer filing of the same type (R4) — old row deactivated',
    };
  }

  // A superseding TYPE arriving supersedes the filings it overrides.
  if (!SUPERSEDING_TYPES.includes(incoming.docType)) {
    return { action: 'none', reason: `${incoming.docType} supersedes nothing` };
  }
  const outranked = alsoHeld.filter(
    (t) => DOCUMENT_PRECEDENCE[t] < DOCUMENT_PRECEDENCE[incoming.docType]
  );
  if (outranked.length === 0) {
    return { action: 'none', reason: `${incoming.docType} outranks nothing currently held` };
  }
  return {
    action: 'supersede',
    supersededTypes: outranked,
    reason: `${incoming.docType} outranks ${outranked.join(', ')} for the fields it carries`,
  };
}

// ---------------------------------------------------------------------------
// Plan-row supersession (spec §2.5, §2.5.1 trigger 3, §2.5.5 rules 1 and 3,
// OD-65, OD-90; item 6)
// ---------------------------------------------------------------------------

/** A stored document as the plan-row comparator sees it. */
export interface PlanDocumentRef {
  id: string;
  /** `documents.type`; an unknown type (legacy enum value) never outranks and is never outranked. */
  docType: string;
  filingDate: string | null;
  sha256?: string | null;
}

export type PlanRowSupersession =
  | { supersede: true; reason: string }
  | { supersede: false; unordered: boolean; reason: string };

/**
 * Types that never reopen a plan row by themselves. OD-90 (2026-09-24): a
 * corrigendum is applied only after ADMIN review, as suggestions — so the two
 * §2.5.5 corrigendum tests become "a corrigendum never reopens a plan row".
 * ADDENDUM is unread today (F-163) and is held to the same rule.
 */
export const NON_REOPENING_TYPES: readonly string[] = SHARED_NON_REOPENING_TYPES;

/**
 * Does `incoming` (a COMPLETED document of the same IPO) supersede `chosen`
 * (the plan row's `chosen_document_id`) for a field whose document family is
 * `family` (`docTypeFamily(manifest documentType)`)?
 *
 * §2.5: "A field is not re-asked while chosen_document_id is still the best
 * available document, of the highest-precedence type, for that field" — so
 * only a document whose type can carry the field (its family) is a candidate.
 *
 * - The same document is never a supersessor (OD-65: one read per document).
 * - CORRIGENDUM / ADDENDUM never supersede (OD-90).
 * - Same type (§2.5.5 Rule 1): the later `filing_date` of the SOURCE documents
 *   wins, never the extraction completion order — delegated to
 *   `decideSupersession`, the one same-type ordering rule (R3 sha256 and R4).
 *   Either date missing => NOT superseded and reported `unordered` (inferred,
 *   not spec-stated: the spec orders by filing_date and is silent on a missing
 *   one; keeping a value beats guessing).
 * - Different types: `DOCUMENT_PRECEDENCE` decides, regardless of filing_date —
 *   EXCEPT §2.5.5 Rule 3: for a FIXED-PRICE issue the prospectus is the
 *   baseline, not terminal, so a later-filed family document supersedes it
 *   (both dates needed; else `unordered`). For a book-built issue the
 *   prospectus is terminal, which the precedence table already expresses.
 */
export function decidePlanRowSupersession(
  chosen: PlanDocumentRef,
  incoming: PlanDocumentRef,
  opts: { family: readonly string[]; fixedPrice: boolean; column?: string }
): PlanRowSupersession {
  // One rule for the scraper and the PULL-FROZEN audit: scraper/config/plan-supersession-rule.mjs.
  return sharedPlanRowRule(chosen, incoming, opts) as PlanRowSupersession;
}

/**
 * The best COMPLETED document for a field, by the SAME comparator supersession
 * uses — so a reopened row is re-answered from the document that reopened it,
 * never from the one it was reopened away from. Starts from the first
 * candidate in family order (the walk's historical preference, which still
 * breaks an `unordered` tie) and replaces it whenever a later candidate
 * supersedes it.
 */
export function bestPlanDocument<T extends PlanDocumentRef>(
  candidatesInFamilyOrder: readonly T[],
  opts: { family: readonly string[]; fixedPrice: boolean; column?: string }
): T | undefined {
  let best: T | undefined;
  for (const c of candidatesInFamilyOrder) {
    if (!best) best = c;
    else if (decidePlanRowSupersession(best, c, opts).supersede) best = c;
  }
  return best;
}

export interface PlanRowSupersessorResult<T extends PlanDocumentRef> {
  /** The document the row is reopened in favour of, or undefined when it stays SUPPLIED. */
  supersededBy: T | undefined;
  reason: string;
  /** Same-type candidates that could not be ordered (a missing filing_date) — logged, never acted on. */
  unordered: T[];
}

/**
 * One plan row against every COMPLETED document of its IPO: the one place that
 * turns the pairwise rule into "reopen or not, and in favour of what". Used by
 * the extraction write path, the dry-run tool and (through the same rule) the
 * PULL-FROZEN audit check.
 */
export function findPlanRowSupersessor<T extends PlanDocumentRef>(
  chosen: PlanDocumentRef,
  candidates: readonly T[],
  opts: { family: readonly string[]; fixedPrice: boolean; column?: string }
): PlanRowSupersessorResult<T> {
  const supersessors: T[] = [];
  const unordered: T[] = [];
  let lastReason = 'no COMPLETED document outranks the chosen one';
  for (const c of candidates) {
    const d = decidePlanRowSupersession(chosen, c, opts);
    if (d.supersede) {
      supersessors.push(c);
      lastReason = d.reason;
    } else if ('unordered' in d && d.unordered) {
      unordered.push(c);
    }
  }
  const ordered = [...supersessors].sort(
    (a, b) => opts.family.indexOf(a.docType) - opts.family.indexOf(b.docType)
  );
  const supersededBy = bestPlanDocument(ordered, opts);
  if (supersededBy) lastReason = decidePlanRowSupersession(chosen, supersededBy, opts).reason;
  return { supersededBy, reason: lastReason, unordered };
}

/**
 * §2.5.5 Rule 3's fixed-price test: `ipo_details.issue_type`, and where that is
 * null, "floor = cap" is taken as fixed-price (the spec's written fallback).
 */
export function isFixedPriceIssue(issueType: string | null | undefined, floor: number | null, cap: number | null): boolean {
  return sharedIsFixedPrice(issueType, floor, cap);
}

/** True when `a` is a strictly later filing date than `b`. A null date never wins. */
export function isStrictlyNewer(a: string | null, b: string | null): boolean {
  if (!a) return false;
  if (!b) return true;
  return a > b; // ISO 'YYYY-MM-DD' compares correctly lexicographically
}

// ---------------------------------------------------------------------------
// Crash recovery and budgets
// ---------------------------------------------------------------------------

/** R6 — an extraction claimed longer ago than this is assumed to have crashed. */
export const IN_PROGRESS_STALE_MINUTES = 30;

/**
 * R6 — a row left mid-extraction by a crashed process is treated as FOUND again
 * so it is picked up next cycle. No row is ever left stuck.
 *
 * NOT YET WIRED: nothing claims a FOUND row for extraction until WP C, so there
 * is no in-progress state to recover from yet.
 */
export function isStaleInProgress(row: StateRow, now: Date = new Date()): boolean {
  if (row.state !== 'FOUND') return false;
  if (!row.lastAttemptAt) return false;
  return now.getTime() - row.lastAttemptAt.getTime() > IN_PROGRESS_STALE_MINUTES * 60_000;
}

/** R12 — the cycle's budgets. Discovery must never starve the 30-minute scrape. */
export const CYCLE_BUDGET = {
  /** Whole-discovery wall-clock ceiling across all IPOs. */
  DISCOVERY_MS: 60_000,
  /** At most one document is EXTRACTED per cycle (WP C). */
  EXTRACTIONS_PER_CYCLE: 1,
} as const;

/**
 * R10 — an IPO listed more than this long ago gets no state rows at all. Its
 * PDFs are already purged (D4) and the live cycle must not go looking for
 * filings that no longer exist; historical gaps are WP F's explicit backfill.
 */
export const LIVE_WINDOW_DAYS_AFTER_LISTING = 10;

export function isInLiveWindow(params: {
  status: string | null;
  listingDate: Date | string | null;
  now?: Date;
}): boolean {
  const status = String(params.status ?? '').toUpperCase();
  if (['UPCOMING', 'OPEN', 'CLOSED'].includes(status)) return true;
  if (status !== 'LISTED') return false;
  if (!params.listingDate) return false;
  const listed =
    params.listingDate instanceof Date ? params.listingDate : new Date(params.listingDate);
  if (Number.isNaN(listed.getTime())) return false;
  const days = ((params.now ?? new Date()).getTime() - listed.getTime()) / 86_400_000;
  return days <= LIVE_WINDOW_DAYS_AFTER_LISTING;
}

/**
 * E1687 (A53 group 3): a keyed LISTED row that has never SETTLED a discovery attempt is a candidate even
 * outside the live window. Rows created after their listing window (create-missing, a late scrape) otherwise
 * never get a document_fetch_state row or a document, so every document-only field stays blank. SETTLED is
 * decided in SQL (`never_settled` in CANDIDATE_IPOS_SQL): no documents row, and no fetch-state row with
 * `attempted_at_stage` set and a state other than WANTED or BLOCKED_ALL. Keyless rows stay out: the exchange
 * routes need `bse_ipo_no` or an NSE symbol, which another step (E-bse-ipo-no-gap) writes.
 *
 * On a BSE-only row the symbol is BSE's, so only `bse_ipo_no` is a key: a visit without it asks no exchange
 * record, concludes, and settles the row for good before the number arrives (E-offer-doc-official-copy).
 */
export function isDiscoveryCandidate(params: {
  status: string | null;
  listingDate: Date | string | null;
  neverSettled: boolean;
  bseIpoNo: number | null;
  symbol: string | null;
  listingExchanges?: string[] | null;
  /** OD-313 (`bse_unasked` in CANDIDATE_IPOS_SQL): number held, offer document's last visit got no BSE record. */
  bseUnasked?: boolean;
  now?: Date;
}): boolean {
  if (isInLiveWindow({ status: params.status, listingDate: params.listingDate, now: params.now })) return true;
  if (String(params.status ?? '').toUpperCase() !== 'LISTED') return false;
  if (params.bseUnasked === true) return true;
  if (params.neverSettled !== true) return false;
  if (params.bseIpoNo !== null) return true;
  const exchanges = params.listingExchanges ?? [];
  if (exchanges.length > 0 && !exchanges.includes('NSE')) return false;
  return String(params.symbol ?? '').trim() !== '';
}
