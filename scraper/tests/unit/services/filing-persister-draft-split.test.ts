// E-draft-split-outlives-final: once a final offer document has been read, a draft's reservation split is never shown.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { clearMock } = vi.hoisted(() => ({ clearMock: vi.fn(async () => ({ cleared: [], kept: [] })) }));
vi.mock('../../../src/services/data-persister.js', () => ({ upsertIPO: vi.fn(async () => 'ipo-id') }));
vi.mock('../../../src/services/final-refusal-clear.js', () => ({ clearDraftValuesFinalRefused: clearMock }));
vi.mock('../../../src/utils/logger.js', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import { persistFilingExtraction, type FilingExtraction, type FilingPersisterDeps } from '../../../src/services/filing-persister';

const IPO_ID = '0b7e81cd-3426-4376-9bc8-1b3b07fa9a93';
type Doc = 'DRHP' | 'RHP' | 'PROSPECTUS' | 'PRICE_BAND_AD';

const value = (v: unknown) => ({ value: v, page: 2, state: 'VALUE', check: { name: 'allocation_sums_and_qib_floor', passed: true } });
const missed = { value: null, page: null, state: 'MISSED', check: { name: 'not_extractable', passed: true, detail: 'qib_pct_ambiguous' } };
const split = (q: number, n: number, r: number) => ({ qib_pct: value(q), nii_pct: value(n), retail_pct: value(r) });
const unread = { qib_pct: missed, nii_pct: missed, retail_pct: missed };

function makeDeps(finalRead: boolean) {
  const detailsUpsert = vi.fn(async () => undefined);
  const deps = {
    ipoRepository: {
      findById: vi.fn(async () => ({
        id: IPO_ID, companyName: 'Zzq Testco Limited', slug: 'zzq-testco', segment: 'SME', offeringType: 'IPO',
        status: 'UPCOMING', listingExchanges: ['NSE'], openDate: null, closeDate: null, registrar: null, leadManagers: [],
      })),
    },
    financialStatements: { upsertStatement: vi.fn(), deleteStatementFigures: vi.fn(async () => 0), listByIpo: vi.fn(async () => []) },
    ipoValuation: { upsertValuation: vi.fn() },
    promoters: { replacePromoters: vi.fn(), replaceAcquisitionRanges: vi.fn() },
    intermediaries: { replaceByRole: vi.fn() },
    brlmTrackRecord: { upsert: vi.fn() },
    peerCompanies: { replaceForIpo: vi.fn(), removeDraftDocumentRows: vi.fn() },
    financialData: { upsert: vi.fn() },
    fieldSources: { findByField: vi.fn(async () => null), trackFieldUpdate: vi.fn() },
    ipoDetailsWriter: { upsert: detailsUpsert },
    ocrPrecedence: {
      textReceipts: vi.fn(async () => []), documentRef: vi.fn(async () => null), storedDetails: vi.fn(async () => null),
      finalDocumentRead: vi.fn(async () => finalRead), tableReceipts: vi.fn(async () => []), corrigendumOnFile: vi.fn(async () => false),
    },
    rereadAnswerDb: {},
  } as unknown as FilingPersisterDeps;
  return { deps, detailsUpsert };
}

const persist = async (docType: Doc, fields: Record<string, unknown>, finalRead = false) => {
  const s = makeDeps(finalRead);
  const x = { doc_type: docType, source_doc: 'x.pdf', pages: 3, extraction_status: 'OK', unit: 'millions', fiscal_years: [], fields };
  await persistFilingExtraction(IPO_ID, x as unknown as FilingExtraction, { docType, documentId: `${docType}-1`, apply: true }, s.deps);
  const writtenSplits = s.detailsUpsert.mock.calls
    .map((c) => ((c as unknown[])[1] as Record<string, unknown>).allocationPct)
    .filter((v) => v !== undefined);
  const unreadArg = (clearMock.mock.calls.at(-1) as unknown as [unknown, { unread?: ReadonlySet<string> }] | undefined)?.[1].unread;
  return { writtenSplits, unreadSent: [...(unreadArg ?? [])] };
};

beforeEach(() => clearMock.mockClear());

describe('the reservation split of a draft and the final document', () => {
  it('a draft read after the final document writes no split', async () => {
    expect((await persist('DRHP', split(50, 15, 35), true)).writtenSplits).toEqual([]);
  });

  it('a draft writes its split while no final document has been read', async () => {
    expect((await persist('DRHP', split(50, 15, 35))).writtenSplits).toEqual([{ qib: 50, nii: 15, retail: 35 }]);
  });

  it.each(['RHP', 'PROSPECTUS'] as const)('a read %s whose split could not be read reports it unread', async (docType) => {
    expect((await persist(docType, unread)).unreadSent).toEqual(['ipo_details.allocationPct']);
  });

  it('a final document that prints a split writes it and reports nothing unread', async () => {
    expect(await persist('RHP', split(1, 29, 70))).toEqual({ writtenSplits: [{ qib: 1, nii: 29, retail: 70 }], unreadSent: [] });
  });

  it('a final document the reader never asked for a split reports nothing unread', async () => {
    expect((await persist('RHP', {})).unreadSent).toEqual([]);
  });
});
