/**
 * D94 / OD-296: what the checked Chittorgarh fill may write for one IPO. Pure: the live step and any repair call it.
 *
 * A cell is written only when it is blank or the fill owns it (stored source CHITTORGARH, no document receipt carries
 * the number, and the number is the one the fill marked). A figure goes in only when its year and basis are clear and
 * agree with what the documents already gave; otherwise it stays blank and the fill's own earlier cells are cleared.
 */
import { checkFinancials } from '@ipodhan/shared/write-path';
import type { FigureReceipt } from '@ipodhan/shared/utils/final-figures';
import type { BackupPeRead, DetailRead, KpiPeriodRead, WitnessTable } from '../scrapers/chittorgarh-detail-financials.js';
import { financialStatementsRowKey } from './child-row-keys.js';
import { profitProven, type FilingPages } from './chittorgarh-filing-proof.js';
import { readingProves, type FilingReading } from './chittorgarh-filing-readings.js';
import { AMOUNT_UNIT_FACTORS, wasRefused, type RefusedNumber } from './chittorgarh-document-refusals.js';
import { isPartYearCopy, PART_YEAR_BALANCE_COLUMNS } from './part-year-copy.js';

/** The amounts compared with the documents' figures to prove both are on one basis. */
const COMPARED_AMOUNTS = [
  'totalIncome', 'ebitda', 'pat', 'netWorth', 'reserves', 'totalAssets', 'totalBorrowing',
] as const;
/*
 * D103 (24 Dec 2026, 38 to 42 filings checked): one line per field, so one is taken out by moving its line to the
 * withheld list, which only clears what the fill itself wrote. Profit, reserves, ROE, RoNW, ROCE and NAV were wrong
 * against filings. Debt to equity too: the KPI row "Debt/Equity" holds Net Debt to Total Equity on some pages (TMC
 * Transformers printed 0.13 for 0.66) under the same label, so it cannot be told apart. Profit is filled only when
 * the filing text shows it (D104).
 * What is filled follows the checked error rates (row E-cg-coverage, 24 Dec 2026): borrowings need the figure to be in
 * the filing, which this step cannot check; pre and post issue EPS and the post-issue promoter holding are computed by
 * the source; its pre-issue holding includes the promoter group, which our column is not defined to. Those stay blank.
 */
export const STATEMENT_FILL_COLUMNS = [
  'totalIncome',
  'ebitda',
  'netWorth',
  'totalAssets',
] as const;
/** Filled only when the IPO's filing prints the same number on that row and year (D104). */
const STATEMENT_PROVEN_COLUMNS = [
  'pat',
] as const;
/** Never filled from this source; a value the fill wrote earlier is taken back. */
const WITHHELD_RATIO_COLUMNS = [
  'debtToEquity',
] as const;
/** Filled only when the filing prints the same figure once for that period (D104, `readingProves`). */
const READING_PROVEN_COLUMNS = [
  'reserves',
  'roe',
  'ronw',
  'roce',
  'nav',
] as const;
/** `financial_data` balance-sheet column -> the statement metric of the latest full year. */
const SNAPSHOT_FILL = {
  netWorth: 'netWorth',
  totalAssets: 'totalAssets',
} as const;
const SNAPSHOT_WITHHELD = {
  reservesAndSurplus: 'reserves',
} as const;
const FINANCIAL_DATA_WITHHELD = [...Object.keys(SNAPSHOT_WITHHELD), 'debtToEquity', 'roe', 'ronw', 'profitFy2022', 'profitFy2023', 'profitFy2024'] as const;
/** `financial_data` per-year columns -> the statement metric of that 31 March year. */
const PER_YEAR_COLUMNS = Object.entries({ totalIncomeFy: 'totalIncome', ebitdaFy: 'ebitda' } as const).flatMap(
  ([prefix, metric]) => [2022, 2023, 2024].map((year) => ({ column: `${prefix}${year}`, year, metric }))
);
/** OD-309: the `financial_data` columns an older copy with no proof is looked for in. */
export const REPROVE_COLUMNS: readonly string[] = [...Object.keys(PART_YEAR_BALANCE_COLUMNS), ...PER_YEAR_COLUMNS.map((c) => c.column)];
/** A refused figure is refused wherever the fill would print it, under either table's column name. */
const REFUSAL_ALIASES: Readonly<Record<string, readonly string[]>> = { reserves: ['reservesAndSurplus'], reservesAndSurplus: ['reserves'] };
const REFUSAL_TABLES = ['financial_data', 'financial_statements'] as const;
const RATIOS: ReadonlySet<string> = new Set([...WITHHELD_RATIO_COLUMNS, 'roe', 'ronw', 'roce', 'nav']);
/** Statement row keys that are not a figure; every other one says which basis the row is on. */
const NOT_A_FIGURE: ReadonlySet<string> = new Set(['id', 'ipoId', 'fiscalYear', 'basis', 'unit', 'isConsolidated', 'periodEnd', 'createdAt', 'updatedAt']);
const BALANCE_PAIR = ['netWorth', 'totalAssets'] as const;

