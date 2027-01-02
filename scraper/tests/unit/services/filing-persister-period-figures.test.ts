/**
 * Document reading 4a: `period_figures` reaches the year's `financial_statements` row.
 */
import { describe, it, expect, vi } from 'vitest';
import { persistFilingExtraction, type FilingPersisterDeps } from '../../../src/services/filing-persister.js';
import { periodFiguresFor } from '../../../src/services/filing-period-figures.js';

const IPO_ID = '11111111-2222-3333-4444-555555555555';
const f = (value: unknown) => ({ value, check: { passed: true } });

const YEAR = {
  fiscalYear: 2026,
  periodEnd: '2026-03-31',
  partYear: false,
  isConsolidated: true,
  roe: 18.5,
  totalAssets: 329.49,
  totalLiabilities: 120.25,
};

const extraction = (rows: unknown[], more: Record<string, unknown> = {}) =>
  ({ unit: 'MILLION', fields: { period_figures: f(rows), ...more } }) as never;

type Headline = { row: Record<string, unknown>; upsert: ReturnType<typeof vi.fn> };

async function persist(value: never, stored: Record<string, unknown>[] = [], headline?: Headline) {
  // The statement rows are kept as written, so a later step of the same read sees them.
  const table = stored.map((r) => ({ ...r }));
  const upsert = vi.fn(async (row: unknown) => {
    const next = row as Record<string, unknown>;
    const at = table.findIndex((r) => r.fiscalYear === next.fiscalYear && r.basis === next.basis);
    if (at >= 0) table[at] = { ...table[at], ...next };
    return row;
  });
  const deps = {
    ipoRepository: {
      findById: vi.fn(async () => ({ id: IPO_ID, companyName: 'Period Fixture Ltd', status: 'OPEN', registrar: null })),
    },
    financialStatements: { upsert, listByIpo: vi.fn(async () => table.map((r) => ({ ...r }))) },
    ipoValuation: { upsert: vi.fn() },
    promoters: { replacePromoters: vi.fn(), replaceAcquisitionRanges: vi.fn() },
    riskFactors: { replaceForIpo: vi.fn() },
    intermediaries: { replaceForIpo: vi.fn() },
    brlmTrackRecord: { upsert: vi.fn() },
    peerCompanies: { replaceForIpo: vi.fn() },
    financialData: { upsert: headline?.upsert ?? vi.fn(), findByIPO: vi.fn(async () => headline?.row ?? null) },
    fieldSources: { findByField: vi.fn(async () => null), trackFieldUpdate: vi.fn() },
    ipoDetailsWriter: { upsert: vi.fn() },
  } as unknown as FilingPersisterDeps;
  await persistFilingExtraction(IPO_ID, value, { docType: 'RHP', apply: true }, deps);
  return upsert.mock.calls.map((c) => c[0] as Record<string, unknown>);
}

