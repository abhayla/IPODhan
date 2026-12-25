/**
 * E-bid-window-labels: a newspaper scan gives only some bid window rows, and the shorter list replaced
 * the stored one (Supreet 8 to 6, Oswal 7 to 1). Stored rows are production's on 25 Dec 2026; the reads
 * are the reader's output on the two companies' price band adverts.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../src/services/data-persister.js', () => ({ upsertIPO: vi.fn(async () => 'ipo-id') }));
vi.mock('../../../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { persistFilingExtraction, type FilingExtraction, type FilingPersisterDeps } from '../../../src/services/filing-persister';
import fixture from '../../fixtures/bid-windows-reread-2026-12-25.json';

const IPO_ID = '809bb20e-a1ad-44e9-9e94-6ebfa972453a';

async function run(read: unknown[], storedDetails: () => Promise<Record<string, unknown> | null>) {
  const upsert = vi.fn(async (_id: string, _values: Record<string, unknown>) => undefined);
  const deps = {
    ipoRepository: {
      findById: vi.fn(async () => ({
        id: IPO_ID,
        companyName: 'Supreet Chemicals Limited',
        slug: 'supreet-chemicals',
        segment: 'SME',
        offeringType: 'IPO',
        status: 'UPCOMING',
        listingExchanges: ['NSE'],
      })),
    },
    financialStatements: { upsert: vi.fn(async (r: unknown) => r), listByIpo: vi.fn(async () => []) },
    ipoValuation: { upsert: vi.fn(async (r: unknown) => r) },
    promoters: { replacePromoters: vi.fn(async () => []), replaceAcquisitionRanges: vi.fn(async () => []) },
    intermediaries: { replaceForIpo: vi.fn(async () => []) },
    brlmTrackRecord: { upsert: vi.fn(async (r: unknown) => r) },
    peerCompanies: { replaceForIpo: vi.fn(async () => []) },
    financialData: { upsert: vi.fn(async (r: unknown) => r) },
    fieldSources: { findByField: vi.fn(async () => null), trackFieldUpdate: vi.fn(async () => ({})) },
    ipoDetailsWriter: { upsert },
    ocrPrecedence: { storedDetails, documentRef: async () => null, textReceipts: async () => [] },
  } as unknown as FilingPersisterDeps;
  const extraction = {
    doc_type: 'PRICE_BAND_AD',
    source_doc: 'ad.pdf',
    pages: 5,
    extraction_status: 'OK',
    unit: null,
    fiscal_years: [],
    fields: {
      bid_windows: { value: read, page: 3, check: { name: 'bid_window_rows_bounded', passed: true }, state: 'VALUE' },
    },
  } as unknown as FilingExtraction;
  await persistFilingExtraction(IPO_ID, extraction, { docType: 'PRICE_BAND_AD', apply: true }, deps);
  return upsert.mock.calls[0]?.[1]?.bidWindows;
}

const stored = (bidWindows: unknown) => async () => ({ bidWindows });

describe('filing-persister: a re-read never leaves fewer bid window rows', () => {
  it('keeps Supreet\'s 8 stored rows when the advert read gives 6', async () => {
    expect(fixture['supreet-chemicals']).toHaveLength(8);
    expect(fixture.supreetAdvertRead).toHaveLength(6);
    expect(await run(fixture.supreetAdvertRead, stored(fixture['supreet-chemicals']))).toBeUndefined();
  });

  it('keeps Oswal\'s 7 stored rows when the advert read gives 1', async () => {
    expect(await run(fixture.oswalAdvertRead, stored(fixture['oswal-cables']))).toBeUndefined();
  });

  it('writes the read when nothing is stored', async () => {
    expect(await run(fixture.supreetAdvertRead, stored(null))).toHaveLength(6);
  });

  it('writes a read with as many rows as are stored, or more', async () => {
    expect(await run(fixture.supreetAdvertRead, stored(fixture.supreetAdvertRead))).toHaveLength(6);
    expect(await run(fixture.supreetAdvertRead, stored(fixture.oswalAdvertRead))).toHaveLength(6);
  });

  it('does not write when the stored row cannot be read', async () => {
    const unreadable = async () => {
      throw new Error('connection lost');
    };
    expect(await run(fixture.supreetAdvertRead, unreadable)).toBeUndefined();
  });

  it('replaces a longer garbled list with a clean shorter read that has every stored closing time', async () => {
    const garbled = [...fixture['oswal-cables'], fixture['oswal-cables'][1]];
    expect(garbled).toHaveLength(8);
    expect(await run(fixture.oswalRhpRead, stored(garbled))).toEqual(fixture.oswalRhpRead);
  });

  it('keeps the stored list when the read lacks one of its closing times', async () => {
    const noOnePm = fixture.oswalRhpRead.filter((r) => !r.window.includes('1.00 p.m'));
    const read = [...noOnePm, noOnePm[0]];
    expect(await run(read, stored(fixture['oswal-cables']))).toBeUndefined();
  });
});
