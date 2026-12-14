/**
 * OD-212 (A16 rule 2, amends OD-97(b)): a lone fresh or OFS leg read only by OCR that is not the whole issue is held
 * back; the pair is refilled from the reference. The real persister and the pure reconcile function.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.hoisted(() => {
  process.env.ENABLE_OCR_LONE_LEG_HOLD = 'true';
});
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
  reconcileFreshAndOfs,
  type FilingExtraction,
  type FilingPersisterDeps,
} from '../../../src/services/filing-persister';

const IPO_ID = 'b7c1d2e3-4f50-4a61-9c72-8d93ea04b5f6';
const CR = 10_000_000;

/** An RHP-shaped extraction; every value carries a PASSED check. */
function extraction(values: Record<string, unknown>, ocr = false): FilingExtraction {
  const fields: FilingExtraction['fields'] = {};
  for (const [k, v] of Object.entries(values)) {
    if (v === undefined) continue;
    fields[k] = { value: v, page: 1, check: { name: `${k}_check`, passed: true } };
  }
  return {
    doc_type: 'RHP',
    source_doc: 'rhp_fixture.pdf',
    pages: 4,
    extraction_status: 'OK',
    unit: 'crore',
    fiscal_years: [2026, 2025, 2024],
    fields,
    ...(ocr ? { ocr_pages: [1] } : { ocr_pages: [] }),
  } as FilingExtraction;
}

function makeDeps(storedIssueSize: string | null): {
  deps: FilingPersisterDeps;
  detailsUpsert: ReturnType<typeof vi.fn>;
  valuationUpsert: ReturnType<typeof vi.fn>;
} {
  const detailsUpsert = vi.fn(async () => undefined);
  const valuationUpsert = vi.fn(async (r: unknown) => r);
  const deps = {
    ipoRepository: {
      findById: vi.fn(async () => ({
        id: IPO_ID,
        companyName: 'Reconciliation Fixture Limited',
        slug: 'reconciliation-fixture-ltd',
        segment: 'MAINBOARD',
        offeringType: 'IPO',
        status: 'UPCOMING',
        listingExchanges: ['NSE'],
        issueSize: storedIssueSize,
      })),
    },
    financialStatements: {
      upsert: vi.fn(async (r: unknown) => r),
      listByIpo: vi.fn(async () => []),
    },
    ipoValuation: { upsert: valuationUpsert },
    promoters: {
      replacePromoters: vi.fn(async () => []),
      replaceAcquisitionRanges: vi.fn(async () => []),
    },
    intermediaries: { replaceForIpo: vi.fn(async () => []) },
    brlmTrackRecord: { upsert: vi.fn(async (r: unknown) => r) },
    peerCompanies: { replaceForIpo: vi.fn(async () => []) },
    financialData: { upsert: vi.fn(async (r: unknown) => r) },
    fieldSources: {
      findByField: vi.fn(async () => null),
      trackFieldUpdate: vi.fn(async () => ({})),
    },
    ipoDetailsWriter: { upsert: detailsUpsert },
  } as unknown as FilingPersisterDeps;
  return { deps, detailsUpsert, valuationUpsert };
}

async function run(values: Record<string, unknown>, storedIssueSize: string | null, ocr: boolean) {
  const { deps, detailsUpsert, valuationUpsert } = makeDeps(storedIssueSize);
  const summary = await persistFilingExtraction(
    IPO_ID,
    extraction(values, ocr),
    { docType: 'RHP', apply: true },
    deps
  );
  const details = (detailsUpsert.mock.calls[0]?.[1] ?? {}) as Record<string, unknown>;
  const scraped = (upsertIPOMock.mock.calls[0]?.[1] ?? {}) as Record<string, unknown>;
  const valuation = (valuationUpsert.mock.calls[0]?.[0] ?? {}) as Record<string, unknown>;
  return { summary, details, scraped, valuation };
}

