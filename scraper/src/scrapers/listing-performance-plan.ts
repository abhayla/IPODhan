/**
 * Listing-Performance Planning Core (GitHub #139)
 *
 * WHY THIS EXISTS
 * ---------------
 * `listing-performance-updater.ts` used to derive its listing price from
 * `nseData.listingPrice` — an OPTIONAL field on `NSEPastIPOResponse` that NSE's
 * /api/public-past-issues endpoint has never actually returned (verified live
 * 2026-08-22: 0 of 1411 records carry it). `listingPrice` was therefore null for
 * EVERY IPO, `listingGainPercent` with it, and prod's NOT NULL
 * `listing_performance.listing_price` rejected all 243 upserts on every cycle
 * (SQLSTATE 23502) for seven weeks.
 *
 * The real day-1 close lives in Chittorgarh report-25, which
 * `listing-reconciliation.ts` already knows how to match and convert. This module
 * is the deterministic, DB-free core that decides — per IPO — whether we have a
 * publishable record or should SKIP. Skipping matters: writing an all-null row
 * is not "success", it is publishing a blank listing gain to users.
 */
import {
  findBestListingMatch,
  buildListingPerformanceRecord,
  computeListingGainPct,
  parseCgListingDate,
  sameNameIgnoringSpaces,
  isPlausibleListingGain,
  type MatchMethod,
  type StuckIpo,
} from '../services/listing-reconciliation.js';
import type { ChittorgarhListingRow } from './chittorgarh-listing-scraper.js';
import type { ListingPerformanceInsert } from '@ipodhan/shared/repositories/types';

/** Why an IPO produced no listing_performance row this cycle. */
export type SkipReason =
  | 'no-listing-source-match'
  | 'no-listing-price'
  | 'kept-exchange-or-admin-price'
  | 'admin-locked-or-held'
  | 'not-an-ipo'
  | 'listing-date-mismatch'
  | 'implausible-listing-gain';

export interface PlannedRecord {
  ipo: StuckIpo;
  matchMethod: MatchMethod;
  record: ListingPerformanceInsert;
}

export interface SkippedIpo {
  ipoId: string;
  companyName: string;
  reason: SkipReason;
}

export interface ListingPerformancePlan {
  records: PlannedRecord[];
  skipped: SkippedIpo[];
}

/**
 * D233: on an IPO an admin locked, or whose listing price an admin holds, the report writes no listing price, neither
 * over a stored one nor into a blank: its figure is the day-1 close, and the daily file fills the blank. A record that
 * repeats the stored price (only the issue price is new) changes no price and stays.
 */
export function withoutBlockedListingPrices(
  plan: ListingPerformancePlan,
  blockedIds: ReadonlySet<string>,
  stored: ReadonlyMap<string, StoredListingPrice>
): ListingPerformancePlan {
  const writes = ({ ipo, record }: PlannedRecord): boolean =>
    blockedIds.has(ipo.id) && Number(stored.get(ipo.id)?.listingPrice) !== Number(record.listingPrice);
  return {
    records: plan.records.filter((r) => !writes(r)),
    skipped: [
      ...plan.skipped,
      ...plan.records.filter(writes).map(({ ipo }) => ({ ipoId: ipo.id, companyName: ipo.companyName, reason: 'admin-locked-or-held' as const })),
    ],
  };
}

/** What the database already holds for one IPO's listing price, and who wrote it. */
export interface StoredListingPrice {
  dataSource: string | null;
  listingPrice: number | string | null;
  /** Set only from an exchange daily file (or an admin): the listing price is then the opening price. */
  listingOpenPrice?: number | string | null;
  listingGainPercent?: number | string | null;
}

/**
 * True when the stored listing price came from an exchange read (`NSE_PAST_API`) or an
 * admin (`MANUAL`) and is a real price. The report's own rows are stamped `SCRAPER`.
 */
export function holdsExchangeOrAdminListingPrice(row: StoredListingPrice | undefined): boolean {
  if (!row) return false;
  if (Number(row.listingOpenPrice) > 0) return true;
  if (row.dataSource !== 'NSE_PAST_API' && row.dataSource !== 'MANUAL') return false;
  return Number(row.listingPrice) > 0;
}

/** A tentative listing date moves by days, never by months. */
export const WEAK_MATCH_MAX_LISTING_DATE_GAP_DAYS = 45;

/**
 * True when a match made by name or slug alone names a listing on a clearly different date:
 * another listing of a same-named company. An ISIN or symbol match is the same security, so a
 * date gap there means our stored date is the wrong one and the price is still taken.
 */
export function weakMatchOnAnotherListingDate(
  method: MatchMethod,
  storedListingDate: string | null,
  rowListingDate: string | null | undefined
): boolean {
  if (method !== 'name' && method !== 'slug') return false;
  const gapDays = listingDateGapDays(storedListingDate, rowListingDate);
  if (gapDays === null) return false;
  return gapDays > WEAK_MATCH_MAX_LISTING_DATE_GAP_DAYS;
}

