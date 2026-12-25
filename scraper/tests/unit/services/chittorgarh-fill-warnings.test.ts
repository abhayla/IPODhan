// E-cg-fill-warnings and E-cg-structure-warnings (R-PR2166 W1, W2, W5, W8, W9): one failing case per warning.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  readChittorgarhFinancialData,
  readChittorgarhFinancialPeriods,
  readChittorgarhKpiPeriods,
} from '../../../src/scrapers/chittorgarh-detail-financials.js';
import { readChittorgarhIssueStructure } from '../../../src/scrapers/chittorgarh-detail-issue-structure.js';
import { planChittorgarhFill, provenanceKey, type FillPlanInput, type StoredProvenance } from '../../../src/services/chittorgarh-value-fill-plan.js';
import { planIssueStructureFill, reservationFingerprint, type LastWritten, type StoredStructure } from '../../../src/services/chittorgarh-issue-structure-plan.js';

const fixture = (name: string) => readFileSync(new URL(`../../fixtures/chittorgarh/${name}`, import.meta.url), 'utf8');
const dove = fixture('chittorgarh-dove-soft-detail-2026-10-03.html');
const KWICK = readChittorgarhIssueStructure(fixture('chittorgarh-kwick-forensic-solutions-detail.html'));

const page = { table: readChittorgarhFinancialPeriods(dove), reads: readChittorgarhFinancialData(dove), kpi: readChittorgarhKpiPeriods(dove) };
const input = (over: Partial<FillPlanInput> = {}): FillPlanInput => ({
  ...page, statements: [], financialData: null, provenance: new Map(), receipts: [], finalDocumentFiled: false, adminHeld: new Set(), ...over,
});
const fd = (plan: ReturnType<typeof planChittorgarhFill>, column: string) => plan.financialData.find((c) => c.column === column);
const cells = (plan: ReturnType<typeof planChittorgarhFill>, fy: number) => plan.statements.find((s) => s.fiscalYear === fy)?.cells ?? [];
const cg = (markedValue: string): StoredProvenance => ({ source: 'CHITTORGARH', markedValue, marked: true });

describe('value fill', () => {
  it('W1: a number a document was refused is not written, whatever unit the document printed it in', () => {
    const plan = planChittorgarhFill(input({ refusals: [{ table: 'financial_data', field: 'netWorth', value: '7069' }] }));
    expect(fd(plan, 'netWorth')).toBeUndefined();
    expect(cells(plan, 2026).find((c) => c.column === 'netWorth')).toBeUndefined();
    expect(fd(plan, 'totalAssets')?.value).toBeDefined();
  });

  it('W1: a refused number the fill had already written is cleared', () => {
    const plan = planChittorgarhFill(input({
      financialData: { netWorth: '70.69' },
      provenance: new Map([[provenanceKey('financial_data', '', 'netWorth'), cg('70.69')]]),
      refusals: [{ table: 'financial_data', field: 'netWorth', value: '70.69' }],
    }));
    expect(fd(plan, 'netWorth')).toEqual({ column: 'netWorth', value: null });
  });

  it('W8: a consolidated flag the fill set itself confirms nothing', () => {
    const key = 'FY2026:RESTATED';
    const statements: FillPlanInput['statements'] = [{ fiscalYear: 2026, basis: 'RESTATED', unit: 'CRORE', isConsolidated: true, revenue: '10.00' } as never];
    expect(planChittorgarhFill(input({ statements })).statements.length).toBeGreaterThan(0);
    const rowKey = planChittorgarhFill(input()).statements.find((s) => s.fiscalYear === 2026)?.rowKey ?? key;
    const provenance = new Map([[provenanceKey('financial_statements', rowKey, 'isConsolidated'), cg('true')]]);
    expect(planChittorgarhFill(input({ statements, provenance })).statements).toEqual([]);
  });

  it('W9: a year the page does not print blanks only itself once another year proves the basis', () => {
    const old = { fiscalYear: 2019, basis: 'RESTATED' as const, unit: 'CRORE' as const, revenue: '1.00' };
    const proven = { fiscalYear: 2026, basis: 'RESTATED' as const, unit: 'CRORE' as const, pat: '23.40' };
    const plan = planChittorgarhFill(input({ statements: [old, proven] as never }));
    expect(fd(plan, 'netWorth')?.value).toBe('70.69');
    expect(plan.statements.map((s) => s.fiscalYear)).not.toContain(2019);
    expect(planChittorgarhFill(input({ statements: [old] as never })).statements).toEqual([]);
  });

  it('W2: clears its own values the page no longer prints, and keeps them when the table cannot be read', () => {
    const stored = { financialData: { netWorth: '70.69', roe: '5.00' }, provenance: new Map([
      [provenanceKey('financial_data', '', 'netWorth'), cg('70.69')],
      [provenanceKey('financial_data', '', 'roe'), cg('5.00')],
    ]) };
    const gone = planChittorgarhFill(input({ ...stored, table: { absent: true }, reads: new Map(), kpi: null }));
    expect([fd(gone, 'netWorth')?.value, fd(gone, 'roe')?.value]).toEqual([null, null]);
    const unread = planChittorgarhFill(input({ ...stored, table: { refused: 'unit unclear' }, reads: new Map(), kpi: null }));
    // Only the withheld ROE goes; net worth is kept while the table cannot be read.
    expect(unread.financialData).toEqual([{ column: 'roe', value: null }]);
    const noRoe = planChittorgarhFill(input({ ...stored, kpi: { ...page.kpi!, full: {} } }));
    // D103: the fill no longer writes ROE, so its own earlier one goes whatever the page prints.
    expect(fd(noRoe, 'roe')?.value).toBeNull();
  });
});

