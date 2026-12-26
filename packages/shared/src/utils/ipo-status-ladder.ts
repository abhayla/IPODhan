/**
 * #1256 — the IPO status ladder is forward-only, for EVERY writer of `ipos.status`
 * (the web date ladder, status-updater-service.ts, and the scraper's consolidation,
 * data-consolidation-service.ts). One implementation, imported by both; never copied.
 *
 * Spec row 8 (`status`, data-sourcing-pull-model.md): "must be a legal transition
 * (UPCOMING→OPEN→CLOSED→LISTED); never regresses without an ADMIN row". The one sanctioned way
 * back is an exchange relaunch (OD-83, F-131, §2.9 "POSTPONED — not terminal, it comes back"):
 * the exchange publishes a NEWER window for the same row.
 *
 * Measured on staging 2026-09-28 before this existed: every dated backward move the ladder wrote
 * was a regression, none a relaunch — 10 CLOSED→OPEN on the IPO's own close day after the source
 * reported bidding closed (close_date never moved), and 4 LISTED→CLOSED while listing_date was
 * still null.
 */

import { istDayIso } from './ist-day';

export const LADDER_RANK: Readonly<Record<string, number>> = { UPCOMING: 0, OPEN: 1, CLOSED: 2, LISTED: 3 };

/** Pure: does `from` → `to` go down the ladder? A status off the ladder is never "backward". */
export function isBackwardMove(from: unknown, to: unknown): boolean {
  const a = LADDER_RANK[String(from ?? '').toUpperCase()];
  const b = LADDER_RANK[String(to ?? '').toUpperCase()];
  return a !== undefined && b !== undefined && b < a;
}

/** The date that makes a backward target true: UPCOMING needs open_date ahead, OPEN needs
 *  close_date ahead, CLOSED (from LISTED) needs listing_date ahead or gone. */
export const BACKWARD_DRIVING_FIELD: Readonly<Record<string, 'openDate' | 'closeDate' | 'listingDate'>> = {
  UPCOMING: 'openDate',
  OPEN: 'closeDate',
  CLOSED: 'listingDate',
};

export const EXCHANGE_SOURCES: ReadonlySet<string> = new Set(['NSE', 'BSE']);

/** The `field_sources` fields a backward decision reads (camelCase, `ipos`, row key ''). */
export const LADDER_EVIDENCE_FIELDS: readonly string[] = ['status', 'openDate', 'closeDate', 'listingDate'];

/** One `field_sources` row of this IPO's `ipos` record (status or a ladder date). */
export interface StatusEvidence {
  fieldName: string;
  source: string;
  previousValue: string | null;
  previousSource: string | null;
  updatedAt: Date;
}

export type BackwardDecision = { allowed: true; reason: string } | { allowed: false; cause: string };

export interface LadderDates {
  openDate: unknown;
  closeDate: unknown;
  listingDate: unknown;
}

/** A stored or scraped date as its IST calendar day `YYYY-MM-DD` (dates are IST market dates; a
 *  `Date` is read in IST, so an IST-midnight instant is never pulled back a day). */
export function ladderDay(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : istDayIso(value);
  const s = String(value);
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null;
}

/**
 * Pure decision for a backward ladder move. Allowed only when:
 *  - ADMIN: the driving date's field_sources row is ADMIN and was written after the status; or
 *  - relaunch (never from LISTED): the driving date's row is from NSE or BSE, it REPLACED an
 *    exchange's own earlier value (`previousSource` NSE/BSE — a takeover of a website's date is not
 *    an exchange moving its window), that previous value is an EARLIER date than the stored one,
 *    and the row was written after the status's own field_sources row. No status row means no
 *    source ever claimed the status, so any qualifying date change is newer than it.
 * Everything else — a weaker source, an unchanged date, a null date, a takeover — is refused.
 */