type StatementColumn = (typeof COMPARED_AMOUNTS)[number];
type RatioColumn = (typeof WITHHELD_RATIO_COLUMNS)[number] | Exclude<(typeof READING_PROVEN_COLUMNS)[number], 'reserves'>;
type Unit = 'CRORE' | 'LAKH' | 'MILLION';
type Basis = 'RESTATED' | 'STANDALONE';

export interface StoredStatement extends Partial<Record<StatementColumn | RatioColumn, string | null>> {
  fiscalYear: number;
  basis: Basis;
  unit: Unit;
  isConsolidated?: boolean | null;
  periodEnd?: string | null;
}

export interface StoredProvenance {
  source: string;
  /** `data_lineage.value` of a fill mark; undefined for any other writer. */
  markedValue?: string;
  marked: boolean;
}

export interface FillPlanInput {
  table: WitnessTable;
  /** The page's financial_data reads (debt to equity). */
  reads: ReadonlyMap<string, DetailRead>;
  kpi: KpiPeriodRead | null;
  statements: readonly StoredStatement[];
  financialData: Readonly<Record<string, string | number | null | undefined>> | null;
  /** `table|rowKey|column`. */
  provenance: ReadonlyMap<string, StoredProvenance>;
  receipts: readonly FigureReceipt[];
  finalDocumentFiled: boolean;
  /** No DRHP, RHP or prospectus is held. The page heads statement rows "from the offer document", so none is written. */
  noOfferDocument?: boolean;
  /** `table.column` or `financial_statements.*` an admin holds. */
  adminHeld: ReadonlySet<string>;
  /** Figures a document check refused and no later read accepted. */
  refusals?: readonly RefusedNumber[];
  /**
   * `table|rowKey|column` of stored draft figures the page hides (OD-281/287). The fill may replace one; a
   * final-document, exchange or admin value is never among them (OD-306).
   */
  hiddenDrafts?: ReadonlySet<string>;
  /** D104: the IPO's own RHP or prospectus text. Absent, no profit is filled. */
  filingPages?: FilingPages;
  /** D104: what the filing prints once. Absent, no ratio, net asset value or reserves is filled. */
  filingReadings?: readonly FilingReading[];
  /** OD-309: an IPO outside the fill's window. Only its older copies are corrected; nothing is filled. */
  reproveOnly?: boolean;
  /** OD-331: the page's proven pre-issue P/E. Left out, the stored one is not touched. */
  backupPe?: BackupPeRead;
}

/**
 * `value: null` clears a cell the fill owns. `mark: true` with `same` only records the fill's claim.
 * `document`: the value is that filing's own figure, which the page rounds; it is recorded as the document's.
 */
