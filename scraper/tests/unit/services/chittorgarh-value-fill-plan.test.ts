import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  readChittorgarhFinancialData,
  readChittorgarhFinancialPeriods,
  readChittorgarhKpiPeriods,
} from '../../../src/scrapers/chittorgarh-detail-financials.js';
import { planChittorgarhFill, provenanceKey, type FillPlanInput, type StoredProvenance } from '../../../src/services/chittorgarh-value-fill-plan.js';

// A real page captured for the parser tests (see its .meta.json).
const html = readFileSync(new URL('../../fixtures/chittorgarh/chittorgarh-dove-soft-detail-2026-10-03.html', import.meta.url), 'utf8');
const page = { table: readChittorgarhFinancialPeriods(html), reads: readChittorgarhFinancialData(html), kpi: readChittorgarhKpiPeriods(html) };
const input = (over: Partial<FillPlanInput> = {}): FillPlanInput => ({
  ...page,
  statements: [],
  financialData: null,
  provenance: new Map(),
  receipts: [],
  finalDocumentFiled: false,
  adminHeld: new Set(),
  ...over,
});
const fdCell = (plan: ReturnType<typeof planChittorgarhFill>, column: string) => plan.financialData.find((c) => c.column === column);
const row = (plan: ReturnType<typeof planChittorgarhFill>, fy: number) => plan.statements.find((s) => s.fiscalYear === fy);
const value = (plan: ReturnType<typeof planChittorgarhFill>, fy: number, column: string) => row(plan, fy)?.cells.find((c) => c.column === column)?.value;
const cg = (markedValue?: string, marked = markedValue !== undefined): StoredProvenance => ({ source: 'CHITTORGARH', markedValue, marked });

