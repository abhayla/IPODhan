/**
 * W-145: `listingExchanges` as a first-class, source-ranked field.
 *
 * The rules the consolidator and the write paths share:
 *
 * 1. **Self-assertion only.** An exchange scraper is authoritative for its OWN
 *    board and nothing else: an NSE scrape proves "this issue lists on NSE",
 *    never "…and not on BSE", and never "…on BSE too". So NSE/BSE incoming
 *    payloads are narrowed to `[source]` at the boundary and the truth is the
 *    UNION of the self-assertions (the set merge in data-consolidation-service).
 * 2. **A lower source may only add an exchange it can evidence.** The page-
 *    stating sources (ADMIN/DRHP/CHITTORGARH — Chittorgarh prints "Listing At:
 *    BSE, NSE") may report a two-board value; the aggregators at the bottom
 *    (MONEYCONTROL, INVESTORGAIN_GMP, API_FALLBACK) may report a single board
 *    they name, but a 'BOTH' from them is treated as UNKNOWN, never a claim.
 *    That is the hard-coded `listingExchange: 'BOTH'` class (moneycontrol-scraper,
 *    description-backfill, historical-ipo-assembler) that stomped correct
 *    single-board SME values on the next cycle.
 * 3. **Unknown never overwrites.** `undefined` in, `undefined` out — the
 *    absent-never-overwrites-present guard then keeps the stored value.
 * 4. **SME invariant.** An SME issue lists on exactly ONE board (NSE Emerge or
 *    BSE SME). A merge that would give an SME row two exchanges is a conflict,
 *    not a write.
 */

import type { ScraperSource } from '../config/field-priority-matrix.js';
import { DOCUMENT_PATH_SOURCES } from '@ipodhan/shared/repositories/field-sources-repository';
import { OUTCOME_CODE } from './consolidation-outcome-codes.js';

export type ListingExchange = 'NSE' | 'BSE';
export type ScrapedListingExchange = ListingExchange | 'BOTH';

/** Sources that speak for one board and may assert only themselves. */
const SELF_ASSERTING_SOURCES: ReadonlySet<ScraperSource> = new Set<ScraperSource>(['NSE', 'BSE']);

/**
 * Sources whose two-board claim is evidence (the filing or the page states the
 * board). Every other source's 'BOTH' is a default, not a fact, and is dropped.
 */
const BOTH_EVIDENCING_SOURCES: ReadonlySet<ScraperSource> = new Set<ScraperSource>([
  'ADMIN',
  'DRHP',
  'CHITTORGARH',
]);

/**
 * Map a scraper's `listingExchange` ('NSE' | 'BSE' | 'BOTH' | undefined) to the
 * canonical `listingExchanges` array for THIS source. `undefined` means unknown
 * and must be left out of the incoming record entirely so nothing is overwritten.
 */
export function toListingExchangesForSource(
  listingExchange: ScrapedListingExchange | undefined,
  source: ScraperSource
): ListingExchange[] | undefined {
  if (SELF_ASSERTING_SOURCES.has(source)) {
    return [source as ListingExchange];
  }

  if (listingExchange === 'NSE' || listingExchange === 'BSE') {
    return [listingExchange];
  }

  if (listingExchange === 'BOTH' && BOTH_EVIDENCING_SOURCES.has(source)) {
    return ['NSE', 'BSE'];
  }

  return undefined;
}

/**
 * SME invariant: `segment === 'SME'` implies exactly one listing exchange.
 * Returns true when writing `exchanges` for `segment` would violate it.
 */
export function violatesSmeSingleExchange(
  segment: string | null | undefined,
  exchanges: unknown
): boolean {
  return segment === 'SME' && Array.isArray(exchanges) && exchanges.length > 1;
}

/** Named reason recorded on the `data_conflicts` row the invariant raises. */
export const SME_SINGLE_EXCHANGE_CONFLICT_REASON = OUTCOME_CODE.SME_SINGLE_EXCHANGE_INVARIANT;

/** Which evidence decided an SME collapse (recorded in the log line). */
export type SmeCollapseTier =
  | 'LISTING_RECORD'
  | 'FIELD_SOURCE_PROVENANCE'
  | 'INCOMING_SELF_ASSERTION';

/** A `field_sources` row considered as tier-2 evidence. */
export interface ExchangeProvenanceRow {
  fieldName: string;
  source: ScraperSource;
  value: unknown;
  updatedAt?: Date | string | null;
}