export interface FillCell {
  column: string;
  value: string | null;
  same?: boolean;
  document?: string;
}

export interface StatementFill {
  rowKey: string;
  fiscalYear: number;
  basis: Basis;
  unit: Unit;
  isNewRow: boolean;
  periodEnd: string | null;
  isConsolidated: boolean | null;
  cells: FillCell[];
}

export interface FillPlan {
  statements: StatementFill[];
  financialData: FillCell[];
  kpiStamps: Partial<Record<'debtToEquity', { fy: number; v: number }>>;
  /** Why figures stayed blank. */
  skipped: string[];
}

export const provenanceKey = (table: string, rowKey: string, column: string): string => `${table}|${rowKey}|${column}`;

const present = (v: unknown): v is string | number => v !== null && v !== undefined && v !== '';
const same = (a: unknown, b: unknown): boolean => present(a) && present(b) && Math.abs(Number(a) - Number(b)) < 0.005;
const FROM_CRORE: Record<Unit, number> = { CRORE: 1, LAKH: 100, MILLION: 10 };
const inUnit = (crore: number, unit: Unit): string => (Math.round(crore * FROM_CRORE[unit] * 100) / 100).toFixed(2);
const fiscalYearOf = (end: string): number => Number(end.slice(0, 4)) + (Number(end.slice(5, 7)) <= 3 ? 0 : 1);
const endOf = (row: StoredStatement): string => row.periodEnd?.slice(0, 10) ?? `${row.fiscalYear}-03-31`;
/** The larger of 0.5% and ₹0.05 crore, the second-site check's tolerance. */
const agrees = (a: number, b: number): boolean => Math.abs(a - b) <= Math.max(Math.abs(b) * 0.005, 0.05) + 1e-9;
/**
 * The page prints crore to 2 decimals and a filing its own unit to 2 decimals, so a document figure within half of
 * the page's last digit is the same figure (554.19 million against 55.42 crore). Ratios are printed to 2 decimals.
 */
const samePrinted = (document: unknown, page: unknown, halfStep: number): boolean =>
  present(document) && present(page) && Math.abs(Number(document) - Number(page)) <= halfStep + 1e-9;
const HALF_PAGE_DIGIT = 0.005;
/** Among final documents (a prospectus is filtered to first), the RHP's figure is shown before an advert's. */
const documentRank = (docType: string): number => (docType === 'RHP' ? 0 : 1);
/** A figure ten times away from a document's figure for the same cell is a unit or scale error. */
const tenfold = (a: number, b: number): boolean => a !== 0 && b !== 0 && Math.max(Math.abs(a / b), Math.abs(b / a)) >= 10;

