/**
 * OD-234: turns a listing-existence verdict into the witness answers stored on the listing date's field_sources row.
 * Pure. The daily job (scheduler/jobs/listing-existence-job.ts) calls it inside FieldSourcesRepository.updateWitnessesOnly,
 * so the write is witnesses only: never a value, never a status, never an insert.
 *
 * Answer states (spec OD-234): NOT_FOUND on both exchange lists (both up) = two fresh NOT_LISTED witnesses replace any older
 * ones; FOUND_ON_EXCHANGE = every NOT_LISTED witness is removed (the label goes at the next read), and so is it for
 * UNDETERMINED_NO_IDENTIFIER and UNDETERMINED_LISTS_DO_NOT_COVER_TRUSTS (OD-263); FOUND_CONFLICT and the other
 * UNDETERMINED_* = nothing changes (an older NOT_LISTED witness is not renewed and ages out after 7 days).
 */
import { EXCHANGE_NOT_LISTED_OUTCOME, isExchangeListedWitness } from '@ipodhan/shared/utils/ipo-status-ladder';
import type { ListingExistenceVerdict } from './listing-existence-verdict.js';

const isNotListed = (w: unknown): boolean => {
  const x = w as { source?: unknown; outcome?: unknown } | null;
  return !!x && (x.source === 'NSE' || x.source === 'BSE') && x.outcome === EXCHANGE_NOT_LISTED_OUTCOME;
};

/** The witness list to store, or null when nothing should be written. */
export function mergeExistenceWitnesses(existing: unknown, verdict: ListingExistenceVerdict, nowIso: string): unknown[] | null {
  const list: unknown[] = Array.isArray(existing) ? existing : [];
  const others = list.filter((w) => !isNotListed(w));
  if (verdict === 'NOT_FOUND_ON_NSE_OR_BSE') {
    return [...others, { source: 'NSE', value: null, outcome: EXCHANGE_NOT_LISTED_OUTCOME, at: nowIso }, { source: 'BSE', value: null, outcome: EXCHANGE_NOT_LISTED_OUTCOME, at: nowIso }];
  }
  // OD-263: an older NOT_LISTED answer for a row that can never be "not found" was wrong, so it goes too.
  if (verdict === 'FOUND_ON_EXCHANGE' || verdict === 'UNDETERMINED_NO_IDENTIFIER' || verdict === 'UNDETERMINED_LISTS_DO_NOT_COVER_TRUSTS') return others.length === list.length ? null : others;
  return null;
}

/**
 * B3 (review of PR 1858): the field-plan walk stores a fresh witness snapshot on the listing date row and would drop the
 * existence answers between two daily reads. Every walk write on ipos.listingDate keeps the stored NOT_LISTED witnesses
 * (a source the walk itself answered for is not overridden). The ladder ages them out after 7 days, the daily job renews
 * or removes them.
 */
/** An answer only the existence reads produce; a walk snapshot must not drop it (OD-234, OD-259). */
const isExistenceAnswer = (w: unknown): boolean => isNotListed(w) || isExchangeListedWitness(w);

export function carryNotListedWitnesses(existing: unknown, incoming: unknown[]): unknown[] {
  const kept = (Array.isArray(existing) ? existing : []).filter(isExistenceAnswer);
  if (kept.length === 0) return incoming;
  return [...incoming.filter((w) => !isExistenceAnswer(w)), ...kept];
}
