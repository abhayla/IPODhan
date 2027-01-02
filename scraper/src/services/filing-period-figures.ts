/**
 * Document reading 4a (E-DOC-pr4): the ratios and balance-sheet totals an offer document prints twice
 * (`period_figures`, scripts/kpi_table.py; a part period's profit and loss from scripts/part_period_pnl.py) onto that year's `financial_statements` row. The page reads
 * them from there; `financial_data` is deliberately not written (one home per figure).
 */
import type { FilingUnit } from './filing-persister.js';
import { financialStatementsRowKey } from './child-row-keys.js';
import type { FinancialColumnRank } from './financial-document-rank.js';
import { STAMP_FIELDS, sameFigure } from '@ipodhan/shared/utils/kpi-period';

export const PERIOD_MONEY_COLUMNS = ['totalAssets', 'totalLiabilities', 'totalBorrowing', 'reserves', 'opCashFlow'] as const;
const MONEY = PERIOD_MONEY_COLUMNS;
const RATIOS = ['roe', 'ronw', 'roce', 'debtToEquity', 'nav'] as const;
export const PERIOD_FIGURE_COLUMNS = ['periodEnd', 'isConsolidated', ...MONEY, ...RATIOS] as const;
/** Profit and loss of a part period (OD-348). A full year's come from the statement series, never from here. */
const PART_PNL = ['revenue', 'totalIncome', 'ebitda', 'pat'] as const;
const AMOUNTS = [...MONEY, ...PART_PNL] as const;
/** A part period's earnings per share, in rupees: never converted with the row's unit. */
const PART_PER_SHARE = ['epsBasic', 'epsDiluted'] as const;
type Column =
  | (typeof PERIOD_FIGURE_COLUMNS)[number]
  | (typeof PART_PNL)[number]
  | (typeof PART_PER_SHARE)[number];

/** Written as null when this document read the year but not the value, so no other basis' total stays. */
const EXPLICIT_NULL: ReadonlySet<Column> = new Set<Column>(['totalLiabilities', 'isConsolidated']);

export interface PeriodFigures {
  fiscalYear: number;
  periodEnd: string;
  partYear: boolean;
  isConsolidated: boolean | null;
  values: Partial<Record<(typeof AMOUNTS)[number] | (typeof RATIOS)[number] | (typeof PART_PER_SHARE)[number], number>>;
}

/** One row per fiscal year for the basis the statements were read on; a full year beats a part year. */
export function periodFiguresFor(value: unknown, basis: 'RESTATED' | 'STANDALONE'): PeriodFigures[] {
  if (!Array.isArray(value)) return [];
  const rank = (r: PeriodFigures): string => `${r.partYear ? 0 : 1}|${r.periodEnd}`;
  const byYear = new Map<number, PeriodFigures>();
  for (const raw of value as Record<string, unknown>[]) {
    if (!raw || !Number.isInteger(raw.fiscalYear)) continue;
    if (typeof raw.periodEnd !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw.periodEnd)) continue;
    const isConsolidated = typeof raw.isConsolidated === 'boolean' ? raw.isConsolidated : null;
    // A standalone statements row never takes consolidated figures.
    if (basis === 'STANDALONE' && isConsolidated === true) continue;
    const values: PeriodFigures['values'] = {};
    for (const c of [...(raw.partYear === true ? [...AMOUNTS, ...PART_PER_SHARE] : MONEY), ...RATIOS]) {
      const v = raw[c];
      if (typeof v === 'number' && Number.isFinite(v)) values[c] = v;
    }
    const row: PeriodFigures = {
      fiscalYear: raw.fiscalYear as number,
      periodEnd: raw.periodEnd,
      partYear: raw.partYear === true,
      isConsolidated,
      values,
    };
    const held = byYear.get(row.fiscalYear);
    if (!held || rank(row) > rank(held)) byYear.set(row.fiscalYear, row);
  }
  return [...byYear.values()].sort((a, b) => a.fiscalYear - b.fiscalYear);
}

/** The printed average net worth per fiscal year, in crore. Proof for OD-357 only: never stored. */
export function averageNetWorthFor(value: unknown, basis: 'RESTATED' | 'STANDALONE'): Map<number, number> {
  const out = new Map<number, number>();
  if (!Array.isArray(value)) return out;
  for (const raw of value as Record<string, unknown>[]) {
    if (!raw || !Number.isInteger(raw.fiscalYear) || typeof raw.value !== 'number' || !(raw.value > 0)) continue;
    if (basis === 'STANDALONE' && raw.isConsolidated === true) continue;
    out.set(raw.fiscalYear as number, raw.value);
  }
  return out;
}