export function planChittorgarhFill(input: FillPlanInput): FillPlan {
  const plan: FillPlan = { statements: [], financialData: [], kpiStamps: {}, skipped: [] };
  const table = 'periods' in input.table ? input.table : null;
  if (!table) plan.skipped.push('refused' in input.table ? `financial table refused: ${input.table.refused}` : 'page prints no financial table');

  const receiptsOf = (t: string, rowKey: string, column: string) =>
    input.receipts.filter((r) => r.tableName === t && r.rowKey === rowKey && r.fieldName === column && present(r.value));

  // OD-309: older copies this plan corrects although no source record says the fill wrote them.
  const older = new Set<string>();

  const owns = (t: string, rowKey: string, column: string, stored: unknown): boolean => {
    const p = input.provenance.get(provenanceKey(t, rowKey, column));
    if (!p) return t === 'financial_data' && older.has(column);
    if (p.source !== 'CHITTORGARH') return false;
    // A draft's number the fill recorded as confirmed stays the fill's: it follows the page (OD-306).
    const confirmed = p.markedValue !== undefined && receiptsOf(t, rowKey, column).every((r) => r.docType === 'DRHP');
    if (!confirmed && receiptsOf(t, rowKey, column).some((r) => same(r.value, stored))) return false;
    return p.markedValue === undefined || same(p.markedValue, stored);
  };

  const hidden = (t: string, rowKey: string, column: string) => !!input.hiddenDrafts?.has(provenanceKey(t, rowKey, column));

  /** The cell to write for one column, or null to leave it as it is. */
  const cell = (t: 'financial_statements' | 'financial_data', rowKey: string, column: string, stored: unknown, next: string | null, unit: Unit = 'CRORE'): FillCell | null => {
    if (input.adminHeld.has(`${t}.${column}`) || input.adminHeld.has(`${t}.*`)) return null;
    const mine = present(stored) && owns(t, rowKey, column, stored);
    if (present(stored) && !mine && !hidden(t, rowKey, column)) return null;
    if (next === null) return mine ? { column, value: null } : null;
    const factors = RATIOS.has(column) ? [1] : AMOUNT_UNIT_FACTORS;
    if (wasRefused(input.refusals, REFUSAL_TABLES, [column, ...(REFUSAL_ALIASES[column] ?? [])], next, factors)) {
      plan.skipped.push(`${t}.${column}${rowKey ? ` ${rowKey}` : ''}: a document was refused this number`);
      return mine ? { column, value: null } : null;
    }
    const receipts = receiptsOf(t, rowKey, column);
    // A later document holding another number settles it: the page's figure is not a second source for it.
    // Where a prospectus holds the figure it alone decides: an earlier final filing neither agrees nor objects.
    const prospectus = receipts.filter((r) => r.docType === 'PROSPECTUS');
    const finals = prospectus.length > 0 ? prospectus : receipts.filter((r) => r.docType !== 'DRHP');
    const halfStep = HALF_PAGE_DIGIT * (RATIOS.has(column) ? 1 : FROM_CRORE[unit]);
    const [agreed] = finals
      .filter((r) => samePrinted(r.value, next, halfStep))
      .sort((a, b) => documentRank(a.docType) - documentRank(b.docType));
    if (finals.length > 0 && !agreed) {
      plan.skipped.push(`${t}.${column}${rowKey ? ` ${rowKey}` : ''}: a document record holds a different number`);
      return mine ? { column, value: null } : null;
    }
    const supersededDraft =
      input.finalDocumentFiled &&
      !agreed &&
      receipts.some((r) => r.docType === 'DRHP' && samePrinted(r.value, next, halfStep));
    if (supersededDraft) {
      // OD-306: the page prints the hidden draft's own number and no other document printed this cell:
      // record Chittorgarh as the second source, which shows it.
      if ((mine || hidden(t, rowKey, column)) && samePrinted(stored, next, halfStep) && receipts.every((r) => r.docType === 'DRHP')) {
        const marked = mine && input.provenance.get(provenanceKey(t, rowKey, column))?.marked;
        // The stored number is the one confirmed: the page's is the same figure, rounded.
        return marked ? null : { column, value: String(stored), same: true };
      }
      plan.skipped.push(`${t}.${column}${rowKey ? ` ${rowKey}` : ''}: equals a superseded draft figure`);
      return mine ? { column, value: null } : null;
    }
    // Once a final document is filed the draft is superseded and no scale witness (Ujin, -6.04 against 132.29). Not
    // decided by what is stored: after the fill writes, the cell is no longer the hidden draft's.
    const witnesses = prospectus.length > 0 ? prospectus : receipts.filter((r) => !(input.finalDocumentFiled && r.docType === 'DRHP'));
    if (witnesses.some((r) => tenfold(Number(r.value), Number(next)))) {
      plan.skipped.push(`${t}.${column}${rowKey ? ` ${rowKey}` : ''}: ten times away from a document figure`);
      return mine ? { column, value: null } : null;
    }
    if (agreed && !same(agreed.value, next)) {
      const value = Number(agreed.value).toFixed(2);
      return same(stored, value) ? null : { column, value, document: agreed.docType };
    }
    if (mine && same(stored, next)) {
      return input.provenance.get(provenanceKey(t, rowKey, column))?.marked ? null : { column, value: next, same: true };
    }
    return { column, value: next };
  };

  /** A withheld field: take back only what the fill marked as its own, or an older copy found above. */
  const withdraw = (t: 'financial_statements' | 'financial_data', rowKey: string, column: string, stored: unknown): FillCell | null => {
    // A number a document printed is the document's, even where the fill had recorded it as confirmed (OD-306).
    if (receiptsOf(t, rowKey, column).some((r) => same(r.value, stored))) return null;
    return input.provenance.get(provenanceKey(t, rowKey, column))?.marked || (t === 'financial_data' && older.has(column))
      ? cell(t, rowKey, column, stored, null)
      : null;
  };

  const flagIsOurs = (rowKey: string) => input.provenance.get(provenanceKey('financial_statements', rowKey, 'isConsolidated'))?.source === 'CHITTORGARH';
  const clash = basisClash(table, input.statements, owns, flagIsOurs, hidden);
  if (clash) plan.skipped.push(`figures left blank: ${clash}`);
  const usable = table && !clash ? table : null;
  // The fill's own cells go when the page is on another basis or prints no table. A table that cannot be read keeps them.
  const gone = !!clash || 'absent' in input.table;

  // Every period the page prints, plus every stored row the fill has cells in (they are cleared when `gone`).
  const columns = new Map<string, { end: string; values: Partial<Record<StatementColumn, number>> }>();
  if (usable) {
    const netWorthUnusable = usable.periods.some(
      ({ values: { netWorth, reserves } }) => netWorth !== undefined && reserves !== undefined && netWorth < reserves && !agrees(netWorth, reserves)
    );
    for (const p of onePerYear(usable.periods)) {
      const values = { ...p.values } as Partial<Record<StatementColumn, number>>;
      if (netWorthUnusable) delete values.netWorth;
      columns.set(financialStatementsRowKey(fiscalYearOf(p.end), 'RESTATED') ?? '', { end: p.end, values });
    }
  }
  // Every profit the page prints, which a row with an unreadable column head is checked against as a whole.
  const series = [...columns.values()].flatMap((c) => (c.values.pat === undefined ? [] : [{ periodEnd: c.end, crore: c.values.pat }]));
  const storedByKey = new Map(input.statements.map((r) => [financialStatementsRowKey(r.fiscalYear, r.basis) ?? '', r]));
  for (const key of new Set([...columns.keys(), ...storedByKey.keys()])) {
    const column = columns.get(key);
    const prior = storedByKey.get(key);
    const otherPeriod = !!(prior && column && endOf(prior) !== column.end);
    if (otherPeriod) plan.skipped.push(`financial_statements ${key}: the stored row is for the period ending ${endOf(prior!)}, the page's for ${column!.end}`);
    // A row the page does not print now gets no figure, but its withheld ones are still taken back.
    const fillable = !otherPeriod && (!!column || gone);
    const unit = prior?.unit ?? 'CRORE';
    let cells = !fillable ? [] : STATEMENT_FILL_COLUMNS.flatMap((c) => {
      const crore = column?.values[c];
      // A column the page no longer prints for a period it still shows is cleared if the fill wrote it.
      const written = cell('financial_statements', key, c, prior?.[c], crore === undefined ? null : inUnit(crore, unit), unit);
      return written ? [written] : [];
    });
    for (const c of STATEMENT_PROVEN_COLUMNS) {
      const crore = column?.values[c];
      const proven = (end: string, value: number) => profitProven(input.filingPages ?? [], end, value, series);
      if (fillable && crore !== undefined && proven(column!.end, crore)) {
        const written = cell('financial_statements', key, c, prior?.[c], inUnit(crore, unit), unit);
        if (written) cells.push(written);
      } else if (!(prior && present(prior[c]) && proven(endOf(prior), Number(prior[c]) / FROM_CRORE[prior.unit]))) {
        const taken = withdraw('financial_statements', key, c, prior?.[c]);
        if (taken) cells.push(taken);
      }
    }
    const year = prior?.fiscalYear ?? (column ? fiscalYearOf(column.end) : null);
    const ratiosOfYear =
      usable && column?.end.endsWith('-03-31') && input.kpi?.fiscalYear === year ? input.kpi.yearRatios : null;
    for (const c of READING_PROVEN_COLUMNS) {
      // Reserves come with the period's column; the ratios only for the KPI table's year.
      const page = c === 'reserves' ? column?.values.reserves : ratiosOfYear?.[c];
      const proven = (end: string, value: number) =>
        readingProves(input.filingReadings ?? [], c, end, usable?.consolidated ?? prior?.isConsolidated ?? null, value);
      if (fillable && page !== undefined && proven(column!.end, page)) {
        const written = cell('financial_statements', key, c, prior?.[c], c === 'reserves' ? inUnit(page, unit) : page.toFixed(2), unit);
        if (written) cells.push(written);
      } else if (!(prior && present(prior[c]) && proven(endOf(prior), c === 'reserves' ? Number(prior[c]) / FROM_CRORE[prior.unit] : Number(prior[c])))) {
        const taken = withdraw('financial_statements', key, c, prior?.[c]);
        if (taken) cells.push(taken);
      }
    }
    for (const c of WITHHELD_RATIO_COLUMNS) {
      const taken = withdraw('financial_statements', key, c, prior?.[c]);
      if (taken) cells.push(taken);
    }
    if (cells.length === 0) continue;
    const fiscalYear = prior?.fiscalYear ?? fiscalYearOf(column!.end);
    const merged = { fiscalYear, basis: 'RESTATED' as const, unit, isConsolidated: prior?.isConsolidated ?? usable?.consolidated ?? null,
      ...Object.fromEntries(COMPARED_AMOUNTS.map((c) => [c, present(prior?.[c]) && !hidden('financial_statements', key, c) ? Number(prior![c]) : null])),
      ...Object.fromEntries(cells.map((x) => [x.column, x.value === null ? null : Number(x.value)])) };
    const faults = checkFinancials([merged], {} as never);
    if (faults.some((f) => /NET_WORTH_ABOVE_ASSETS/.test(JSON.stringify(f)))) {
      plan.skipped.push(`financial_statements ${key}: net worth above total assets`);
      cells = cells.filter((x) => !(BALANCE_PAIR as readonly string[]).includes(x.column));
      for (const c of BALANCE_PAIR) {
        const clear = cell('financial_statements', key, c, prior?.[c], null);
        if (clear) cells.push(clear);
      }
      if (cells.length === 0) continue;
    }
    plan.statements.push({
      rowKey: key,
      fiscalYear,
      basis: prior?.basis ?? 'RESTATED',
      unit,
      isNewRow: !prior,
      periodEnd: column?.end ?? null,
      isConsolidated: usable?.consolidated ?? null,
      cells,
    });
  }

  const stored = input.financialData ?? {};
  // OD-309. A figure with no source record (or an unmarked Chittorgarh one) and no document record of its number is
  // an older copy when it is a balance figure the page prints for a part year, or a per-year figure for which the
  // page prints a different number for the same full year. Anything else is left as it is.
  const unproven = (column: string): boolean => {
    const p = input.provenance.get(provenanceKey('financial_data', '', column));
    return present(stored[column]) && (!p || (p.source === 'CHITTORGARH' && !p.marked)) &&
      !receiptsOf('financial_data', '', column).some((r) => same(r.value, stored[column]));
  };
  const fullYear = (year: number, metric: StatementColumn): number | undefined => {
    const column = columns.get(financialStatementsRowKey(year, 'RESTATED') ?? '');
    return column?.end === `${year}-03-31` ? column.values[metric] : undefined;
  };
  const perYear = new Map<string, string>();
  if (table) {
    for (const column of Object.keys(PART_YEAR_BALANCE_COLUMNS) as Array<keyof typeof PART_YEAR_BALANCE_COLUMNS>) {
      if (unproven(column) && isPartYearCopy(table, column, stored[column])) older.add(column);
    }
    for (const { column, year, metric } of PER_YEAR_COLUMNS) {
      const page = fullYear(year, metric);
      if (page === undefined || !unproven(column) || agrees(Number(stored[column]), page)) continue;
      older.add(column);
      perYear.set(column, inUnit(page, 'CRORE'));
    }
  }
  const push = (column: string, next: string | null) => {
    const written = cell('financial_data', '', column, stored[column], next);
    if (written) plan.financialData.push(written);
  };
  const latestFull = usable ? [...columns.values()].filter((c) => c.end.endsWith('-03-31')).sort((a, b) => b.end.localeCompare(a.end))[0] : undefined;
  for (const [column, metric] of Object.entries(SNAPSHOT_FILL)) {
    const crore = latestFull?.values[metric];
    if (crore !== undefined) push(column, inUnit(crore, 'CRORE'));
    else if (gone || usable) push(column, null);
  }
  // Borrowings and the per-year columns are never filled: only an older copy is corrected.
  // A part-year borrowings copy is blanked, not replaced: the fill does not trust this source's borrowings (error rate).
  if (older.has('totalBorrowing')) push('totalBorrowing', null);
  for (const [column, next] of perYear) {
    push(column, next);
    // A number the new value cannot be checked against is left alone, never blanked.
    plan.financialData = plan.financialData.filter((c) => c.column !== column || c.value !== null);
  }
  const after = (column: string) => {
    const written = plan.financialData.find((c) => c.column === column);
    return written ? written.value : hidden('financial_data', '', column) ? null : stored[column];
  };
  const [netWorth, totalAssets] = BALANCE_PAIR.map(after);
  if (present(netWorth) && present(totalAssets)) {
    const snapshot = { fiscalYear: 0, basis: 'RESTATED', unit: 'CRORE', netWorth: Number(netWorth), totalAssets: Number(totalAssets) };
    if (checkFinancials([snapshot as never], {} as never).some((f) => /NET_WORTH_ABOVE_ASSETS/.test(JSON.stringify(f)))) {
      plan.skipped.push('financial_data: net worth above total assets');
      plan.financialData = plan.financialData.filter((c) => !(BALANCE_PAIR as readonly string[]).includes(c.column));
      for (const column of BALANCE_PAIR) push(column, null);
    }
  }
  if (input.backupPe) {
    const proven = 'pe' in input.backupPe ? input.backupPe : null;
    if ('refused' in input.backupPe) plan.skipped.push(`financial_data.backupPe: ${input.backupPe.refused}`);
    push('backupPe', proven ? proven.pe.toFixed(2) : null);
    push('backupPeYear', proven ? String(proven.fiscalYear) : null);
    push('backupPeCap', proven ? proven.priceCap.toFixed(2) : null);
  }
  for (const column of FINANCIAL_DATA_WITHHELD) {
    const taken = withdraw('financial_data', '', column, stored[column]);
    if (taken) plan.financialData.push(taken);
  }
  if (input.reproveOnly) {
    plan.statements = [];
    plan.kpiStamps = {};
    plan.financialData = plan.financialData.filter((c) => older.has(c.column));
  }
  if (input.noOfferDocument && plan.statements.length > 0) {
    plan.statements = [];
    plan.skipped.push('statement rows left blank: no offer document on file');
  }
  return plan;
}