const structure = (over: Partial<StoredStructure> = {}): StoredStructure => ({
  ipos: { objectives: null, companyName: 'Kwick Forensic Solutions Ltd.', companyWebsite: null }, details: null, valuation: null, reservation: [], ...over,
});
const wrote = (marks: Record<string, unknown>): LastWritten => (table, field) => marks[`${table}.${field}`];

describe('structure fill', () => {
  it('W1: a refused share count is not written, and its group is not shown part-filled', () => {
    const plan = planIssueStructureFill(KWICK, structure({ refusals: [{ table: 'ipo_valuation', field: 'freshSharesAtCap', value: '4561600' }] }), () => undefined);
    expect(plan.ipo_valuation).toEqual({});
    // D103: share counts are withheld; the other figures of the page still go in.
    expect(plan.ipo_details.sharesPreIssue).toBeUndefined();
    expect(plan.ipo_details.marketMakerName).toBe(KWICK.marketMakerName);
  });

  it('W1: a refused reservation count does not come back through the reservation set', () => {
    const retail = KWICK.reservation.find((r) => r.category === 'RETAIL')!.shares;
    const plan = planIssueStructureFill(KWICK, structure({ refusals: [{ table: 'ipo_details', field: 'retailSharesOffered', value: String(retail) }] }), () => undefined);
    expect(plan.ipo_details.retailSharesOffered).toBeUndefined();
    expect(plan.reservationSet).toBeNull();
  });

  it('W2: its own date and website are cleared once the page stops printing them', () => {
    const stored = structure({ details: { initiationOfRefundsDate: '2026-09-02' } });
    stored.ipos.companyWebsite = 'https://www.kfsl.co.in';
    const plan = planIssueStructureFill(
      { ...KWICK, refundDate: null, websites: [] }, stored,
      wrote({ 'ipo_details.initiationOfRefundsDate': '2026-09-02', 'ipos.companyWebsite': 'https://www.kfsl.co.in' })
    );
    expect(plan.ipo_details.initiationOfRefundsDate).toBeNull();
    expect(plan.ipos.companyWebsite).toBeNull();
  });

  it('W2: its own value that the page changed is not frozen by another member of the group disagreeing', () => {
    const plan = planIssueStructureFill(
      KWICK,
      structure({ details: { qibSharesOffered: 1, retailSharesOffered: 2 } }),
      wrote({ 'ipo_details.qibSharesOffered': '1' })
    );
    expect(plan.ipo_details.qibSharesOffered).toBeNull();
    expect(plan.ipo_details.retailSharesOffered).toBeUndefined();
  });

  it('W2: its own reservation rows and allottee counts go when the page stops printing them', () => {
    const own = [{ id: 'a', category: 'RETAIL', shares: 5, maxAllottees: null }];
    const gone = planIssueStructureFill({ ...KWICK, reservation: [] }, structure({ reservation: own }), wrote({ 'ipo_reservation.rows': reservationFingerprint(own) }));
    expect(gone.reservationSet).toEqual([]);
    const theirs = [{ id: 'b', category: 'RETAIL', shares: 5, maxAllottees: 900 }];
    const allottees = planIssueStructureFill({ ...KWICK, reservation: [] }, structure({ reservation: theirs }), wrote({ 'ipo_reservation.maxAllottees:RETAIL': '900' }));
    expect(allottees.reservationAllottees).toEqual([{ id: 'b', category: 'RETAIL', maxAllottees: null }]);
  });

  it('W2: its own objective amount goes when the page stops printing that line', () => {
    const objectives = [{ serial: 1, description: 'Purchase of equipment', amount: 4 }];
    const stored = structure();
    stored.ipos.objectives = objectives;
    const plan = planIssueStructureFill({ ...KWICK, objectAmounts: [] }, stored, wrote({ 'ipos.objectivesAmount': { json: JSON.stringify(objectives), serials: [1] } }));
    expect(plan.ipos.objectives).toEqual([{ serial: 1, description: 'Purchase of equipment', amount: null }]);
  });

  it('W5: an old row that only has sharesAtCap is not given a second, different fresh count', () => {
    const stored = structure({ valuation: { pricingEvent: 'PRICE_BAND_AD', sharesAtCap: 4000000 } });
    const plan = planIssueStructureFill(KWICK, stored, () => undefined);
    expect(plan.ipo_valuation.freshSharesAtCap).toBeUndefined();
    expect(plan.disagreements.join(' ')).toContain('issue size in shares');
  });
});
