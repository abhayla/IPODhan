/**
 * E-lm-track-record-unread: the persister names a sole lead manager's track record from the advert's
 * sentence, and dates it from the IPO's RHP when the advert's own RHP date is unreadable.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../src/services/data-persister.js', () => ({ upsertIPO: vi.fn(async () => 'ipo-id') }));
vi.mock('../../../src/services/reread-answer-clear.js', async (original) => ({
  ...(await original<typeof import('../../../src/services/reread-answer-clear.js')>()),
  clearRereadAnswers: vi.fn(async () => ({ cleared: [], held: [], notOlderRead: [], keptHoldBack: [], reopenedPlanRowIds: [] })),
}));
vi.mock('../../../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { persistFilingExtraction, type FilingExtraction, type FilingPersisterDeps } from '../../../src/services/filing-persister';

const IPO_ID = '0b7e81cd-3426-4376-9bc8-1b3b07fa9a93';
const DOC_ID = '1c7e81cd-3426-4376-9bc8-1b3b07fa9a94';
const HELD = 'IIFL Capital Services Limited';

function extraction(fields: Record<string, unknown>): FilingExtraction {
  return {
    doc_type: 'PRICE_BAND_AD',
    source_doc: 'ad.pdf',
    pages: 4,
    extraction_status: 'OK',
    unit: 'millions',
    fiscal_years: [2026],
    fields: Object.fromEntries(
      Object.entries(fields).map(([k, value]) => [k, { value, page: 1, check: { name: k, passed: true } }])
    ),
  };
}

const SENTENCE = { brlm_issues_3y_total: 73, brlm_closed_below_total: 21, brlm_sole_manager_sentence: true };

async function persist(
  fields: Record<string, unknown>,
  opts: { leadManagers?: string[]; rhpDate?: string | null; adDate?: string | null } = {}
) {
  const brlm = vi.fn(async (row: unknown) => row);
  const deps = {
    ipoRepository: {
      findById: vi.fn(async () => ({
        id: IPO_ID,
        companyName: 'Supreet Chemicals Limited',
        slug: 'supreet-chemicals',
        segment: 'MAINBOARD',
        offeringType: 'IPO',
        status: 'OPEN',
        leadManagers: opts.leadManagers ?? [HELD],
      })),
    },
    financialStatements: { upsert: vi.fn(), listByIpo: vi.fn(async () => []) },
    ipoValuation: { upsert: vi.fn() },
    promoters: { replacePromoters: vi.fn(async () => []), replaceAcquisitionRanges: vi.fn(async () => []) },
    intermediaries: { replaceForIpo: vi.fn(async () => []) },
    brlmTrackRecord: { upsert: brlm },
    peerCompanies: { replaceForIpo: vi.fn(async () => []) },
    financialData: { upsert: vi.fn() },
    fieldSources: { findByField: vi.fn(async () => null), trackFieldUpdate: vi.fn(async () => ({})) },
    ipoDetailsWriter: { upsert: vi.fn() },
    listingPrecedence: {
      listingDocuments: vi.fn(async () => ({
        selfFilingDate: opts.adDate ?? null,
        others:
          opts.rhpDate === null
            ? []
            : [{ id: 'rhp', docType: 'RHP', filingDate: opts.rhpDate ?? '2026-12-15' }],
      })),
    },
  } as unknown as FilingPersisterDeps;
  await persistFilingExtraction(IPO_ID, extraction(fields), { docType: 'PRICE_BAND_AD', documentId: DOC_ID, apply: true }, deps);
  return brlm.mock.calls.map((c) => c[0] as Record<string, unknown>);
}

describe('filing-persister: lead manager track record', () => {
  it('writes the sentence figures for the one lead manager, dated from the RHP on file', async () => {
    expect(await persist(SENTENCE)).toEqual([
      { brlmName: HELD, asOfDate: '2026-12-15', issues3y: 73, closedBelowIssuePrice: 21, sourceIpoId: IPO_ID },
    ]);
  });

  it('names a sole table row from the IPO lead manager when the OCR misread the name', async () => {
    const rows = await persist({
      ...SENTENCE,
      rhp_filing_date: '2026-12-14',
      brlm_track_record: [{ brlm: 'IFL Capital Services Limited', issues_3y: 73, closed_below: 21 }],
    });
    expect(rows.map((r) => [r.brlmName, r.asOfDate])).toEqual([[HELD, '2026-12-14']]);
  });

  it('writes nothing from the sentence when the IPO has two lead managers', async () => {
    expect(await persist(SENTENCE, { leadManagers: [HELD, 'Axis Capital Limited'] })).toEqual([]);
  });

  it('writes nothing from a sentence that does not name one manager', async () => {
    expect(await persist({ ...SENTENCE, brlm_sole_manager_sentence: null })).toEqual([]);
  });

  it('writes nothing when the advert names a different lead manager than the IPO holds', async () => {
    expect(await persist({ ...SENTENCE, lead_managers: ['Axis Capital Limited'] }, { leadManagers: [HELD] })).toEqual([]);
  });

  it('stays blank with no date on any document', async () => {
    expect(await persist(SENTENCE, { rhpDate: null })).toEqual([]);
  });
});
