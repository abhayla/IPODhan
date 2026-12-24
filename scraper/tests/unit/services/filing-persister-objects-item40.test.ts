/**
 * Item 40 (OD-164(c), row 27): the objects-of-the-offer reader's answer reaches `ipos.objectives`.
 *
 * OD-325: the source is the ruled-table answer `objects_table`; the text-read `objects_of_offer` is not saved.
 *
 * The rows are the Hy-Tech Engineers PROSPECTUS's own utilisation table, as the reader returns them for
 * scraper/tests/fixtures/objects-of-offer/hy-tech-mainboard-prospectus.json (scraper/scripts/
 * test_objects_of_offer.py asserts the same values from the text): 299.66 / 160.00 / 59.64 million, stored
 * in crore (29.966 / 16 / 5.964), F4 passed against net proceeds 519.30 million.
 *
 * Proved: (1) an EMPTY column is written with a receipt, in crore; (2) a price band advertisement writes
 * nothing and leaves no receipt (OD-96); (3) a stored identical list is credited by the receipt, not
 * re-written (OD-73); (4) a stored different list (a website's, or ADMIN's) is left for the walk's OD-161
 * path, receipt filed; (5) a REFUSED (F4), MISSED or STATED_NOT_PRINTED answer writes nothing and files no
 * receipt; (6) a malformed row drops the whole list; an unpriced [bullet] row keeps `amount: null`.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { upsertIPOMock } = vi.hoisted(() => ({ upsertIPOMock: vi.fn(async () => 'ipo-id') }));
vi.mock('../../../src/services/data-persister.js', () => ({ upsertIPO: upsertIPOMock }));
vi.mock('../../../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import {
  persistFilingExtraction,
  type FilingExtraction,
  type FilingPersisterDeps,
} from '../../../src/services/filing-persister';

const IPO_ID = 'b3b0f3c6-0f2e-4b9a-9f0c-1d2e3f4a5b6d';
type Field = FilingExtraction['fields'][string];

const CAPEX =
  'Funding capital expenditure requirement of our Company towards procurement of machinery and equipment for expansion at Kavathe Unit, Shirwal Unit and Pithampur Unit-I';
const DEBT = 'Prepayment or repayment, in full or in part, of certain outstanding borrowings availed by our Company';

const ROWS = [
  { serial: 1, label: CAPEX, printed_amount: 299.66, printed_unit: 'million', amount_cr: 29.966, check: 'priced', quote: `1 ${CAPEX} 299.66` },
  { serial: 2, label: DEBT, printed_amount: 160, printed_unit: 'million', amount_cr: 16, check: 'priced', quote: `2 ${DEBT} 160.00` },
  { serial: 3, label: 'General corporate purposes', printed_amount: 59.64, printed_unit: 'million', amount_cr: 5.964, check: 'priced', quote: '3 General corporate purposes 59.64' },
];
const STORED_FROM_ROWS = ROWS.map((r) => ({ sno: r.serial, description: r.label, amount: r.amount_cr, basis: 'table' }));

function valueField(v: unknown): Field {
  return { value: v, page: 103, check: { name: 'objects_f4_vs_net_proceeds', passed: true }, state: 'VALUE' } as unknown as Field;
}
function stateField(state: string, detail: string): Field {
  return { value: null, page: null, check: { name: 'objects_f4_vs_net_proceeds', passed: false, detail }, state } as unknown as Field;
}

function extraction(docType: string, objects: Field): FilingExtraction {
  return {
    doc_type: docType,
    source_doc: 'hy-tech.pdf',
    pages: 416,
    extraction_status: 'OK',
    unit: 'million',
    fiscal_years: [],
    fields: { objects_table: objects, fresh_issue_amount: valueField(6000) },
  } as FilingExtraction;
}

function makeDeps(stored: { objectives?: unknown } = {}) {
  const deps = {
    ipoRepository: {
      findById: vi.fn(async () => ({
        id: IPO_ID,
        companyName: 'Hy-Tech Engineers Limited',
        slug: 'hy-tech-engineers-ltd',
        segment: 'MAINBOARD',
        offeringType: 'IPO',
        status: 'UPCOMING',
        listingExchanges: ['NSE'],
        ...stored,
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
    ipoDetailsWriter: { upsert: vi.fn(async () => undefined) },
    textFactSwitches: { about: false, strengths: false, sellingShareholders: false, objectsQuoted: true },
  } as unknown as FilingPersisterDeps;
  return deps;
}

const scrapedOf = () => (upsertIPOMock.mock.calls[0]?.[1] ?? {}) as Record<string, unknown>;
const objectivesReceipt = (summary: Awaited<ReturnType<typeof persistFilingExtraction>>) =>
  summary.receipt_fields?.find((r) => r.tableName === 'ipos' && r.fieldName === 'objectives');

describe('filing-persister — item 40 objectives', () => {
  beforeEach(() => upsertIPOMock.mockClear());

  it('an EMPTY column: a PROSPECTUS writes ipos.objectives in crore with a receipt (row 27)', async () => {
    const summary = await persistFilingExtraction(
      IPO_ID, extraction('PROSPECTUS', valueField(ROWS)), { docType: 'PROSPECTUS', apply: true }, makeDeps());
    expect(upsertIPOMock).toHaveBeenCalledTimes(1);
    expect(scrapedOf().objectives).toEqual(STORED_FROM_ROWS);
    expect(summary.ipos_fields).toContain('objectives');
    expect(objectivesReceipt(summary)?.value).toContain('General corporate purposes');
  });

  const persisted = async (rows: unknown, docType = 'RHP') => {
    upsertIPOMock.mockClear();
    await persistFilingExtraction(IPO_ID, extraction(docType, valueField(rows)), { docType, apply: true }, makeDeps());
    return scrapedOf().objectives;
  };

  it('an unpriced [bullet] row keeps amount: null (not priced yet), never a guessed number', async () => {
    const rows = [ROWS[0], { serial: 2, label: 'General corporate purposes', printed_amount: null, amount_cr: null, check: 'not_priced_yet', quote: '2 General corporate purposes [●]' }];
    expect(await persisted(rows)).toEqual([
      { sno: 1, description: CAPEX, amount: 29.966, basis: 'table' },
      { sno: 2, description: 'General corporate purposes', amount: null, basis: 'table' },
    ]);
  });

  it('a broken row drops the whole list (a half-read table is never written)', async () => {
    for (const bad of [
      [ROWS[0], { ...ROWS[1], check: 'no_amount_printed', amount_cr: null, printed_amount: null }],
      [{ ...ROWS[0], label: 'a.' }],
      [{ ...ROWS[0], label: '' }],
      [],
    ]) {
      expect(await persisted(bad)).toBeUndefined();
    }
  });

  it('the text-read objects_of_offer table alone is never saved (OD-325)', async () => {
    const textOnly = { ...extraction('RHP', valueField(ROWS)), fields: { objects_of_offer: valueField(ROWS), fresh_issue_amount: valueField(6000) } };
    const summary = await persistFilingExtraction(IPO_ID, textOnly, { docType: 'RHP', apply: true }, makeDeps());
    expect(scrapedOf()).not.toHaveProperty('objectives');
    expect(objectivesReceipt(summary)).toBeUndefined();
  });

  it('a PRICE_BAND_AD carrying the field writes nothing and leaves no receipt (OD-96)', async () => {
    const summary = await persistFilingExtraction(
      IPO_ID, extraction('PRICE_BAND_AD', valueField(ROWS)), { docType: 'PRICE_BAND_AD', apply: true }, makeDeps());
    expect(scrapedOf()).not.toHaveProperty('objectives');
    expect(objectivesReceipt(summary)).toBeUndefined();
  });

  it('a stored IDENTICAL list is credited by the receipt and not re-written (OD-73)', async () => {
    const summary = await persistFilingExtraction(
      IPO_ID, extraction('PROSPECTUS', valueField(ROWS)), { docType: 'PROSPECTUS', apply: true },
      makeDeps({ objectives: STORED_FROM_ROWS }));
    expect(scrapedOf()).not.toHaveProperty('objectives');
    expect(objectivesReceipt(summary)).toBeDefined();
    expect(summary.skipped_lower_priority_source?.some((s) => s.includes('ipos.objectives') && s.includes('OD-73'))).toBe(true);
  });

  it('a stored DIFFERENT list (a website\'s, or the admin\'s) is untouched; the receipt is filed (OD-161 decides later)', async () => {
    const stored = [{ sno: 1, description: 'Chittorgarh wording', amount: 51.93 }];
    const summary = await persistFilingExtraction(
      IPO_ID, extraction('PROSPECTUS', valueField(ROWS)), { docType: 'PROSPECTUS', apply: true },
      makeDeps({ objectives: stored }));
    expect(scrapedOf()).not.toHaveProperty('objectives');
    expect(objectivesReceipt(summary)?.value).toContain('General corporate purposes');
    expect(summary.skipped_lower_priority_source?.some((s) => s.includes('ipos.objectives') && s.includes('OD-161'))).toBe(true);
  });

  it.each([
    ['REFUSED (F4 failed)', stateField('REFUSED', 'check_failed: objects sum 54.93 Cr != net proceeds 51.93 Cr')],
    ['MISSED (table not found / unreadable)', stateField('MISSED', 'objects_table_not_found')],
    ['STATED_NOT_PRINTED (pure offer for sale)', stateField('STATED_NOT_PRINTED', 'no_fresh_issue_pure_offer_for_sale')],
  ])('%s writes nothing and files no receipt, so a stored list stays', async (_n, field) => {
    const summary = await persistFilingExtraction(
      IPO_ID, extraction('RHP', field), { docType: 'RHP', apply: true },
      makeDeps({ objectives: STORED_FROM_ROWS }));
    expect(scrapedOf()).not.toHaveProperty('objectives');
    expect(objectivesReceipt(summary)).toBeUndefined();
  });

  const failures = () => ({
    findUnresolvedForIPO: vi.fn(async () => []),
    recordFailure: vi.fn(async () => undefined),
    markResolved: vi.fn(async () => undefined),
  });
  const refusedObjects = async (docType: string, objects: Field, stored: unknown) => {
    const repo = failures();
    const deps = { ...makeDeps({ objectives: stored }), fieldExtractionFailures: repo } as unknown as FilingPersisterDeps;
    await persistFilingExtraction(IPO_ID, extraction(docType, objects), { docType, apply: true, documentId: 'doc-1' } as never, deps);
    return repo.recordFailure.mock.calls.map((c) => c[0] as unknown as Record<string, string>).filter((r) => r.fieldName === 'objectives');
  };

  it('a final document with no accepted table records a refusal against a stored list, so a draft list is cleared', async () => {
    for (const objects of [
      stateField('MISSED', 'objects_table_not_found'),
      stateField('REFUSED', 'objects_figures_differ_between_pages'),
      valueField([{ ...ROWS[0], amount_cr: 9999 }]),
    ]) {
      const rows = await refusedObjects('RHP', objects, STORED_FROM_ROWS);
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.map((r) => r.ruleId)).toContain('DOC_HOLD:OBJECTS_TABLE_NOT_ACCEPTED');
      for (const r of rows) expect(r.cause).toMatch(/^RHP: /);
    }
    expect(await refusedObjects('RHP', stateField('MISSED', 'objects_table_not_found'), null)).toEqual([]);
    expect(await refusedObjects('DRHP', stateField('MISSED', 'objects_table_not_found'), STORED_FROM_ROWS)).toEqual([]);
  });

  it('a draft never writes the list once a final document has been read', async () => {
    const deps = { ...makeDeps(), ocrPrecedence: { finalDocumentRead: vi.fn(async () => true), storedDetails: vi.fn(async () => null), textReceipts: vi.fn(async () => []), documentRef: vi.fn(async () => null) } } as unknown as FilingPersisterDeps;
    await persistFilingExtraction(IPO_ID, extraction('DRHP', valueField(ROWS)), { docType: 'DRHP', apply: true }, deps);
    expect(scrapedOf()).not.toHaveProperty('objectives');
  });
});
