/**
 * Once the final prospectus is published, a financial figure is shown as final only when it can be tied
 * to a final document (spec §1 document type order, OD-30). The final document may be unreadable, so this
 * is decided when the figure is read: stored values are not changed, and a later read that prints the
 * figure brings it back with no repair.
 *
 * Tied = a receipt of an RHP, prospectus or price band advert with the stored number. A figure only the
 * draft's receipt carries is a draft figure (shown labelled where the page can label it, else blank).
 * A figure no receipt carries is blank. An admin-held column is left as it is.
 */

/** Statuses on which a reader still decides about the offer (a closed issue has not listed yet). */
const GATED_STATUSES: ReadonlySet<string> = new Set(['UPCOMING', 'OPEN', 'CLOSED']);
const FINAL_PROSPECTUS_TYPES: ReadonlySet<string> = new Set(['RHP', 'PROSPECTUS']);
const FINAL_SOURCE_TYPES: ReadonlySet<string> = new Set(['RHP', 'PROSPECTUS', 'PRICE_BAND_AD']);

export const STATEMENT_FIGURE_COLUMNS = [
  'revenue', 'totalIncome', 'ebitda', 'pat', 'netWorth', 'epsBasic', 'epsDiluted', 'opCashFlow', 'dscr',
  'rentExpense', 'totalAssets', 'totalLiabilities', 'totalBorrowing', 'reserves', 'nav', 'ronw', 'roe',
  'roce', 'debtToEquity',
] as const;

/** `financial_data` columns read off the company's statements; offer terms (market cap, holdings) are not. */
export const FINANCIAL_DATA_FIGURE_COLUMNS: readonly string[] = [
  ...['revenueFy', 'profitFy', 'ebitdaFy', 'totalIncomeFy'].flatMap((p) => [2022, 2023, 2024].map((y) => `${p}${y}`)),
  'netWorth', 'eps', 'ronw', 'roe', 'debtToEquity', 'reservesAndSurplus', 'totalAssets', 'totalBorrowing',
  'currentRatio', 'quickRatio', 'inventoryTurnover',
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
}

export const figuresAreGated = (status: string | null | undefined, documentTypes: readonly string[]): boolean =>
  GATED_STATUSES.has(status ?? '') && documentTypes.some((t) => FINAL_PROSPECTUS_TYPES.has(t));

type Origin = 'FINAL' | 'DRAFT' | 'UNTIED';

const sameNumber = (a: unknown, b: unknown): boolean => {
  const x = Number(a);
  const y = Number(b);
  return Number.isFinite(x) && Number.isFinite(y) && Math.abs(x - y) <= 0.005;
};

function originOf(evidence: FigureEvidence, tableName: string, rowKey: string, column: string, value: unknown): Origin {
  const printed = evidence.receipts.filter(
    (r) => r.tableName === tableName && r.rowKey === rowKey && r.fieldName === column && sameNumber(r.value, value)
  );
  if (printed.some((r) => FINAL_SOURCE_TYPES.has(r.docType))) return 'FINAL';
  return printed.some((r) => r.docType === 'DRHP') ? 'DRAFT' : 'UNTIED';
}

const present = (v: unknown): boolean => v !== null && v !== undefined && v !== '';

export interface GatedStatements<T> {
  /** Only final figures: what ratios, charts and checks may use. */
  final: T[];
  /** Final figures plus draft ones, for a table that labels the years in `draftYears`. */
  labelled: T[];
  draftYears: number[];
}

export function gateStatements<T extends { fiscalYear: number; basis: string }>(
  status: string | null | undefined,
  rows: readonly T[],
  evidence: FigureEvidence
): GatedStatements<T> {
  if (!figuresAreGated(status, evidence.documentTypes)) return { final: [...rows], labelled: [...rows], draftYears: [] };
  const draftYears = new Set<number>();
  const final: T[] = [];
  const labelled: T[] = [];
  for (const row of rows) {
    const onlyFinal = { ...row } as Record<string, unknown>;
    const withDraft = { ...row } as Record<string, unknown>;
    for (const column of STATEMENT_FIGURE_COLUMNS) {
      const value = onlyFinal[column];
      if (!present(value)) continue;
      if (evidence.adminHeld.has('financial_statements.*') || evidence.adminHeld.has(`financial_statements.${column}`)) continue;
      const origin = originOf(evidence, 'financial_statements', `${row.fiscalYear}:${row.basis}`, column, value);
      if (origin === 'FINAL') continue;
      onlyFinal[column] = null;
      if (origin === 'DRAFT') draftYears.add(row.fiscalYear);
      else withDraft[column] = null;
    }
    final.push(onlyFinal as T);
    labelled.push(withDraft as T);
  }
  return { final, labelled, draftYears: [...draftYears].sort() };
}

/** `financial_data` has no place to label a draft figure, so anything not final is blank. */
export function gateFinancialData<T extends object | null | undefined>(
  status: string | null | undefined,
  data: T,
  evidence: FigureEvidence
): T {
  if (!data || !figuresAreGated(status, evidence.documentTypes)) return data;
  const out = { ...data } as Record<string, unknown>;
  for (const column of FINANCIAL_DATA_FIGURE_COLUMNS) {
    if (!present(out[column]) || evidence.adminHeld.has(`financial_data.${column}`)) continue;
    if (originOf(evidence, 'financial_data', '', column, out[column]) !== 'FINAL') out[column] = null;
  }
  return out as T;
}
