/**
 * Once an IPO has its RHP or prospectus, a financial figure only the draft printed is blank (spec OD-281),
 * and so is a figure no document record carries, until 30 days after listing (OD-287). This is decided
 * when the figure is read: stored values are not changed, and a later read of the final document that
 * prints the figure brings it back with no repair.
 *
 * Kept: a receipt of any other document with the stored number, an admin-held column, and a number the checked
 * Chittorgarh fill wrote (D94) or a draft printed and the fill also read, unless another document holds a
 * different number for that cell (OD-306).
 * When the evidence cannot be read, every figure is blank, whatever the IPO's age.
 */
import { istDayIso } from './ist-day';

const FINAL_PROSPECTUS_TYPES: ReadonlySet<string> = new Set(['RHP', 'PROSPECTUS']);
export const RECENT_LISTING_DAYS = 30;

export const STATEMENT_FIGURE_COLUMNS = [
  'revenue', 'totalIncome', 'ebitda', 'pat', 'netWorth', 'epsBasic', 'epsDiluted', 'opCashFlow', 'dscr',
  'rentExpense', 'totalAssets', 'totalLiabilities', 'totalBorrowing', 'reserves', 'nav', 'ronw', 'roe',
  'roce', 'debtToEquity',
] as const;

/** `financial_data` columns read off the company's statements; offer terms (market cap, holdings) are not. */
export const FINANCIAL_DATA_FIGURE_COLUMNS: readonly string[] = [
  ...['revenueFy', 'profitFy', 'ebitdaFy', 'totalIncomeFy'].flatMap((p) => [2022, 2023, 2024].map((y) => `${p}${y}`)),
  'netWorth', 'eps', 'ronw', 'roe', 'debtToEquity', 'reservesAndSurplus', 'totalAssets', 'totalBorrowing',
  'currentRatio', 'quickRatio', 'inventoryTurnover', 'peRatio', 'preIpoEps', 'postIpoEps',
];

export interface FigureReceipt {
  tableName: string;
  rowKey: string;
  fieldName: string;
  value: string | null;
  docType: string;
}

export interface FigureEvidence {
  /** `documents.type` of every active document of the IPO. */
  documentTypes: readonly string[];
  receipts: readonly FigureReceipt[];
  /** `table.field` an admin holds; `financial_statements.*` holds the whole list. */
  adminHeld: ReadonlySet<string>;
  /** Numbers the checked Chittorgarh fill wrote (D94), as its mark records them. */
  checkedFills?: readonly Omit<FigureReceipt, 'docType'>[];
  /** The record could not be read, so nothing about any figure is proven. */
  unreadable?: boolean;
}

export interface GatedIpo {
  status?: string | null;
  listingDate?: string | Date | null;
  closeDate?: string | Date | null;
}

/** OFF: no final document yet. DRAFT_ONLY: only what a record shows to be a draft figure is blank. */
export type GateMode = 'OFF' | 'FULL' | 'DRAFT_ONLY';

export function gateMode(ipo: GatedIpo, documentTypes: readonly string[], now: Date = new Date()): GateMode {
  if (!documentTypes.some((t) => FINAL_PROSPECTUS_TYPES.has(t))) return 'OFF';
  // A listed row with no listing date is aged by its close date; with neither it counts as recent.
  const since = ipo.listingDate ?? ipo.closeDate;
  if (ipo.status !== 'LISTED' || !since) return 'FULL';
  const listed = since instanceof Date ? istDayIso(since) : since.slice(0, 10);
  const oldestRecent = istDayIso(new Date(now.getTime() - RECENT_LISTING_DAYS * 86_400_000));
  return listed >= oldestRecent ? 'FULL' : 'DRAFT_ONLY';
}

type Origin = 'PRINTED' | 'DRAFT' | 'UNTIED';

const DECIMAL = /^(-?)(\d+)(?:\.(\d+))?$/;

/**
 * A figure in hundredths, rounded on its printed digits as the `numeric(_, 2)` columns round it (half
 * away from zero). No float margin: two numbers the column holds apart are never one figure.
 */
function hundredths(value: unknown): bigint | null {
  const match = DECIMAL.exec(String(value ?? '').trim());
  if (!match) return null;
  const [, sign, whole, fraction = ''] = match;
  const magnitude = BigInt(whole + fraction.slice(0, 2).padEnd(2, '0')) + BigInt(fraction.charAt(2) >= '5' ? 1 : 0);
  return sign ? -magnitude : magnitude;
}

