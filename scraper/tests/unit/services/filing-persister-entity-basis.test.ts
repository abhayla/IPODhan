/**
 * E-predecessor-figures-note: the filing's statement of whose business each year's figures are is stored
 * beside the headline figures, and only from a read that may write them.
 */
import { describe, it, expect, vi } from 'vitest';
import { persistFilingExtraction, type FilingPersisterDeps } from '../../../src/services/filing-persister.js';

const IPO_ID = '11111111-2222-3333-4444-555555555555';
/** What the reader returns for the Nexa Defence RHP (scraper/scripts/test_predecessor_basis.py). */
const NEXA = { predecessorYears: [2024, 2025], combinedYears: [2026], predecessor: 'proprietorship', page: 135 };

const setEntityBasis = vi.fn(async () => undefined);
const clearEntityBasis = vi.fn(async () => undefined);

async function persist(
  fields: Record<string, unknown>,
  apply = true,
  { docType = 'RHP', stored, envelope = {} }: { docType?: string; stored?: unknown; envelope?: object } = {}
) {
  setEntityBasis.mockClear();
  clearEntityBasis.mockClear();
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
    financialData: {
      upsert: vi.fn(),
      findByIPO: vi.fn(async () => (stored ? { kpiPeriods: { entityBasis: stored } } : null)),
      setEntityBasis,
      clearEntityBasis,
    },
    fieldSources: { findByField: vi.fn(async () => null), trackFieldUpdate: vi.fn() },
    ipoDetailsWriter: { upsert: vi.fn() },
  } as unknown as FilingPersisterDeps;
  await persistFilingExtraction(IPO_ID, { unit: 'LAKH', fields, ...envelope } as never, { docType, apply } as never, deps);
}

const read = (value: unknown, passed = true) => ({ entity_basis: { value, check: { passed } } });

describe('predecessor statement', () => {
  it('stores what the filing says', async () => {
    await persist(read(NEXA));
    expect(setEntityBasis).toHaveBeenCalledWith(IPO_ID, { ...NEXA, docType: 'RHP' });
  });

  it('stores nothing when the filing says nothing, the check failed, or it is a dry run', async () => {
    for (const [fields, apply] of [[{}, true], [read(NEXA, false), true], [read(NEXA), false]] as const) {
      await persist(fields, apply);
      expect(setEntityBasis).not.toHaveBeenCalled();
    }
  });

  const statements = { revenue_by_fy: { value: { '2026': 5323.92 }, check: { passed: true } } };
  const full = { entity_basis_read: true };
  const stored = { ...NEXA, docType: 'RHP' };

  it('a later final document read in full without a statement clears the stored one', async () => {
    await persist(statements, true, { docType: 'PROSPECTUS', stored, envelope: full });
    expect(clearEntityBasis).toHaveBeenCalledWith(IPO_ID);
  });

  it('a partial or failed read, a draft, a lower document or a dry run changes nothing', async () => {
    const partial = { entity_basis_read: true, unread_pages: [135] };
    await persist(statements, true, { docType: 'PROSPECTUS', stored, envelope: partial });
    expect(clearEntityBasis).not.toHaveBeenCalled();
    await persist(statements, true, { docType: 'PROSPECTUS', stored });
    expect(clearEntityBasis).not.toHaveBeenCalled();
    await persist({}, true, { docType: 'PROSPECTUS', stored, envelope: full });
    expect(clearEntityBasis).not.toHaveBeenCalled();
    await persist(statements, true, { docType: 'DRHP', stored, envelope: full });
    expect(clearEntityBasis).not.toHaveBeenCalled();
    await persist(statements, true, { docType: 'RHP', stored: { ...NEXA, docType: 'PROSPECTUS' }, envelope: full });
    expect(clearEntityBasis).not.toHaveBeenCalled();
    await persist(statements, false, { docType: 'PROSPECTUS', stored, envelope: full });
    expect(clearEntityBasis).not.toHaveBeenCalled();
    expect(setEntityBasis).not.toHaveBeenCalled();
  });
});

