/**
 * OD-237 guard for the report-82 fresh/OFS fill (and its OD-180 refresh): a Chittorgarh split is only as true
 * as the issue size it is checked against. The report's own reconcile check compares the split with the same
 * report's issue amount, so it proves the report agrees with itself and nothing more (Kanohar, 16 Dec 2026:
 * split 3,000,000,000 + 7,557,400,000 = Chittorgarh's own issue size, while NSE read 7,027,688,926 and a
 * CRITICAL conflict stayed open). Pure: the job and the blanking repair call the same function.
 *
 * Answer states (widened: a Chittorgarh size equal to fresh+OFS within SPLIT_EQUALS_SIZE_TOLERANCE also counts): stored issue size owned by an exchange, a document (scraper_source DRHP covers every offer document) or an admin AND inside the band of fresh + OFS
 * (SPLIT_TO_SIZE_MIN..MAX of the issue size) AND no open CRITICAL issue-size conflict -> WRITE. No stored issue size, a stored
 * size owned by Chittorgarh or by no provenance row, a size outside that band, or an open
 * CRITICAL conflict -> leave the split blank (a value we cannot verify shows blank, never a guess).
 */

/**
 * fresh + OFS is the report's NET issue amount (the public offer, without firm reservations); an exchange issue size
 * is shares x price floor and a document size is gross, so the two are never equal. Measured 16 Dec 2026 on the
 * public API over 430 stored splits: ratio (fresh + OFS) / issue size is 1.00 for 162 rows (159 of 161 mainboard),
 * 0.95 for 236 SME rows (market-maker reservation), 0.826 at the lowest and 1.114 at the highest (1 row).
 * The band accepts that spread and rejects a size that is far from the split (Kanohar read 1.50 against NSE).
 */
export const SPLIT_TO_SIZE_MIN = 0.80;
export const SPLIT_TO_SIZE_MAX = 1.05;

/** Sources whose issue size is an exchange or document value (or a person's decision), never a website's. */
export const VERIFIED_ISSUE_SIZE_SOURCES: ReadonlySet<string> = new Set(['NSE', 'BSE', 'DRHP', 'ADMIN']);

/**
 * OD-237 widening: a CHITTORGARH-owned issue size is accepted as corroboration only when fresh + OFS equals it within
 * rounding (the page's own issue size and its split agree) AND no open CRITICAL issue-size conflict exists (no
 * exchange or document reading disagrees). A Chittorgarh size the split does not equal (SME net vs gross, 0.95) stays
 * unverified: only an exchange, a document or an admin can vouch for it.
 */
export const SPLIT_EQUALS_SIZE_TOLERANCE = 0.005;

export type SplitGuardVerdict = 'WRITE' | 'NO_ISSUE_SIZE' | 'ISSUE_SIZE_NOT_VERIFIED' | 'ISSUE_SIZE_CONFLICT' | 'SPLIT_OUTSIDE_ISSUE_SIZE_BAND';

export interface SplitGuardInput {
  issueSize: string | null | undefined;
  /** Provenance source of ipos.issueSize (null = no provenance row). */
  issueSizeSource: string | null | undefined;
  /** An unresolved CRITICAL data_conflicts row exists for ipos.issueSize. */
  openCriticalIssueSizeConflict: boolean;
  fresh: string | null | undefined;
  ofs: string | null | undefined;
}

const num = (v: string | null | undefined): number | null => {
  if (v === null || v === undefined || String(v).trim() === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export function decideSplitAgainstIssueSize(i: SplitGuardInput): SplitGuardVerdict {
  const size = num(i.issueSize);
  if (size === null || !(size > 0)) return 'NO_ISSUE_SIZE';
  const f = num(i.fresh), o = num(i.ofs);
  const chittorgarhEqualsSplit = i.issueSizeSource === 'CHITTORGARH' && f !== null && o !== null
    && Math.abs(f + o - size) / size <= SPLIT_EQUALS_SIZE_TOLERANCE;
  if (!i.issueSizeSource || !(VERIFIED_ISSUE_SIZE_SOURCES.has(i.issueSizeSource) || chittorgarhEqualsSplit)) return 'ISSUE_SIZE_NOT_VERIFIED';
  if (i.openCriticalIssueSizeConflict) return 'ISSUE_SIZE_CONFLICT';
  if (f === null || o === null) return 'SPLIT_OUTSIDE_ISSUE_SIZE_BAND';
  const ratio = (f + o) / size;
  return ratio >= SPLIT_TO_SIZE_MIN && ratio <= SPLIT_TO_SIZE_MAX ? 'WRITE' : 'SPLIT_OUTSIDE_ISSUE_SIZE_BAND';
}
