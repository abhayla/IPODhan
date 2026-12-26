/**
 * Item 2 slice 7: the two fields Chittorgarh's report-82 LIST endpoint publishes
 * that we currently throw away.
 *
 * `chittorgarh-scraper.ts` already fetches these rows and maps seven fields out
 * of each record (company, verifierUrl from the anchor href, three dates, issue
 * price, total issue amount, listing-at, lead manager). It reads NEITHER
 * `Pricing Method` NOR `Issue Category`, though both sit in the same object.
 *
 * MEASURED against the live report 2026-09-11, read-only, 231 rows for FY2026-27:
 *   Pricing Method : Bookbuilding 206 / Fixed Price 25
 *   Issue Category : SME 145 / Mainboard 86
 *
 * WHY SOURCED, NOT DERIVED: because a price band cannot tell you the mechanism.
 * A book-built issue whose floor happens to equal its cap is indistinguishable
 * from a fixed-price one by arithmetic alone. This field states the issue's
 * mechanism INDEPENDENTLY of its price, which is the only reason it is worth
 * fetching at all.
 *
 * CORRECTION, and it matters because the earlier wording would mislead a future
 * reader. I wrote that this field feeds `checkDegenerateBookbuildingBand`'s
 * FIXED_PRICE exemption and therefore "removes the need for" the `floor === cap`
 * step in `filing-persister.ts`. BOTH HALVES ARE FALSE, proved in Tier A review:
 *
 *   - The FIXED_PRICE exemptions (`data-validation.ts:149`, `:482`) read
 *     `data.issueType` off the **`ipos`** payload. `issue_type` is a column on
 *     **`ipo_details`** ONLY - `ipos` has no such column - and nothing reads
 *     `ipo_details.issue_type` back into that validation. Writing this column
 *     neither feeds nor silences that check.
 *   - It therefore does not remove the `floor === cap` step either. Retiring
 *     that step is a separate slice whose detection change IS the exemption
 *     removal, and it must stand on its own evidence, not on this.
 *
 * The reverse risk is real and is NOT guarded here: `filing-persister.ts`
 * derives FIXED_PRICE from `floor === cap` and writes it through
 * `ipoDetailsWriter.upsert`, which OVERWRITES - so a heuristic guess can still
 * clobber a sourced value from this path. The null-guarded write below is
 * one-directional protection, not a symmetry.
 */

import { chittorgarhPageId } from '@ipodhan/shared/repositories';

export type IssueType = 'BOOK_BUILDING' | 'FIXED_PRICE' | 'HYBRID';
export type Segment = 'MAINBOARD' | 'SME';

/**
 * The EXACT strings the source uses, and nothing else. Every key here appears in
 * the committed fixture `docs/design/probes/fixtures/chittorgarh/
 * report-82-pricing-method.json`, captured from the live endpoint.
 *
 * Deliberately NOT widened to near-spellings. "Book Building" with a space is
 * refused: the source writes one word, and quietly accepting a second spelling
 * would hide the day the source actually changes its vocabulary. A refusal is
 * visible; a silent alias is not.
 */
const PRICING_METHOD: Readonly<Record<string, IssueType>> = Object.freeze(Object.assign(Object.create(null), {
  bookbuilding: 'BOOK_BUILDING',
  'fixed price': 'FIXED_PRICE',
}));

/**
 * `Mainboard` here, NOT `Mainline`. Chittorgarh's DETAIL page uses "Mainline"
 * and this LIST endpoint uses "Mainboard" — accepting both would paper over a
 * real difference between two sources that a future reader needs to see.
 */
const ISSUE_CATEGORY: Readonly<Record<string, Segment>> = Object.freeze(Object.assign(Object.create(null), {
  mainboard: 'MAINBOARD',
  sme: 'SME',
}));

