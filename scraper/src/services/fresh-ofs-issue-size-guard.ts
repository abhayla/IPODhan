/**
 * OD-237 guard for the report-82 fresh/OFS fill (and its OD-180 refresh): a Chittorgarh split is only as true
 * as the issue size it is checked against. The report's own reconcile check compares the split with the same
 * report's issue amount, so it proves the report agrees with itself and nothing more (Kanohar, 16 Dec 2026:
 * split 3,000,000,000 + 7,557,400,000 = Chittorgarh's own issue size, while NSE read 7,027,688,926 and a
 * CRITICAL conflict stayed open). Pure: the job and the blanking repair call the same function.
 *
 * Answer states: stored issue size owned by an exchange, a document (scraper_source DRHP covers every offer document) or an admin AND equal to fresh + OFS
 * within SPLIT_TOLERANCE AND no open CRITICAL issue-size conflict -> WRITE. No stored issue size, a stored
 * size owned by Chittorgarh or by no provenance row, a size that does not equal the split, or an open
 * CRITICAL conflict -> leave the split blank (a value we cannot verify shows blank, never a guess).
 */

import { SPLIT_TOLERANCE } from './fresh-ofs-refresh-decision.js';

/** Sources whose issue size is an exchange or document value (or a person's decision), never a website's. */
export const VERIFIED_ISSUE_SIZE_SOURCES: ReadonlySet<string> = new Set(['NSE', 'BSE', 'DRHP', 'ADMIN']);

export type SplitGuardVerdict = 'WRITE' | 'NO_ISSUE_SIZE' | 'ISSUE_SIZE_NOT_VERIFIED' | 'ISSUE_SIZE_CONFLICT' | 'SPLIT_NOT_EQUAL_ISSUE_SIZE';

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
  if (!i.issueSizeSource || !VERIFIED_ISSUE_SIZE_SOURCES.has(i.issueSizeSource)) return 'ISSUE_SIZE_NOT_VERIFIED';
  if (i.openCriticalIssueSizeConflict) return 'ISSUE_SIZE_CONFLICT';
  const f = num(i.fresh), o = num(i.ofs);
  if (f === null || o === null) return 'SPLIT_NOT_EQUAL_ISSUE_SIZE';
  return Math.abs(f + o - size) <= SPLIT_TOLERANCE * size ? 'WRITE' : 'SPLIT_NOT_EQUAL_ISSUE_SIZE';
}
