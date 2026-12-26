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
  row: { issueSize: string | null; priceRangeMax: number | null },
  storedDiscount: string | null = null,
  prior: unknown = null,
  track: () => Promise<unknown> = vi.fn(async () => ({})),
  receipts: string[] = [],
  docType: 'RHP' | 'PRICE_BAND_AD' = 'RHP'
): Promise<Record<string, unknown>> {
  const upsert = vi.fn(async () => undefined);
  const chain = { from: () => chain, where: () => chain, limit: async () => [{ discount: storedDiscount }] };
  const deps = {
    ipoRepository: {
      db: { select: () => chain },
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
    fieldSources: { findByField: vi.fn(async () => prior), trackFieldUpdate: track },
    ipoDetailsWriter: { upsert },
    shareFactSwitches: { employeeDiscount: true },
  } as unknown as FilingPersisterDeps;
  const summary = await persistFilingExtraction('i', ex, { docType, apply: true }, deps);
  receipts.push(...(summary.receipt_fields ?? []).filter((f) => f.tableName === 'ipo_details').map((f) => f.fieldName));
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

  // E-fresh-issue-discount-shriram: shares x price ignores an employee discount.
  // Shriram Food (RHP cover counts, advert prints fresh 12,079 lakhs) and Svatantra Microfin (13,650 million).
  it.each([
    ['Shriram Food', 21200000, 5200000, '1504300000.00', 57, '5.00'],
    ['Svatantra Microfin', 124200909, 68181816, '21150000000.00', 110, '10.00'],
  ])('%s: with a stored discount and both legs, computes neither leg', async (_n, f, o, issueSize, cap, discount) => {
    const d = await details(extraction(f, o), { issueSize, priceRangeMax: cap }, discount);
    expect(d).not.toHaveProperty('freshIssue');
    expect(d).not.toHaveProperty('ofsIssue');
  });

  it('honours a discount the document itself states', async () => {
    const d = await details(extraction(21200000, 5200000, { employee_discount: 5 }), { issueSize: '1504300000.00', priceRangeMax: 57 });
    expect(d).not.toHaveProperty('freshIssue');
    expect(d).not.toHaveProperty('ofsIssue');
  });

  it('keeps shares x price when there is no discount (Shriram numbers)', async () => {
    const d = await details(extraction(21200000, 5200000), { issueSize: '1504300000.00', priceRangeMax: 57 }, null);
    expect(d.freshIssue).toBe('1208400000');
    expect(d.ofsIssue).toBe('296400000');
  });

  it.each([
    ['fresh', 1000000, 0, 'freshIssue', 'ofsIssue'],
    ['offer for sale', 0, 1000000, 'ofsIssue', 'freshIssue'],
  ])('with a discount and only a %s leg, that leg is the printed issue size', async (_l, f, o, whole, nil) => {
    const d = await details(extraction(f, o), { issueSize: '99900000.00', priceRangeMax: 100 }, '10.00');
    expect(d[whole]).toBe('99900000');
    expect(d[nil]).toBe('0');
  });

  it('does not write an offer for sale worked out from its share count when there is a discount', async () => {
    const d = await details(extraction(null, null, { ofs_shares: 5200000 }), { issueSize: '1504300000.00', priceRangeMax: 57 }, '5.00');
    expect(d).not.toHaveProperty('ofsIssue');
  });

  it('takes the total the document prints over the stored size for a single discounted leg', async () => {
    const d = await details(extraction(1000000, 0, { total_offer_amount_at_cap: 995 }), { issueSize: '99900000.00', priceRangeMax: 100 }, '10.00');
    expect(d.freshIssue).toBe('99500000');
  });

  it('writes no leg when the only size is shares x price and there is a discount', async () => {
    const d = await details(extraction(1000000, 0), { issueSize: '100000000.00', priceRangeMax: 100 }, '10.00');
    expect(d).not.toHaveProperty('freshIssue');
    expect(d).not.toHaveProperty('ofsIssue');
  });

  it('never replaces the amounts a prospectus stated with worked-out ones from the RHP', async () => {
    const prior = { source: 'DRHP', dataLineage: { docType: 'PROSPECTUS', documentId: 'p1' } };
    const d = await details(extraction(3705600, 902400), { issueSize: '331800000.00', priceRangeMax: 72 }, null, prior);
    expect(d).not.toHaveProperty('freshIssue');
    expect(d).not.toHaveProperty('ofsIssue');
  });
});

