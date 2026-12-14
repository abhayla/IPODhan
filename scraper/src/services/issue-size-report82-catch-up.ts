/**
 * OD-181: the pure half of the issue-size catch-up (`repair-issue-size-from-report82.ts`).
 *
 * OD-180 lets CHITTORGARH correct its own issue size until an IPO lists. Rows that were already
 * CLOSED or LISTED when that rule landed still hold the website's early figure, because no job
 * reads Chittorgarh for them. This module reads the total Chittorgarh's own list (report 82)
 * states and decides, per stored row, whether one catch-up write is allowed.
 *
 * Identity is the Chittorgarh page id only (report row link against `ipos.verifier_url`, OD-85).
 * A name is never used: a refile of the same company folds to the same name.
 */
import { chittorgarhPageId } from '@ipodhan/shared/repositories';

export const CATCH_UP_TOOL = 'repair-issue-size-from-report82';
/** The total at the issue price, reservations included: the figure the site shows as issue size. */
export const REPORT82_TOTAL_COL = 'Total Issue Amount (Incl.Firm reservations) (Rs.cr.)';
/** Lineage note of the T-452 repair (`backfill-issue-size-chittorgarh-detail.ts`), which wrote a whole-crore Chittorgarh figure at ADMIN rank. */
export const T452_REPAIR_NOTE_PREFIX = 'repair: chittorgarh-detail';
/** Half of report 82's last printed digit (0.01 cr): a difference inside it is the same value. */
export const PRINTED_PRECISION_RUPEES = 50_000;
const RUPEES_PER_CRORE_CENT = 100_000;

export type ReferenceTotal = number | 'AMBIGUOUS';

/** "1,234.50" crore -> rupees; null for blank, junk, negative or zero (a blank cell is not a value). */
export function croreTextToRupees(raw: unknown): number | null {
  const s = String(raw ?? '').replace(/,/g, '').trim();
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const cents = Math.round(Number(s) * 100);
  return cents > 0 ? cents * RUPEES_PER_CRORE_CENT : null;
}

/** Page id -> stated total. Two rows for one page id that disagree make that id AMBIGUOUS. */
export function collectIssueTotalsByPageId(records: ReadonlyArray<Record<string, unknown>>): Map<string, ReferenceTotal> {
  const out = new Map<string, ReferenceTotal>();
  for (const record of records ?? []) {
    const href = /href\s*=\s*['"]([^'"]+)['"]/i.exec(String(record?.['Company'] ?? ''))?.[1];
    const pageId = chittorgarhPageId(href);
    const rupees = croreTextToRupees(record?.[REPORT82_TOTAL_COL]);
    if (!pageId || rupees === null) continue;
    const seen = out.get(pageId);
    out.set(pageId, seen === undefined || seen === rupees ? rupees : 'AMBIGUOUS');
  }
  return out;
}

export type CatchUpVerdict =
  | 'WRITE'
  | 'NOOP_SAME'
  | 'NO_PAGE_ID'
  | 'DUPLICATE_PAGE_ID'
  | 'KEEP_HELD'
  | 'REVIEW_IMPLAUSIBLE'
  | 'NO_REFERENCE'
  | 'REFERENCE_AMBIGUOUS'
  | 'KEEP_EMPTY'
  | 'ALREADY_CAUGHT_UP'
  | 'KEEP_UNTRACKED' // retired by OD-210; kept so old logs still parse
  | 'KEEP_DOCUMENT'
  | 'KEEP_ADMIN'
  | 'KEEP_OTHER_SOURCE';

export interface CatchUpInput {
  /** Stored `ipos.issue_size` in rupees, or null. */
  stored: number | null;
  /** `field_sources.source` for (ipos, issueSize), or null when the value has no provenance row. */
  source: string | null;
  /** `field_sources.data_lineage` of that row. */
  lineage: unknown;
  /** Whether `ipos.verifier_url` is a chittorgarh.com page URL carrying a page id. */
  hasPageId: boolean;
  /** Another stored row in scope carries the same page id. */
  duplicatePageId?: boolean;
  /** The IPO is locked, or an admin holds the issue size (dry-run view; the write re-checks under lock). */
  held?: boolean;
  /** Report 82's total for that page id; undefined when the report has no row or no total for it. */
  reference: ReferenceTotal | undefined;
  /**
   * The daily job (OD-187, decided 2026-12-13) may correct a figure again on every run while the IPO is
   * CLOSED or listed under 30 days; the one-time tool freezes after its first write (OD-180).
   */
  recorrect?: boolean;
}