export interface PeriodFigureContext {
  ipoId: string;
  docType: string;
  basis: 'RESTATED' | 'STANDALONE';
  apply: boolean;
  listByIpo: (ipoId: string) => Promise<readonly object[]>;
  upsert: (row: Record<string, unknown>) => Promise<unknown>;
  rank: (rowKey: string, column: string) => FinancialColumnRank;
  /** The admin / protection gate: returns the columns this write may touch. */
  writable: (columns: Record<string, unknown>) => Promise<Record<string, unknown>>;
  receipts: (rowKey: string | null, row: Record<string, unknown>, fields: readonly string[]) => void;
  skipped: string[];
  convert: (value: number, from: FilingUnit, to: FilingUnit) => number;
  /** `rowKey|column` cells misread against the draft: blank, whatever is stored. */
  held?: ReadonlySet<string>;
}

/** Writes the rows and returns how many were stored. */
export async function persistPeriodFigures(value: unknown, ctx: PeriodFigureContext): Promise<number> {
  const rows = periodFiguresFor(value, ctx.basis);
  if (rows.length === 0) return 0;
  const stored = (await ctx.listByIpo(ctx.ipoId)) as Record<string, unknown>[];
  const allowed = await ctx.writable(Object.fromEntries([...PERIOD_FIGURE_COLUMNS, ...PART_PNL, ...PART_PER_SHARE].map((c) => [c, null])));
  let written = 0;
  for (const row of rows) {
    const prior = stored.find((r) => r.fiscalYear === row.fiscalYear && r.basis === ctx.basis);
    const priorUnit = prior ? String(prior.unit) : 'CRORE';
    if (!['MILLION', 'LAKH', 'CRORE'].includes(priorUnit)) continue;
    const unit = priorUnit as FilingUnit;
    const rowKey = financialStatementsRowKey(row.fiscalYear, ctx.basis);
    // The profit and loss columns are this writer's only on a part year's row.
    const columns: readonly Column[] = row.partYear
      ? [...PERIOD_FIGURE_COLUMNS, ...PART_PNL, ...PART_PER_SHARE]
      : PERIOD_FIGURE_COLUMNS;
    const printed: Record<string, unknown> = { periodEnd: row.periodEnd };
    if (row.isConsolidated !== null) printed.isConsolidated = row.isConsolidated;
    for (const c of AMOUNTS) {
      const v = row.values[c];
      if (v !== undefined) printed[c] = (Math.round(ctx.convert(v, 'CRORE', unit) * 100) / 100).toString();
    }
    for (const c of [...RATIOS, ...PART_PER_SHARE]) {
      const v = row.values[c];
      if (v !== undefined) printed[c] = v.toString();
    }
    // Another period end or basis on the same year row: the figures stored under the old one do not carry over.
    const relabelled =
      !!prior &&
      ((!!prior.periodEnd && prior.periodEnd !== row.periodEnd) ||
        (typeof prior.isConsolidated === 'boolean' && prior.isConsolidated !== row.isConsolidated));
    // A later document's figures stand under its own label, so nothing from this one joins them.
    if (relabelled && columns.some((c) => prior[c] != null && ctx.rank(rowKey ?? '', c).keepStored)) {
      ctx.skipped.push(`financial_statements FY${row.fiscalYear}/${ctx.basis} (${ctx.docType}: a later document printed another period or basis)`);
      continue;
    }
    const patch: Record<string, unknown> = {};
    for (const column of columns) {
      // With no stored row there is nothing for the admin's lock to protect.
      if (prior && !(column in allowed)) continue;
      const rank = ctx.rank(rowKey ?? '', column);
      if (prior && rank.keepStored) {
        if (column in printed) {
          ctx.skipped.push(
            `financial_statements FY${row.fiscalYear}/${ctx.basis} ${column} (${ctx.docType}: a later document printed it)`
          );
        }
        continue;
      }
      if (ctx.held?.has(`${rowKey}|${column}`)) {
        if (prior) patch[column] = null;
      } else if (column in printed) patch[column] = printed[column];
      // A re-read of the same kind of document that now refuses a value takes it back.
      else if (prior && (relabelled || EXPLICIT_NULL.has(column) || rank.storedDocument?.docType === ctx.docType)) patch[column] = null;
    }
    ctx.receipts(rowKey, printed, columns);
    if (Object.keys(patch).length === 0) continue;
    if (ctx.apply) {
      const result = await ctx.upsert({ ipoId: ctx.ipoId, fiscalYear: row.fiscalYear, basis: ctx.basis, unit, ...patch });
      if (result === null) continue;
    }
    written += 1;
  }
  return written;
}

/**
 * Headline `financial_data` figures stamped for a fiscal year that turned out to be a part year. A stamp whose
 * value no longer matches the column belongs to an older write, so that column is left alone.
 */
export function headlineColumnsOfYears(
  stored: Record<string, unknown> | null | undefined,
  years: ReadonlySet<number>
): string[] {
  const stamps = (stored?.kpiPeriods ?? {}) as Record<string, { fy?: number | null; v?: number }>;
  return STAMP_FIELDS.filter((column) => {
    const stamp = stamps[column];
    const value = stored?.[column];
    return value != null && typeof stamp?.fy === 'number' && years.has(stamp.fy) && sameFigure(Number(value), Number(stamp.v));
  });
}