// Row E-discount-known-late: an RHP can print the employee discount as [●] and announce it later.
describe('filing-persister — an employee portion whose discount is not known yet', () => {
  beforeEach(() => vi.clearAllMocks());
  const row = { issueSize: '1504300000.00', priceRangeMax: 57 };

  it('computes neither leg', async () => {
    const d = await details(extraction(21200000, 5200000, { rsv_employee: 100000 }), row);
    expect(d).not.toHaveProperty('freshIssue');
    expect(d).not.toHaveProperty('ofsIssue');
  });

  it('records that the amounts it worked out were worked out', async () => {
    const track = vi.fn(async () => ({}));
    await details(extraction(21200000, 5200000), row, null, null, track);
    const marks = (track.mock.calls as unknown as Array<[{ fieldName: string; dataLineage: { workedOut?: boolean } }]>)
      .filter(([c]) => c.fieldName === 'freshIssue' || c.fieldName === 'ofsIssue')
      .map(([c]) => c.dataLineage.workedOut);
    expect(marks).toEqual([true, true]);
  });

  it('records no document receipt for an amount it worked out, so nothing can write it back', async () => {
    const receipts: string[] = [];
    await details(extraction(21200000, 5200000), row, null, null, undefined, receipts);
    expect(receipts).not.toContain('freshIssue');
    expect(receipts).not.toContain('ofsIssue');
  });

  it('computes both once the discount is stored as none', async () => {
    const d = await details(extraction(21200000, 5200000, { rsv_employee: 100000 }), row, '0.00');
    expect(d.freshIssue).toBe('1208400000');
  });

  it('computes neither leg when the advert prints no discount but a discount is stored', async () => {
    const d = await details(extraction(21200000, 5200000, { employee_discount: 0 }), row, '5.00');
    expect(d).not.toHaveProperty('freshIssue');
    expect(d).not.toHaveProperty('ofsIssue');
  });

  it('stores the discount a price band advert prints, read by OCR', async () => {
    const ex = extraction(null, null, {});
    ex.fields = { employee_discount: { value: 5, page: 0, quote: 'A DISCOUNT OF R 5 PER EQUITY SHARE', source_text: 'OCR', check: { passed: true } } } as never;
    const d = await details({ ...ex, doc_type: 'PRICE_BAND_AD' }, row, null, null, undefined, [], 'PRICE_BAND_AD');
    expect(Number(d.employeeDiscount)).toBe(5);
  });

  const advertDiscount = (value: number, extra: Record<string, unknown> = {}) => ({
    ...extraction(null, null), doc_type: 'PRICE_BAND_AD',
    fields: {
      employee_discount: { value, page: 0, quote: `A DISCOUNT OF ${value} PER EQUITY SHARE`, source_text: 'OCR', check: { passed: true } },
      ...extra,
    },
  }) as never;
  const unpriced = { issueSize: null, priceRangeMax: null };

  it("caps an advert's discount by the price the advert prints when none is stored", async () => {
    const band = { price_band_cap: { value: 57, page: 0, source_text: 'OCR', check: { passed: true } } };
    const d = await details(advertDiscount(3170, band), unpriced, null, null, undefined, [], 'PRICE_BAND_AD');
    expect(d).not.toHaveProperty('employeeDiscount');
  });

  it("leaves an advert's discount unknown when no price is known at all", async () => {
    const d = await details(advertDiscount(5), unpriced, null, null, undefined, [], 'PRICE_BAND_AD');
    expect(d).not.toHaveProperty('employeeDiscount');
  });
});
