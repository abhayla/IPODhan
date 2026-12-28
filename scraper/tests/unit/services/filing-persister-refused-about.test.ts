/** A document that now refuses its About as risk text takes back what it wrote (Oravel: the advert's two columns ran together). */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { clearAbout } = vi.hoisted(() => ({ clearAbout: vi.fn(async () => ({ cleared: [], kept: [] })) }));
vi.mock('../../../src/services/final-refusal-clear.js', () => ({
  clearOwnRefusedAbout: clearAbout,
  clearDraftValuesFinalRefused: vi.fn(async () => ({ cleared: [], kept: [] })),
}));
vi.mock('../../../src/services/data-persister.js', () => ({ upsertIPO: vi.fn(async () => 'x'), recordDocumentSourceHints: vi.fn(async () => undefined) }));
vi.mock('../../../src/utils/logger.js', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import { persistFilingExtraction, type FilingExtraction, type FilingPersisterDeps } from '../../../src/services/filing-persister';

const advert = (detail: string): FilingExtraction => ({
  doc_type: 'PRICE_BAND_AD',
  source_doc: 'ad.pdf',
  pages: 2,
  extraction_status: 'OK',
  ocr_pages: [1],
  unit: 'lakhs',
  fiscal_years: [2026],
  fields: { business_description: { value: null, page: 1, state: 'MISSED', check: { name: 'not_extractable', passed: true, detail } } as never },
});

const nul = vi.fn(async (r: unknown) => r);
const deps = {
  ipoRepository: {
    findById: vi.fn(async () => ({ id: 'ipo-1', companyName: 'Fixture Ltd', slug: 'f', segment: 'MAINBOARD', offeringType: 'IPO', status: 'UPCOMING', listingExchanges: ['BSE'] })),
  },
  financialStatements: { upsert: nul, listByIpo: vi.fn(async () => []) },
  ipoValuation: { upsert: nul, listByIpo: vi.fn(async () => []) },
  promoters: { replacePromoters: nul, replaceAcquisitionRanges: nul },
  intermediaries: { replaceForIpo: vi.fn(async () => []) },
  brlmTrackRecord: { upsert: nul },
  peerCompanies: { replaceForIpo: nul },
  financialData: { upsert: nul },
  ipoDetailsWriter: { upsert: nul },
  fieldSources: { findByField: vi.fn(async () => null), trackFieldUpdate: nul },
  rereadAnswerDb: {},
} as unknown as FilingPersisterDeps;

const run = (detail: string) => persistFilingExtraction('ipo-1', advert(detail), { docType: 'PRICE_BAND_AD', documentId: 'doc-1', apply: true }, deps);

describe('filing-persister: About its own document now refuses', () => {
  beforeEach(() => clearAbout.mockClear());

  it('takes it back when the reader refuses it as risk text', async () => {
    await run('description_is_risk_text');
    expect(clearAbout).toHaveBeenCalledWith(deps.rereadAnswerDb, expect.objectContaining({ ipoId: 'ipo-1', documentId: 'doc-1' }));
  });

  it('leaves the stored text when the paragraph was only not found', async () => {
    await run('no_business_paragraph');
    expect(clearAbout).not.toHaveBeenCalled();
  });
});