/** Kanohar's real shape: 11,957,915 OFS shares at a Rs 632 cap. */
const KANOHAR_OFS_SHARES = 11_957_915;
const KANOHAR_CAP = 632;
const KANOHAR_OFS_CR = (KANOHAR_OFS_SHARES * KANOHAR_CAP) / CR; // 755.740228
const KANOHAR_TOTAL_RUPEES = String((300 + KANOHAR_OFS_CR) * CR); // 1055.740228 cr

beforeEach(() => {
  upsertIPOMock.mockClear();
  loggerMocks.warn.mockClear();
  loggerMocks.info.mockClear();
});


beforeEach(() => {
  vi.clearAllMocks();
});

const TOTAL = String(646.37 * CR);

describe('OD-212 persister: an OCR-read lone leg below the whole issue is held', () => {
  // Travelstack on staging: OFS 462.65 Cr read by OCR from a price band advert, issue 646.37 Cr, real OFS 447.66 Cr, F-248.
  it('holds an OCR lone OFS leg below the total and logs why', async () => {
    const { details, summary } = await run({ ofs_amount_at_cap: 462.65, price_band_floor: 100, price_band_cap: 110 }, TOTAL, true);
    expect(details.ofsIssue).toBeUndefined();
    expect(summary.skipped_failed_check.some((r) => r.includes('OD-212'))).toBe(true);
    expect(loggerMocks.warn).toHaveBeenCalledWith(expect.objectContaining({ reconciled: false, kind: 'ocr_lone_leg' }), expect.any(String));
  });
  it('holds an OCR lone fresh leg below the total', async () => {
    const { details } = await run({ fresh_issue_amount: 300, price_band_floor: 100, price_band_cap: 110 }, TOTAL, true);
    expect(details.freshIssue).toBeUndefined();
  });
  it('writes a TEXT-read lone leg as before (OD-97(b): the mark must be known OCR)', async () => {
    const { details } = await run({ ofs_amount_at_cap: 152.25, price_band_floor: 100, price_band_cap: 110 }, TOTAL, false);
    expect(details.ofsIssue).toBeDefined();
  });
  it('writes an OCR lone leg that is the whole issue (an all-OFS issue)', async () => {
    const { details } = await run({ ofs_amount_at_cap: 646.37, price_band_floor: 100, price_band_cap: 110 }, TOTAL, true);
    expect(details.ofsIssue).toBeDefined();
  });
  it('holds an OCR lone fresh leg even when ofs_shares is present but no price cap resolves the OFS (W3)', async () => {
    const { details } = await run({ fresh_issue_amount: 300, ofs_shares: 1000, price_band_floor: 100 }, TOTAL, true);
    expect(details.freshIssue).toBeUndefined();
  });
  it('with no stored or printed total there is nothing to compare: written', async () => {
    const { details } = await run({ ofs_amount_at_cap: 152.25, price_band_floor: 100, price_band_cap: 110 }, null, true);
    expect(details.ofsIssue).toBeDefined();
  });
});

describe('OD-212 pure function', () => {
  const base = { freshRupees: null, ofsRupeesDirect: 100, ofsSharesAtCap: null, priceCap: null, storedTotalRupees: 1000, statedTotalRupees: null };
  it('holds only when the flag input is set', () => {
    expect(reconcileFreshAndOfs({ ...base, holdOcrLoneLeg: true, ocrLegs: { fresh: false, ofs: true } }).kind).toBe('ocr_lone_leg');
    expect(reconcileFreshAndOfs({ ...base, holdOcrLoneLeg: false, ocrLegs: { fresh: false, ofs: true } }).kind).toBe('ok');
    expect(reconcileFreshAndOfs({ ...base, holdOcrLoneLeg: true, ocrLegs: { fresh: false, ofs: false } }).kind).toBe('ok');
    expect(reconcileFreshAndOfs(base).kind).toBe('ok');
  });
  it('a leg near either known base is the whole issue: kept', () => {
    expect(reconcileFreshAndOfs({ ...base, ofsRupeesDirect: 1003, holdOcrLoneLeg: true, ocrLegs: { fresh: false, ofs: true } }).kind).toBe('ok');
  });
});
