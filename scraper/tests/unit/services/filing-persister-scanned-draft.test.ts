/**
 * Gujarat Victory Forgings (prod, 26 Dec 2026): its draft was read from MIXED pages (net worth 136 lakh
 * for 6,432.4; EBITDA -7 for 1,533.9), so the 10x rule condemned every amount the RHP and prospectus
 * read correctly, and the hold stayed on every later read.
 *
 * Class: every `financial_statements` / `financial_data` figure of a final document beside a draft whose
 * record is OCR or MIXED. Spec: OD-376 (amends OD-281 for scanned drafts only).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
vi.mock('../../../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
import { persistFilingExtraction } from '../../../src/services/filing-persister.js';
import type { FilingPersisterDeps } from '../../../src/services/filing-persister.js';
import { FEATURE_FLAGS } from '../../../src/config/feature-flags.js';

const IPO_ID = '11111111-2222-3333-4444-555555555555';
const f = (value: unknown) => ({ value, check: { passed: true } });
const series = (a: number, b: number, c: number) => f({ '2024': a, '2025': b, '2026': c });
const READ = {
  unit: 'LAKH',
  fiscal_years: [2026, 2025, 2024],
  fields: {
    revenue_by_fy: series(51115.1, 66000, 81698.5),
    pat_by_fy: series(930.5, 2037.5, 4992.3),
    net_worth_by_fy: series(6432.4, 8700.9, 13425.4),
    ebitda_by_fy: series(1533.9, 2900, 5529.5),
  },
} as never;

type Receipt = {
  rowKey: string;
  fieldName: string;
  value: string;
  sourceText?: string;
  document: { documentId: string; docType: string; filingDate: null };
};
const receipt = (docType: string, rowKey: string, fieldName: string, value: string, sourceText = 'TEXT'): Receipt => ({
  rowKey,
  fieldName,
  value,
  sourceText,
  document: { documentId: `${docType}-1`, docType, filingDate: null },
});
const draft = (sourceText: string) => [
  receipt('DRHP', '2024:RESTATED', 'netWorth', '136', sourceText),
  receipt('DRHP', '2024:RESTATED', 'ebitda', '-7', sourceText),
  receipt('DRHP', '2024:RESTATED', 'unit', 'LAKH'),
];
/** The other final document printed every figure the one being read prints. */
const otherFinal = (docType: string) =>
  Object.entries({
    revenue: [51115.1, 66000, 81698.5],
    pat: [930.5, 2037.5, 4992.3],
    netWorth: [6432.4, 8700.9, 13425.4],
    ebitda: [1533.9, 2900, 5529.5],
  }).flatMap(([column, values]) =>
    values.map((v, i) => receipt(docType, `${2024 + i}:RESTATED`, column, String(v)))
  ).concat([2024, 2025, 2026].map((y) => receipt(docType, `${y}:RESTATED`, 'unit', 'LAKH')));

type Row = Record<string, unknown> & { fiscalYear: number };
const emptyRow = (fiscalYear: number): Row => ({
  id: `row-${fiscalYear}`, ipoId: IPO_ID, fiscalYear, basis: 'RESTATED', unit: 'LAKH',
  revenue: null, totalIncome: null, ebitda: null, pat: null, netWorth: null, epsBasic: null, epsDiluted: null,
});

function makeDeps(
  statements: Receipt[],
  extra: Record<string, unknown> = {},
  rows: Row[] = [2024, 2025, 2026].map(emptyRow),
  ipo: Record<string, unknown> = { status: 'UPCOMING' }
) {
  const table = new Map<number, Row>(rows.map((r) => [r.fiscalYear, r]));
  const deps = {
    ipoRepository: { findById: vi.fn(async () => ({ id: IPO_ID, companyName: 'Fixture Ltd', registrar: null, ...ipo })) },
    financialStatements: {
      upsert: vi.fn(async (r: Row) => {
        table.set(r.fiscalYear, { ...table.get(r.fiscalYear), ...r });
        return r;
      }),
      listByIpo: vi.fn(async () => [...table.values()].map((r) => ({ ...r }))),
      deleteYears: vi.fn(),
    },
    ipoValuation: { upsert: vi.fn() },
    promoters: { replacePromoters: vi.fn(), replaceAcquisitionRanges: vi.fn() },
    riskFactors: { replaceForIpo: vi.fn() },
    intermediaries: { replaceForIpo: vi.fn() },
    brlmTrackRecord: { upsert: vi.fn() },
    peerCompanies: { replaceForIpo: vi.fn(), removeDraftDocumentRows: vi.fn() },
    financialData: { upsert: vi.fn() },
    fieldSources: { findByField: vi.fn(async () => null), trackFieldUpdate: vi.fn() },
    ipoDetailsWriter: { upsert: vi.fn() },
    ocrPrecedence: {
      textReceipts: vi.fn(async () => []),
      documentRef: vi.fn(async () => null),
      storedDetails: vi.fn(async () => null),
      finalDocumentRead: vi.fn(async () => false),
      tableReceipts: vi.fn(async (_i: string, name: string) => (name === 'financial_statements' ? statements : [])),
    },
    ...extra,
  } as unknown as FilingPersisterDeps;
  const column = (name: string) => [...table.values()].map((r) => r[name]);
  return { deps, column };
}
const persist = (deps: FilingPersisterDeps, docType: 'RHP' | 'PROSPECTUS', read: never = READ) =>
  persistFilingExtraction(IPO_ID, read, { docType, documentId: `${docType}-9`, apply: true }, deps);