export function decideBackwardMove(
  from: unknown,
  to: unknown,
  dates: LadderDates,
  evidence: StatusEvidence[]
): BackwardDecision {
  const field = BACKWARD_DRIVING_FIELD[String(to ?? '').toUpperCase()];
  if (!field) return { allowed: false, cause: `no driving date for target ${String(to)}` };
  const driving = evidence.find((e) => e.fieldName === field);
  const statusRow = evidence.find((e) => e.fieldName === 'status');
  if (!driving) return { allowed: false, cause: `${field} has no source row` };
  const newerThanStatus = !statusRow || driving.updatedAt.getTime() > statusRow.updatedAt.getTime();

  if (driving.source === 'ADMIN') {
    return newerThanStatus
      ? { allowed: true, reason: `ADMIN set ${field}` }
      : { allowed: false, cause: `the ADMIN ${field} predates the status (${statusRow?.source})` };
  }
  if (String(from ?? '').toUpperCase() === 'LISTED') {
    return { allowed: false, cause: 'LISTED never regresses without an ADMIN row' };
  }
  if (!EXCHANGE_SOURCES.has(driving.source)) {
    return { allowed: false, cause: `${field} is from ${driving.source}, not an exchange` };
  }
  if (!driving.previousSource || !EXCHANGE_SOURCES.has(driving.previousSource)) {
    return {
      allowed: false,
      cause: `${driving.source} took ${field} over from ${driving.previousSource ?? 'no source'}, not an exchange moving its own window`,
    };
  }
  const current = ladderDay(dates[field]);
  const previous = ladderDay(driving.previousValue);
  if (!current || !previous || !(previous < current)) {
    return {
      allowed: false,
      cause: `the exchange did not move ${field} later (previous=${previous ?? 'none'}, now=${current ?? 'none'})`,
    };
  }
  if (!newerThanStatus) {
    return { allowed: false, cause: `the new ${field} predates the status (${statusRow?.source})` };
  }
  return { allowed: true, reason: `relaunch: ${driving.source} moved ${field} ${previous} -> ${current}` };
}

/**
 * OD-190 (owner, 2026-12-13): an IPO is LISTED only on evidence, never on a date a website printed. The
 * evidence is (a) a listing price (the exchange traded it), or (b) a listing date the exchanges stand
 * behind: its provenance label is NSE or BSE, or an NSE/BSE witness recorded the same date. A listing
 * date written by Chittorgarh or a retired website is tentative until then and never flips the status,
 * however old it is (OD-388): the OD-199 30-day guess listed two withdrawn issues (Twinkle Papers, Sri Priyanka).
 */
export interface ListingEvidenceFacts {
  /** The row's close date: an exchange-list witness counts only when it is not after the listing date. */
  closeDate?: string | null;
  /** The row's open date: the same guard as the close date. */
  openDate?: string | null;
  /** The stored status: an exchange-list witness never counts for a WITHDRAWN, POSTPONED or DELISTED row. */
  status?: string | null;
  /** The IST calendar day the question is asked on. Without it no exchange-list witness counts. */
  today?: string | null;
  listingDate: string | null;
  listingDateSource: string | null;
  /** `field_sources.witnesses` of the listing date: `[{ source, value, outcome }]`. */
  listingDateWitnesses: unknown;
  /** `ipos.listing_price_historical` or `listing_performance.listing_price`, whichever is stored. */
  listingPrice: number | string | null;
}

/** OD-234: the outcome a witness carries when an exchange list was read and the issue is not on it. */
export const EXCHANGE_NOT_LISTED_OUTCOME = 'NOT_LISTED';
/** OD-234: an exchange "not listed" answer older than this many days is UNREAD (fail open: the read must be repeated). */
export const EXCHANGE_NOT_LISTED_MAX_AGE_DAYS = 7;

/**
 * OD-234: true only when BOTH exchanges answered "not listed" for this issue, each answer no older than
 * EXCHANGE_NOT_LISTED_MAX_AGE_DAYS before `today`. One exchange, a stale answer, an unreadable witness list or a
 * missing `today` is false: nothing is labelled (fail open). The answers are written by the
 * daily listing-existence read (`outcome` NOT_LISTED, `value` null), only when both exchange lists were up and
 * complete, so a list outage never produces one.
 */
