/**
 * The report 82 columns the scraper and the fills read by exact name. Measured against the live
 * endpoint on 2026-12-18 (360 rows, every column on every row). `Lead Manager` is left out on
 * purpose: the live column is `Left Lead Manager`, so it would fail every read (filed as a finding).
 */
export const REQUIRED_REPORT82_COLUMNS: readonly string[] = [
  'Company',
  '~URLRewrite_Folder_Name',
  'Pricing Method',
  'Opening Date',
  'Closing Date',
  'Listing Date',
  'Listing at',
  'Issue Price (Rs.)',
  'Total Issue Amount (Incl.Firm reservations) (Rs.cr.)',
  'Fresh Capital (Rs.cr.)',
  'Offer for sale (Rs.cr.)',
  '~Issue_Open_Date',
  '~IssueCloseDate',
  '~ListingDate',
];

/** Required columns that no row of a non-empty payload carries. An empty payload proves nothing, so it returns []. */
export function findMissingReport82Columns(rows: ReadonlyArray<Record<string, unknown>> | undefined): string[] {
  if (!rows || rows.length === 0) return [];
  return REQUIRED_REPORT82_COLUMNS.filter(col => !rows.some(r => r != null && Object.prototype.hasOwnProperty.call(r, col)));
}

export class Report82ColumnsMissingError extends Error {
  constructor(public readonly missing: string[], public readonly seen: string[]) {
    super(`report 82 columns missing or renamed: ${missing.join(' | ')}`);
    this.name = 'Report82ColumnsMissingError';
  }
}
