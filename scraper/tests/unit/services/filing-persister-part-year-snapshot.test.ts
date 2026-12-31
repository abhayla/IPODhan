/** E-half-year-shown-as-year: financial_data's yearly snapshot (net worth, EPS, RoNW) never takes a part year. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
vi.mock('../../../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
import { persistFilingExtraction, type FilingPersisterDeps } from '../../../src/services/filing-persister.js';

const IPO_ID = '11111111-2222-3333-4444-555555555555';
const f = (value: unknown) => ({ value, state: 'VALUE', check: { passed: true } });

function harness() {
  const upsert = vi.fn();
  const stampKpiPeriods = vi.fn();
  const deps = {
    ipoRepository: { findById: vi.fn(async () => ({ id: IPO_ID, companyName: 'Fixture Ltd', status: 'UPCOMING', registrar: null })) },
    financialStatements: { listByIpo: vi.fn(async () => []), upsert: vi.fn(async (u: unknown) => u) },
    ipoValuation: { upsert: vi.fn() },
    promoters: { replacePromoters: vi.fn(), replaceAcquisitionRanges: vi.fn() },
    riskFactors: { replaceForIpo: vi.fn() },
    intermediaries: { replaceForIpo: vi.fn() },
    brlmTrackRecord: { upsert: vi.fn() },
    peerCompanies: { replaceForIpo: vi.fn() },
    financialData: { upsert, stampKpiPeriods },
    fieldSources: { findByField: vi.fn(async () => null), trackFieldUpdate: vi.fn() },
    fieldExtractionFailures: { recordFailure: vi.fn(), markResolved: vi.fn(), findUnresolvedForIPO: vi.fn(async () => []) },
    ipoDetailsWriter: { upsert: vi.fn() },
  } as unknown as FilingPersisterDeps;
  return { deps, upsert, stampKpiPeriods };
}

const read = (deps: FilingPersisterDeps, fields: Record<string, unknown>) =>
  persistFilingExtraction(IPO_ID, { unit: 'CRORE', fiscal_years: [2026], fields } as never, { docType: 'RHP', documentId: 'rhp-1', apply: true }, deps);

const fields = {
  total_income_by_fy: f({ '2026': 626.46, '2027': 657.11 }),
  net_worth_by_fy: f({ '2026': 137.45, '2027': 181.77 }),
  eps_basic_by_fy: f({ '2026': 1.53, '2027': 2.34 }),
  ronw_by_fy: f({ '2026': 21.05, '2027': 24.33 }),
};

// Which fiscal years have ended depends on today: FY2027 has not ended at this instant.
beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-01T06:00:00Z') }));
afterEach(() => vi.useRealTimers());

describe('the yearly snapshot skips a part year', () => {
  it('takes the latest full year when the six months arrive as FY2027', async () => {
    const h = harness();
    await read(h.deps, {
      ...fields,
      period_figures: f([{ fiscalYear: 2027, periodEnd: '2026-09-30', partYear: true, isConsolidated: null }]),
    });
    expect(h.upsert.mock.calls[0][0]).toMatchObject({ netWorth: '137.45', eps: '1.53', ronw: '21.05' });
    expect(h.stampKpiPeriods.mock.calls[0][1]).toMatchObject({ ronw: { fy: 2026, v: 21.05 }, eps: { fy: 2026, v: 1.53 } });
  });

  it('takes no year that has not ended, even with no period rows', async () => {
    const h = harness();
    await read(h.deps, {
      total_income_by_fy: f({ '2026': 626.46, '2099': 657.11 }),
      net_worth_by_fy: f({ '2026': 137.45, '2099': 181.77 }),
    });
    expect(h.upsert.mock.calls[0][0]).toMatchObject({ netWorth: '137.45' });
  });
});

describe('a year the newer document prints in full', () => {
  // The draft stored FY2026 as the six months to September 2025; the final document prints the whole year.
  const stored = () => ({
    id: 'r', ipoId: IPO_ID, fiscalYear: 2026, basis: 'RESTATED', unit: 'CRORE', revenue: '300', totalIncome: '310',
    ebitda: null, pat: '12', netWorth: '110', epsBasic: null, epsDiluted: null, opCashFlow: '7', dscr: null,
    rentExpense: null, totalAssets: '400', roe: '5', periodEnd: '2025-09-30',
  });
  const reread = async () => {
    const h = harness();
    const rows: Record<string, unknown>[] = [stored()];
    Object.assign(h.deps.financialStatements, {
      listByIpo: vi.fn(async () => rows.map((r) => ({ ...r }))),
      upsert: vi.fn(async (u: Record<string, unknown>) => {
        const at = rows.find((r) => r.fiscalYear === u.fiscalYear && r.basis === u.basis);
        if (at) Object.assign(at, u);
        else rows.push({ ...u });
        return u;
      }),
    });
    await read(h.deps, fields);
    return { ...h, row: rows.find((r) => r.fiscalYear === 2026)! };
  };

  it('drops the part-year end and the figures that belonged to it', async () => {
    const { row } = await reread();
    expect(row).toMatchObject({ periodEnd: null, netWorth: '137.45', opCashFlow: null, totalAssets: null, roe: null });
  });

  it('gives the snapshot that year, not the one before', async () => {
    const h = await reread();
    expect(h.upsert.mock.calls[0][0]).toMatchObject({ netWorth: '137.45', eps: '1.53' });
  });
});

describe('a later partial document over a full year still under a stale part-year end', () => {
  // The RHP printed the full FY2026; the draft's 30 September 2025 end is still on the row.
  const receipt = (fieldName: string, docType: string, value: string) => ({
    rowKey: '2026:RESTATED', fieldName, value, document: { documentId: docType, docType, filingDate: null },
  });
  const receipts = [
    receipt('periodEnd', 'DRHP', '2025-09-30'), receipt('totalAssets', 'DRHP', '400'), receipt('opCashFlow', 'DRHP', '7'),
    receipt('revenue', 'RHP', '600'), receipt('totalIncome', 'RHP', '626.46'), receipt('pat', 'RHP', '28.93'),
  ];

  it.each(['PRICE_BAND_AD', 'PROSPECTUS'])('%s keeps what another document printed and drops the rest', async (docType) => {
    const h = harness();
    const row: Record<string, unknown> = {
      id: 'r', ipoId: IPO_ID, fiscalYear: 2026, basis: 'RESTATED', unit: 'CRORE', revenue: '600', totalIncome: '626.46',
      ebitda: null, pat: '28.93', netWorth: '137.45', epsBasic: '1.53', epsDiluted: null, opCashFlow: '7', dscr: null,
      rentExpense: null, totalAssets: '400', periodEnd: '2025-09-30',
    };
    Object.assign(h.deps.financialStatements, {
      listByIpo: vi.fn(async () => [{ ...row }]),
      upsert: vi.fn(async (u: Record<string, unknown>) => Object.assign(row, u)),
    });
    Object.assign(h.deps, {
      ocrPrecedence: {
        textReceipts: vi.fn(async () => []),
        documentRef: vi.fn(async () => null),
        storedDetails: vi.fn(async () => null),
        tableReceipts: vi.fn(async (_ipo: string, table: string) => (table === 'financial_statements' ? receipts : [])),
      },
    });
    await persistFilingExtraction(
      IPO_ID,
      { unit: 'CRORE', fiscal_years: [2026], fields: { net_worth_by_fy: f({ '2026': 137.45 }), eps_basic_by_fy: f({ '2026': 1.53 }) } } as never,
      { docType: docType as 'PROSPECTUS', documentId: 'now', apply: true },
      h.deps
    );
    expect(row).toMatchObject({ periodEnd: null, revenue: '600', totalIncome: '626.46', pat: '28.93', opCashFlow: null, totalAssets: null });
  });
});


describe('the year stamped beside figures the snapshot holds (E-ratio-cards-hidden-one-year)', () => {
  const ratio = (value: number, period: string | null) => ({ ...f(value), ratio_read: { period } });

  it('stamps each ratio with its own column year, and net worth with the latest full year', async () => {
    const h = harness();
    await read(h.deps, { ...fields, current_ratio: ratio(1.45, '2026-03-31'), inventory_turnover: ratio(3.2, '2025-03-31') });
    expect(h.stampKpiPeriods.mock.calls[0][1]).toMatchObject({
      netWorth: { fy: 2026, v: 137.45 },
      currentRatio: { fy: 2026, v: 1.45 },
      inventoryTurnover: { fy: 2025, v: 3.2 },
    });
  });

  it('stamps no year on a ratio whose period was not read', async () => {
    const h = harness();
    await read(h.deps, { ...fields, current_ratio: ratio(1.45, null), inventory_turnover: f(3.2) });
    expect(h.stampKpiPeriods.mock.calls[0][1]).not.toHaveProperty('currentRatio');
    expect(h.stampKpiPeriods.mock.calls[0][1]).not.toHaveProperty('inventoryTurnover');
  });
});