export const UNTRACKED_REASON_PREFIX = 'untracked';

/** A stated total more than this many times away from the stored value is a misprint until a person says otherwise. */
export const PLAUSIBLE_RATIO = 10;

/** `ipos.verifier_url` counts as identity only on chittorgarh.com. */
export function chittorgarhPageIdOf(url: string | null | undefined): string | null {
  return url && /^https?:\/\/(www\.)?chittorgarh\.com\//i.test(url) ? chittorgarhPageId(url) : null;
}

/**
 * True only for the provenance row the T-452 tool wrote and no admin has touched since: an admin save
 * keeps a source's lineage keys (so the note survives) but adds `method` and `adminKeys`.
 */
export function isT452RepairLineage(lineage: unknown): boolean {
  if (!lineage || typeof lineage !== 'object') return false;
  const l = lineage as Record<string, unknown>;
  return typeof l.note === 'string' && l.note.startsWith(T452_REPAIR_NOTE_PREFIX) && l.method === undefined && l.adminKeys === undefined;
}

const lineageText = (lineage: unknown, key: string): string => {
  const v = lineage && typeof lineage === 'object' ? (lineage as Record<string, unknown>)[key] : undefined;
  return typeof v === 'string' ? v : '';
};

/**
 * The OD-181 answer-state table. Order matters: identity and reference first, then "nothing to do",
 * then who owns the stored value.
 */
export function decideIssueSizeCatchUp(input: CatchUpInput): { verdict: CatchUpVerdict; reason: string } {
  if (!input.hasPageId) return { verdict: 'NO_PAGE_ID', reason: 'no Chittorgarh page id on the row; a name is never used as identity' };
  if (input.duplicatePageId) return { verdict: 'DUPLICATE_PAGE_ID', reason: 'two stored rows carry this page id; neither is written' };
  if (input.reference === 'AMBIGUOUS') return { verdict: 'REFERENCE_AMBIGUOUS', reason: 'report 82 holds two rows for this page id with different totals' };
  if (input.reference === undefined) return { verdict: 'NO_REFERENCE', reason: 'report 82 states no total for this page id' };
  if (input.stored === null || !(input.stored > 0)) return { verdict: 'KEEP_EMPTY', reason: 'nothing stored; filling a blank is not a correction' };
  const delta = Math.abs(input.reference - input.stored);
  if (delta <= PRINTED_PRECISION_RUPEES) return { verdict: 'NOOP_SAME', reason: 'equal within the printed rounding (OD-73: never written, never re-stamped)' };
  if (!input.recorrect && lineageText(input.lineage, 'tool') === CATCH_UP_TOOL) return { verdict: 'ALREADY_CAUGHT_UP', reason: 'caught up once already; frozen from then on (OD-180)' };
  if (input.held) return { verdict: 'KEEP_HELD', reason: 'locked IPO or admin-held field' };
  const ratio = input.reference / input.stored;
  if (ratio > PLAUSIBLE_RATIO || ratio < 1 / PLAUSIBLE_RATIO) {
    return { verdict: 'REVIEW_IMPLAUSIBLE', reason: `stated total is ${ratio.toFixed(2)}x the stored value; left for review` };
  }
  // OD-210: a value with no provenance row has no BSE, NSE or document behind it (a witness lives on that row), so it is
  // not an override of a source; it is replaced by the stated total and every such write goes to the review alert.
  if (input.source === null) return { verdict: 'WRITE', reason: `${UNTRACKED_REASON_PREFIX}: stored value has no provenance row, replaced by the stated total (OD-210)` };
  if (input.source === 'ADMIN') {
    return isT452RepairLineage(input.lineage)
      ? { verdict: 'WRITE', reason: 'tool-written Chittorgarh repair value at ADMIN rank (T-452), replaced by the stated total' }
      : { verdict: 'KEEP_ADMIN', reason: 'an admin value is never replaced' };
  }
  if (input.source === 'CHITTORGARH') return { verdict: 'WRITE', reason: "Chittorgarh's early figure, replaced by its own stated total" };
  if (input.source === 'DRHP') return { verdict: 'KEEP_DOCUMENT', reason: "the IPO's own document stated this value" };
  // Owner, 2026-12-13: only BSE, NSE or the IPO's own documents may overrule a stored value. Chittorgarh
  // corrects Chittorgarh's own figures and nothing else.
  return { verdict: 'KEEP_OTHER_SOURCE', reason: `${input.source} set this value; a website never replaces another source's value` };
}
