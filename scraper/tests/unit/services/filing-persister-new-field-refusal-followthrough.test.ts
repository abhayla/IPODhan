/**
 * R-GROUP9-1 W2 and W3: with WRITE_GATE_ENFORCE_NEW_FIELDS on, a value the new-field check refuses gets the
 * same follow-through as any other refusal: the second site still judges what stays stored, no receipt is
 * left behind, and a final document does not leave the draft's figures or rows on the page.
 *
 * Statement figures are Oswal Cables' (DRHP pdf page 133, Rs million) against the real second-site page;
 * the wrong share count and the truncated peer name are the ones the Conceptia SME gate test uses.
 * A negative total_assets stands for a sign misread, the real contract the balance columns are held to.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/services/data-persister.js', () => ({
  upsertIPO: vi.fn(async () => 'ipo-id'),
  recordDocumentSourceHints: vi.fn(async () => undefined),
}));
vi.mock('../../../src/utils/logger.js', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
/** No real check refuses a statement row the main loop builds today, so one year is refused by hand. */
const refuseMainRowOf = vi.hoisted(() => ({ fiscalYear: null as number | null }));
vi.mock('@ipodhan/shared/write-path', async (original) => {
  const real = await original<typeof import('@ipodhan/shared/write-path')>();
  return {
    ...real,
    gateStoredNewFields: vi.fn(async (db: unknown, input: Parameters<typeof real.gateStoredNewFields>[1]) => {
      const row = (input.values.financialStatements as Array<Record<string, unknown>> | undefined)?.[0];
      if (row && 'revenue' in row && !('periodEnd' in row) && row.fiscalYear === refuseMainRowOf.fiscalYear) {
        return { findings: [], refused: ['financialStatements'] };
      }
      return real.gateStoredNewFields(db as never, input);
    }),
  };
});

import { NEW_FIELD_ENFORCE_FLAG } from '@ipodhan/shared/write-path';
import { FEATURE_FLAGS } from '../../../src/config/feature-flags.js';
import { persistFilingExtraction, type FilingPersisterDeps } from '../../../src/services/filing-persister.js';

const IPO_ID = '11111111-2222-3333-4444-555555555555';
const HTML = readFileSync(
  fileURLToPath(new URL('../../fixtures/chittorgarh/chittorgarh-oswal-cables-financials-2026-12-23.html', import.meta.url)),
  'utf8'
);
const read = (value: unknown, page = 132) => ({ value, page, check: { passed: true } });
const doc = (fields: Record<string, unknown>) =>
  ({
    unit: 'MILLION',
    fiscal_years: [2025, 2024],
    extraction_status: 'OK',
    fields: Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, read(v)])),
  }) as never;
const BAD_PERIOD_2024 = [{ fiscalYear: 2024, periodEnd: '2024-03-31', totalAssets: -2500, netWorth: 120 }];

const draftReceipt = (rowKey: string, fieldName: string, value: string) => ({
  rowKey,
  fieldName,
  value,
  document: { documentId: 'drhp', docType: 'DRHP', filingDate: '2025-06-01' },
});