describe('period figures', () => {
  it('writes a new year row in crore with the ratios, both totals and the basis', async () => {
    const rows = await persist(extraction([YEAR]));
    expect(rows).toEqual([
      {
        ipoId: IPO_ID,
        fiscalYear: 2026,
        basis: 'RESTATED',
        unit: 'CRORE',
        periodEnd: '2026-03-31',
        isConsolidated: true,
        totalAssets: '329.49',
        totalLiabilities: '120.25',
        roe: '18.5',
      },
    ]);
  });

  it('converts totals into the unit of the stored row and blanks a total this document does not read', async () => {
    const stored = [{ fiscalYear: 2026, basis: 'RESTATED', unit: 'MILLION', totalLiabilities: '999.00' }];
    const [row] = await persist(extraction([{ ...YEAR, totalLiabilities: undefined, isConsolidated: null }]), stored);
    expect(row).toMatchObject({ unit: 'MILLION', totalAssets: '3294.9', totalLiabilities: null, isConsolidated: null });
  });

  it('writes nothing for a standalone statements set when the document figures are consolidated', () => {
    expect(periodFiguresFor([YEAR], 'STANDALONE')).toEqual([]);
  });

  it('keeps the full year over a part year of the same fiscal year, and drops a row with no period', () => {
    const part = { ...YEAR, periodEnd: '2025-09-30', partYear: true, roe: 7 };
    expect(periodFiguresFor([part, YEAR, { ...YEAR, periodEnd: 'March 2026' }], 'RESTATED')).toEqual([
      expect.objectContaining({ periodEnd: '2026-03-31', values: expect.objectContaining({ roe: 18.5 }) }),
    ]);
  });

  const DRAFT_ROW = {
    fiscalYear: 2026, basis: 'RESTATED', unit: 'CRORE', periodEnd: '2025-09-30', isConsolidated: true,
    totalBorrowing: '41.41', reserves: '258.99', totalAssets: '500.00',
  };

  it('clears what this document does not print when the period end changes on a stored row', async () => {
    const [row] = await persist(extraction([{ fiscalYear: 2026, periodEnd: '2026-03-31', partYear: false, isConsolidated: true, roe: 28.1 }]), [DRAFT_ROW]);
    expect(row).toMatchObject({ periodEnd: '2026-03-31', roe: '28.1', totalBorrowing: null, reserves: null, totalAssets: null });
  });

  it('clears the other basis figures when the basis changes', async () => {
    const [row] = await persist(
      extraction([{ fiscalYear: 2026, periodEnd: '2025-09-30', partYear: true, isConsolidated: false, roe: 9 }]),
      [DRAFT_ROW]
    );
    expect(row).toMatchObject({ isConsolidated: false, roe: '9', totalBorrowing: null, reserves: null, totalAssets: null });
  });

  // E-incred-cash-flow-wrong: the statement's figure replaces the one an advert read stored.
  it('takes a half year\'s ratios off a year row an earlier read dated 31 March (HRS Aluglaze)', async () => {
    const stored = [{ fiscalYear: 2026, basis: 'RESTATED', unit: 'CRORE', periodEnd: '2026-03-31', roe: '20.28', roce: '11.52', debtToEquity: '1.67' }];
    const half = { fiscalYear: 2026, periodEnd: '2025-09-30', partYear: true, isConsolidated: null, totalAssets: 91.16 };
    const [row] = await persist(extraction([half]), stored);
    expect(row).toMatchObject({ periodEnd: '2025-09-30', totalAssets: '91.16', roe: null, roce: null, debtToEquity: null });
  });

  // HRS Aluglaze: the headline figures stamped for the year that turns out to be a half year go too.
  it('clears the headline ratios stamped for a year whose column turns out to be a part year', async () => {
    const stored = [{ fiscalYear: 2026, basis: 'RESTATED', unit: 'CRORE', periodEnd: '2026-03-31', roe: '20.28', debtToEquity: '1.67' }];
    const headline = {
      row: { roe: '20.28', debtToEquity: '1.67', ronw: '34.24', kpiPeriods: { roe: { fy: 2026, v: 20.28 }, debtToEquity: { fy: 2026, v: 1.67 }, ronw: { fy: 2025, v: 34.24 } } },
      upsert: vi.fn(),
    };
    const half = { fiscalYear: 2026, periodEnd: '2025-09-30', partYear: true, isConsolidated: null, totalAssets: 91.16 };
    await persist(extraction([half]), stored, headline);
    expect(headline.upsert.mock.calls.map((c) => c[0])).toEqual([{ ipoId: IPO_ID, roe: null, debtToEquity: null }]);
  });

  it('keeps the headline ratios when the stored year was already a part year', async () => {
    const stored = [{ fiscalYear: 2026, basis: 'RESTATED', unit: 'CRORE', periodEnd: '2025-09-30' }];
    const headline = { row: { roe: '20.28', kpiPeriods: { roe: { fy: 2026, v: 20.28 } } }, upsert: vi.fn() };
    const half = { fiscalYear: 2026, periodEnd: '2025-09-30', partYear: true, isConsolidated: null, totalAssets: 91.16 };
    await persist(extraction([half]), stored, headline);
    expect(headline.upsert).not.toHaveBeenCalled();
  });

  it('writes a negative operating cash flow over a stored one, in the stored row unit', async () => {
    const stored = [{ fiscalYear: 2026, basis: 'RESTATED', unit: 'MILLION', opCashFlow: '57.50' }];
    const [row] = await persist(extraction([{ fiscalYear: 2026, periodEnd: '2026-03-31', partYear: false, isConsolidated: true, opCashFlow: -2815.75 }]), stored);
    expect(row).toMatchObject({ unit: 'MILLION', opCashFlow: '-28157.5' });
  });
});

describe('part period profit and loss (OD-348)', () => {
  const PART = { fiscalYear: 2027, periodEnd: '2026-09-30', partYear: true, isConsolidated: null, revenue: 646.844, pat: 44.23 };

  it('writes the part period revenue and profit on its own part year row', async () => {
    const [row] = await persist(extraction([PART]));
    expect(row).toMatchObject({ fiscalYear: 2027, periodEnd: '2026-09-30', revenue: '646.84', pat: '44.23', unit: 'CRORE' });
    expect(row).not.toHaveProperty('totalIncome');
  });

  it('never writes or blanks profit and loss on a full year row', async () => {
    const stored = [{ fiscalYear: 2026, basis: 'RESTATED', unit: 'CRORE', periodEnd: '2026-03-31', revenue: '614.77' }];
    const [row] = await persist(extraction([{ ...YEAR, revenue: 1, pat: 2 }]), stored);
    expect(row).not.toHaveProperty('revenue');
    expect(row).not.toHaveProperty('pat');
  });

  it('blanks the earlier part period figures when the row moves to a later period end', async () => {
    const stored = [{ fiscalYear: 2027, basis: 'RESTATED', unit: 'CRORE', periodEnd: '2026-06-30', revenue: '300' }];
    const [row] = await persist(extraction([{ ...PART, revenue: undefined }]), stored);
    expect(row).toMatchObject({ periodEnd: '2026-09-30', revenue: null, pat: '44.23' });
  });
});

describe('a part period carries its earnings per share (E-nexa-profit-eps-blank)', () => {
  const PART = { fiscalYear: 2027, periodEnd: '2026-09-30', partYear: true, isConsolidated: null, pat: 4.5807, epsBasic: 5.66, epsDiluted: 5.66 };

  it('writes the printed per-share figures as rupees, never converted like an amount', async () => {
    const row = (await persist(extraction([PART]))).find((r) => r.fiscalYear === 2027)!;
    expect(row).toMatchObject({ epsBasic: '5.66', epsDiluted: '5.66' });
  });

  it("leaves a full year's per-share figures to the statement series", () => {
    const [row] = periodFiguresFor([{ ...PART, fiscalYear: 2026, periodEnd: '2026-03-31', partYear: false }], 'RESTATED');
    expect(row.values).not.toHaveProperty('epsBasic');
  });
});
