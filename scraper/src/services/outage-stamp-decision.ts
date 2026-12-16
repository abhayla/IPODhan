/**
 * E1688b: the one decision for "was this LISTED row stamped by an all-sources outage before PR 1805 (E1688)?".
 *
 * Before E1688 an `all_sources_failed` visit wrote `attempted_at_stage = LISTED` like a concluded read, so the row
 * (state BLOCKED_ALL) was never visited again (listedRowDue). The live path now keeps such a row due for up to
 * OUTAGE_MAX_ATTEMPTS visits. This module only decides which stored rows the pre-fix path left stamped. It writes
 * nothing. A row is cleared only when ALL of these hold, otherwise it is HELD with a named reason:
 *  - the IPO is LISTED and a discovery candidate, state BLOCKED_ALL and attempted_at_stage LISTED;
 *  - the last attempt predates `servedSince` (the moment the slot first served PR 1805), so a row the fixed code
 *    stamped on its third outage visit (it leaves no marker) is never touched;
 *  - no outage_visit marker and no completed document exist;
 *  - the stored chain line proves the stamping visit was an outage by the runner's OWN rule (resolveFinalOutcome
 *    with the rung count). A NOT_FOUND escalation (BLOCKED_ALL via W-28) resolves to no_link and is held (OD-226).
 * Any label shape the proof does not know is held as "not provably an outage"; a NOT_FOUND escalation has its own reason.
 */
import { resolveFinalOutcome } from './document-discovery-runner.js';

export type OutageStampHoldReason =
  | 'not_blocked_all'
  | 'not_stamped_listed'
  | 'ipo_not_listed'
  | 'not_candidate'
  | 'has_completed_document'
  | 'outage_marker_present'
  | 'last_attempt_after_cutoff'
  | 'no_last_attempt_time'
  | 'recent_attempt'
  | 'not_found_escalation'
  | 'not_provably_an_outage';

export interface OutageStampRow {
  docType: string;
  state: string;
  attemptedAtStage: string | null;
  lastAttempt: unknown;
  lastAttemptAt: Date | null;
  ipoStatus: string | null;
  isCandidate: boolean;
  hasCompletedDocument: boolean;
}

export interface OutageStampDecision {
  clear: boolean;
  reason: 'pre_fix_outage_stamp' | OutageStampHoldReason;
}

interface AttemptLike {
  source?: unknown;
  outcome?: unknown;
}

function attemptsOf(lastAttempt: unknown): AttemptLike[] {
  return Array.isArray(lastAttempt) ? (lastAttempt as AttemptLike[]) : [];
}

/** The labels of this type's `rungs[<type>]: A -> B -> C` chain line, or null when absent or unreadable. */
export function parseRungLabels(lastAttempt: unknown, docType: string): string[] | null {
  const prefix = `rungs[${docType}]: `;
  for (const a of attemptsOf(lastAttempt)) {
    if (a.source === 'CHAIN' && typeof a.outcome === 'string' && a.outcome.startsWith(prefix)) {
      const labels = a.outcome.slice(prefix.length).split(' -> ').map((l) => l.trim()).filter((l) => l.length > 0);
      return labels.length > 0 ? labels : null;
    }
  }
  return null;
}

/** True when the log carries an E1688 `outage_visit[<stage>]: n` marker (the row came from the fixed path). */
export function hasOutageVisitMarker(lastAttempt: unknown): boolean {
  return attemptsOf(lastAttempt).some((a) => typeof a.outcome === 'string' && a.outcome.startsWith('outage_visit['));
}

export type ChainClass = 'outage' | 'not_found' | 'unknown';

