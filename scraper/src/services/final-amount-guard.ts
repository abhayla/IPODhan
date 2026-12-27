/**
 * OD-391: an offer document that predates the final prospectus states amounts "up to" a ceiling. Once an issue
 * has closed, a stored amount from a website, an exchange or the final prospectus is the final one, and only the
 * final prospectus or the exchange replaces it. A stored amount with no source record counts as final too. One
 * decision for both doors that could write the older figure: the filing persister and the field-plan walk.
 */

/** The columns whose final figure can differ from what an offer document printed before the close. */
const SHARE_COUNT_COLUMNS = [
  'sharesPostIssue', 'netOfferShares',
  'qibSharesOffered', 'niiSharesOffered', 'retailSharesOffered', 'employeeSharesOffered',
] as const;

const AMOUNT_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  ipos: ['issueSize'],
  ipo_details: ['freshIssue', 'ofsIssue', ...SHARE_COUNT_COLUMNS],
};

export function isShareCountColumn(column: string): boolean {
  return (SHARE_COUNT_COLUMNS as readonly string[]).includes(column);
}

/** `ipo_reservation` categories that add up to, or are part of, an offered-share column. */
const RESERVATION_CATEGORIES: Readonly<Record<string, readonly string[]>> = {
  qibSharesOffered: ['QIB', 'ANCHOR', 'QIB_EX_ANCHOR'],
  niiSharesOffered: ['NII', 'BNII', 'SNII'],
  retailSharesOffered: ['RETAIL'],
  employeeSharesOffered: ['EMPLOYEE'],
};

export function reservationCategoriesOf(columns: readonly string[]): string[] {
  return columns.flatMap((column) => RESERVATION_CATEGORIES[column] ?? []);
}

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

/** A stored value and its `field_sources` row. Documents are recorded as 'DRHP' whatever their type. */
export interface StoredValue {
  value: unknown;
  source: string | null | undefined;
  docType?: string | null;
}

/** The document type on a `field_sources` lineage; the issue size repair writes it as `documentType`. */
export function lineageDocType(record: { dataLineage?: unknown } | null | undefined): string | undefined {
  const lineage = record?.dataLineage as { docType?: string; documentType?: string } | null | undefined;
  return lineage?.docType ?? lineage?.documentType;
}

const hasValue = (value: unknown): boolean => value !== null && value !== undefined && String(value).trim() !== '';

/** Final: present, and not from a document that predates the final prospectus. */
function isFinalValue(x: StoredValue): boolean {
  return hasValue(x.value) && (x.source !== 'DRHP' || x.docType === 'PROSPECTUS');
}

export interface StoredAmount {
  tableName: string;
  column: string;
  docType: string;
  storedValue: unknown;
  storedSource: string | null | undefined;
  storedDocType?: string | null;
  issue: { status?: string | null; closeDate?: string | Date | null };
  today: string;
}

export function storedFinalAmountStands(a: StoredAmount): boolean {
  if (a.docType === 'PROSPECTUS') return false;
  if (!isPreFinalAmountColumn(a.tableName, a.column)) return false;
  if (!isFinalValue({ value: a.storedValue, source: a.storedSource, docType: a.storedDocType })) return false;
  return isIssueClosed(a.issue, a.today);
}

const OTHER_LEG: Readonly<Record<string, string>> = { freshIssue: 'ofsIssue', ofsIssue: 'freshIssue' };

export function otherIssueLeg(column: string): string | null {
  return OTHER_LEG[column] ?? null;
}

/** Rupees. Two legs rounded to Rs 0.01 crore each can miss their rounded total by this much. */
const RECONCILE_TOLERANCE = 200_000;

export interface EmptyLegFill {
  docType: string;
  column: string;
  value: unknown;
  issue: StoredAmount['issue'];
  today: string;
  total: StoredValue;
  other: StoredValue;
}

/**
 * OD-391: an EMPTY fresh or offer-for-sale leg of a closed issue takes an earlier document's amount only when it
 * adds up to the kept final total. Beside a final total or a final other leg, anything else is an "up to" ceiling.
 */
export function preFinalLegContradictsFinal(a: EmptyLegFill): boolean {
  if (a.docType === 'PROSPECTUS' || !otherIssueLeg(a.column) || !isIssueClosed(a.issue, a.today)) return false;
  const amount = (v: unknown): number | null =>
    v === null || v === undefined || String(v).trim() === '' || !Number.isFinite(Number(v)) ? null : Number(v);
  const isFinal = (x: StoredValue): boolean => amount(x.value) !== null && isFinalValue(x);
  if (!isFinal(a.total) && !isFinal(a.other)) return false;
  if (!isFinal(a.total)) return true;
  const leg = amount(a.value);
  return leg === null || Math.abs(leg + (amount(a.other.value) ?? 0) - amount(a.total.value)!) > RECONCILE_TOLERANCE;
}
