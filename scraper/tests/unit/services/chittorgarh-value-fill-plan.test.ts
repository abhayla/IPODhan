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
    expect(fdCell(plan, 'reservesAndSurplus')).toBeUndefined();
  });

  // The page heads every stored statement row "from the offer document" (C37 review, Utazzo Services).
  it('writes no statement row for an IPO with no offer document on file, and still fills financial_data', () => {
    const plan = planChittorgarhFill(input({ noOfferDocument: true }));
    expect(plan.statements).toEqual([]);
    expect(fdCell(plan, 'netWorth')?.value).toBe('70.69');
    expect(plan.skipped.join(' ')).toContain('no offer document');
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

  it('refreshes nothing on ROE or RoNW, whoever wrote the stored one (D103)', () => {
    const stored = { roe: '1.00', ronw: '1.00' };
    const provenance = new Map([[provenanceKey('financial_data', '', 'roe'), cg()]]);
    const plan = planChittorgarhFill(input({ financialData: stored, provenance }));
    expect(fdCell(plan, 'roe')).toBeUndefined();
    expect(fdCell(plan, 'ronw')).toBeUndefined();
    expect(plan.kpiStamps).not.toHaveProperty('roe');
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

  it('writes no ROE, RoNW, ROCE or NAV into any year row (D103)', () => {
    const plan = planChittorgarhFill(input());
    const written = plan.statements.flatMap((x) => x.cells).map((c) => c.column);
    for (const c of ['roe', 'ronw', 'roce', 'nav', 'pat', 'reserves']) expect(written, c).not.toContain(c);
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

describe('ratios and reserves the filing prints once (D104)', () => {
  const reserves = () => {
    const table = page.table as { periods: Array<{ end: string; values: { reserves?: number } }> };
    const p = table.periods.find((x) => x.end.endsWith('-03-31') && x.values.reserves !== undefined)!;
    return { end: p.end, value: p.values.reserves!, fy: Number(p.end.slice(0, 4)) };
  };
  const reading = (value: number, basis: 'consolidated' | null = null) => ({ field: 'reserves' as const, period_end: reserves().end, basis, value });
  const filled = (filingReadings: FillPlanInput['filingReadings']) => value(planChittorgarhFill(input({ filingReadings })), reserves().fy, 'reserves');

  it('fills only the figure the filing prints for that period', () => {
    expect(filled([reading(reserves().value)])).toBe(reserves().value.toFixed(2));
    expect(filled(undefined)).toBeUndefined();
    expect(filled([reading(reserves().value + 0.01)])).toBeUndefined();
    expect(filled([reading(reserves().value), reading(reserves().value + 1)])).toBeUndefined();
    expect(filled([{ ...reading(reserves().value), period_end: '2019-03-31' }])).toBeUndefined();
  });

  // The ratio reader is not wired: the gate gets no readings at all.
  const GATED = ['reserves', 'roe', 'ronw', 'roce', 'nav'] as const;
  const held = () => [{
    fiscalYear: reserves().fy, basis: 'RESTATED' as const, unit: 'CRORE' as const, isConsolidated: false, periodEnd: reserves().end,
    reserves: '11.11', roe: '12.00', ronw: '13.00', roce: '14.00', nav: '15.00',
  }];
  const gatedCells = (over: Partial<FillPlanInput>) =>
    planChittorgarhFill(input(over)).statements.flatMap((r) => r.cells).filter((c) => (GATED as readonly string[]).includes(c.column));

  it('with no reader, writes none of them and clears nothing another writer stored', () => {
    expect(gatedCells({})).toEqual([]);
    expect(gatedCells({ statements: held() })).toEqual([]);
  });

  it('with no reader, still takes back a value this fill wrote itself, as before this gate (D103)', () => {
    const provenance = new Map([[provenanceKey('financial_statements', `${reserves().fy}:RESTATED`, 'roe'), cg('12.00')]]);
    expect(gatedCells({ statements: held(), provenance })).toEqual([{ column: 'roe', value: null }]);
  });

});

describe('a document record that contradicts the page (E-cg-fill-draft-conflict)', () => {
  const at = (docType: string, value: string) => ({ tableName: 'financial_data', rowKey: '', fieldName: 'netWorth', value, docType });
  const key = provenanceKey('financial_data', '', 'netWorth');

  it('writes nothing where the draft, the RHP record and the page all differ', () => {
    const plan = planChittorgarhFill(
      input({ finalDocumentFiled: true, financialData: { netWorth: '100.00' }, hiddenDrafts: new Set([key]), receipts: [at('DRHP', '100.00'), at('RHP', '120.00')] })
    );
    expect(fdCell(plan, 'netWorth')).toBeUndefined();
    expect(plan.skipped.join(' ')).toContain('a document record holds a different number');
  });

  it('writes nothing into a blank cell an RHP record fills differently, and clears its own earlier number', () => {
    expect(fdCell(planChittorgarhFill(input({ receipts: [at('RHP', '120.00')] })), 'netWorth')).toBeUndefined();
    const own = planChittorgarhFill(input({ financialData: { netWorth: '70.69' }, provenance: new Map([[key, cg('70.69')]]), receipts: [at('RHP', '120.00')] }));
    expect(fdCell(own, 'netWorth')).toEqual({ column: 'netWorth', value: null });
  });

  it('writes the page number when a non-draft record prints it too', () => {
    const plan = planChittorgarhFill(input({ receipts: [at('RHP', '70.69'), at('PRICE_BAND_AD', '120.00')] }));
    expect(fdCell(plan, 'netWorth')?.value).toBe('70.69');
  });
});

/** Figures as the live pages printed them on 24 Dec 2026; only the columns a case needs. */
const printed = (periods: Array<[string, Record<string, number>]>) =>
  ({ restated: true, consolidated: null, periods: periods.map(([end, values]) => ({ end, values })) }) as never;

describe('two columns for one fiscal year', () => {
  // Veritas: the fourth column is headed 30 Sep 2024, which shares FY2025 with the 31 March 2025 column.
  const veritas = printed([
    ['2026-09-30', { totalIncome: 1094.86 }],
    ['2026-03-31', { totalIncome: 1848.6 }],
    ['2025-03-31', { totalIncome: 1557.4 }],
    ['2024-09-30', { totalIncome: 1117.49 }],
  ]);

  it('takes the year-end column, never an older part-year heading', () => {
    const plan = planChittorgarhFill(input({ table: veritas, kpi: null, reads: new Map() }));
    expect(value(plan, 2025, 'totalIncome')).toBe('1557.40');
    expect(row(plan, 2025)?.periodEnd).toBe('2025-03-31');
    expect(value(plan, 2027, 'totalIncome')).toBe('1094.86');
  });

  it('fills neither where two part-year columns share a year', () => {
    const table = printed([['2026-09-30', { ebitda: 4 }], ['2026-06-30', { ebitda: 2 }], ['2025-12-31', { ebitda: 9 }]]);
    const plan = planChittorgarhFill(input({ table, kpi: null, reads: new Map() }));
    expect(plan.statements.map((s) => s.fiscalYear)).toEqual([2026]);
  });
});

// TMC Transformers: the KPI row "Debt/Equity" prints 0.13, the filing's Net Debt to Total Equity; its debt to equity
// is 0.66. The row's label does not tell the two apart, so the fill takes no debt to equity from this source.
describe('planChittorgarhFill: debt to equity', () => {
  const table = printed([['2026-03-31', { netWorth: 205.33, totalBorrowing: 117.42, totalIncome: 419.65 }]]);
  const kpi = { ...page.kpi!, fiscalYear: 2026, yearRatios: { debtToEquity: 0.13 }, full: {} } as never;
  const reads = new Map([['debtToEquity', { value: 0.13 }]]) as never;

  it('is not written to the year row or to financial_data, and no year stamp is claimed', () => {
    const plan = planChittorgarhFill(input({ table, kpi, reads }));
    expect(value(plan, 2026, 'netWorth')).toBe('205.33');
    expect(value(plan, 2026, 'debtToEquity')).toBeUndefined();
    expect(fdCell(plan, 'debtToEquity')).toBeUndefined();
    expect(plan.kpiStamps).toEqual({});
  });

  it('takes back the cells the fill wrote earlier', () => {
    const provenance = new Map([
      [provenanceKey('financial_data', '', 'debtToEquity'), cg('0.13')],
      [provenanceKey('financial_statements', '2026:RESTATED', 'debtToEquity'), cg('0.13')],
    ]);
    const plan = planChittorgarhFill(input({
      table, kpi, reads, provenance, financialData: { debtToEquity: '0.13' },
      statements: [{ fiscalYear: 2026, basis: 'RESTATED', unit: 'CRORE', debtToEquity: '0.13' }],
    }));
    expect(fdCell(plan, 'debtToEquity')?.value).toBeNull();
    expect(value(plan, 2026, 'debtToEquity')).toBeNull();
  });

  it('leaves a value the fill did not write', () => {
    const plan = planChittorgarhFill(input({
      table, kpi, reads, financialData: { debtToEquity: '0.66' },
      statements: [{ fiscalYear: 2026, basis: 'RESTATED', unit: 'CRORE', debtToEquity: '0.66' }],
    }));
    expect(fdCell(plan, 'debtToEquity')).toBeUndefined();
    expect(value(plan, 2026, 'debtToEquity')).toBeUndefined();
  });
});

// OD-309: stored financial_data figures from before the checked fill (no source record, or an unmarked Chittorgarh one).
describe('planChittorgarhFill: older copies with no proof', () => {
  type Period = { end: string; values: Record<string, number | undefined> };
  const periods = (page.table as unknown as { periods: Period[] }).periods;
  const at = (end: string, metric: string) => periods.find((p) => p.end === end)!.values[metric]!.toFixed(2);
  const fd = (column: string, p: StoredProvenance) => new Map([[provenanceKey('financial_data', '', column), p]]);
  // The captured page prints three full years, so a part-year column is added to it for these cases.
  const partYear: Period = { end: '2026-09-30', values: { netWorth: 90.4, totalBorrowing: 9.11 } };
  const withPartYear = { ...(page.table as object), periods: [partYear, ...periods] } as never;
  const older = (over: Partial<FillPlanInput>) => planChittorgarhFill(input({ reproveOnly: true, table: withPartYear, ...over }));
  it('replaces a part-year balance figure with the latest full year, and blanks part-year borrowings', () => {
    const plan = older({ financialData: { netWorth: '90.40', totalBorrowing: '9.11' } });
    expect(fdCell(plan, 'netWorth')?.value).toBe('70.69');
    expect(fdCell(plan, 'totalBorrowing')).toEqual({ column: 'totalBorrowing', value: null });
  });

  it('blanks a part-year balance figure when the page has no full-year one', () => {
    const table = { ...(page.table as object), periods: [partYear] } as never;
    expect(fdCell(older({ table, financialData: { netWorth: '90.40' } }), 'netWorth')).toEqual({ column: 'netWorth', value: null });
  });

  it('leaves a balance figure that matches no part-year column', () => {
    for (const financialData of [{ netWorth: '12.34', totalBorrowing: '12.00' }, { netWorth: '70.69' }, { netWorth: '29.99' }]) {
      expect(older({ financialData }).financialData).toEqual([]);
    }
  });

  it('replaces a per-year figure the page prints differently for the same full year', () => {
    const plan = older({ financialData: { totalIncomeFy2024: '1.00' } });
    expect(fdCell(plan, 'totalIncomeFy2024')?.value).toBe(at('2024-03-31', 'totalIncome'));
  });

  it('leaves a per-year figure the page does not print, matches, or has no row for', () => {
    const financialData = { profitFy2022: '3.00', totalIncomeFy2024: at('2024-03-31', 'totalIncome'), revenueFy2024: '5.00' };
    expect(older({ financialData }).financialData).toEqual([]);
  });

  it('leaves a per-year figure whose replacement is ten times away from a document figure', () => {
    const receipts = [{ tableName: 'financial_data', rowKey: '', fieldName: 'totalIncomeFy2024', value: '1.50', docType: 'RHP' }];
    expect(older({ financialData: { totalIncomeFy2024: '1.00' }, receipts }).financialData).toEqual([]);
  });

  it('leaves a figure a document, an exchange or an admin backs', () => {
    const financialData = { netWorth: '90.40', totalIncomeFy2024: '1.00' };
    const receipts = [
      { tableName: 'financial_data', rowKey: '', fieldName: 'netWorth', value: '90.40', docType: 'RHP' },
      { tableName: 'financial_data', rowKey: '', fieldName: 'totalIncomeFy2024', value: '1.00', docType: 'DRHP' },
    ];
    const provenance = (source: string) => new Map([
      ...fd('netWorth', { source, marked: false }), ...fd('totalIncomeFy2024', { source, marked: false }),
    ]);
    for (const over of [
      { receipts },
      { provenance: provenance('DRHP') },
      { provenance: provenance('NSE') },
      { adminHeld: new Set(['financial_data.netWorth', 'financial_data.totalIncomeFy2024']) },
    ]) {
      expect(older({ financialData, ...over }).financialData).toEqual([]);
    }
  });

  it('corrects the same copies for an IPO inside the window, and fills no blank per-year column', () => {
    const plan = planChittorgarhFill(input({ table: withPartYear, financialData: { netWorth: '90.40', totalIncomeFy2024: '1.00' } }));
    expect(fdCell(plan, 'netWorth')?.value).toBe('70.69');
    expect(fdCell(plan, 'totalIncomeFy2024')?.value).toBe(at('2024-03-31', 'totalIncome'));
    expect(fdCell(plan, 'profitFy2024')).toBeUndefined();
    expect(fdCell(plan, 'totalBorrowing')).toBeUndefined();
  });
});

// D103: the nine wrong figures the filings check found, as page values the plan must not write.
describe('planChittorgarhFill withholds what was wrong against filings (D103)', () => {
  const periods = [
    { end: '2026-09-30', values: { totalIncome: 100, ebitda: 20, pat: 4.18, netWorth: 5000, reserves: 3934.93, totalAssets: 9000 } },
    { end: '2026-03-31', values: { totalIncome: 200, ebitda: 40, pat: 1.24, netWorth: 100, reserves: 90, totalAssets: 150 } },
  ];
  const table = { ...(page.table as object), periods } as never;
  const ratios = { roe: 6.05, ronw: 9.76, roce: 33.86, nav: 70.44 };
  const kpi = { fiscalYear: 2026, full: ratios, yearRatios: ratios } as never;
  const plan = planChittorgarhFill(input({ table, kpi }));
  const written = [...plan.financialData, ...plan.statements.flatMap((s) => s.cells)];

  it.each([
    ['Hotel Polo Towers ROCE', 'roce'],
    ['Appl net asset value', 'nav'],
    ['Svatantra part-year reserves', 'reserves'],
    ['Encube reserves (share capital included)', 'reservesAndSurplus'],
    ['Apar ROE', 'roe'],
    ['InCred RoNW', 'ronw'],
    ['Meta Tech profit', 'pat'],
  ])('%s is not written', (_case, column) => {
    expect(written.filter((c) => c.column === column)).toEqual([]);
    expect(plan.kpiStamps).not.toHaveProperty(column);
  });

  it('still fills the four checked money fields, part-year rows under their own period end', () => {
    for (const c of ['totalIncome', 'ebitda', 'netWorth', 'totalAssets']) expect(value(plan, 2027, c), c).toBeDefined();
    expect(row(plan, 2027)?.periodEnd).toBe('2026-09-30');
    expect(fdCell(plan, 'netWorth')?.value).toBe('100.00');
  });

  it('takes back a withheld figure the fill marked itself, and leaves any other Chittorgarh figure', () => {
    const key = provenanceKey('financial_data', '', 'roe');
    const mine = planChittorgarhFill(input({ financialData: { roe: '6.05' }, provenance: new Map([[key, cg('6.05')]]) }));
    expect(fdCell(mine, 'roe')).toEqual({ column: 'roe', value: null });
    const other = planChittorgarhFill(input({ financialData: { roe: '6.05' }, provenance: new Map([[key, cg()]]) }));
    expect(fdCell(other, 'roe')).toBeUndefined();
  });

  it('never rewrites a per-year profit', () => {
    const older = planChittorgarhFill(input({ financialData: { profitFy2024: '999.00' } }));
    expect(fdCell(older, 'profitFy2024')).toBeUndefined();
  });
});

// D103: what the earlier, wider fill wrote on staging is taken back, and nothing else is.
describe('taking back the wider fill (Hotel Polo Towers, Encube)', () => {
  const roce = provenanceKey('financial_statements', '2025:RESTATED', 'roce');
  const nav = provenanceKey('financial_statements', '2025:RESTATED', 'nav');
  const reserves = provenanceKey('financial_statements', '2025:RESTATED', 'reserves');
  const income = provenanceKey('financial_statements', '2025:RESTATED', 'totalIncome');
  const fdReserves = provenanceKey('financial_data', '', 'reservesAndSurplus');
  const profit = provenanceKey('financial_data', '', 'profitFy2024');
  // Year 2025 is not on this page any more: its withheld figures go all the same, and its money fields stay.
  const stored: Partial<FillPlanInput> = {
    statements: [{ fiscalYear: 2025, basis: 'RESTATED', unit: 'CRORE', periodEnd: '2025-03-31', roce: '6.05', nav: '70.44', reserves: '3934.93', roe: '15.00', pat: '4.16', totalIncome: '95.00' }],
    financialData: { reservesAndSurplus: '3934.93', profitFy2024: '4.18', roe: '12.00' },
    provenance: new Map([[roce, cg('6.05')], [nav, cg('70.44')], [reserves, cg('3934.93')], [income, cg('95.00')], [fdReserves, cg('3934.93')], [profit, cg('4.18')]]),
    table: { refused: 'unit unclear' } as never,
    reads: new Map(),
    kpi: null,
  };

  it('clears the marked ROCE, NAV, reserves and profit, and nothing a document or exchange wrote', () => {
    const plan = planChittorgarhFill(input(stored));
    expect(plan.statements.map((x) => [x.fiscalYear, x.cells.map((c) => [c.column, c.value])])).toEqual([[2025, [['reserves', null], ['roce', null], ['nav', null]]]]);
    expect(plan.financialData).toEqual([{ column: 'reservesAndSurplus', value: null }, { column: 'profitFy2024', value: null }]);
  });

  it('keeps a number a document also printed, even where the fill marked it (OD-306)', () => {
    const receipts = [{ tableName: 'financial_data', rowKey: '', fieldName: 'reservesAndSurplus', value: '3934.93', docType: 'DRHP' }];
    const plan = planChittorgarhFill(input({ ...stored, receipts }));
    expect(fdCell(plan, 'reservesAndSurplus')).toBeUndefined();
  });
});

// E-fill-rounding-blank: the page prints crore to 2 decimals, a filing prints millions or lakhs to 2 decimals. TMC
// Transformers' RHP prints net worth 554.19 million, the page 55.42 crore, and the right figure was blanked as "different".
describe('a document figure that differs from the page only by the page rounding', () => {
  const key = provenanceKey('financial_statements', '2024:RESTATED', 'netWorth');
  const at = (docType: string, value: string) => ({ tableName: 'financial_statements', rowKey: '2024:RESTATED', fieldName: 'netWorth', value, docType });
  const tmc = printed([['2024-03-31', { netWorth: 55.42 }]]);
  const stored = (netWorth: string | null, unit = 'MILLION') =>
    [{ fiscalYear: 2024, basis: 'RESTATED' as const, unit: unit as 'MILLION', netWorth }];
  const plan = (over: Partial<FillPlanInput>) => planChittorgarhFill(input({ table: tmc, finalDocumentFiled: true, ...over }));
  const netWorth = (p: ReturnType<typeof planChittorgarhFill>) => row(p, 2024)?.cells.find((c) => c.column === 'netWorth');

  it('replaces the fill own rounded figure with the document figure, not a blank', () => {
    const p = plan({ statements: stored('554.20'), provenance: new Map([[key, cg('554.20')]]), receipts: [at('RHP', '554.19')] });
    expect(netWorth(p)).toEqual({ column: 'netWorth', value: '554.19', document: 'RHP' });
  });

  it('refills a cell already blanked, with the document figure', () => {
    const p = plan({ statements: stored(null), provenance: new Map([[key, cg('554.20')]]), receipts: [at('RHP', '554.19')] });
    expect(netWorth(p)).toEqual({ column: 'netWorth', value: '554.19', document: 'RHP' });
  });

  it('leaves the document figure alone once it is stored', () => {
    const p = plan({ statements: stored('554.19'), provenance: new Map([[key, { source: 'DRHP', marked: false }]]), receipts: [at('RHP', '554.19')] });
    expect(netWorth(p)).toBeUndefined();
  });

  it('still takes its figure back when the document really differs', () => {
    const p = plan({ statements: stored('554.20'), provenance: new Map([[key, cg('554.20')]]), receipts: [at('RHP', '554.80')] });
    expect(netWorth(p)).toEqual({ column: 'netWorth', value: null });
    // Just outside half of the page's last digit (0.05 million).
    const near = plan({ statements: stored('554.20'), provenance: new Map([[key, cg('554.20')]]), receipts: [at('RHP', '554.14')] });
    expect(netWorth(near)).toEqual({ column: 'netWorth', value: null });
  });

  it('measures the rounding in the row unit (lakh, crore)', () => {
    const lakh = plan({ statements: stored(null, 'LAKH'), receipts: [at('RHP', '5541.62')] });
    expect(netWorth(lakh)).toEqual({ column: 'netWorth', value: '5541.62', document: 'RHP' });
    expect(netWorth(plan({ statements: stored(null, 'LAKH'), receipts: [at('RHP', '5542.60')] }))).toBeUndefined();
    expect(netWorth(plan({ statements: stored(null, 'CRORE'), receipts: [at('RHP', '55.43')] }))).toBeUndefined();
  });

  it('takes the prospectus figure before the RHP and the price band advert', () => {
    const p = plan({ statements: stored(null), receipts: [at('PRICE_BAND_AD', '554.21'), at('PROSPECTUS', '554.18'), at('RHP', '554.19')] });
    expect(netWorth(p)?.value).toBe('554.18');
  });

  it('does not call the page figure a superseded draft one when the final document prints it rounded', () => {
    const p = plan({ statements: stored(null), receipts: [at('DRHP', '554.20'), at('RHP', '554.19')] });
    expect(netWorth(p)).toEqual({ column: 'netWorth', value: '554.19', document: 'RHP' });
  });

  it('lets only the prospectus decide where one holds the figure', () => {
    const differs = plan({ statements: stored('554.20'), provenance: new Map([[key, cg('554.20')]]), receipts: [at('RHP', '554.19'), at('PROSPECTUS', '554.80')] });
    expect(netWorth(differs)).toEqual({ column: 'netWorth', value: null });
    const tenfoldRhp = plan({ statements: stored(null), receipts: [at('RHP', '5541.90'), at('PROSPECTUS', '554.19')] });
    expect(netWorth(tenfoldRhp)).toEqual({ column: 'netWorth', value: '554.19', document: 'PROSPECTUS' });
  });

  it('counts a draft figure the page rounds as the superseded draft figure', () => {
    expect(netWorth(plan({ statements: stored(null), receipts: [at('DRHP', '554.19')] }))).toBeUndefined();
  });

  it('confirms a hidden draft figure the page rounds, keeping the stored number', () => {
    const hidden = new Set([key]);
    const first = plan({ statements: stored('554.19'), hiddenDrafts: hidden, receipts: [at('DRHP', '554.19')] });
    expect(netWorth(first)).toEqual({ column: 'netWorth', value: '554.19', same: true });
    const next = plan({ statements: stored('554.19'), provenance: new Map([[key, cg('554.19')]]), receipts: [at('DRHP', '554.19')] });
    expect(netWorth(next)).toBeUndefined();
  });

  it('keeps the fill own figure that rounds to the draft figure', () => {
    const p = plan({ statements: stored('554.20'), provenance: new Map([[key, cg('554.20')]]), receipts: [at('DRHP', '554.19')] });
    expect(netWorth(p)).toBeUndefined();
  });
});

// Ecofuel: the page's borrowings are computed differently from the offer document's. The fill never writes borrowings,
// so a different one there does not put the page on another basis.
describe('a borrowings figure that differs from the document', () => {
  const table = printed([['2026-03-31', { totalIncome: 40, netWorth: 12, totalBorrowing: 18.15 }]]);
  const stored = (over: Record<string, string>) => [{ fiscalYear: 2026, basis: 'RESTATED' as const, unit: 'CRORE' as const, ...over }];

  it('does not refuse the page when the document states the basis and another figure matches', () => {
    const statements = stored({ totalIncome: '40.00', totalBorrowing: '13.17' }).map((r) => ({ ...r, isConsolidated: false }));
    const p = planChittorgarhFill(input({ table, statements }));
    expect(value(p, 2026, 'netWorth')).toBe('12.00');
  });

  it('needs two matching figures where the document row states no basis', () => {
    const one = planChittorgarhFill(input({ table, statements: stored({ totalIncome: '39.90', totalBorrowing: '13.17' }) }));
    expect(one.statements).toEqual([]);
    const two = planChittorgarhFill(input({ table: printed([['2026-03-31', { totalIncome: 40, netWorth: 12, ebitda: 5, totalBorrowing: 18.15 }]]), statements: stored({ totalIncome: '40.00', netWorth: '12.00', totalBorrowing: '13.17' }) }));
    expect(value(two, 2026, 'ebitda')).toBe('5.00');
  });

  it('still refuses it when another figure differs, or nothing confirms the basis', () => {
    const differs = planChittorgarhFill(input({ table, statements: stored({ totalIncome: '44.00', totalBorrowing: '13.17' }) }));
    expect(differs.statements).toEqual([]);
    const alone = planChittorgarhFill(input({ table, statements: stored({ totalBorrowing: '13.17' }) }));
    expect(alone.statements).toEqual([]);
  });
});