const flags = FEATURE_FLAGS as Record<string, unknown>;
const original = { ...flags };
beforeEach(() => {
  flags.ENABLE_CHILD_TABLE_CONSOLIDATION = false;
});
afterEach(() => {
  Object.assign(flags, original);
});

const BLANK = [null, null, null];
const PAT = ['930.5', '2037.5', '4992.3'];
const NET_WORTH = ['6432.4', '8700.9', '13425.4'];

describe('a draft read from scanned or mixed pages', () => {
  it.each(['MIXED', 'OCR'])('%s: releases the figures the other final document agrees with', async (kind) => {
    const s = makeDeps([...draft(kind), ...otherFinal('RHP')]);
    await persist(s.deps, 'PROSPECTUS');
    expect(s.column('pat')).toEqual(PAT);
    expect(s.column('netWorth')).toEqual(NET_WORTH);
    expect(s.column('revenue')).toEqual(['51115.1', '66000', '81698.5']);
    expect(s.column('ebitda')).toEqual(['1533.9', '2900', '5529.5']);
  });

  it('keeps the hold, with its reason, when nothing else vouches for the unit', async () => {
    const s = makeDeps(draft('MIXED'));
    const result = await persist(s.deps, 'RHP');
    expect(s.column('pat')).toEqual(BLANK);
    expect(s.column('netWorth')).toEqual(BLANK);
    expect(result.skipped_failed_check.join('\n')).toContain('nothing else confirms its unit');
  });

  it('releases what Chittorgarh prints within 1% for the same year and column, and only that', async () => {
    const page = readFileSync(
      fileURLToPath(new URL('../../fixtures/chittorgarh/chittorgarh-oswal-cables-financials-2026-12-23.html', import.meta.url)),
      'utf8'
    );
    const rows = [2024, 2025].map((y) => ({ ...emptyRow(y), unit: 'MILLION' }));
    const s = makeDeps(
      [
        receipt('DRHP', '2024:RESTATED', 'ebitda', '3.9', 'MIXED'),
        receipt('DRHP', '2024:RESTATED', 'totalIncome', '50', 'MIXED'),
        receipt('DRHP', '2024:RESTATED', 'unit', 'MILLION'),
      ],
      { secondSiteFetch: vi.fn(async () => page) },
      rows,
      { status: 'UPCOMING', verifierUrl: 'https://www.chittorgarh.com/ipo/oswal-cables-ipo/2677/' }
    );
    // The site prints EBITDA 34.28 and 53.63 crore and total income 504.46 and 638.9; 99.9 crore of PAT is not its figure.
    const final = {
      unit: 'MILLION',
      fiscal_years: [2025, 2024],
      fields: {
        ebitda_by_fy: f({ '2024': 342.8, '2025': 536.3 }),
        total_income_by_fy: f({ '2024': 5044.6, '2025': 6389 }),
        pat_by_fy: f({ '2024': 999, '2025': 297.7 }),
      },
    } as never;
    await persist(s.deps, 'RHP', final);
    expect(s.column('ebitda')).toEqual(['342.8', '536.3']);
    expect(s.column('totalIncome')).toEqual(['5044.6', '6389']);
    expect(s.column('pat')).toEqual([null, '297.7']);
  });

  it('a text draft still holds them (OD-281 unchanged)', async () => {
    const s = makeDeps([...draft('TEXT'), ...otherFinal('RHP')]);
    await persist(s.deps, 'PROSPECTUS');
    expect(s.column('pat')).toEqual(BLANK);
    expect(s.column('netWorth')).toEqual(BLANK);
  });

  it('held, then read again with the other final document on record, then released', async () => {
    const statements = draft('MIXED');
    const s = makeDeps(statements);
    await persist(s.deps, 'PROSPECTUS');
    expect(s.column('pat')).toEqual(BLANK);
    // The first read left its own record of the figures; the RHP's record arrives after it.
    statements.push(
      ...otherFinal('PROSPECTUS').map((r) => ({ ...r, document: { ...r.document, documentId: 'PROSPECTUS-9' } })),
      ...otherFinal('RHP')
    );
    await persist(s.deps, 'PROSPECTUS');
    expect(s.column('pat')).toEqual(PAT);
    expect(s.column('netWorth')).toEqual(NET_WORTH);
  });

  const asRead = (docType: string, id: string) =>
    otherFinal(docType).map((r) => ({ ...r, document: { ...r.document, documentId: id } }));

  it('a hold from an earlier read is not dropped by a scanned draft of another figure', async () => {
    const s = makeDeps([receipt('DRHP', '2024:RESTATED', 'totalIncome', '1', 'MIXED'), ...asRead('RHP', 'RHP-9')]);
    const result = await persist(s.deps, 'RHP');
    expect(s.column('pat')).toEqual(BLANK);
    expect(result.skipped_failed_check.join('\n')).toContain('pat (about 10x or more from a scanned draft');
  });

  it('a second copy of the same document type is not an independent sign', async () => {
    const s = makeDeps([...draft('MIXED'), ...otherFinal('RHP')]);
    await persist(s.deps, 'RHP');
    expect(s.column('pat')).toEqual(BLANK);
  });

  it('a scanned figure in the other final document confirms nothing', async () => {
    const s = makeDeps([...draft('MIXED'), ...otherFinal('RHP').map((r) => ({ ...r, sourceText: 'OCR' }))]);
    await persist(s.deps, 'PROSPECTUS');
    expect(s.column('pat')).toEqual(BLANK);
  });
});