async function persist(
  extraction: unknown,
  o: { ipo?: Record<string, unknown>; docType?: 'DRHP' | 'RHP'; stored?: Array<Record<string, unknown>>; receipts?: Record<string, unknown[]> } = {}
) {
  const table = new Map<string, Record<string, unknown>>(
    (o.stored ?? []).map((r) => [`${r.fiscalYear}:${r.basis}`, r])
  );
  const statements = vi.fn(async (r: Record<string, unknown>) => {
    const key = `${r.fiscalYear}:${r.basis}`;
    table.set(key, { ...table.get(key), ...r });
    return r;
  });
  const valuation = vi.fn(async (r: unknown) => r);
  const peers = vi.fn(async () => []);
  const removeDraftPeers = vi.fn(async () => 1);
  const recordFailure = vi.fn(async (r: unknown) => r);
  const deps = {
    ipoRepository: {
      findById: vi.fn(async () => ({
        id: IPO_ID, companyName: 'Oswal Cables', status: 'UPCOMING', segment: 'MAINBOARD', registrar: null, listingDate: null,
        verifierUrl: 'https://www.chittorgarh.com/ipo/oswal-cables-ipo/2677/',
        ...o.ipo,
      })),
    },
    financialStatements: { upsert: statements, listByIpo: vi.fn(async () => [...table.values()].map((r) => ({ ...r }))) },
    ipoValuation: { upsert: valuation },
    promoters: { replacePromoters: vi.fn(), replaceAcquisitionRanges: vi.fn() },
    riskFactors: { replaceForIpo: vi.fn() },
    intermediaries: { replaceForIpo: vi.fn() },
    brlmTrackRecord: { upsert: vi.fn() },
    peerCompanies: { replaceForIpo: peers, removeDraftDocumentRows: removeDraftPeers },
    financialData: { upsert: vi.fn() },
    fieldSources: { findByField: vi.fn(async () => null), trackFieldUpdate: vi.fn() },
    ipoDetailsWriter: { upsert: vi.fn() },
    fieldExtractionFailures: { recordFailure, markResolved: vi.fn(), findUnresolvedForIPO: vi.fn(async () => []) },
    secondSiteFetch: vi.fn(async () => HTML),
    ocrPrecedence: {
      textReceipts: vi.fn(async () => []),
      tableReceipts: vi.fn(async (_id: string, t: string) => o.receipts?.[t] ?? []),
      finalDocumentRead: vi.fn(async () => false),
      documentRef: vi.fn(async () => null),
      storedDetails: vi.fn(async () => null),
    },
  } as unknown as FilingPersisterDeps;
  const summary = await persistFilingExtraction(IPO_ID, extraction as never, { docType: o.docType ?? 'RHP', apply: true, documentId: 'this-doc' }, deps);
  return {
    summary,
    receipts: summary.receipt_fields ?? [],
    row: (fy: number) => table.get(`${fy}:RESTATED`)!,
    valuation, peers, removeDraftPeers,
    failures: recordFailure.mock.calls.map(([r]) => r as Record<string, unknown>),
  };
}

const stored = (fiscalYear: number, extra: Record<string, unknown>) => ({
  ipoId: IPO_ID, fiscalYear, basis: 'RESTATED', unit: 'MILLION', ...extra,
});

const wasOn = FEATURE_FLAGS.ENABLE_SECOND_SITE_HOLD;
beforeEach(() => {
  process.env[NEW_FIELD_ENFORCE_FLAG] = 'enforce';
  (FEATURE_FLAGS as Record<string, unknown>).ENABLE_SECOND_SITE_HOLD = true;
  refuseMainRowOf.fiscalYear = null;
});
afterEach(() => {
  delete process.env[NEW_FIELD_ENFORCE_FLAG];
  (FEATURE_FLAGS as Record<string, unknown>).ENABLE_SECOND_SITE_HOLD = wasOn;
});

