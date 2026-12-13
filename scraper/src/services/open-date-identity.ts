/**
 * Identity check shared by the report-82 fills (issue type, fresh/OFS). A company name can fold onto an older
 * issue of the same company, so the open date is the second key. B10 (owner decision, 14 Dec 2026): a blank on
 * either side is NOT a pass. The fill refuses and logs; the blank clears once the date fill supplies the date.
 */
export type OpenDateIdentity = 'match' | 'mismatch' | 'unknown';

export function openDateIdentity(reportOpen: string | null | undefined, storedOpen: string | null | undefined): OpenDateIdentity {
  if (!reportOpen || !storedOpen) return 'unknown';
  return reportOpen === storedOpen ? 'match' : 'mismatch';
}
