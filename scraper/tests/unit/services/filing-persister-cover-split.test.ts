/**
 * D75 (row E-sme-split-from-docs): a cover that prints share counts but no rupee legs still gives a fresh
 * issue / offer for sale split, stored only when (fresh + offer for sale) x price is the issue size.
 *
 * Counts and prices are the real covers in tests/fixtures/cover-split (Neptune Holidays RHP, Conceptia
 * Technologies RHP, Meta Tech Ventures prospectus); issue sizes are the stored production values.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../../src/services/data-persister.js', () => ({ upsertIPO: vi.fn(async () => 'ipo-id') }));
vi.mock('../../../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import {
  persistFilingExtraction,
  type FilingExtraction,
  type FilingPersisterDeps,
} from '../../../src/services/filing-persister';

function extraction(fresh: number | null, ofs: number | null, extra: Record<string, unknown> = {}): FilingExtraction {
  const values: Record<string, unknown> = {
    headline_source: 'PROSPECTUS_COVER',
    issue_price_type: 'BOOK_BUILDING',
    cover_fresh_shares: fresh,
    cover_ofs_shares: ofs,
    ...extra,
  };
  const fields: FilingExtraction['fields'] = {};
  for (const [k, v] of Object.entries(values)) {
    fields[k] = { value: v, page: 0, check: { name: `${k}_check`, passed: true } };
  }
  return {
    doc_type: 'RHP', source_doc: 'rhp.pdf', pages: 3, extraction_status: 'OK', unit: 'lakhs',
    fiscal_years: [2026, 2025, 2024], fields,
  };
}

async function details(
  ex: FilingExtraction,
  row: { issueSize: string | null; priceRangeMax: number | null }
): Promise<Record<string, unknown>> {
  const upsert = vi.fn(async () => undefined);
  const deps = {
    ipoRepository: {
      findById: vi.fn(async () => ({
        id: 'i', companyName: 'X Limited', slug: 'x', segment: 'SME', offeringType: 'IPO', status: 'UPCOMING',
        listingExchanges: ['BSE'], ...row,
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
  } as unknown as FilingPersisterDeps;
  await persistFilingExtraction('i', ex, { docType: 'RHP', apply: true }, deps);
  return (upsert.mock.calls[0]?.[1] ?? {}) as Record<string, unknown>;
}

describe('filing-persister — fresh / offer for sale split from cover share counts', () => {
  beforeEach(() => vi.clearAllMocks());

  it('stores both legs at the stored cap when they add up to the issue size', async () => {
    const d = await details(extraction(3705600, 902400), { issueSize: '331800000.00', priceRangeMax: 72 });
    expect(d.freshIssue).toBe('266803200');
    expect(d.ofsIssue).toBe('64972800');
  });

  it('stores an all-fresh split with a zero offer for sale', async () => {
    const d = await details(extraction(2601600, 0), { issueSize: '210700000.00', priceRangeMax: 81 });
    expect(d.freshIssue).toBe('210729600');
    expect(d.ofsIssue).toBe('0');
  });

  it('uses the price the document prints when it prints one', async () => {
    const ex = extraction(1681600, 419200, { price_band_floor: 77, price_band_cap: 77, issue_price_type: 'FIXED_PRICE' });
    const d = await details(ex, { issueSize: '161800000.00', priceRangeMax: null });
    expect(d.freshIssue).toBe('129483200');
    expect(d.ofsIssue).toBe('32278400');
  });

  it.each([
    ['the parts do not add up to the issue size', { issueSize: '400000000.00', priceRangeMax: 72 }],
    ['no price is known', { issueSize: '331800000.00', priceRangeMax: null }],
    ['no issue size is known', { issueSize: null, priceRangeMax: 72 }],
  ])('stores neither leg when %s', async (_why, row) => {
    const d = await details(extraction(3705600, 902400), row);
    expect(d).not.toHaveProperty('freshIssue');
    expect(d).not.toHaveProperty('ofsIssue');
  });

  it('stores neither leg when only one count was read', async () => {
    const d = await details(extraction(3705600, null), { issueSize: '266800000.00', priceRangeMax: 72 });
    expect(d).not.toHaveProperty('freshIssue');
  });
});
