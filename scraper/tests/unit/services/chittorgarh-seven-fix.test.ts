import { describe, expect, it } from 'vitest';
import { hiddenDraftCells } from '../../../src/services/chittorgarh-hidden-drafts.js';
import { isSameCompanyPageName } from '../../../src/services/chittorgarh-page-name.js';
import { planChittorgarhFill, provenanceKey, type FillPlanInput } from '../../../src/services/chittorgarh-value-fill-plan.js';

describe('the page name check (Ecofuel)', () => {
  it('reads one issuer spelled with and without a space', () => {
    expect(isSameCompanyPageName('Ecofuel Systems India Ltd.', 'Eco Fuel Systems (India) Limited')).toBe(true);
    expect(isSameCompanyPageName('Ecofuel Systems India Ltd.', 'Ecotech Systems (India) Limited')).toBe(false);
    expect(isSameCompanyPageName(null, 'X Limited')).toBe(false);
  });
});

describe('a hidden draft figure is no scale witness (Ujin)', () => {
  const key = provenanceKey('financial_statements', '2025:RESTATED', 'netWorth');
  const input = (over: Partial<FillPlanInput>): FillPlanInput => ({
    table: { periods: [{ end: '2025-03-31', values: { netWorth: 132.29, totalAssets: 616.29 } }], consolidated: true, restated: true } as never,
    reads: new Map(), kpi: null,
    statements: [{ fiscalYear: 2025, basis: 'RESTATED', unit: 'CRORE', periodEnd: '2025-03-31', netWorth: '-6.04' }],
    financialData: null, provenance: new Map(), adminHeld: new Set(), finalDocumentFiled: true,
    receipts: [{ tableName: 'financial_statements', rowKey: '2025:RESTATED', fieldName: 'netWorth', value: '-6.04', docType: 'DRHP' }] as never,
    hiddenDrafts: new Set([key]),
    ...over,
  });
  const netWorth = (i: FillPlanInput) => planChittorgarhFill(i).statements[0]?.cells.find((c) => c.column === 'netWorth')?.value;

  it('writes the page figure over a hidden draft ten times away', () => {
    expect(netWorth(input({}))).toBe('132.29');
  });

  it('keeps the figure on the next reads, when the stored cell is the fill\'s own and no longer hidden', () => {
    const receipts = [
      { tableName: 'financial_statements', rowKey: '2025:RESTATED', fieldName: 'netWorth', value: '-6.04', docType: 'DRHP' },
      { tableName: 'financial_data', rowKey: '', fieldName: 'netWorth', value: '-6.04', docType: 'DRHP' },
    ] as never;
    const evidence = { documentTypes: ['DRHP', 'RHP'], receipts, adminHeld: new Set<string>(), checkedFills: [] };
    const dataKey = provenanceKey('financial_data', '', 'netWorth');
    let statement = '-6.04';
    let data = '-6.04';
    const provenance = new Map<string, { source: string; marked: boolean; markedValue?: string }>();
    for (let read = 0; read < 3; read++) {
      const statements = [{ fiscalYear: 2025, basis: 'RESTATED' as const, unit: 'CRORE' as const, periodEnd: '2025-03-31', netWorth: statement }];
      // As the live reader builds them: what the fill marked is a checked fill, shown, and sourced to Chittorgarh.
      const marks = [...provenance].map(([k, v]) => {
        const [tableName, rowKey, fieldName] = k.split('|');
        return { tableName, rowKey, fieldName, value: v.markedValue! };
      });
      const sources = new Map([...provenance].map(([k]) => [k, { source: 'CHITTORGARH', docType: null }]));
      const hiddenDrafts = hiddenDraftCells({ statements, financialData: { netWorth: data }, evidence: { ...evidence, checkedFills: marks } as never, sources });
      const plan = planChittorgarhFill(input({ statements, financialData: { netWorth: data }, receipts, provenance, hiddenDrafts }));
      for (const c of plan.statements[0]?.cells ?? []) if (c.column === 'netWorth') {
        statement = c.value as string;
        provenance.set(key, { source: 'CHITTORGARH', marked: true, markedValue: statement });
      }
      for (const c of plan.financialData) if (c.column === 'netWorth') {
        data = c.value as string;
        provenance.set(dataKey, { source: 'CHITTORGARH', marked: true, markedValue: data });
      }
      expect([read, statement, data]).toEqual([read, '132.29', '132.29']);
    }
  });

  it('still refuses a figure ten times away from a final document', () => {
    const final = input({ statements: [], receipts: [{ tableName: 'financial_statements', rowKey: '2025:RESTATED', fieldName: 'netWorth', value: '13229', docType: 'RHP' }] as never, hiddenDrafts: new Set() });
    expect(netWorth(final)).toBeUndefined();
  });
});
