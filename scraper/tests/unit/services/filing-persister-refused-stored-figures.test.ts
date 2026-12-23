/**
 * E-doc-draft-value-stays (W5, W6), E-doc-refused-series-kept, E-doc-balance-draft-blanking: what stays on
 * record after a final document refuses or does not reprint a figure (spec §1 document type order, OD-30).
 */
import { describe, it, expect, vi } from 'vitest';
vi.mock('../../../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
import { persistFilingExtraction, type FilingPersisterDeps } from '../../../src/services/filing-persister.js';
import { recordDocumentRefusals } from '../../../src/services/document-refusals.js';

const IPO_ID = '11111111-2222-3333-4444-555555555555';
const f = (value: unknown) => ({ value, state: 'VALUE', check: { passed: true } });
const refused = { value: null, state: 'REFUSED', check: { name: 'table_total', passed: false, detail: 'rows do not add up' } };

const row = (over: Record<string, unknown> = {}) => ({
  id: 'row-2025', ipoId: IPO_ID, fiscalYear: 2025, basis: 'RESTATED', unit: 'MILLION', revenue: null, totalIncome: null,
  ebitda: null, pat: null, netWorth: null, epsBasic: null, epsDiluted: null, opCashFlow: null, dscr: null, rentExpense: null,
  totalAssets: null, roe: null, periodEnd: null, ...over,
});
const receipt = (fieldName: string, docType: string, value: string, documentId = docType) => ({
  rowKey: '2025:RESTATED', fieldName, value, document: { documentId, docType, filingDate: null },
});

function harness(statements: ReturnType<typeof row>[], receipts: ReturnType<typeof receipt>[]) {
  const rows = statements.map((r) => ({ ...r }));
  const recordFailure = vi.fn(async (r: unknown) => r);
  const deps = {
    ipoRepository: { findById: vi.fn(async () => ({ id: IPO_ID, companyName: 'Fixture Ltd', status: 'UPCOMING', registrar: null })) },
    financialStatements: {
      listByIpo: vi.fn(async () => rows.map((r) => ({ ...r }))),
      upsert: vi.fn(async (u: Record<string, unknown>) => {
        const at = rows.find((r) => r.fiscalYear === u.fiscalYear && r.basis === u.basis);
        if (at) Object.assign(at, u);
        return u;
      }),
    },
    ipoValuation: { upsert: vi.fn() },
    promoters: { replacePromoters: vi.fn(), replaceAcquisitionRanges: vi.fn() },
    riskFactors: { replaceForIpo: vi.fn() },
    intermediaries: { replaceForIpo: vi.fn() },
    brlmTrackRecord: { upsert: vi.fn() },
    peerCompanies: { replaceForIpo: vi.fn() },
    financialData: { upsert: vi.fn() },
    fieldSources: { findByField: vi.fn(async () => null), trackFieldUpdate: vi.fn() },
    fieldExtractionFailures: { recordFailure, markResolved: vi.fn(), findUnresolvedForIPO: vi.fn(async () => []) },
    ipoDetailsWriter: { upsert: vi.fn() },
    ocrPrecedence: {
      textReceipts: vi.fn(async () => []),
      documentRef: vi.fn(async () => null),
      storedDetails: vi.fn(async () => null),
      tableReceipts: vi.fn(async (_ipo: string, table: string) => (table === 'financial_statements' ? receipts : [])),
    },
  } as unknown as FilingPersisterDeps;
  return { deps, rows, recordFailure };
}

const readRhp = (deps: FilingPersisterDeps, fields: Record<string, unknown>) =>
  persistFilingExtraction(IPO_ID, { unit: 'MILLION', fiscal_years: [2025], fields } as never, { docType: 'RHP', documentId: 'rhp-1', apply: true }, deps);

describe('a series the final document refuses', () => {
  it('blanks the stored figure the draft or an earlier read of this document supplied', async () => {
    const h = harness(
      [row({ ebitda: '54.56', netWorth: '180', pat: '33.91' })],
      [receipt('ebitda', 'DRHP', '54.56'), receipt('netWorth', 'RHP', '180', 'rhp-1'), receipt('pat', 'DRHP', '33.91')]
    );
    await readRhp(h.deps, { ebitda_by_fy: refused, net_worth_by_fy: refused, pat_by_fy: f({ '2025': 33.91 }) });
    expect(h.rows[0]).toMatchObject({ ebitda: null, netWorth: null, pat: '33.91' });
  });

  it('keeps a figure another document printed, and one no record covers', async () => {
    const h = harness([row({ ebitda: '54.56', netWorth: '180' })], [receipt('ebitda', 'PRICE_BAND_AD', '54.56')]);
    await readRhp(h.deps, { ebitda_by_fy: refused, net_worth_by_fy: refused });
    expect(h.rows[0]).toMatchObject({ ebitda: '54.56', netWorth: '180' });
  });
});

describe('balance sheet and ratio columns', () => {
  const stored = () => harness(
    [row({ revenue: '536.69', totalAssets: '900', roe: '18', periodEnd: '2025-03-31' })],
    [receipt('totalAssets', 'DRHP', '900'), receipt('roe', 'DRHP', '18'), receipt('revenue', 'DRHP', '536.69')]
  );

  it('blanks what only the draft printed once a final document is read', async () => {
    const h = stored();
    await readRhp(h.deps, { revenue_by_fy: f({ '2025': 536.69 }) });
    expect(h.rows[0]).toMatchObject({ revenue: '536.69', totalAssets: null, roe: null });
  });

  it("holds a final figure about 10x from the draft's", async () => {
    const h = stored();
    await readRhp(h.deps, {
      revenue_by_fy: f({ '2025': 536.69 }),
      // Crore, as the reader states it: 900 MILLION is 90 crore.
      period_figures: f([{ fiscalYear: 2025, periodEnd: '2025-03-31', totalAssets: 900, roe: 18.4 }]),
    });
    expect(h.rows[0]).toMatchObject({ totalAssets: null, roe: '18.4' });
  });
});

describe('a refusal is not lost', () => {
  it('records a lead manager list the name cleaner rejects', async () => {
    const h = harness([], []);
    await readRhp(h.deps, { lead_managers: f(['Fixture Capital Advisors Limited', '[●]']) });
    expect(h.recordFailure.mock.calls.map((c) => (c[0] as { fieldName: string }).fieldName)).toContain('leadManagers');
  });

  it('keeps the issue size refused while its offer for sale leg is', async () => {
    const open = [
      { tableName: 'ipos', fieldName: 'issueSize', ruleId: 'DOC_CHECK:ofs', extractedValue: '1', cause: 'RHP: refused' },
      { tableName: 'ipo_details', fieldName: 'ofsIssue', ruleId: 'DOC_CHECK:ofs', extractedValue: '1', cause: 'RHP: refused' },
    ];
    const repo = { recordFailure: vi.fn(), markResolved: vi.fn(), findUnresolvedForIPO: vi.fn(async () => open) };
    await recordDocumentRefusals(
      repo as never,
      { fields: { fresh_issue_amount: { value: 100, state: 'VALUE' }, ofs_amount_at_cap: { value: null, state: 'MISSED' } } } as never,
      [],
      { ipoId: IPO_ID, documentId: 'rhp-1', docType: 'RHP', source: 'DRHP' },
      []
    );
    expect(repo.markResolved).not.toHaveBeenCalled();
  });
});
