/**
 * OD-391: an offer document that predates the final prospectus states amounts "up to" a ceiling. Once an issue
 * has closed, a stored amount from a website or exchange is the final one, and only the final prospectus or the
 * exchange replaces it. One decision for both doors that could write the older figure: the filing persister and
 * the field-plan walk.
 */

/** The columns whose final figure can differ from what an offer document printed before the close. */
const AMOUNT_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  ipos: ['issueSize'],
  ipo_details: [
    'freshIssue', 'ofsIssue', 'sharesPostIssue', 'netOfferShares',
    'qibSharesOffered', 'niiSharesOffered', 'retailSharesOffered', 'employeeSharesOffered',
  ],
};

export function isPreFinalAmountColumn(tableName: string, column: string): boolean {
  return AMOUNT_COLUMNS[tableName]?.includes(column) ?? false;
}

/** `today` is the IST calendar day (YYYY-MM-DD); on the close day itself the issue is still open. */
export function isIssueClosed(issue: { status?: string | null; closeDate?: string | Date | null }, today: string): boolean {
  if (issue.status === 'CLOSED' || issue.status === 'LISTED') return true;
  if (!issue.closeDate) return false;
  const close = issue.closeDate instanceof Date ? issue.closeDate.toISOString() : String(issue.closeDate);
  return close.slice(0, 10) < today;
}

export function istToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now);
}

export interface StoredAmount {
  tableName: string;
  column: string;
  docType: string;
  storedValue: unknown;
  /** `field_sources.source`; documents are recorded as 'DRHP' and follow the document order instead. */
  storedSource: string | null | undefined;
  issue: { status?: string | null; closeDate?: string | Date | null };
  today: string;
}

export function storedFinalAmountStands(a: StoredAmount): boolean {
  if (a.docType === 'PROSPECTUS') return false;
  if (!isPreFinalAmountColumn(a.tableName, a.column)) return false;
  if (a.storedValue === null || a.storedValue === undefined || String(a.storedValue).trim() === '') return false;
  if (!a.storedSource || a.storedSource === 'DRHP') return false;
  return isIssueClosed(a.issue, a.today);
}