describe('planChittorgarhFill', () => {
  it('fills every blank year with its basis and unit, and the latest full year into financial_data', () => {
    const plan = planChittorgarhFill(input());
    expect(row(plan, 2026)).toMatchObject({ basis: 'RESTATED', unit: 'CRORE', periodEnd: '2026-03-31', isConsolidated: true, isNewRow: true });
    expect(value(plan, 2026, 'totalIncome')).toBe('274.74');
    expect(value(plan, 2024, 'netWorth')).toBe('29.99');
    expect(fdCell(plan, 'netWorth')?.value).toBe('70.69');
    expect(fdCell(plan, 'reservesAndSurplus')?.value).toBe('70.18');
  });

  it('leaves a document value and fills only the blanks of its row, in the row unit', () => {
    const plan = planChittorgarhFill(
      input({ statements: [{ fiscalYear: 2026, basis: 'RESTATED', unit: 'LAKH', isConsolidated: true, pat: '2340.00' }] })
    );
    expect(value(plan, 2026, 'pat')).toBeUndefined();
    expect(value(plan, 2026, 'totalIncome')).toBe('27474.00');
  });

  it('writes nothing over a document figure it disagrees with', () => {
    const plan = planChittorgarhFill(
      input({ statements: [{ fiscalYear: 2026, basis: 'RESTATED', unit: 'CRORE', pat: '11.00' }] })
    );
    expect(plan.statements).toEqual([]);
    expect(fdCell(plan, 'netWorth')).toBeUndefined();
    expect(plan.skipped.join(' ')).toContain('differs from the document');
  });

  it('writes no figure beside standalone document rows when the page is consolidated', () => {
    const plan = planChittorgarhFill(
      input({ statements: [{ fiscalYear: 2026, basis: 'RESTATED', unit: 'CRORE', isConsolidated: false, pat: '23.40' }] })
    );
    expect(plan.statements).toEqual([]);
  });

  it('writes no figure when the page does not say they are restated', () => {
    const table = { ...(page.table as object), restated: false, consolidated: null } as never;
    const plan = planChittorgarhFill(input({ table }));
    expect(plan.statements).toEqual([]);
    expect(fdCell(plan, 'netWorth')).toBeUndefined();
  });

  it('refreshes its own value when the page changes, and keeps one a document receipt carries', () => {
    const provenance = new Map([[provenanceKey('financial_data', '', 'netWorth'), cg('50.00')]]);
    expect(fdCell(planChittorgarhFill(input({ financialData: { netWorth: '50.00' }, provenance })), 'netWorth')?.value).toBe('70.69');
    const receipts = [{ tableName: 'financial_data', rowKey: '', fieldName: 'netWorth', value: '50.00', docType: 'RHP' }];
    expect(fdCell(planChittorgarhFill(input({ financialData: { netWorth: '50.00' }, provenance, receipts })), 'netWorth')).toBeUndefined();
  });

  it('refreshes a ratio an older Chittorgarh read left, but not a value of unknown origin', () => {
    const stored = { roe: '1.00', ronw: '1.00' };
    const provenance = new Map([[provenanceKey('financial_data', '', 'roe'), cg()]]);
    const plan = planChittorgarhFill(input({ financialData: stored, provenance }));
    expect(fdCell(plan, 'roe')?.value).toBe(page.kpi!.full.roe!.toFixed(2));
    expect(fdCell(plan, 'ronw')).toBeUndefined();
    expect(plan.kpiStamps.roe).toEqual({ fy: page.kpi!.fiscalYear, v: page.kpi!.full.roe });
    expect(plan.kpiStamps.ronw).toBeUndefined();
  });

  it('claims an unmarked Chittorgarh value the page still prints, so the page can show it', () => {
    const provenance = new Map([[provenanceKey('financial_data', '', 'netWorth'), cg()]]);
    const plan = planChittorgarhFill(input({ financialData: { netWorth: '70.69' }, provenance }));
    expect(fdCell(plan, 'netWorth')).toMatchObject({ value: '70.69', same: true });
  });

  it('leaves blank a figure equal to the superseded draft once the final document is filed', () => {
    const receipts = [{ tableName: 'financial_data', rowKey: '', fieldName: 'netWorth', value: '70.69', docType: 'DRHP' }];
    expect(fdCell(planChittorgarhFill(input({ receipts, finalDocumentFiled: true })), 'netWorth')).toBeUndefined();
    expect(fdCell(planChittorgarhFill(input({ receipts })), 'netWorth')?.value).toBe('70.69');
  });

  it('leaves blank a figure ten times away from the document figure for the same cell', () => {
    const receipts = [{ tableName: 'financial_data', rowKey: '', fieldName: 'netWorth', value: '7069.00', docType: 'RHP' }];
    expect(fdCell(planChittorgarhFill(input({ receipts })), 'netWorth')).toBeUndefined();
  });

  it('fills only the fields the checked error rates allow', () => {
    const plan = planChittorgarhFill(input());
    const written = new Set([...plan.financialData, ...plan.statements.flatMap((s) => s.cells)].map((c) => c.column));
    for (const c of ['totalBorrowing', 'preIpoEps', 'postIpoEps', 'promoterHoldingPreIssue', 'promoterHoldingPostIssue']) {
      expect(written.has(c), c).toBe(false);
    }
  });

  it('writes the 31 March ratios, ROCE and NAV included, into that year row only', () => {
    const plan = planChittorgarhFill(input());
    const fy = page.kpi!.fiscalYear;
    expect(value(plan, fy, 'roce')).toBe(page.kpi!.yearRatios.roce!.toFixed(2));
    expect(value(plan, fy, 'nav')).toBe(page.kpi!.yearRatios.nav!.toFixed(2));
    expect(value(plan, fy - 1, 'roce')).toBeUndefined();
    expect(value(plan, fy - 1, 'nav')).toBeUndefined();
  });

  it('never writes an admin-held column', () => {
    const plan = planChittorgarhFill(input({ adminHeld: new Set(['financial_data.netWorth', 'financial_statements.*']) }));
    expect(fdCell(plan, 'netWorth')).toBeUndefined();
    expect(plan.statements).toEqual([]);
  });

  it('writes no consolidated figure into a standalone row that holds none of the compared amounts (R-PR2166 B2)', () => {
    for (const held of [{ revenue: '100.00' }, { epsBasic: '4.10' }]) {
      const plan = planChittorgarhFill(input({ statements: [{ fiscalYear: 2026, basis: 'RESTATED', unit: 'LAKH', isConsolidated: false, ...held }] }));
      expect(plan.statements).toEqual([]);
    }
  });

  it('writes nothing beside document figures of an unstated basis that nothing confirms (R-PR2166 B2)', () => {
    const plan = planChittorgarhFill(input({ statements: [{ fiscalYear: 2026, basis: 'RESTATED', unit: 'CRORE', revenue: '100.00' }] }));
    expect(plan.statements).toEqual([]);
  });

  it('leaves net worth and total assets out of financial_data when net worth is above assets (R-PR2166 B3)', () => {
    const table = page.table as { periods: Array<{ end: string; values: Record<string, number> }> };
    const bad = { ...table, periods: table.periods.map((p) => ({ ...p, values: { ...p.values, totalAssets: (p.values.netWorth ?? 2) / 2 } })) };
    const plan = planChittorgarhFill(input({ table: bad as never }));
    expect(fdCell(plan, 'netWorth')).toBeUndefined();
    expect(fdCell(plan, 'totalAssets')).toBeUndefined();
    const own = planChittorgarhFill(
      input({ table: bad as never, financialData: { netWorth: '70.69' }, provenance: new Map([[provenanceKey('financial_data', '', 'netWorth'), cg('70.69')]]) })
    );
    expect(fdCell(own, 'netWorth')).toEqual({ column: 'netWorth', value: null });
  });

  it('clears its own cells once a document arrives on another basis', () => {
    const statements = [
      { fiscalYear: 2024, basis: 'RESTATED' as const, unit: 'CRORE' as const, pat: '10.27' },
      { fiscalYear: 2026, basis: 'RESTATED' as const, unit: 'CRORE' as const, pat: '99.00' },
    ];
    const provenance = new Map([[provenanceKey('financial_statements', '2024:RESTATED', 'pat'), cg('10.27')]]);
    const plan = planChittorgarhFill(input({ statements, provenance }));
    expect(plan.statements).toEqual([expect.objectContaining({ fiscalYear: 2024, cells: [{ column: 'pat', value: null }] })]);
  });
});

