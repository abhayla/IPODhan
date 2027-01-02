/**
 * E-kpi-part-year-return: a return or an earnings figure reaches a reader only when its full fiscal year is proven.
 *
 * `financial_data.kpi_periods` holds, per column, the fiscal year and the exact value that year was proven for. A later
 * write that changes the value without stamping it leaves the stamp unmatched, so the figure is hidden, never shown
 * under an old year. A figure the offer document's own statement rows print for the latest full year is proven too.
 */
import { fiscalYearEnded, isFullYearRow } from './statement-period';

/**
 * Columns that belong to a period. `eps` and `peRatio` are built on the post-issue (possibly annualised) earnings;
 * debt to equity is a balance-sheet ratio that the source prints per period too (OD-304).
 */
export const PERIOD_FIELDS = ['roe', 'ronw', 'debtToEquity', 'preIpoEps', 'postIpoEps', 'eps', 'peRatio'] as const;
export type PeriodField = (typeof PERIOD_FIELDS)[number];
/**
 * Columns whose year is named when a stamp proves it, but whose value is never blanked without one: the API keeps
 * what it holds, and a page that must label a year shows the figure only when `periodYears` names it.
 */
export const YEAR_NAMED_FIELDS = ['currentRatio', 'inventoryTurnover', 'netWorth'] as const;
export const STAMP_FIELDS = [...PERIOD_FIELDS, ...YEAR_NAMED_FIELDS] as const;
export type StampField = (typeof STAMP_FIELDS)[number];

export interface KpiStamp {
  /** null: an admin saved the value (OD-102, final), so it is shown with no year named. */
  fy: number | null;
  v: number;
}
/** `checkedAt` (epoch ms) is when the page was last read for this row. */
export type PeriodStamps = Partial<Record<StampField, KpiStamp>>;
/** The filing's own statement of whose business some years' figures are (E-predecessor-figures-note). */
export interface EntityBasis {
  predecessorYears: number[];
  combinedYears: number[];
  predecessor: string;
  page: number;
  /** The document that made the statement; a lower-ranked one neither replaces nor clears it. */
  docType?: string;
}
export type KpiPeriods = PeriodStamps & { checkedAt?: number; entityBasis?: EntityBasis };
export type PeriodYears = Partial<Record<StampField, number>>;

export interface PeriodStatementRow {
  fiscalYear: number;
  periodEnd?: string | null;
  roe?: string | number | null;
  ronw?: string | number | null;
  debtToEquity?: string | number | null;
  epsBasic?: string | number | null;
  epsDiluted?: string | number | null;
}

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export const sameFigure = (a: number, b: number): boolean => Math.abs(a - b) < 0.005;

const STATEMENT_COLUMNS: Partial<Record<StampField, readonly (keyof PeriodStatementRow)[]>> = {
  roe: ['roe'],
  ronw: ['ronw'],
  debtToEquity: ['debtToEquity'],
  preIpoEps: ['epsBasic', 'epsDiluted'],
  eps: ['epsBasic', 'epsDiluted'],
};

/** The year the figure is proven for, or null. */
export function provenYear(
  field: StampField,
  value: number,
  periods: KpiPeriods | null | undefined,
  statements: readonly PeriodStatementRow[] = []
): number | null {
  const stamp = periods?.[field];
  if (stamp && stamp.fy !== null && sameFigure(stamp.v, value)) {
    // A stamp naming a part year (six months to September 2026 is stored as 2027) proves nothing.
    const partYear = !fiscalYearEnded(stamp.fy) || statements.some((r) => r.fiscalYear === stamp.fy && !isFullYearRow(r));
    if (!partYear) return stamp.fy;
  }
  const fullYears = statements.filter((r) => isFullYearRow(r));
  if (fullYears.length === 0) return null;
  const latest = Math.max(...fullYears.map((r) => r.fiscalYear));
  const printed = fullYears
    .filter((r) => r.fiscalYear === latest)
    .flatMap((r) => (STATEMENT_COLUMNS[field] ?? []).map((c) => num(r[c])));
  return printed.some((p) => p !== null && sameFigure(p, value)) ? latest : null;
}

/** True when the stored value is the one an admin saved (OD-102): it is final and needs no year. */
export function isAdminFinal(field: StampField, value: number, periods: KpiPeriods | null | undefined): boolean {
  const stamp = periods?.[field];
  return !!stamp && stamp.fy === null && sameFigure(stamp.v, value);
}

/** The row as a reader may see it: unproven period figures blanked, `periodYears` naming the year of the rest. */
export function hideUnprovenPeriodFigures<T extends object>(
  data: T | null,
  statements: readonly PeriodStatementRow[] = []
): (T & { periodYears: PeriodYears }) | null {
  if (!data) return null;
  const row = data as Record<string, unknown>;
  const clean = { ...row } as Record<string, unknown>;
  const periodYears: PeriodYears = {};
  for (const field of PERIOD_FIELDS) {
    const value = num(row[field]);
    if (value === null) continue;
    const periods = row.kpiPeriods as KpiPeriods | null;
    const year = provenYear(field, value, periods, statements);
    if (year !== null) periodYears[field] = year;
    else if (!isAdminFinal(field, value, periods)) clean[field] = null;
  }
  for (const field of YEAR_NAMED_FIELDS) {
    const value = num(row[field]);
    if (value === null) continue;
    const year = provenYear(field, value, row.kpiPeriods as KpiPeriods | null, statements);
    if (year !== null) periodYears[field] = year;
  }
  delete clean.kpiPeriods;
  return { ...clean, periodYears } as T & { periodYears: PeriodYears };
}