describe('W2: a refused statement row is still judged by the second site', () => {
  it('a refused year row: the stored figure the second site contradicts is blanked', async () => {
    refuseMainRowOf.fiscalYear = 2024;
    const r = await persist(doc({ ebitda_by_fy: { '2024': 394.8, '2025': 586.69 } }), {
      stored: [stored(2024, { ebitda: '394.8' })],
    });
    expect(r.row(2024).ebitda).toBeNull();
  });

  it('a refused period-figures row: the stored figure the second site contradicts is blanked', async () => {
    const r = await persist(doc({ ebitda_by_fy: { '2025': 586.69 }, period_figures: BAD_PERIOD_2024 }), {
      stored: [stored(2024, { ebitda: '394.8' })],
    });
    expect(r.row(2024).totalAssets ?? null).toBeNull();
    expect(r.row(2024).ebitda).toBeNull();
  });

  it('a final document with a refused row leaves no draft-only figure, and does not say the row was kept', async () => {
    refuseMainRowOf.fiscalYear = 2024;
    const r = await persist(doc({ ebitda_by_fy: { '2024': 342.8 } }), {
      stored: [stored(2024, { ebitda: '394.8' })],
      receipts: { financial_statements: [draftReceipt('2024:RESTATED', 'ebitda', '394.8')] },
    });
    expect(r.row(2024).ebitda).toBeNull();
    expect(r.summary.skipped_failed_check.join(' | ')).not.toContain('stored row kept');
  });

  it('a final document with a refused balance row leaves no draft-only balance figure', async () => {
    // The second site would blank this figure itself; off, so only the draft rule can.
    (FEATURE_FLAGS as Record<string, unknown>).ENABLE_SECOND_SITE_HOLD = false;
    // Period figures are Rs crore: 260 is the draft's 2500 million, plausible. The row is refused for the borrowing beside it.
    const periods = [{ fiscalYear: 2024, periodEnd: '2024-03-31', totalAssets: 260, totalBorrowing: -12 }];
    const r = await persist(doc({ ebitda_by_fy: { '2025': 586.69 }, period_figures: periods }), {
      stored: [stored(2024, { totalAssets: '2500' })],
      receipts: { financial_statements: [draftReceipt('2024:RESTATED', 'totalAssets', '2500')] },
    });
    expect(r.row(2024).totalAssets).toBeNull();
  });
});

describe('W3: a refused value leaves no receipt', () => {
  const keys = (r: { receipts: Array<{ tableName: string; rowKey?: string; fieldName: string }> }, table: string) =>
    r.receipts.filter((f) => f.tableName === table).map((f) => `${f.rowKey}|${f.fieldName}`);

  it('statement year row', async () => {
    refuseMainRowOf.fiscalYear = 2024;
    const r = await persist(doc({ ebitda_by_fy: { '2024': 342.8, '2025': 586.69 } }));
    expect(keys(r, 'financial_statements')).toContain('2025:RESTATED|ebitda');
    expect(keys(r, 'financial_statements').filter((k) => k.startsWith('2024'))).toEqual([]);
  });

  it('period-figures row, keeping the receipts of the figures that were accepted', async () => {
    const r = await persist(doc({ ebitda_by_fy: { '2024': 342.8 }, period_figures: BAD_PERIOD_2024 }));
    expect(keys(r, 'financial_statements')).toContain('2024:RESTATED|ebitda');
    expect(keys(r, 'financial_statements')).not.toContain('2024:RESTATED|totalAssets');
  });

  it('valuation column: only the refused count', async () => {
    // Conceptia: 26,01,600 shares at Rs 81; 2,60,160 is the count with a digit lost.
    const r = await persist(doc({ total_offer_shares_at_cap: 260160, pe_at_cap: 12.5 }), {
      ipo: { segment: 'SME', priceRangeMin: 77, priceRangeMax: 81, lotSize: 1600, issueSize: '210729600.00' },
    });
    expect((r.valuation as ReturnType<typeof vi.fn>).mock.calls[0][0]).not.toHaveProperty('totalSharesAtCap');
    const names = r.receipts.filter((f) => f.tableName === 'ipo_valuation').map((f) => f.fieldName);
    expect(names).toContain('peAtCap');
    expect(names).not.toContain('totalSharesAtCap');
  });

  it('peer table', async () => {
    const r = await persist(doc({ peer_companies: [{ name: 'A', pe: '12.50' }] }));
    expect(r.peers).not.toHaveBeenCalled();
    expect(keys(r, 'peer_companies')).toEqual([]);
  });
});

describe('the same refusal on a final document does not leave the draft on the page', () => {
  it('refused peer table: the rows only the draft printed are removed', async () => {
    const r = await persist(doc({ peer_companies: [{ name: 'A', pe: '12.50' }] }), {
      receipts: { peer_companies: [draftReceipt('infobeanstechnologies', 'peRatio', '24.1')] },
    });
    expect(r.removeDraftPeers).toHaveBeenCalledTimes(1);
  });

  it('refused company detail: recorded as a final-document refusal, so the draft value is cleared', async () => {
    const r = await persist(doc({ company_email: 'investors@oswalcables' }));
    const row = r.failures.find((f) => f.tableName === 'ipo_details' && f.fieldName === 'companyEmail');
    expect(row?.ruleId).toBe('WRITE_GATE:NEW_FIELD_CHECK');
    expect(String(row?.cause)).toMatch(/^RHP: /);
    expect(r.receipts.some((f) => f.tableName === 'ipo_details' && f.fieldName === 'companyEmail')).toBe(false);
  });
});

