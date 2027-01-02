/**
 * E-predecessor-figures-note: the filing's statement of whose business each year's figures are is stored
 * beside the headline figures, and only from a read that may write them.
 */
import { describe, it, expect, vi } from 'vitest';
import { persistFilingExtraction, type FilingPersisterDeps } from '../../../src/services/filing-persister.js';

const IPO_ID = '11111111-2222-3333-4444-555555555555';
/** What the reader returns for the Nexa Defence RHP (scraper/scripts/test_predecessor_basis.py). */
const NEXA = { predecessorYears: [2024, 2025], combinedYears: [2026], predecessor: 'proprietorship', page: 135 };

async function persist(fields: Record<string, unknown>, apply = true) {
  const setEntityBasis = vi.fn(async () => undefined);
  const deps = {
    ipoRepository: {
      findById: vi.fn(async () => ({ id: IPO_ID, companyName: 'Nexa Defence (I) Ltd.', status: 'OPEN', registrar: null })),
    },
    financialStatements: { upsert: vi.fn(), listByIpo: vi.fn(async () => []) },
    ipoValuation: { upsert: vi.fn() },
    promoters: { replacePromoters: vi.fn(), replaceAcquisitionRanges: vi.fn() },
    riskFactors: { replaceForIpo: vi.fn() },
    intermediaries: { replaceForIpo: vi.fn() },
    brlmTrackRecord: { upsert: vi.fn() },
    peerCompanies: { replaceForIpo: vi.fn() },
    financialData: { upsert: vi.fn(), findByIPO: vi.fn(async () => null), setEntityBasis },
    fieldSources: { findByField: vi.fn(async () => null), trackFieldUpdate: vi.fn() },
    ipoDetailsWriter: { upsert: vi.fn() },
  } as unknown as FilingPersisterDeps;
  await persistFilingExtraction(IPO_ID, { unit: 'LAKH', fields } as never, { docType: 'RHP', apply }, deps);
  return setEntityBasis;
}

const read = (value: unknown, passed = true) => ({ entity_basis: { value, check: { passed } } });

describe('predecessor statement', () => {
  it('stores what the filing says', async () => {
    expect(await persist(read(NEXA))).toHaveBeenCalledWith(IPO_ID, NEXA);
  });

  it('stores nothing when the filing says nothing, the check failed, or it is a dry run', async () => {
    expect(await persist({})).not.toHaveBeenCalled();
    expect(await persist(read(NEXA, false))).not.toHaveBeenCalled();
    expect(await persist(read(NEXA), false)).not.toHaveBeenCalled();
  });
});
