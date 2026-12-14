/**
 * Stuck-CLOSED classifier: why does an IPO row sit at status=CLOSED with no listing_date long after it closed?
 *
 * Measured on staging 2026-12-12 (17 rows, opened Dec 2025 to Sep 2026) the answer is one of four things, and
 * only Chittorgarh's own IPO list (report 82, the list the pipeline already reads) tells them apart:
 *
 *   LISTED     the issue is on the list with a listing date in the past -> the row missed its CLOSED -> LISTED
 *              transition (Green Asia Impex, Stanbik Agro, Shipwaves Online, Western Overseas Study Abroad).
 *   DUPLICATE  no list match, but another row with a one-or-two-letter-different name does match ("Dhanwel
 *              Hybird Seeds" next to the listed "Dhanwel Hybrid Seeds").
 *   ORPHAN     no list match, no Chittorgarh page, no subscription, document or listing row: a row an exchange
 *              feed created that never became an IPO (rights, buyback and debt notices typed as IPO before the
 *              corporate-action guard in ipo-field-checks.ts existed).
 *   REVIEW     anything the evidence does not settle. Never acted on by a tool.
 *
 * Pure: no I/O. The CLI (scripts/reconcile-stuck-closed.ts) supplies the rows and does the writes.
 */
import { normalizeCompanyNameForMatching } from '@ipodhan/shared/utils/company-name-normalizer';

export const STUCK_CLOSED_MIN_DAYS = 30;
/** A name match must also agree on the close date, within this many days (sources shift a date by a day). */
export const CLOSE_DATE_TOLERANCE_DAYS = 3;
const MAX_NAME_EDITS = 2;

export interface StuckClosedRow {
  id: string;
  companyName: string;
  slug: string;
  verifierUrl: string | null;
  closeDate: string | null;
  hasSubscription: boolean;
  hasDocuments: boolean;
  hasListingPerformance: boolean;
}

export interface ListRow {
  companyName: string;
  verifierUrl: string | null;
  closeDate: string | null;
  listingDate: string | null;
}

export type StuckClosedVerdict =
  | { kind: 'LISTED'; listingDate: string; matchedBy: 'verifierUrl' | 'name'; listCompanyName: string }
  | { kind: 'DUPLICATE'; canonicalName: string; canonicalVerifierUrl: string }
  | { kind: 'ORPHAN'; evidence: string }
  | { kind: 'REVIEW'; reason: string }
  | { kind: 'NOT_STALE'; daysSinceClose: number };

function epochDay(iso: string | null): number | null {
  if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return null;
  const ms = Date.parse(`${iso.slice(0, 10)}T00:00:00Z`);
  return Number.isFinite(ms) ? Math.floor(ms / 86_400_000) : null;
}

function pageKey(url: string | null): string | null {
  return url ? url.trim().toLowerCase().replace(/\/+$/, '') : null;
}

export function editDistance(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const up = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = up;
    }
  }
  return prev[b.length];
}

/** `listRows` is the whole fetched list; `todayIst` is the IST calendar day (`YYYY-MM-DD`); `unsafeSlugs` is the OD-204 set of rows whose stored page fails the link check. */
export function classifyStuckClosed(
  row: StuckClosedRow,
  listRows: readonly ListRow[],
  todayIst: string,
  unsafeSlugs: ReadonlySet<string>,
  minDays: number = STUCK_CLOSED_MIN_DAYS
): StuckClosedVerdict {
  const today = epochDay(todayIst);
  const close = epochDay(row.closeDate);
  if (today === null) throw new Error(`todayIst is not a date: ${todayIst}`);
  if (close === null) return { kind: 'REVIEW', reason: 'no close date on the row' };
  if (today - close < minDays) return { kind: 'NOT_STALE', daysSinceClose: today - close };

  const key = pageKey(row.verifierUrl);
  const byPage = key ? listRows.filter((l) => pageKey(l.verifierUrl) === key) : [];
  const norm = normalizeCompanyNameForMatching(row.companyName);
  const byName = byPage.length
    ? []
    : listRows.filter((l) => {
        if (normalizeCompanyNameForMatching(l.companyName) !== norm) return false;
        const lc = epochDay(l.closeDate);
        return lc !== null && Math.abs(lc - close) <= CLOSE_DATE_TOLERANCE_DAYS;
      });
  const matches = byPage.length ? byPage : byName;

  if (matches.length > 1) return { kind: 'REVIEW', reason: `${matches.length} list rows match this row` };
  if (matches.length === 1) {
    const m = matches[0];
    const listed = epochDay(m.listingDate);
    if (listed === null) return { kind: 'REVIEW', reason: 'on the list, but the list prints no listing date' };
    if (listed > today) return { kind: 'REVIEW', reason: `list says listing is ${m.listingDate}, not yet` };
    if (listed <= close) return { kind: 'REVIEW', reason: `list listing date ${m.listingDate} is not after the close date` };
    // OD-204 (E1681): a stored page that fails the link check must not move a status or a date, however the list row was matched.
    if (unsafeSlugs.has(row.slug)) return { kind: 'REVIEW', reason: 'the stored Chittorgarh page fails the link check (OD-204); nothing written' };
    return {
      kind: 'LISTED',
      listingDate: (m.listingDate as string).slice(0, 10),
      matchedBy: byPage.length ? 'verifierUrl' : 'name',
      listCompanyName: m.companyName,
    };
  }

  // Evidence the row is a real, live IPO blocks both hide verdicts: it goes to a human instead.
  const reasons: string[] = [];
  if (row.verifierUrl) reasons.push('the row carries a Chittorgarh page but the list does not');
  if (row.hasSubscription) reasons.push('it has subscription rows');
  if (row.hasDocuments) reasons.push('it has documents');
  if (row.hasListingPerformance) reasons.push('it has a listing_performance row');
  if (reasons.length > 0) return { kind: 'REVIEW', reason: reasons.join('; ') };

  // A near-identical name that DOES match the list makes this evidence-free row a duplicate of it.
  const near = listRows.find(
    (l) =>
      l.verifierUrl &&
      l.listingDate &&
      editDistance(normalizeCompanyNameForMatching(l.companyName), norm) <= MAX_NAME_EDITS
  );
  if (near) return { kind: 'DUPLICATE', canonicalName: near.companyName, canonicalVerifierUrl: near.verifierUrl as string };

  return {
    kind: 'ORPHAN',
    evidence: 'not on the Chittorgarh IPO list, no Chittorgarh page, no subscription, document or listing row',
  };
}

/**
 * Whether the fetched list can speak for a row at all: absence from a list that starts after the row's close
 * date proves nothing. `listEarliestClose` is the earliest close date in the fetched list.
 */
export function listCoversRow(row: StuckClosedRow, listEarliestClose: string | null): boolean {
  const close = epochDay(row.closeDate);
  const earliest = epochDay(listEarliestClose);
  return close !== null && earliest !== null && close >= earliest;
}