describe('group 11: a refused value leaves no quote behind that the walk could hand to a later write', () => {
  it('the accepted detail keeps its quote and page; the refused one has no receipt at all', async () => {
    const extraction = {
      ...(doc({ company_email: 'investors@oswalcables', company_phone: '022-23456789' }) as object),
      page_texts: [[132, 'E-mail: investors@oswalcables\nTelephone: 022-23456789']],
    };
    const r = await persist(extraction);
    const detail = (name: string) => r.receipts.filter((f) => f.tableName === 'ipo_details' && f.fieldName === name);
    expect(detail('companyPhone')[0]?.quote).toContain('022-23456789');
    expect(detail('companyEmail')).toEqual([]);
    expect(r.summary.refused_receipts).toContainEqual({ tableName: 'ipo_details', rowKey: '', fieldName: 'companyEmail' });
    expect(r.summary.refused_receipts?.some((k) => k.fieldName === 'companyPhone')).toBe(false);

    delete process.env[NEW_FIELD_ENFORCE_FLAG];
    const off = await persist(extraction);
    expect(off.receipts.find((f) => f.fieldName === 'companyEmail')?.quote).toContain('investors@oswalcables');
  });
});

describe('group 11: a value the reader itself refuses on a re-read gives up the earlier receipt', () => {
  it('the refused column and its second copy are listed for deletion; a column this read supplied is not', async () => {
    const refused = { value: null, state: 'REFUSED', refused_value: 7, page: 1, check: { name: 'face_value_allowed', passed: false } };
    const extraction = doc({ company_phone: '022-23456789' }) as unknown as { fields: Record<string, unknown> };
    extraction.fields.face_value = refused;
    const r = await persist(extraction);
    const listed = (r.summary.refused_receipts ?? []).map((k) => `${k.tableName}.${k.fieldName}`);
    expect(listed).toEqual(expect.arrayContaining(['ipos.faceValue', 'ipo_details.faceValue']));
    expect(listed).not.toContain('ipo_details.companyPhone');
  });
});

describe('group 11: every persister-side way of dropping a value', () => {
  const listed = (r: Awaited<ReturnType<typeof persist>>) => (r.summary.refused_receipts ?? []).map((k) => `${k.tableName}.${k.fieldName}`);

  it('a value the reader could not vouch for (check failed, not REFUSED) is listed', async () => {
    const extraction = doc({ company_phone: '022-23456789' }) as unknown as { fields: Record<string, unknown> };
    extraction.fields.face_value = { value: 7, state: 'VALUE', page: 1, check: { name: 'c', passed: false } };
    const r = await persist(extraction);
    expect(listed(r)).toEqual(expect.arrayContaining(['ipos.faceValue', 'ipo_details.faceValue']));
  });

  it('a value the write check holds (CIN of the wrong shape) is listed', async () => {
    const r = await persist(doc({ cin: 'NOT-A-CIN' }));
    expect(listed(r)).toContain('ipos.cin');
  });

  it('row receipts, which second-site and draft holds keep on purpose, never carry a quote', async () => {
    const r = await persist({ ...(doc({ ebitda_by_fy: { '2025': 586.69 } }) as object), page_texts: [[132, 'EBITDA 586.69']] });
    const rowReceipts = r.receipts.filter((f) => (f.rowKey ?? '') !== '');
    expect(rowReceipts.length).toBeGreaterThan(0);
    expect(rowReceipts.every((f) => !(f as { quote?: string | null }).quote)).toBe(true);
  });
});