export function exchangeNotListed(witnesses: unknown, today: string | null | undefined): boolean {
  const t = ladderDay(today ?? null);
  if (!t || !Array.isArray(witnesses)) return false;
  const fresh = (exchange: string): boolean =>
    witnesses.some((w) => {
      const x = w as { source?: unknown; outcome?: unknown; at?: unknown } | null;
      if (!x || x.source !== exchange || x.outcome !== EXCHANGE_NOT_LISTED_OUTCOME) return false;
      const at = ladderDay(x.at);
      if (!at || at > t) return false;
      const age = Math.floor((Date.parse(`${t}T00:00:00Z`) - Date.parse(`${at}T00:00:00Z`)) / 86400000);
      return age <= EXCHANGE_NOT_LISTED_MAX_AGE_DAYS;
    });
  return fresh('NSE') && fresh('BSE');
}

const NOT_LISTABLE_STATUSES: ReadonlySet<string> = new Set(['WITHDRAWN', 'POSTPONED', 'DELISTED']);

/** True when the listing day is behind `today` and the row's dates and status allow a listing on it. */
function listingDayPassed(f: ListingEvidenceFacts): boolean {
  const listingDay = ladderDay(f.listingDate);
  const today = ladderDay(f.today ?? null);
  if (!listingDay || !today || listingDay >= today) return false;
  if (f.status && NOT_LISTABLE_STATUSES.has(String(f.status).toUpperCase())) return false;
  const closeDay = ladderDay(f.closeDate ?? null);
  const openDay = ladderDay(f.openDate ?? null);
  return (!closeDay || closeDay <= listingDay) && (!openDay || openDay <= listingDay);
}

/**
 * OD-234 part 3: the reader label "Listing not confirmed" for a stored LISTED row. One predicate, shared with the
 * ladder: both exchanges hold a fresh NOT_LISTED witness AND nothing else counts as listing evidence (no listing price,
 * no exchange-stated listing date, no exchange witness carrying the listing date). A stored LISTED row is not walked
 * back (OD-83); this only changes what the reader is shown.
 */
export function listingNotConfirmed(f: ListingEvidenceFacts): boolean {
  return String(f.status ?? '').toUpperCase() === 'LISTED' && exchangeNotListed(f.listingDateWitnesses, f.today) && !hasListingEvidence(f);
}

/**
 * OD-259: the outcome a witness carries when the exchange's own security list holds the issue. It states no date,
 * so it counts only once the stored listing date is behind `today` (before that the list may hold a scrip that has
 * not started trading).
 */
export const EXCHANGE_LISTED_OUTCOME = 'LISTED_ON_EXCHANGE';

export const isExchangeListedWitness = (w: unknown): boolean => {
  const x = w as { source?: unknown; outcome?: unknown } | null;
  return !!x && typeof x.source === 'string' && EXCHANGE_SOURCES.has(x.source) && x.outcome === EXCHANGE_LISTED_OUTCOME;
};

export function hasListingEvidence(f: ListingEvidenceFacts): boolean {
  const price = f.listingPrice === null || f.listingPrice === undefined ? NaN : Number(f.listingPrice);
  if (Number.isFinite(price) && price > 0) return true;
  if (!f.listingDate) return false;
  if (f.listingDateSource && EXCHANGE_SOURCES.has(f.listingDateSource)) return true;
  if (Array.isArray(f.listingDateWitnesses) && f.listingDateWitnesses.some(isExchangeListedWitness) && listingDayPassed(f)) return true;
  if (!Array.isArray(f.listingDateWitnesses)) return false;
  return f.listingDateWitnesses.some((w) => {
    const x = w as { source?: unknown; value?: unknown } | null;
    return !!x && typeof x.source === 'string' && EXCHANGE_SOURCES.has(x.source) && ladderDay(x.value) === ladderDay(f.listingDate);
  });
}
