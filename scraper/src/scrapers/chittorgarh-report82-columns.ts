/**
 * The report 82 columns the scraper and the fills read by exact name. Measured against the live
 * endpoint on 2026-12-18 (360 rows, every column on every row). The lead manager column is
 * `Left Lead Manager` (the old name `Lead Manager` never existed in this report).
 */
/** Report 82 names only the left lead; the other leads of a multi-lead issue are not in this report. */
export const LEAD_MANAGER_COLUMN = 'Left Lead Manager';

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

/**
 * Columns whose absence blanks only their own field, never the read: a rename of the lead manager column
 * leaves issue size, dates and the rest loading. A missing one is still logged (class report82-columns-missing).
 */
export const OPTIONAL_REPORT82_COLUMNS: readonly string[] = [LEAD_MANAGER_COLUMN];

/**
 * The columns the rights/debt adapter reads and that exist live (it also reads Minimum Application, Face Value
 * and Registrar, which the live report does not carry: a separate finding, so they are not guarded here).
 */
export const ADAPTER_REPORT82_COLUMNS: readonly string[] = [
  'Company',
  'Opening Date',
  'Closing Date',
  'Issue Price (Rs.)',
  'Total Issue Amount (Incl.Firm reservations) (Rs.cr.)',
];

/** Required columns that no row of a non-empty payload carries. An empty payload proves nothing, so it returns []. */
export function findMissingReport82Columns(
  rows: ReadonlyArray<object> | undefined,
  required: readonly string[] = REQUIRED_REPORT82_COLUMNS
): string[] {
  if (!rows || rows.length === 0) return [];
  return required.filter(col => !rows.some(r => r != null && Object.prototype.hasOwnProperty.call(r, col)));
}

export class Report82ColumnsMissingError extends Error {
  constructor(public readonly missing: string[], public readonly seen: string[]) {
    super(`report 82 columns missing or renamed: ${missing.join(' | ')}`);
    this.name = 'Report82ColumnsMissingError';
  }
}

/**
 * The left lead manager's FULL name from a report 82 row, or null. The cell's visible text is a shortened
 * display name ("Motilal Oswal Investment"), the full registered name is in the anchor title
 * ("Motilal Oswal Investment Advisors Ltd. Lead Manager Review"). A cell with no such title is read as
 * unknown (null), never as the shortened text: blank beats a wrong name.
 */
export function leftLeadManagerFromRecord(record: object | null | undefined): string | null {
  const cell = (record as Record<string, unknown> | null | undefined)?.[LEAD_MANAGER_COLUMN];
  if (typeof cell !== 'string') return null;
  const m = cell.match(/<a\b[^>]*\btitle\s*=\s*"([^"]*)"/i);
  if (!m) return null;
  const name = m[1].replace(/\s+Lead Manager Review\s*$/i, '').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
  return name.length > 0 ? name : null;
}