export interface SmeCollapseEvidence {
  /** `listing_performance.exchange` for this IPO ('BOTH' is not evidence). */
  listingRecordExchange?: ListingExchange | 'BOTH' | null;
  /** `symbol` / `listingExchanges` provenance rows on this IPO. */
  trackedExchangeRows?: ExchangeProvenanceRow[];
  /** The self-asserting exchange scraper writing in THIS run, if any. */
  incomingSource?: ScraperSource;
}

/**
 * Round 3: does this provenance row's stored VALUE actually name the exchange
 * its `source` column claims? A row's source alone is not evidence — an NSE run
 * writes rows for fields that say nothing about the board.
 *
 * - `listingExchanges`: the stored array must be exactly that one exchange.
 * - `symbol`: only an all-numeric symbol is determinable (a BSE scrip code);
 *   an alphabetic ticker exists in both namespaces, so it is skipped.
 */
function rowEvidencesItsSource(row: ExchangeProvenanceRow): ListingExchange | null {
  const exchange = row.source === 'NSE' || row.source === 'BSE' ? row.source : null;
  if (!exchange) return null;

  if (row.fieldName === 'listingExchanges') {
    const value = row.value;
    return Array.isArray(value) && value.length === 1 && value[0] === exchange ? exchange : null;
  }

  if (row.fieldName === 'symbol') {
    const symbol = typeof row.value === 'string' ? row.value.trim() : '';
    if (!/^\d+$/.test(symbol)) return null; // not determinable — shared namespace
    return exchange === 'BSE' ? 'BSE' : null;
  }

  return null;
}

function rowTime(row: ExchangeProvenanceRow): number {
  const { updatedAt } = row;
  const at = !updatedAt
    ? NaN
    : typeof updatedAt === 'string'
      ? Date.parse(updatedAt)
      : updatedAt.getTime();
  return Number.isFinite(at) ? at : 0;
}

/**
 * W-145 round 2. A union never shrinks, so an SME row already stored as
 * ['NSE','BSE'] (5 such rows in prod) would stay wrong forever: the invariant
 * only refuses to WIDEN. This collapses such a row back to the single board
 * that has EVIDENCE, in a fixed order — a listing record for that exchange,
 * then the exchange whose own scraper owns provenance on this IPO, then the
 * exchange asserting itself in this run. With no evidence it returns null and
 * the caller keeps the stored pair plus its CRITICAL conflict row: a guess is
 * worse than a visible, tracked disagreement.
 */
export function collapseSmeExchanges(
  stored: unknown,
  evidence: SmeCollapseEvidence
): { exchange: ListingExchange; tier: SmeCollapseTier } | null {
  if (!Array.isArray(stored) || stored.length < 2) return null;
  const members = stored.filter(
    (value): value is ListingExchange => value === 'NSE' || value === 'BSE'
  );
  if (members.length < 2) return null;

  const listed = evidence.listingRecordExchange;
  if ((listed === 'NSE' || listed === 'BSE') && members.includes(listed)) {
    return { exchange: listed, tier: 'LISTING_RECORD' };
  }

  // Round 3: only rows whose stored VALUE names their own exchange count, and
  // the FRESHEST such row decides — a stale row from a wrong earlier run must
  // not outvote the current state. Rows disagreeing at the same timestamp are
  // no evidence at all.
  const evidenced = (evidence.trackedExchangeRows ?? [])
    .map((row) => ({ exchange: rowEvidencesItsSource(row), at: rowTime(row) }))
    .filter(
      (entry): entry is { exchange: ListingExchange; at: number } =>
        entry.exchange !== null && members.includes(entry.exchange)
    )
    .sort((a, b) => b.at - a.at);

  if (evidenced.length > 0) {
    const newest = evidenced[0];
    const contested = evidenced.some((e) => e.at === newest.at && e.exchange !== newest.exchange);
    if (!contested) {
      return { exchange: newest.exchange, tier: 'FIELD_SOURCE_PROVENANCE' };
    }
  }

  const incoming = evidence.incomingSource;
  if (
    (incoming === 'NSE' || incoming === 'BSE') &&
    members.includes(incoming)
  ) {
    return { exchange: incoming, tier: 'INCOMING_SELF_ASSERTION' };
  }

  return null;
}

