/**
 * Document financial figures checked against a second website's table (plan section 3d).
 *
 * The document stays the source. The other site is only a witness: its number is never stored, and the most a
 * disagreement can do is leave the document value blank, behind `ENABLE_SECOND_SITE_HOLD` (default OFF).
 * Upcoming and open IPOs only: older rows carry ratios that came from that site, so it cannot witness them.
 */
import type { WitnessMetric, WitnessTable } from '../scrapers/chittorgarh-detail-financials.js';
import { financialStatementsRowKey } from './child-row-keys.js';

export interface DocumentStatementRow extends Partial<Record<WitnessMetric, number | string | null>> {
  fiscalYear: number;
  basis: 'RESTATED' | 'STANDALONE';
  /** Set for a part-year column; a full year ends on 31 March of `fiscalYear`. */
  periodEnd?: string | null;
  unit: 'MILLION' | 'LAKH' | 'CRORE';
}

export interface SecondSiteCell {
  fiscalYear: number;
  basis: string;
  periodEnd: string;
  field: WitnessMetric;
  verdict: 'match' | 'mismatch' | 'unwitnessed';
  /** ₹ crore. */
  ours: number;
  theirs: number | null;
}

export interface SecondSiteResult {
  cells: SecondSiteCell[];
  /** Periods they print that are newer than anything our document gave. */
  newerPeriods: string[];
  witnessProblem?: string;
}

const FIELDS: readonly WitnessMetric[] = [
  'totalIncome',
  'ebitda',
  'pat',
  'netWorth',
  'totalAssets',
  'totalBorrowing',
  'reserves',
];

const TO_CRORE = { CRORE: 1, LAKH: 0.01, MILLION: 0.1 } as const;

/** The larger of 0.5% and ₹0.05 crore, the tolerance the reference-diff guard already uses for money. */
function agrees(ours: number, theirs: number): boolean {
  return Math.abs(ours - theirs) <= Math.max(Math.abs(theirs) * 0.005, 0.05) + 1e-9;
}

const isFullYear = (end: string) => end.endsWith('-03-31');

export function compareWithSecondSite(rows: DocumentStatementRow[], witness: WitnessTable): SecondSiteResult {
  const table = 'periods' in witness ? witness : null;
  const cells: SecondSiteCell[] = [];
  const ourEnds: string[] = [];
  for (const row of rows) {
    const periodEnd = row.periodEnd ?? `${row.fiscalYear}-03-31`;
    // Two columns with one end date cannot be told apart; neither is used.
    const columns = table?.periods.filter((p) => p.end === periodEnd) ?? [];
    // A standalone figure says nothing about a consolidated one. An unstated basis is compared.
    const basisClash = row.basis === 'STANDALONE' && table?.consolidated === true;
    const column = columns.length === 1 && !basisClash ? columns[0] : null;
    for (const field of FIELDS) {
      const raw = row[field];
      if (raw === null || raw === undefined || raw === '') continue;
      const ours = Math.round(Number(raw) * TO_CRORE[row.unit] * 100) / 100;
      if (!Number.isFinite(ours)) continue;
      const theirs = column?.values[field] ?? null;
      const verdict = theirs === null ? 'unwitnessed' : agrees(ours, theirs) ? 'match' : 'mismatch';
      cells.push({ fiscalYear: row.fiscalYear, basis: row.basis, periodEnd, field, verdict, ours, theirs });
      ourEnds.push(periodEnd);
    }
  }

  // Their part-year column alone is no sign of a missing document: the document reader stores full years.
  // It counts only when we hold a part-year of our own to compare it with.
  const latestOurs = [...ourEnds].sort().at(-1);
  const hasPartYear = ourEnds.some((e) => !isFullYear(e));
  const newerPeriods = latestOurs
    ? (table?.periods ?? []).map((p) => p.end).filter((end) => end > latestOurs && (isFullYear(end) || hasPartYear))
    : [];

  return {
    cells,
    newerPeriods,
    ...('refused' in witness ? { witnessProblem: witness.refused } : {}),
    ...('absent' in witness ? { witnessProblem: 'the page prints no financial table' } : {}),
  };
}

export interface SecondSiteHoldOptions {
  enabled: boolean;
  status: string;
  /** Admin-locked columns keep what is stored. */
  protectedColumns?: ReadonlySet<string>;
}

export function secondSiteApplies(status: string): boolean {
  return status === 'UPCOMING' || status === 'OPEN';
}

/** Blank the mismatched values of this one statement row. Returns the row untouched unless the switch is on. */
export function applySecondSiteHold<T extends Record<string, unknown>>(
  statementRow: T,
  cells: SecondSiteCell[],
  options: SecondSiteHoldOptions
): { row: T; held: WitnessMetric[] } {
  if (!options.enabled || !secondSiteApplies(options.status)) return { row: statementRow, held: [] };
  const held = cells
    .filter(
      (c) =>
        c.verdict === 'mismatch' &&
        c.fiscalYear === statementRow.fiscalYear &&
        c.basis === statementRow.basis &&
        !options.protectedColumns?.has(c.field)
    )
    .map((c) => c.field);
  return { row: { ...statementRow, ...Object.fromEntries(held.map((f) => [f, null])) }, held };
}

export interface SecondSiteFinding {
  tableName: 'financial_statements';
  fieldName: string;
  rowKey: string;
  ruleId: 'SECOND_SITE_MISMATCH' | 'NEWER_DOCUMENT_MISSING' | 'SECOND_SITE_UNWITNESSED';
  extractedValue: string | null;
  cause: string;
}

/** What the nightly list is told. `pageOf` is the document page each column was read from. */
export function secondSiteFindings(
  result: SecondSiteResult,
  pageOf: Partial<Record<WitnessMetric, number | null>>
): SecondSiteFinding[] {
  const findings: SecondSiteFinding[] = result.cells
    .filter((c) => c.verdict === 'mismatch')
    .map((c) => ({
      tableName: 'financial_statements',
      fieldName: c.field,
      rowKey: financialStatementsRowKey(c.fiscalYear, c.basis) ?? '',
      ruleId: 'SECOND_SITE_MISMATCH',
      extractedValue: String(c.ours),
      cause:
        `document ${c.ours} vs second site ${c.theirs} (Rs crore), period ending ${c.periodEnd}, ` +
        `document page ${pageOf[c.field] ?? 'not recorded'}`,
    }));
  const whole = (ruleId: SecondSiteFinding['ruleId'], cause: string): SecondSiteFinding => ({
    tableName: 'financial_statements',
    fieldName: 'rows',
    rowKey: '',
    ruleId,
    extractedValue: null,
    cause,
  });
  if (result.newerPeriods.length > 0) {
    findings.push(
      whole('NEWER_DOCUMENT_MISSING', `second site prints newer periods than our document: ${result.newerPeriods.join(', ')}`)
    );
  }
  const unwitnessed = result.cells.filter((c) => c.verdict === 'unwitnessed');
  if (unwitnessed.length > 0) {
    const why = result.witnessProblem ? ` (${result.witnessProblem})` : '';
    findings.push(
      whole('SECOND_SITE_UNWITNESSED', `no second-site value${why}: ${unwitnessed.map((c) => `FY${c.fiscalYear} ${c.field}`).join(', ')}`)
    );
  }
  return findings;
}