type Period = Extract<WitnessTable, { periods: unknown }>['periods'][number];

/**
 * The columns that can name a fiscal year without doubt. A part-year column older than the newest 31 March one is
 * not this year's interim (a mistyped heading), and a year two columns claim is read only from its 31 March one.
 */
function onePerYear(periods: readonly Period[]): Period[] {
  const newestYearEnd = periods.map((p) => p.end).filter((e) => e.endsWith('-03-31')).sort().at(-1);
  const dated = periods.filter((p) => p.end.endsWith('-03-31') || !newestYearEnd || p.end > newestYearEnd);
  return dated.filter((p) => {
    const rivals = dated.filter((q) => q !== p && fiscalYearOf(q.end) === fiscalYearOf(p.end));
    return rivals.length === 0 || (p.end.endsWith('-03-31') && !rivals.some((q) => q.end.endsWith('-03-31')));
  });
}


const unconfirmedYear = (year: number): string => `FY${year} holds document figures whose basis nothing confirms`;

/** Why the page's figures cannot sit beside the stored ones; null when they can. */
function basisClash(
  table: Extract<WitnessTable, { periods: unknown }> | null,
  statements: readonly StoredStatement[],
  owns: (t: string, rowKey: string, column: string, stored: unknown) => boolean,
  flagIsOurs: (rowKey: string) => boolean,
  hidden: (t: string, rowKey: string, column: string) => boolean
): string | null {
  if (!table) return null;
  if (!table.restated) return 'the page does not say its figures are restated';
  let proven = false;
  let unprinted: number | null = null;
  for (const row of statements) {
    const key = financialStatementsRowKey(row.fiscalYear, row.basis) ?? '';
    const stored = Object.entries(row)
      .filter(([c, x]) => !NOT_A_FIGURE.has(c) && present(x) && !owns('financial_statements', key, c, x))
      .map(([c]) => c);
    // A hidden draft figure is not evidence of the page's numbers, but its row keeps the draft's basis label.
    const theirs = stored.filter((c) => !hidden('financial_statements', key, c));
    if (stored.length === 0 || (theirs.length === 0 && row.basis === 'STANDALONE')) continue;
    if (row.basis === 'STANDALONE') return 'the documents give standalone figures';
    // A flag the fill set when it created the row says nothing about the document's basis.
    const consolidated = flagIsOurs(key) ? null : (row.isConsolidated ?? null);
    if (consolidated !== null && (table.consolidated === null ? consolidated : consolidated !== table.consolidated)) {
      return `the documents' figures are ${consolidated ? 'consolidated' : 'standalone'}, the page's basis differs or is not stated`;
    }
    if (theirs.length === 0) continue;
    const column = table.periods.find((p) => p.end === endOf(row));
    let confirmed = consolidated !== null && consolidated === table.consolidated;
    let matching = 0;
    let borrowingDiffers: string | null = null;
    for (const c of COMPARED_AMOUNTS.filter((k) => theirs.includes(k))) {
      const page = column?.values[c];
      if (page === undefined) continue;
      const ours = Number(row[c]) / FROM_CRORE[row.unit];
      if (!agrees(ours, page)) {
        const differs = `FY${row.fiscalYear} ${c} differs from the document (${ours} vs ${page} crore)`;
        if (c !== 'totalBorrowing') return differs;
        borrowingDiffers = differs;
        continue;
      }
      matching += 1;
      confirmed = true;
    }
    // The page computes borrowings its own way and the fill never writes them. Where the document states no basis,
    // one matching figure is too little to set that difference aside.
    if (borrowingDiffers && consolidated === null && matching < 2) return borrowingDiffers;
    if (confirmed) proven = true;
    else if (column) return unconfirmedYear(row.fiscalYear);
    else unprinted = row.fiscalYear;
  }
  // A year the page does not print gets no figure either way; alone, it still leaves the basis unproven.
  return unprinted !== null && !proven ? unconfirmedYear(unprinted) : null;
}
