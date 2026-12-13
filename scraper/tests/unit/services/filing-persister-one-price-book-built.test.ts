/**
 * T-308 on the document path: a book-built document that prints ONE price states its offer price, not a band.
 *
 * Real case, production 2026-12-14 00:07 IST: mehta-hitech-industries-ltd, band 225 to 240. Its final
 * prospectus prints the offer price 240; the cover reader emitted it as floor and cap, the receipt said the
 * prospectus states floor 240, and the field walk wrote the floor alone, collapsing the band to 240 and 240.
 * The class is every book-built IPO once its final prospectus is read.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { upsertIPOMock } = vi.hoisted(() => ({ upsertIPOMock: vi.fn(async () => 'ipo-id') }));
const loggerMocks = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
}));
vi.mock('../../../src/services/data-persister.js', () => ({ upsertIPO: upsertIPOMock }));
vi.mock('../../../src/utils/logger.js', () => ({ default: loggerMocks }));

import {
  persistFilingExtraction,
  type FilingExtraction,
  type FilingPersisterDeps,
} from '../../../src/services/filing-persister';

const IPO_ID = 'a2a0f3c6-0f2e-4b9a-9f0c-1d2e3f4a5b6d';

function extraction(overrides: Record<string, unknown> = {}): FilingExtraction {
  const values: Record<string, unknown> = {
    headline_source: 'PROSPECTUS_COVER',
    issue_price_type: 'BOOK_BUILDING',
    price_band_floor: 240,
    price_band_cap: 240,
    face_value: 10,
    lot_size: 60,
    ...overrides,
  };
  const fields: FilingExtraction['fields'] = {};
  for (const [k, v] of Object.entries(values)) {
    if (v === undefined) continue;
    fields[k] = { value: v, page: 0, check: { name: `${k}_check`, passed: true } };
  }
  return {
    doc_type: 'PROSPECTUS',
    source_doc: 'prospectus_mehta_shape.pdf',
    pages: 3,
    extraction_status: 'OK',
    unit: 'lakhs',
    fiscal_years: [2026, 2025, 2024],
    fields,
  };
}

function makeDeps(): { deps: FilingPersisterDeps; detailsUpsert: ReturnType<typeof vi.fn> } {
  const detailsUpsert = vi.fn(async () => undefined);
  const findByField = vi.fn(async () => null);

  const deps = {
    ipoRepository: {
      findById: vi.fn(async () => ({
        id: IPO_ID,
        companyName: 'Kanohar-Shape Limited',
        slug: 'kanohar-shape-ltd',
        segment: 'MAINBOARD',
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
    fieldSources: { findByField, trackFieldUpdate: vi.fn(async () => ({})) },
    ipoDetailsWriter: { upsert: detailsUpsert },
  } as unknown as FilingPersisterDeps;

  return { deps, detailsUpsert };
}

async function run(overrides: Record<string, unknown> = {}) {
  const { deps } = makeDeps();
  const result = await persistFilingExtraction(IPO_ID, extraction(overrides), { docType: 'PROSPECTUS', apply: true }, deps);
  const scraped = (upsertIPOMock.mock.calls[0]?.[1] ?? {}) as Record<string, unknown>;
  const receipts = ((result as any).receipt_fields ?? []) as Array<{ tableName: string; fieldName: string }>;
  return { scraped, receipts };
}

describe('filing-persister: one price on a book-built document is not a band (T-308)', () => {
  beforeEach(() => {
    upsertIPOMock.mockClear();
    loggerMocks.warn.mockClear();
  });

  it('book-built cover, one price: neither end is written or receipted', async () => {
    const { scraped, receipts } = await run();
    expect(scraped.priceRangeMin).toBeUndefined();
    expect(scraped.priceRangeMax).toBeUndefined();
    expect(receipts.filter((r) => r.fieldName.startsWith('priceRange'))).toEqual([]);
    expect(receipts.some((r) => r.fieldName === 'lotSize')).toBe(true);
    expect(scraped.lotSize).toBe(60);
  });

  it('no cover wording but a book-building regulation cited, one price: not written', async () => {
    const { scraped } = await run({ issue_price_type: undefined, book_building_regulation: '6(1)' });
    expect(scraped.priceRangeMin).toBeUndefined();
    expect(scraped.priceRangeMax).toBeUndefined();
  });

  it('fixed-price cover, one price: floor and cap are both that price', async () => {
    const { scraped } = await run({ issue_price_type: 'FIXED_PRICE' });
    expect(scraped.priceRangeMin).toBe(240);
    expect(scraped.priceRangeMax).toBe(240);
  });

  it('book-built cover, a real band: written as before', async () => {
    const { scraped } = await run({ price_band_floor: 225 });
    expect(scraped.priceRangeMin).toBe(225);
    expect(scraped.priceRangeMax).toBe(240);
  });

  it('no process signal at all, one price: written as before (W-143 reads it as fixed price)', async () => {
    const { scraped } = await run({ issue_price_type: undefined });
    expect(scraped.priceRangeMin).toBe(240);
    expect(scraped.priceRangeMax).toBe(240);
  });
});
