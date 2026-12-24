import { describe, expect, it } from 'vitest';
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

  it('still refuses a figure ten times away from a final document', () => {
    const final = input({ statements: [], receipts: [{ tableName: 'financial_statements', rowKey: '2025:RESTATED', fieldName: 'netWorth', value: '13229', docType: 'RHP' }] as never, hiddenDrafts: new Set() });
    expect(netWorth(final)).toBeUndefined();
  });
});
