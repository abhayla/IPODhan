// E-DOC-pr2: the saver checks the figures it is about to store against the second site's table.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
vi.mock('../../../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
import { persistFilingExtraction, type FilingPersisterDeps } from '../../../src/services/filing-persister.js';
import { FEATURE_FLAGS } from '../../../src/config/feature-flags.js';

const IPO_ID = '11111111-2222-3333-4444-555555555555';
const HTML = readFileSync(
  fileURLToPath(new URL('../../fixtures/chittorgarh/chittorgarh-oswal-cables-financials-2026-12-23.html', import.meta.url)),
  'utf8'
);
const URL_ = 'https://www.chittorgarh.com/ipo/oswal-cables-ipo/2677/';

// Oswal's draft figures (DRHP pdf page 133, ₹ million): the site's table carries the restated ones.
const DRHP = {
  unit: 'MILLION',
  fiscal_years: [2025, 2024],
  fields: {
    ebitda_by_fy: { value: { '2024': 394.8, '2025': 586.69 }, page: 132, check: { passed: true } },
    total_income_by_fy: { value: { '2024': 5044.6, '2025': 6389 }, page: 132, check: { passed: true } },
  },
} as never;

function run(
  o: { status?: string; verifierUrl?: string | null; fetch?: () => Promise<string>; open?: unknown[]; extraction?: unknown } = {}
) {
  const table = new Map<string, Record<string, unknown>>();
  const upsert = vi.fn(async (r: Record<string, unknown>) => {
    const key = `${r.fiscalYear}:${r.basis}`;
    table.set(key, { ...table.get(key), ...r });
    return r;
  });
  const fdStored: Record<string, unknown> = {};
  const fdUpsert = vi.fn(async (r: Record<string, unknown>) => Object.assign(fdStored, r));
  const recordFailure = vi.fn(async (r: unknown) => r);
  const markResolved = vi.fn(async () => 1);
  const fetch = vi.fn(o.fetch ?? (async () => HTML));
  const deps = {
    ipoRepository: {
      findById: vi.fn(async () => ({
        id: IPO_ID,
        companyName: 'Oswal Cables',
        status: o.status ?? 'UPCOMING',
        listingDate: o.listingDate ?? null,
        verifierUrl: o.verifierUrl === undefined ? URL_ : o.verifierUrl,
        registrar: null,
      })),
    },
    financialStatements: { upsert, listByIpo: vi.fn(async () => [...table.values()]) },
    ipoValuation: { upsert: vi.fn() },
    promoters: { replacePromoters: vi.fn(), replaceAcquisitionRanges: vi.fn() },
    riskFactors: { replaceForIpo: vi.fn() },
    intermediaries: { replaceForIpo: vi.fn() },
    brlmTrackRecord: { upsert: vi.fn() },
    peerCompanies: { replaceForIpo: vi.fn() },
    financialData: { upsert: fdUpsert },
    fieldSources: { findByField: vi.fn(async () => null), trackFieldUpdate: vi.fn() },
    ipoDetailsWriter: { upsert: vi.fn() },
    fieldExtractionFailures: { recordFailure, markResolved, findUnresolvedForIPO: vi.fn(async () => o.open ?? []) },
    secondSiteFetch: fetch,
  } as unknown as FilingPersisterDeps;
  const row = (fy: number) => table.get(`${fy}:RESTATED`)!;
  const recorded = (ruleId: string) =>
    recordFailure.mock.calls.map(([r]) => r as Record<string, unknown>).filter((r) => r.ruleId === ruleId);
  const done = persistFilingExtraction(IPO_ID, (o.extraction ?? DRHP) as never, { docType: 'DRHP', apply: true }, deps);
  return { done, row, recorded, fetch, recordFailure, markResolved, fdStored, fdUpsert, upsert };
}

describe('persistFilingExtraction: second-site cross-check', () => {
  const wasOn = FEATURE_FLAGS.ENABLE_SECOND_SITE_HOLD;
  afterEach(() => {
    (FEATURE_FLAGS as Record<string, unknown>).ENABLE_SECOND_SITE_HOLD = wasOn;
  });

  it('report only (default): the values are stored as read and each mismatch is listed with its page', async () => {
    const r = run();
    await r.done;
    expect(Number(r.row(2024).ebitda)).toBe(394.8);
    const m = r.recorded('SECOND_SITE_MISMATCH');
    expect(m.map((x) => [x.rowKey, x.fieldName, x.extractedValue])).toEqual([
      ['2024:RESTATED', 'ebitda', '39.48'],
      ['2025:RESTATED', 'ebitda', '58.67'],
    ]);
    expect(m[0].cause).toContain('vs second site 34.28');
    expect(m[0].cause).toContain('document page 133');
    expect(r.recorded('NEWER_DOCUMENT_MISSING')).toHaveLength(1);
  });

  it('switch on: only the mismatched values are stored blank', async () => {
    (FEATURE_FLAGS as Record<string, unknown>).ENABLE_SECOND_SITE_HOLD = true;
    const r = run();
    await r.done;
    expect(r.row(2024).ebitda).toBeNull();
    expect(Number(r.row(2024).totalIncome)).toBe(5044.6);
    expect(r.recorded('SECOND_SITE_MISMATCH')).toHaveLength(2);
  });

  it('a listed IPO, or one with no page link, is not checked', async () => {
    for (const o of [{ status: 'LISTED', listingDate: '2020-01-01' }, { verifierUrl: null }, { verifierUrl: 'https://example.com/ipo/x/' }]) {
      const r = run(o);
      await r.done;
      expect(r.fetch).not.toHaveBeenCalled();
      expect(r.recordFailure).not.toHaveBeenCalled();
    }
  });

  it('their site being down stores the values and resolves nothing', async () => {
    (FEATURE_FLAGS as Record<string, unknown>).ENABLE_SECOND_SITE_HOLD = true;
    const r = run({
      fetch: async () => {
        throw new Error('HTTP 503');
      },
      open: [{ tableName: 'financial_statements', fieldName: 'ebitda', rowKey: '2024:RESTATED', ruleId: 'SECOND_SITE_MISMATCH', extractedValue: '34.28', cause: 'x' }],
    });
    await r.done;
    expect(Number(r.row(2024).ebitda)).toBe(394.8);
    expect(r.recorded('SECOND_SITE_MISMATCH')).toHaveLength(0);
    expect(r.markResolved).not.toHaveBeenCalled();
  });

  it('a listed mismatch that now agrees is resolved; another rule on a key is left alone', async () => {
    const r = run({
      open: [
        { tableName: 'financial_statements', fieldName: 'totalIncome', rowKey: '2024:RESTATED', ruleId: 'SECOND_SITE_MISMATCH' },
        { tableName: 'financial_statements', fieldName: 'pat', rowKey: '2024:RESTATED', ruleId: 'some_other_rule' },
      ],
    });
    await r.done;
    expect(r.markResolved).toHaveBeenCalledTimes(1);
    expect(r.markResolved).toHaveBeenCalledWith(IPO_ID, 'financial_statements', 'totalIncome', '2024:RESTATED', 'SECOND_SITE_MISMATCH');
  });

  it('switch on: a held value reaches neither financial_statements nor financial_data (W1)', async () => {
    (FEATURE_FLAGS as Record<string, unknown>).ENABLE_SECOND_SITE_HOLD = true;
    const r = run();
    await r.done;
    expect(r.fdStored.ebitdaFy2024).toBeNull();
    expect(Number(r.fdStored.totalIncomeFy2024)).toBe(504.46);
    expect(r.fdUpsert.mock.calls.some(([w]) => Number((w as Record<string, unknown>).ebitdaFy2024) > 0)).toBe(false);
    expect(r.upsert.mock.calls.some(([w]) => w.fiscalYear === 2024 && w.ebitda != null)).toBe(false);
  });

  it('switch on: the page cannot be read and the value has an open mismatch, so it stays blank (W2)', async () => {
    (FEATURE_FLAGS as Record<string, unknown>).ENABLE_SECOND_SITE_HOLD = true;
    const r = run({
      fetch: async () => {
        throw new Error('HTTP 503');
      },
      open: [{ tableName: 'financial_statements', fieldName: 'ebitda', rowKey: '2024:RESTATED', ruleId: 'SECOND_SITE_MISMATCH', extractedValue: '39.48', cause: 'x' }],
    });
    await r.done;
    expect(r.row(2024).ebitda).toBeNull();
    expect(Number(r.row(2025).ebitda)).toBe(586.69);
    expect(r.fdStored.ebitdaFy2024).toBeNull();
  });

  const WITH_BALANCE = {
    ...(DRHP as object),
    fields: {
      ...(DRHP as { fields: object }).fields,
      period_figures: {
        value: [{ fiscalYear: 2024, periodEnd: '2024-03-31', partYear: false, isConsolidated: null, values: undefined, totalAssets: 1, reserves: 9999 }],
        page: 5,
        check: { passed: true },
      },
    },
  };

  it('balance-sheet figures written with the same years are checked too', async () => {
    const r = run({ extraction: WITH_BALANCE });
    await r.done;
    expect(r.recorded('SECOND_SITE_MISMATCH').map((x) => x.fieldName)).toContain('totalAssets');
  });

  it('switch on: a mismatched balance-sheet figure is stored blank', async () => {
    (FEATURE_FLAGS as Record<string, unknown>).ENABLE_SECOND_SITE_HOLD = true;
    const r = run({ extraction: WITH_BALANCE });
    await r.done;
    expect(r.row(2024).totalAssets ?? null).toBeNull();
    expect(r.upsert.mock.calls.some(([w]) => w.totalAssets != null || w.reserves != null)).toBe(false);
  });
});