// OD-309: stored financial_data figures from before the checked fill (no source record, or an unmarked Chittorgarh one).
describe('planChittorgarhFill: older copies with no proof', () => {
  const fd = (column: string, p: StoredProvenance) => new Map([[provenanceKey('financial_data', '', column), p]]);
  // The page's part-year column (30 September 2025) prints net worth 90.40; FY2025 prints 70.69.
  it('replaces an unsourced part-year net worth with the latest full year', () => {
    const plan = planChittorgarhFill(input({ financialData: { netWorth: '90.40' } }));
    expect(fdCell(plan, 'netWorth')?.value).toBe('70.69');
  });

  it('records the proof of an unsourced figure the page still prints', () => {
    const plan = planChittorgarhFill(input({ financialData: { netWorth: '70.69' } }));
    expect(fdCell(plan, 'netWorth')).toMatchObject({ value: '70.69', same: true });
  });

  it('blanks unproven borrowings, which the source cannot prove', () => {
    for (const provenance of [new Map(), fd('totalBorrowing', cg())]) {
      const plan = planChittorgarhFill(input({ financialData: { totalBorrowing: '12.00' }, provenance }));
      expect(fdCell(plan, 'totalBorrowing')).toEqual({ column: 'totalBorrowing', value: null });
    }
  });

  it('re-proves an unsourced per-year figure from that year, and blanks one the page does not print', () => {
    const plan = planChittorgarhFill(input({ financialData: { totalIncomeFy2024: '1.00', revenueFy2024: '5.00', profitFy2022: '3.00' } }));
    const fy2024 = (page.table as { periods: Array<{ end: string; values: { totalIncome?: number } }> }).periods.find((p) => p.end === '2024-03-31')!;
    expect(fdCell(plan, 'totalIncomeFy2024')?.value).toBe(fy2024.values.totalIncome!.toFixed(2));
    expect(fdCell(plan, 'revenueFy2024')?.value).toBeNull();
    expect(fdCell(plan, 'profitFy2022')?.value).toBeNull();
  });

  it('never fills a blank per-year or borrowing column', () => {
    const plan = planChittorgarhFill(input({ financialData: {} }));
    expect(fdCell(plan, 'totalIncomeFy2024')).toBeUndefined();
    expect(fdCell(plan, 'totalBorrowing')).toBeUndefined();
  });

  it('leaves a figure a document, an exchange or an admin proves', () => {
    const stored = { totalBorrowing: '12.00' };
    const receipts = [{ tableName: 'financial_data', rowKey: '', fieldName: 'totalBorrowing', value: '12.00', docType: 'RHP' }];
    for (const over of [
      { receipts },
      { provenance: fd('totalBorrowing', { source: 'DRHP', marked: false }) },
      { provenance: fd('totalBorrowing', { source: 'NSE', marked: false }) },
      { adminHeld: new Set(['financial_data.totalBorrowing']) },
    ]) {
      expect(fdCell(planChittorgarhFill(input({ financialData: stored, ...over })), 'totalBorrowing')).toBeUndefined();
    }
  });

  it('keeps unproven figures when the financial table cannot be read', () => {
    const plan = planChittorgarhFill(input({ table: { refused: 'two different financial tables on the page' } as never, financialData: { netWorth: '90.40', totalBorrowing: '12.00' } }));
    expect(plan.financialData).toEqual([]);
  });
});