/** Listing date gap in days, or null when either side has no readable date. */
function listingDateGapDays(storedListingDate: string | null, rowListingDate: string | null | undefined): number | null {
  const stored = storedListingDate ? String(storedListingDate).slice(0, 10) : null;
  const row = parseCgListingDate(rowListingDate);
  if (!stored || !row || !/^\d{4}-\d{2}-\d{2}$/.test(stored)) return null;
  return Math.abs(Date.parse(`${stored}T00:00:00Z`) - Date.parse(`${row}T00:00:00Z`)) / 86_400_000;
}

/** A spacing-only name match counts only when both listing dates are known and agree. */
export function spacingOnlyMatchWithAgreeingDate(ipo: StuckIpo, row: ChittorgarhListingRow): boolean {
  if (!sameNameIgnoringSpaces(ipo.companyName, row.companyName)) return false;
  const gap = listingDateGapDays(ipo.listingDate, row.listingDate);
  return gap !== null && gap <= WEAK_MATCH_MAX_LISTING_DATE_GAP_DAYS;
}

/**
 * Decide what to write for each LISTED IPO given the listing rows we fetched.
 * Pure: no DB, no network, no clock — so the 243/243 regression is unit-testable.
 */
export function planListingPerformanceUpdates(
  ipos: StuckIpo[],
  listingRows: ChittorgarhListingRow[],
  stored: ReadonlyMap<string, StoredListingPrice> = new Map()
): ListingPerformancePlan {
  const records: PlannedRecord[] = [];
  const skipped: SkippedIpo[] = [];

  for (const ipo of ipos) {
    // Report 25 lists IPOs only. An FPO or rights row of the same company shares its ISIN and
    // name and would take the IPO's day-1 close.
    if (ipo.offeringType && ipo.offeringType !== 'IPO') {
      skipped.push({ ipoId: ipo.id, companyName: ipo.companyName, reason: 'not-an-ipo' });
      continue;
    }
    // Owner rule 2026-12-13: a website may fill a blank and correct its own figure, never
    // replace one that came from an exchange or an admin.
    const held = stored.get(ipo.id);
    // An exchange open with no gain yet still waits for its issue price; the report may state it.
    const awaitsIssuePrice = Number(held?.listingOpenPrice) > 0 && held?.listingGainPercent === null && held.dataSource !== 'MANUAL';
    if (holdsExchangeOrAdminListingPrice(held) && !awaitsIssuePrice) {
      skipped.push({ ipoId: ipo.id, companyName: ipo.companyName, reason: 'kept-exchange-or-admin-price' });
      continue;
    }
    // A name or slug match on another listing's date is set aside and the next-best row is tried:
    // two listings of a same-named company can both sit in the report.
    let candidates = listingRows;
    let match = findBestListingMatch(ipo, candidates);
    let dateMismatch = false;
    while (match && weakMatchOnAnotherListingDate(match.method, ipo.listingDate, match.row.listingDate)) {
      dateMismatch = true;
      const refused = match.row;
      candidates = candidates.filter((r) => r !== refused);
      match = findBestListingMatch(ipo, candidates);
    }
    // Last resort: the same name spaced differently, taken only with an agreeing listing date
    // on both sides. Without a stored date nothing tells two namesakes apart.
    if (!match) {
      const row = candidates.find((r) => spacingOnlyMatchWithAgreeingDate(ipo, r));
      if (row) match = { method: 'name', row };
    }
    if (!match) {
      const reason: SkipReason = dateMismatch ? 'listing-date-mismatch' : 'no-listing-source-match';
      skipped.push({ ipoId: ipo.id, companyName: ipo.companyName, reason });
      continue;
    }

    if (awaitsIssuePrice) {
      // Only the issue price the report itself states, never the band cap; the repository works the gain.
      if (match.row.issuePrice && match.row.issuePrice > 0) {
        const record = { ipoId: ipo.id, listingPrice: Number(held!.listingOpenPrice), issuePrice: match.row.issuePrice };
        records.push({ ipo, matchMethod: match.method, record });
      } else {
        skipped.push({ ipoId: ipo.id, companyName: ipo.companyName, reason: 'kept-exchange-or-admin-price' });
      }
      continue;
    }

    const record = buildListingPerformanceRecord(ipo, match.row);

    // The exact condition prod's NOT NULL column rejects. Never send it.
    if (record.listingPrice === null || record.listingPrice === undefined) {
      skipped.push({ ipoId: ipo.id, companyName: ipo.companyName, reason: 'no-listing-price' });
      continue;
    }

    // A wildly out-of-range gain means the source or the parse is wrong; a blank
    // cell is better for the user than a confidently wrong +10,208%.
    const gain = computeListingGainPct(record.issuePrice ?? null, record.listingPrice);
    if (!isPlausibleListingGain(gain)) {
      skipped.push({ ipoId: ipo.id, companyName: ipo.companyName, reason: 'implausible-listing-gain' });
      continue;
    }

    records.push({ ipo, matchMethod: match.method, record });
  }

  return { records, skipped };
}