/**
 * Derives the runner's two facts from the stored labels and applies its own rule (resolveFinalOutcome):
 *  - exchanges verdict: `EXCHANGES:failed` = failed; `EXCHANGES:no_link...` = no_link; anything else = unknown;
 *  - escalation verdict (H-2): ANY failed rung among SEBI/COMPANY/VERIFIER = failed; a found or refused rung, or a
 *    label of another shape, is not a shape this proof knows = unknown; otherwise the later rungs answered "absent".
 * `outage` only when resolveFinalOutcome gives all_sources_failed (exchanges failed, or exchanges no_link with a
 * failed later rung, over at least MIN_RUNGS_FOR_ALL_SOURCES_FAILED rungs). `not_found` when the exchanges answered
 * and nothing failed (the W-28 NOT_FOUND escalation: resolves to no_link, OD-226 keeps it closed).
 */
export function classifyChain(labels: readonly string[] | null): ChainClass {
  if (!labels || labels.length === 0) return 'unknown';
  const exchangeLabel = labels.find((l) => l.startsWith('EXCHANGES:'));
  if (!exchangeLabel) return 'unknown';
  if (exchangeLabel.startsWith('EXCHANGES:FOUND') || exchangeLabel === 'EXCHANGES:found' || exchangeLabel === 'EXCHANGES:found_in_zip') return 'unknown';
  const exchanges = exchangeLabel === 'EXCHANGES:failed' ? 'failed' : exchangeLabel.startsWith('EXCHANGES:no_link') ? 'no_link' : null;
  if (!exchanges) return 'unknown';
  const later = labels.filter((l) => !l.startsWith('EXCHANGES:'));
  const known = /^(SEBI|COMPANY|VERIFIER):(failed|not_listed|no_link|no_new_link|skipped|cached|reused)/;
  // SEBI search-step diagnostics (sebi-source.ts 433-523) are copied into the same chain line; the rung verdict is
  // the later SEBI:failed / SEBI:not_listed label, so these are neutral.
  const searchStep = /^SEBI:(page1|search|searched|paged)(:|$)/;
  const verdictLabels = later.filter((l) => !searchStep.test(l));
  if (verdictLabels.some((l) => !known.test(l))) return 'unknown';
  const escalation = verdictLabels.some((l) => l.includes(':failed')) ? 'failed' : verdictLabels.some((l) => !l.includes(':skipped')) ? 'absent' : null;
  const outcome = resolveFinalOutcome(exchanges, false, escalation, labels.length);
  if (outcome === 'all_sources_failed') return 'outage';
  if (outcome === 'no_link') return 'not_found';
  return 'unknown';
}

export function isProvableOutageChain(labels: readonly string[] | null): boolean {
  return classifyChain(labels) === 'outage';
}

export function decideOutageStamp(
  row: OutageStampRow,
  opts: { servedSince: Date; now: Date; recentMinutes?: number }
): OutageStampDecision {
  const hold = (reason: OutageStampHoldReason): OutageStampDecision => ({ clear: false, reason });
  if (row.state !== 'BLOCKED_ALL') return hold('not_blocked_all');
  if (row.attemptedAtStage !== 'LISTED') return hold('not_stamped_listed');
  if (String(row.ipoStatus ?? '').toUpperCase() !== 'LISTED') return hold('ipo_not_listed');
  if (!row.isCandidate) return hold('not_candidate');
  if (row.hasCompletedDocument) return hold('has_completed_document');
  if (hasOutageVisitMarker(row.lastAttempt)) return hold('outage_marker_present');
  if (!row.lastAttemptAt) return hold('no_last_attempt_time');
  if (row.lastAttemptAt.getTime() >= opts.servedSince.getTime()) return hold('last_attempt_after_cutoff');
  const recentMs = (opts.recentMinutes ?? 30) * 60_000;
  if (opts.now.getTime() - row.lastAttemptAt.getTime() < recentMs) return hold('recent_attempt');
  const chain = classifyChain(parseRungLabels(row.lastAttempt, row.docType));
  if (chain === 'not_found') return hold('not_found_escalation');
  if (chain !== 'outage') return hold('not_provably_an_outage');
  return { clear: true, reason: 'pre_fix_outage_stamp' };
}