const sameNumber = (a: unknown, b: unknown): boolean => {
  const x = hundredths(a);
  return x !== null && x === hundredths(b);
};

/** A figure is blank when only the draft printed it, or, within the window, when no document did. */
const isBlanked = (origin: Origin, mode: GateMode): boolean =>
  origin === 'DRAFT' || (origin === 'UNTIED' && mode === 'FULL');

function originOf(evidence: FigureEvidence, tableName: string, rowKey: string, column: string, value: unknown): Origin {
  const printed = evidence.receipts.filter(
    (r) => r.tableName === tableName && r.rowKey === rowKey && r.fieldName === column && sameNumber(r.value, value)
  );
  if (printed.some((r) => r.docType !== 'DRHP')) return 'PRINTED';
  // OD-306: a draft number the checked fill also read on Chittorgarh is shown, unless any other document
  // printed this cell (it did not print this number, so the two disagree).
  const finalDiffers = evidence.receipts.some(
    (r) => r.tableName === tableName && r.rowKey === rowKey && r.fieldName === column && r.docType !== 'DRHP'
  );
  const filled = !!evidence.checkedFills?.some(
    (f) => f.tableName === tableName && f.rowKey === rowKey && f.fieldName === column && sameNumber(f.value, value)
  );
  // A later document holding another number settles it, whether the draft or the fill gave this one.
  if (finalDiffers && (filled || printed.length > 0)) return 'DRAFT';
  if (filled) return 'PRINTED';
  return printed.length > 0 ? 'DRAFT' : 'UNTIED';
}

const present = (v: unknown): boolean => v !== null && v !== undefined && v !== '';

/** Who a table's figures came from: all from a document, none, or both. */
export type FigureSource = 'DOCUMENT' | 'MIXED' | 'UNCONFIRMED';

/**
 * A page may say "from the offer document" only when a document receipt holds the very number shown.
 * A second-site fill, an admin value, or a number no record ties to a document does not count.
 */
export function statementFigureSource(
  rows: readonly { fiscalYear: number; basis: string }[],
  evidence: FigureEvidence,
  columns: readonly (typeof STATEMENT_FIGURE_COLUMNS)[number][] = STATEMENT_FIGURE_COLUMNS
): FigureSource {
  let tied = 0;
  let untied = 0;
  for (const row of rows) {
    for (const column of columns) {
      const value = (row as unknown as Record<string, unknown>)[column];
      if (!present(value)) continue;
      const printed = evidence.receipts.some(
        (r) =>
          r.tableName === 'financial_statements' &&
          r.rowKey === `${row.fiscalYear}:${row.basis}` &&
          r.fieldName === column &&
          sameNumber(r.value, value)
      );
      if (printed) tied += 1;
      else untied += 1;
    }
  }
  if (tied === 0) return 'UNCONFIRMED';
  return untied === 0 ? 'DOCUMENT' : 'MIXED';
}

export function gateStatements<T extends { fiscalYear: number; basis: string }>(
  ipo: GatedIpo,
  rows: readonly T[],
  evidence: FigureEvidence,
  now?: Date
): T[] {
  const mode = evidence.unreadable ? 'FULL' : gateMode(ipo, evidence.documentTypes, now);
  if (mode === 'OFF' || evidence.adminHeld.has('financial_statements.*')) return [...rows];
  return rows.map((row) => {
    const out = { ...row } as Record<string, unknown>;
    for (const column of STATEMENT_FIGURE_COLUMNS) {
      if (!present(out[column]) || evidence.adminHeld.has(`financial_statements.${column}`)) continue;
      const origin = originOf(evidence, 'financial_statements', `${row.fiscalYear}:${row.basis}`, column, out[column]);
      if (isBlanked(origin, mode)) out[column] = null;
    }
    return out as T;
  });
}

export function gateFinancialData<T extends object | null | undefined>(
  ipo: GatedIpo,
  data: T,
  evidence: FigureEvidence,
  now?: Date
): T {
  if (!data) return data;
  const mode = evidence.unreadable ? 'FULL' : gateMode(ipo, evidence.documentTypes, now);
  if (mode === 'OFF') return data;
  const out = { ...data } as Record<string, unknown>;
  for (const column of FINANCIAL_DATA_FIGURE_COLUMNS) {
    if (!present(out[column]) || evidence.adminHeld.has(`financial_data.${column}`)) continue;
    const origin = originOf(evidence, 'financial_data', '', column, out[column]);
    if (isBlanked(origin, mode)) out[column] = null;
  }
  return out as T;
}
