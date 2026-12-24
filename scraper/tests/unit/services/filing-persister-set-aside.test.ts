/**
 * E-stored-standalone-figures-stay: a stored figure the new reading's own document prints only on a
 * standalone statement (or another company's table) no longer blocks the group's figure.
 * Figures are Complete Sports and Management India's (RHP pages 76 and 80, rupees lakh).
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../src/services/data-persister.js', () => ({ upsertIPO: vi.fn(async () => 'ipo-id') }));
vi.mock('../../../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import {
  persistFilingExtraction,
  type FilingExtraction,
  type FilingPersisterDeps,
} from '../../../src/services/filing-persister';

const IPO_ID = '0b7e81cd-3426-4376-9bc8-1b3b07fa9a93';
const stored = (fiscalYear: number, over: Record<string, string | null>) => ({
  ipoId: IPO_ID, fiscalYear, basis: 'RESTATED', unit: 'LAKH',
  revenue: null, totalIncome: null, ebitda: null, pat: null, netWorth: null,
  epsBasic: null, epsDiluted: null, opCashFlow: null, dscr: null, rentExpense: null,
  ...over,
});
const STANDALONE_ROWS = [
  stored(2026, { revenue: '11356.02', totalIncome: '11520.16', pat: '1795.32', epsBasic: '11.96' }),
  stored(2025, { revenue: '11034.57', totalIncome: '11141.70', pat: '1140.94', epsBasic: '7.60' }),
  stored(2024, { revenue: '8150.42', totalIncome: '8260.69', pat: '1011.76', epsBasic: '6.74' }),
];
const SET_ASIDE = {
  revenue: [8150.42, 11356.02],
  totalIncome: [8260.69, 11520.16],
  pat: [1011.76, 1140.94, 1795.32],
  epsBasic: [6.74, 11.96],
};

function extraction(setAside: Record<string, number[]> | null): FilingExtraction {
  const field = (value: unknown) => ({ value, page: 76, check: { name: 'c', passed: true } });
  return {
    doc_type: 'RHP', source_doc: 'x.pdf', pages: 4, extraction_status: 'OK', unit: 'lakhs',
    fiscal_years: [2026, 2025],
    fields: {
      revenue_by_fy: field({ 2026: 11709.34, 2025: 11034.57 }),
      total_income_by_fy: field({ 2026: 11876.01, 2025: 11141.7 }),
      pat_by_fy: field({ 2026: 1818.35, 2025: 1140.87 }),
      eps_basic_by_fy: field({ 2026: 12.11, 2025: 7.6 }),
      ...(setAside ? { set_aside_figures: field(setAside) } : {}),
    },
  };
}

/** The prospectus printed every stored figure too: the case in which the old figure blocked the new one. */
const PROSPECTUS_PRINTED = STANDALONE_ROWS.flatMap((r) =>
  (['revenue', 'totalIncome', 'pat', 'epsBasic'] as const).map((fieldName) => ({
    rowKey: `${r.fiscalYear}:RESTATED`, fieldName, value: r[fieldName],
    document: { docType: 'PROSPECTUS', documentId: 'prospectus-1' },
  }))
);

async function persist(rows: unknown[], ex: FilingExtraction, docType: 'RHP' | 'PRICE_BAND_AD' = 'RHP') {
  const upsert = vi.fn(async (row: unknown) => row);
  const finData = vi.fn(async (row: unknown) => row);
  const deps = {
    ocrPrecedence: { tableReceipts: vi.fn(async () => PROSPECTUS_PRINTED) },
    ipoRepository: {
      findById: vi.fn(async () => ({
        id: IPO_ID, companyName: 'Complete Sports', slug: 'complete-sports', segment: 'SME',
        offeringType: 'IPO', status: 'LISTED', listingExchanges: ['BSE'],
      })),
    },
    financialStatements: { upsert, listByIpo: vi.fn(async () => rows) },
    ipoValuation: { upsert: vi.fn() },
    promoters: { replacePromoters: vi.fn(async () => []), replaceAcquisitionRanges: vi.fn(async () => []) },
    intermediaries: { replaceForIpo: vi.fn(async () => []) },
    brlmTrackRecord: { upsert: vi.fn() },
    peerCompanies: { replaceForIpo: vi.fn(async () => []) },
    financialData: { upsert: finData },
    fieldSources: { findByField: vi.fn(async () => null), trackFieldUpdate: vi.fn(async () => ({})) },
    ipoDetailsWriter: { upsert: vi.fn() },
  } as unknown as FilingPersisterDeps;
  const summary = await persistFilingExtraction(IPO_ID, ex, { docType, apply: true }, deps);
  const byYear = new Map(upsert.mock.calls.map((c) => [(c[0] as { fiscalYear: number }).fiscalYear, c[0] as Record<string, unknown>]));
  const financial = finData.mock.calls.map((c) => c[0] as Record<string, unknown>);
  return { summary, byYear, financial };
}

describe('stored standalone figures give way to the group figures of the same document', () => {
  it('writes the consolidated years and clears the standalone year the group statements do not print', async () => {
    const { summary, byYear, financial } = await persist(STANDALONE_ROWS, extraction(SET_ASIDE));
    expect(summary.skipped_cross_document_disagreement).toEqual([]);
    expect(financial).toContainEqual(expect.objectContaining({ revenueFy2024: null, profitFy2024: null, totalIncomeFy2024: null }));
    expect(byYear.get(2026)).toMatchObject({ revenue: '11709.34', totalIncome: '11876.01', pat: '1818.35', epsBasic: '12.11' });
    expect(byYear.get(2025)).toMatchObject({ pat: '1140.87' });
    expect(byYear.get(2024)).toMatchObject({ revenue: null, totalIncome: null, pat: null, epsBasic: null });
  });

  it('still blocks when the stored figure is not one the document set aside (two group readings differ)', async () => {
    const { summary, byYear } = await persist(STANDALONE_ROWS, extraction({ revenue: [999.99] }));
    expect(summary.skipped_cross_document_disagreement.join()).toContain('whole financial block withheld');
    expect(byYear.size).toBe(0);
  });

  it('still blocks when only some of the differing figures are proven', async () => {
    const { byYear } = await persist(STANDALONE_ROWS, extraction({ revenue: [11356.02] }));
    expect(byYear.size).toBe(0);
  });

  it('never lets an advertisement replace a stored figure this way', async () => {
    const { byYear } = await persist(STANDALONE_ROWS, extraction(SET_ASIDE), 'PRICE_BAND_AD');
    expect(byYear.size).toBe(0);
  });
});