/** Cell text arrives with case and padding from the HTML table. */
function normaliseCell(raw: string | null | undefined): string {
  return String(raw ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * `Pricing Method` -> `ipo_details.issue_type`. Returns null for anything the
 * source has not been observed to emit, so an unrecognised value is skipped
 * rather than guessed into the column.
 */
export function issueTypeFromPricingMethod(raw: string | null | undefined): IssueType | null {
  return PRICING_METHOD[normaliseCell(raw)] ?? null;
}

/**
 * `Issue Category` -> `ipos.segment`. Same refusal rule.
 *
 * NOTE, measured: on production all 194 rows this endpoint matches ALREADY have
 * segment provenance and already agree, so this mapping fills no gap today. It
 * is here because the value belongs to the same record and is worth conflict-
 * checking, not because it has rows to repair.
 */
export function issueCategoryToSegment(raw: string | null | undefined): Segment | null {
  return ISSUE_CATEGORY[normaliseCell(raw)] ?? null;
}

/** One IPO's sourced issue type, ready to match against a stored row. */
export interface Report82IssueType {
  /** The company name as the report prints it, anchor markup stripped. */
  companyName: string;
  issueType: IssueType;
  /** Chittorgarh page id from the row's own link (OD-85 CG_PAGE_ID), or null. Proves identity when the open date is blank (B10). */
  pageId?: string | null;
  /**
   * The issue's OPEN DATE, ISO yyyy-mm-dd, from `~Issue_Open_Date`. Carried so
   * the caller can require it to agree with the stored row before writing.
   *
   * WHY: a name match is not an identity match. A company that withdrew and
   * refiled, or an old SME issue whose name folds identically to a newer
   * mainboard entry, would take this year's BOOK_BUILDING onto a previous
   * issue's row that was FIXED_PRICE - with sourced provenance saying we meant
   * it. The report already carries the date; dropping it threw away the one
   * cheap check that turns a name match into a checkable one.
   *
   * `null` when the report omits or malforms it - never guessed.
   */
  openDate: string | null;
}

/**
 * Collect the issue types a report-82 payload carries, from records the
 * Chittorgarh scraper has ALREADY parsed. Pure: no fetch, no database, no
 * matching — so the mapping is testable without either, and the caller decides
 * how to match and whether to write.
 *
 * Rows whose `Pricing Method` is unrecognised are DROPPED, not defaulted. A row
 * we cannot read is not a row we may guess at: `issue_type` feeds a check that
 * exempts FIXED_PRICE, so a wrong value there silences a real defect.
 */
/**
 * Read the issue's open date from a report record, as ISO yyyy-mm-dd.
 *
 * Returns null rather than a guess: an unparseable date must not become a date
 * that happens to compare equal to something.
 */
export function openDateFromRecord(record: Record<string, unknown>): string | null {
  const raw = record['~Issue_Open_Date'];
  if (typeof raw !== 'string') return null;
  // NO `new Date(...)` HERE, DELIBERATELY. `new Date(s).toISOString()` parses a
  // string without a timezone in LOCAL time and then renders UTC, so on this
  // IST machine (+05:30) it can shift the date by a whole day - which is how a
  // 2026-09-18 issue becomes 2026-09-17 and stops matching a stored row. The
  // repo's `date-tz-parse-ratchet` test caught exactly that chain in the first
  // version of this function. The field is already ISO, so read it, do not
  // reparse it: take the date part only, and refuse anything that is not
  // literally yyyy-mm-dd at the front.
  const m = /^(\d{4}-\d{2}-\d{2})(?:[T ]|$)/.exec(raw.trim());
  return m ? m[1] : null;
}

export function collectIssueTypesFromReport(
  records: ReadonlyArray<Record<string, unknown>>,
  stripAnchor: (html: string) => string
): Report82IssueType[] {
  const out: Report82IssueType[] = [];
  for (const record of records ?? []) {
    const companyName = stripAnchor(String(record['Company'] ?? '')).trim();
    if (!companyName) continue;
    const issueType = issueTypeFromPricingMethod(record['Pricing Method'] as string);
    if (!issueType) continue;
    const href = /href\s*=\s*['"]([^'"]+)['"]/i.exec(String(record['Company'] ?? ''))?.[1];
    out.push({ companyName, issueType, pageId: chittorgarhPageId(href) ?? null, openDate: openDateFromRecord(record) });
  }
  return out;
}

/**
 * One IPO's fresh-issue / offer-for-sale split from report 82, in INR RUPEES
 * (the unit of `ipo_details.fresh_issue` / `ofs_issue`; the report prints crore).
 */
export interface Report82FreshOfs {
  companyName: string;
  /** Chittorgarh's page id from the row's own link (OD-85 CG_PAGE_ID), or null. The stable identity. */
  pageId: string | null;
  openDate: string | null;
  /** Rupees, as a decimal string safe for a numeric(18,2) column. */
  freshIssue: string;
  ofsIssue: string;
  /** The report's total including reserved (market maker) parts, in rupees. */
  totalIssue: string;
  /** The row's own link to the issue's page, or null. */
  pageUrl?: string | null;
  /** True when a reserved part, which the report leaves out of its legs, was added to the only leg. */
  reservedPartAdded: boolean;
}

/** A row whose legs leave out a reserved part that cannot be assigned to fresh or OFS: no figure to store. */
export type Report82UnprovableSplit = Pick<Report82FreshOfs, 'companyName' | 'pageId' | 'openDate' | 'totalIssue' | 'pageUrl'>;

export interface Report82FreshOfsRead {
  rows: Report82FreshOfs[];
  /** Rows with a split that did NOT add up to the report's own Issue Amount, by company: withheld whole. */
  refused: Array<{ companyName: string; reason: string }>;
  unprovable: Report82UnprovableSplit[];
}

const FRESH_COL = 'Fresh Capital (Rs.cr.)';
const OFS_COL = 'Offer for sale (Rs.cr.)';
const ISSUE_AMOUNT_COL = 'Issue Amount (Rs.cr.)';
const TOTAL_COL = 'Total Issue Amount (Incl.Firm reservations) (Rs.cr.)';
/** F-51 / OD-160: 0.5% of the figure, or Rs 0.02 cr, in crore x100. */
const adds = (sum: number, to: number): boolean => Math.abs(sum - to) <= Math.max(to * 0.005, 2);

/** "680.00" -> 68000 (paise-of-crore units); null for blank, junk or negative. A blank cell is NOT zero here. */
function croreCents(raw: unknown): number | null {
  const s = String(raw ?? '').replace(/,/g, '').trim();
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  return Math.round(Number(s) * 100);
}

/** crore*100 -> rupees string. 1 crore = 1e7 rupees, so one unit (0.01 cr) = 1e5 rupees. */
const centsToRupees = (cents: number): string => String(cents * 100000);

/**
 * The report's "Fresh Capital" and "Offer for sale" are checked against its own `Issue Amount (Rs.cr.)`, which
 * is the issue WITHOUT firm reservations: on SME issues the market maker's part is left out of both (measured
 * 2026-12-23: 215 of 216 SME rows of 2026, 0 of 147 mainboard). The stored fields mean the whole fresh issue and
 * the whole offer for sale, so:
 *   - legs add up to the "Total ... Incl. Firm reservations" column: stored as printed;
 *   - legs add up to the net amount and ONE leg is zero: the reserved part can only belong to the other leg,
 *     so that leg is the total;
 *   - legs add up to the net amount and BOTH are positive: which leg holds the reserved part is not stated,
 *     so nothing is stored (never assumed to be fresh).
 * A blank leg means zero only when the other leg alone explains the amount. Both legs are written together or
 * neither (a half-split misleads).
 */
export function collectFreshOfsFromReport(
  records: ReadonlyArray<Record<string, unknown>>,
  stripAnchor: (html: string) => string
): Report82FreshOfsRead {
  const out: Report82FreshOfsRead = { rows: [], refused: [], unprovable: [] };
  for (const record of records ?? []) {
    const companyName = stripAnchor(String(record['Company'] ?? '')).trim();
    if (!companyName) continue;
    const fresh = croreCents(record[FRESH_COL]);
    const ofs = croreCents(record[OFS_COL]);
    const blank = (v: unknown) => String(v ?? '').trim() === '';
    // A malformed cell ("n/a", "-5") is NOT a blank one: refuse the row rather than read it as zero.
    if ((fresh === null && !blank(record[FRESH_COL])) || (ofs === null && !blank(record[OFS_COL]))) {
      out.refused.push({ companyName, reason: `unparseable cell: fresh "${String(record[FRESH_COL])}", OFS "${String(record[OFS_COL])}"` });
      continue;
    }
    if (fresh === null && ofs === null) continue; // the source states no split
    const amount = croreCents(record[ISSUE_AMOUNT_COL]);
    const sum = (fresh ?? 0) + (ofs ?? 0);
    if (amount === null || amount <= 0) {
      out.refused.push({ companyName, reason: `Issue Amount is "${String(record[ISSUE_AMOUNT_COL] ?? '')}"` });
      continue;
    }
    if (!adds(sum, amount)) {
      out.refused.push({ companyName, reason: `fresh ${fresh ?? 0} + OFS ${ofs ?? 0} (cr x100) != issue amount ${amount}` });
      continue;
    }
    // A mainboard row has no market maker, so without a total its legs stand. An SME row's cannot be checked.
    const total = croreCents(record[TOTAL_COL]) ?? (issueCategoryToSegment(record['Issue Category'] as string) === 'SME' ? null : amount);
    if (total === null || total <= 0) {
      out.refused.push({ companyName, reason: `Total Issue Amount is "${String(record[TOTAL_COL] ?? '')}"` });
      continue;
    }
    const whole = adds(sum, total);
    if (!whole && total < sum) {
      out.refused.push({ companyName, reason: `fresh + OFS ${sum} (cr x100) exceeds the total ${total}` });
      continue;
    }
    const href = /href\s*=\s*['"]([^'"]+)['"]/i.exec(String(record['Company'] ?? ''))?.[1];
    const identity = {
      companyName,
      pageId: chittorgarhPageId(href) ?? null,
      openDate: openDateFromRecord(record),
      totalIssue: centsToRupees(total),
      pageUrl: href ?? null,
    };
    if (!whole && (fresh ?? 0) > 0 && (ofs ?? 0) > 0) {
      out.unprovable.push(identity);
      continue;
    }
    const legs = whole ? [fresh ?? 0, ofs ?? 0] : (fresh ?? 0) > 0 ? [total, 0] : [0, total];
    out.rows.push({ ...identity, freshIssue: centsToRupees(legs[0]), ofsIssue: centsToRupees(legs[1]), reservedPartAdded: !whole });
  }
  return out;
}