/**
 * OD-129 (#938, F-197): `listingExchanges` is DOCUMENT-first. The offer
 * document's listing sentence (Prospectus > RHP > DRHP; a price band ad only
 * when it names the exchanges) decides the set. The exchange feed and then
 * Chittorgarh fill it only while no document has been read. After a document
 * has, a feed or Chittorgarh naming a board the document does not is a
 * disagreement for the admin queue, never a union and never a silent overwrite.
 *
 * Why the union rule above cannot stand once a document exists: NSE runs the
 * bidding for NSE's own IPO, so NSE's self-assertion re-added NSE to an issue
 * whose RHP lists it on BSE only (stored [BSE, NSE]; F-135, F-197).
 */
export const OD129_DOCUMENT_WRITES_REASON = OUTCOME_CODE.OD129_DOCUMENT_LISTING_WRITES;
export const OD129_DOCUMENT_CONFIRMS_REASON = OUTCOME_CODE.OD129_DOCUMENT_LISTING_CONFIRMS;
export const OD129_DOCUMENT_HOLDS_REASON = OUTCOME_CODE.OD129_DOCUMENT_LISTING_HOLDS;
export const OD129_DOCUMENT_DISAGREES_REASON = OUTCOME_CODE.OD129_DOCUMENT_LISTING_DISAGREES;

/** Sources whose stored listing set a feed may not widen: the document path and the admin. */
export function holdsListingSet(source: string | undefined): boolean {
  return source === 'ADMIN' || (source !== undefined && DOCUMENT_PATH_SOURCES.has(source));
}

export type ListingExchangesOd129Decision =
  | { kind: 'DOCUMENT_WRITES'; value: string[]; reason: typeof OD129_DOCUMENT_WRITES_REASON }
  | { kind: 'DOCUMENT_CONFIRMS'; value: string[]; reason: typeof OD129_DOCUMENT_CONFIRMS_REASON }
  | { kind: 'DOCUMENT_HOLDS'; value: string[]; reason: typeof OD129_DOCUMENT_HOLDS_REASON }
  | { kind: 'DOCUMENT_DISAGREES'; value: string[]; reason: typeof OD129_DOCUMENT_DISAGREES_REASON }
  | { kind: 'NO_DOCUMENT' };

/**
 * Decide an incoming `listingExchanges` set against a stored one under OD-129.
 * `NO_DOCUMENT` means OD-129 does not decide it and the pre-existing rules
 * (union of exchange self-assertions, SME invariant) apply.
 */
export function decideListingExchangesOd129(input: {
  stored: readonly string[];
  storedSource: string | undefined;
  incoming: readonly string[];
  incomingSource: string;
  segment?: string | null;
}): ListingExchangesOd129Decision {
  const stored = [...new Set(input.stored)].sort();
  const incoming = [...new Set(input.incoming)].sort();
  if (incoming.length === 0) return { kind: 'NO_DOCUMENT' };
  const same = stored.length === incoming.length && stored.every((x, i) => x === incoming[i]);

  if (DOCUMENT_PATH_SOURCES.has(input.incomingSource)) {
    // A document read as naming two boards for an SME issue is wrong: keep the stored set and queue it.
    if (!same && violatesSmeSingleExchange(input.segment, incoming)) {
      return { kind: 'DOCUMENT_DISAGREES', value: stored, reason: OUTCOME_CODE.OD129_DOCUMENT_LISTING_DISAGREES };
    }
    // The admin's set is never replaced by a document; a disagreement is queued.
    if (input.storedSource === 'ADMIN' && !same) {
      return { kind: 'DOCUMENT_DISAGREES', value: stored, reason: OUTCOME_CODE.OD129_DOCUMENT_LISTING_DISAGREES };
    }
    return same
      ? { kind: 'DOCUMENT_CONFIRMS', value: stored, reason: OUTCOME_CODE.OD129_DOCUMENT_LISTING_CONFIRMS }
      : { kind: 'DOCUMENT_WRITES', value: incoming, reason: OUTCOME_CODE.OD129_DOCUMENT_LISTING_WRITES };
  }

  if (input.incomingSource !== 'ADMIN' && holdsListingSet(input.storedSource)) {
    const subset = incoming.every((x) => stored.includes(x));
    return subset
      ? { kind: 'DOCUMENT_HOLDS', value: stored, reason: OUTCOME_CODE.OD129_DOCUMENT_LISTING_HOLDS }
      : { kind: 'DOCUMENT_DISAGREES', value: stored, reason: OUTCOME_CODE.OD129_DOCUMENT_LISTING_DISAGREES };
  }

  return { kind: 'NO_DOCUMENT' };
}
