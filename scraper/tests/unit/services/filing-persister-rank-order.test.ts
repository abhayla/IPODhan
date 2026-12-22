/**
 * Source order switch (D26-D30, D63): ipo_details is written by the document path without the merge step, so an
 * exchange value that outranks the document has to be kept here.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SEED_RANK_RULES } from '@ipodhan/shared/write-path';

vi.mock('../../../src/services/data-persister.js', () => ({ upsertIPO: vi.fn(async () => 'ipo-id') }));
vi.mock('../../../src/utils/logger.js', () => {
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  return { logger, default: logger };
});

import { persistFilingExtraction, type FilingExtraction, type FilingPersisterDeps } from '../../../src/services/filing-persister';

const IPO_ID = 'a2a0f3c6-0f2e-4b9a-9f0c-1d2e3f4a5b6c';

const extraction: FilingExtraction = {
  doc_type: 'RHP',
  source_doc: 'rhp.pdf',
  pages: 3,
  extraction_status: 'OK',
  unit: 'lakhs',
  fiscal_years: [2026, 2025, 2024],
  fields: { face_value: { value: 1, page: 1, check: { name: 'face_value_check', passed: true } } },
};

async function faceValueWritten(): Promise<unknown> {
  const upsert = vi.fn(async () => undefined);
  const deps = {
    ipoRepository: {
      findById: vi.fn(async () => ({ id: IPO_ID, companyName: 'Integris Limited', slug: 'integris', segment: 'SME', offeringType: 'IPO', status: 'OPEN', listingExchanges: ['BSE'] })),
    },
    financialStatements: { upsert: vi.fn(async (r: unknown) => r), listByIpo: vi.fn(async () => []) },
    ipoValuation: { upsert: vi.fn(async (r: unknown) => r) },
    promoters: { replacePromoters: vi.fn(async () => []), replaceAcquisitionRanges: vi.fn(async () => []) },
    intermediaries: { replaceForIpo: vi.fn(async () => []) },
    brlmTrackRecord: { upsert: vi.fn(async (r: unknown) => r) },
    peerCompanies: { replaceForIpo: vi.fn(async () => []) },
    financialData: { upsert: vi.fn(async (r: unknown) => r) },
    fieldSources: {
      findByField: vi.fn(async (_id: string, table: string, field: string) => (table === 'ipo_details' && field === 'faceValue' ? { source: 'BSE', previousValue: '10' } : null)),
      trackFieldUpdate: vi.fn(async () => ({})),
    },
    ipoDetailsWriter: { upsert },
    rankOrderDeps: {
      loadContext: async () => ({ segment: 'SME' as const, listingExchanges: ['BSE'], designatedExchange: null, bookBuilt: true }),
      loadRules: async () => SEED_RANK_RULES,
    },
  } as unknown as FilingPersisterDeps;
  await persistFilingExtraction(IPO_ID, extraction, { docType: 'RHP', apply: true }, deps);
  return (upsert.mock.calls[0]?.[1] as Record<string, unknown> | undefined)?.faceValue;
}

describe('filing-persister: ipo_details under the source order', () => {
  afterEach(() => {
    delete process.env.ENABLE_RANK_TABLE_ORDER;
    delete process.env.ENABLE_RANK_ORDER_DOCUMENT_HOLD;
  });

  it('writes the document value while the switch is off', async () => {
    expect(await faceValueWritten()).toBe('1');
  });

  // Integris: BSE states face value 10, the RHP says 1. The hold shows the RHP's figure, whichever came first (OD-263).
  it('lets the RHP take a held field back from the exchange when on', async () => {
    process.env.ENABLE_RANK_TABLE_ORDER = 'on';
    expect(await faceValueWritten()).toBe('1');
  });

  it('keeps the exchange value that outranks the document when on and the hold is off', async () => {
    process.env.ENABLE_RANK_TABLE_ORDER = 'on';
    process.env.ENABLE_RANK_ORDER_DOCUMENT_HOLD = 'false';
    expect(await faceValueWritten()).toBeUndefined();
  });
});
