/**
 * Document reading PR 3b: About, strengths, objects and selling shareholders from the Appl Containers
 * RHP (extract_filing.py's real output), through the gate and the persister, each behind its switch.
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

vi.mock('../../../src/services/data-persister.js', () => ({ upsertIPO: vi.fn(async () => 'ipo-id') }));
vi.mock('../../../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { persistFilingExtraction, type FilingExtraction, type FilingPersisterDeps } from '../../../src/services/filing-persister';
import { textFactSwitches, textFactsFromExtraction, type TextFactsInput } from '../../../src/services/filing-text-facts';

const REAL = JSON.parse(
  readFileSync(join(__dirname, '../../fixtures/extractor/appl-containers-ltd-rhp-offer-text.json'), 'utf-8')
) as Pick<FilingExtraction, 'fields' | 'unit' | 'doc_type'>;

const ALL_ON = { about: true, strengths: true, objectsQuoted: true, sellingShareholders: true };
const ALL_OFF = { about: false, strengths: false, objectsQuoted: false, sellingShareholders: false };

const input = (over: Partial<TextFactsInput> = {}): TextFactsInput => ({
  fields: structuredClone(REAL.fields!),
  docType: 'RHP',
  context: { segment: 'MAINBOARD', issueSizeInr: 3_000_000_000, freshIssueInr: 2_000_000_000, ofsShares: 2_515_000 },
  switches: ALL_ON,
  today: '2026-12-23',
  ...over,
});
const field = (fields: TextFactsInput['fields'], name: string) => fields[name] as unknown as { value: any; source_text?: string };

describe('textFactSwitches', () => {
  it('follows the slot for About, strengths, objects and sellers (OD-302, OD-318)', () => {
    expect(textFactSwitches({ DEPLOY_SLOT: 'staging' })).toEqual(ALL_ON);
    // OD-318, OD-319, OD-322: the readers proven for production.
    expect(textFactSwitches({ DEPLOY_SLOT: 'prod' })).toEqual({ ...ALL_OFF, about: true, strengths: true, objectsQuoted: true, sellingShareholders: true });
  });

  it('is off with no slot and no setting', () => {
    expect(textFactSwitches({})).toEqual(ALL_OFF);
    expect(textFactSwitches({ ENABLE_DOC_ABOUT: 'maybe' }).about).toBe(false);
    expect(textFactSwitches({ ENABLE_DOC_ABOUT: 'true' })).toEqual({ ...ALL_OFF, about: true });
  });
});

describe('textFactsFromExtraction', () => {
  it('passes the real About, strengths, sellers and objects', () => {
    const facts = textFactsFromExtraction(input());
    expect(facts.refused).toEqual([]);
    expect(facts.objectives!.map((o) => o.amount)).toEqual([55, 16, null]);
    expect(facts.about).toContain('container manufacturing');
    expect(facts.strengths![0]).toMatch(/^Experienced promoters and professional management/);
    expect(facts.sellers).toHaveLength(8);
    expect(facts.sellers[0]).toMatchObject({
      name: 'Hasmukhbhai Meghjibhai Viradiya', holderType: 'PROMOTER', sharesOffered: 522500, amountInr: null,
    });
  });

  it('claims no ruled-table objects when none was read, so the text-read table is saved', () => {
    const fields = structuredClone(REAL.fields!);
    delete (fields as Record<string, unknown>).objects_table;
    const facts = textFactsFromExtraction(input({ fields }));
    expect(facts.objectives).toBeNull();
  });

  const priced = () => {
    const fields = structuredClone(REAL.fields!);
    field(fields, 'objects_table').value = [field(fields, 'objects_table').value[0]];
    return fields;
  };

  it('drops a table with a cut label', () => {
    const fields = priced();
    field(fields, 'objects_table').value[0].label = '1. subsidiaries) for expenditure';
    expect(textFactsFromExtraction(input({ fields })).objectives).toBeNull();
  });

  it('keeps a table whose every amount is in its row', () => {
    expect(textFactsFromExtraction(input({ fields: priced() })).objectives).toEqual([{ sno: 1, description: expect.any(String), amount: 55, basis: 'table' }]);
  });

  it('gives nothing with the switches off, and nothing from the price band advertisement', () => {
    const empty = { about: null, strengths: null, sellers: [], clearSellers: false, objectives: null, refused: [] };
    expect(textFactsFromExtraction(input({ switches: ALL_OFF }))).toEqual(empty);
    expect(textFactsFromExtraction(input({ docType: 'PRICE_BAND_AD' }))).toEqual(empty);
  });

  it('does not use words read from a scanned page', () => {
    const fields = structuredClone(REAL.fields!);
    field(fields, 'about_company').source_text = 'OCR';
    expect(textFactsFromExtraction(input({ fields })).about).toBeNull();
  });

  it('refuses every seller when the offer for sale size is not read', () => {
    const facts = textFactsFromExtraction(input({ context: { freshIssueInr: 2_000_000_000 } }));
    expect(facts.sellers).toEqual([]);
  });

  const sellerNull = (detail: string) => {
    const fields = structuredClone(REAL.fields!);
    (fields as Record<string, unknown>).selling_shareholders = { value: null, check: { name: 'not_extractable', passed: true, detail } };
    return fields;
  };

  it('clears an older list only when a final document states there is no offer for sale', () => {
    const fields = sellerNull('no_offer_for_sale');
    const noSale = { context: { segment: 'MAINBOARD' } };
    expect(textFactsFromExtraction(input({ fields, ...noSale })).clearSellers).toBe(true);
    expect(textFactsFromExtraction(input({ fields, docType: 'DRHP' })).clearSellers).toBe(false);
    expect(textFactsFromExtraction(input({ fields, switches: ALL_OFF })).clearSellers).toBe(false);
  });

  it('keeps the stored list when the document was not read, or its list could not be checked', () => {
    for (const detail of ['reader_error: KeyError: x', 'offer_for_sale_table_not_found', 'seller_row_not_read']) {
      expect(textFactsFromExtraction(input({ fields: sellerNull(detail) })).clearSellers).toBe(false);
    }
    const scanned = structuredClone(REAL.fields!);
    field(scanned, 'selling_shareholders').source_text = 'OCR';
    expect(textFactsFromExtraction(input({ fields: scanned })).clearSellers).toBe(false);
    expect(textFactsFromExtraction(input({ context: {} })).clearSellers).toBe(false);
  });

  it('refuses a list that adds up to less than the offer for sale: a row was lost', () => {
    const fields = structuredClone(REAL.fields!);
    field(fields, 'selling_shareholders').value.pop();
    expect(textFactsFromExtraction(input({ fields })).sellers).toEqual([]);
    const rupees = structuredClone(REAL.fields!);
    const list = field(rupees, 'selling_shareholders');
    list.value = list.value.map((r: Record<string, unknown>) => ({ ...r, sharesOffered: null, amountInr: 10_000_000 }));
    expect(textFactsFromExtraction(input({ fields: rupees, context: { ofsIssueInr: 100_000_000 } })).sellers).toEqual([]);
    expect(textFactsFromExtraction(input({ fields: rupees, context: { ofsIssueInr: 80_000_000 } })).sellers).toHaveLength(8);
  });

  it('keeps the stored list when a "no offer for sale" reading disagrees with a read offer for sale', () => {
    const fields = sellerNull('no_offer_for_sale');
    expect(textFactsFromExtraction(input({ fields, context: { ofsShares: 2_515_000 } })).clearSellers).toBe(false);
    expect(textFactsFromExtraction(input({ fields, context: { ofsIssueInr: 100_000_000 } })).clearSellers).toBe(false);
    expect(textFactsFromExtraction(input({ fields, context: { ofsShares: 0 } })).clearSellers).toBe(true);
  });

  it('holds the list against The Issue table count when the cover gives no offer-for-sale count', () => {
    const fields = structuredClone(REAL.fields!);
    const context = { segment: 'MAINBOARD' };
    expect(textFactsFromExtraction(input({ fields, context })).sellers).toEqual([]);
    fields.offer_shares_ofs = { value: 2_515_000, page: 81, check: { name: 'issue_table_arithmetic', passed: true } } as never;
    expect(textFactsFromExtraction(input({ fields, context })).sellers).toHaveLength(8);
    fields.offer_shares_ofs = { value: 2_515_000, page: 81, check: { name: 'issue_table_arithmetic', passed: false } } as never;
    expect(textFactsFromExtraction(input({ fields, context })).sellers).toEqual([]);
  });

  it('holds the list against the total a cover sentence states when no other count was read', () => {
    const fields = structuredClone(REAL.fields!);
    const context = { segment: 'MAINBOARD' };
    const stated = (value: number) => ({ value, page: 1, check: { name: 'offer_for_sale_sentence_read', passed: true } }) as never;
    fields.ofs_stated_shares = stated(2_515_000);
    expect(textFactsFromExtraction(input({ fields, context })).sellers).toHaveLength(8);
    fields.ofs_stated_shares = stated(3_000_000);
    expect(textFactsFromExtraction(input({ fields, context })).sellers).toEqual([]);
    const rupees = structuredClone(REAL.fields!);
    const list = field(rupees, 'selling_shareholders');
    list.value = list.value.map((r: Record<string, unknown>) => ({ ...r, sharesOffered: null, amountInr: 10_000_000 }));
    rupees.ofs_stated_amount_rupees = stated(80_000_000);
    expect(textFactsFromExtraction(input({ fields: rupees, context })).sellers).toHaveLength(8);
  });

  it("never saves a draft's seller list", () => {
    expect(textFactsFromExtraction(input({ docType: 'DRHP' })).sellers).toEqual([]);
  });

  it('refuses a table that mixes share counts with rupee-only rows', () => {
    const fields = structuredClone(REAL.fields!);
    const rows = field(fields, 'selling_shareholders').value;
    rows[1] = { ...rows[1], sharesOffered: null, amountInr: 5_000_000 };
    expect(textFactsFromExtraction(input({ fields })).sellers).toEqual([]);
  });

  it('refuses every seller when together they offer more than the offer for sale', () => {
    const facts = textFactsFromExtraction(input({ context: { ofsShares: 1000 } , switches: { ...ALL_OFF, sellingShareholders: true } }));
    expect(facts.sellers).toEqual([]);
    expect(facts.refused.join()).toContain('selling_shareholders');
  });

  it('refuses every seller when one share count is not in its printed row', () => {
    const fields = structuredClone(REAL.fields!);
    field(fields, 'selling_shareholders').value[0].sharesOffered = 5225000;
    expect(textFactsFromExtraction(input({ fields })).sellers).toEqual([]);
  });

  // Waiver of 24 Dec 2026 (row E-objects-peers-left), Conceptia's figures: a plain "Particulars | Amount" table
  // printing the total cost (4,679.76 lakhs, of which the issue pays 990) must not be saved as the issue amount.
  it('refuses a total-cost list above the fresh issue, leaving objects blank', () => {
    const fields = structuredClone(REAL.fields!);
    const row = field(fields, 'objects_table').value[0];
    field(fields, 'objects_table').value = [
      { ...row, label: 'Funding working capital requirements of our company', printed_amount: 4679.76, printed_unit: 'lakhs', amount_cr: 46.7976 },
      { ...row, serial: 2, label: 'General corporate purposes', printed_amount: null, printed_unit: 'lakhs', amount_cr: null, check: 'not_priced_yet' },
    ];
    const facts = textFactsFromExtraction(input({ fields, context: { freshIssueInr: 210_700_000 } }));
    expect(facts.objectives).toBeNull();
    expect(facts.refused.join(' ')).toContain('objectives');
  });

  it('drops the objects table when an amount is not the printed one, or above the fresh issue', () => {
    const fields = priced();
    field(fields, 'objects_table').value[0].printed_amount = 550;
    expect(textFactsFromExtraction(input({ fields })).objectives).toBeNull();
    expect(textFactsFromExtraction(input({ fields: priced(), context: { freshIssueInr: 100_000_000, ofsShares: 3_000_000 } })).objectives).toBeNull();
    expect(textFactsFromExtraction(input({ fields: priced(), context: { ofsShares: 3_000_000 } })).objectives).toBeNull();
  });

  it('reads a fresh amount of 0 beside a ruled table as not read, so a stored list is not removed', () => {
    const facts = textFactsFromExtraction(input({ fields: priced(), context: { freshIssueInr: 0, ofsShares: 3_000_000 } }));
    expect(facts.objectives).toBeNull();
    expect(facts.refused.filter((r) => r.startsWith('objectives:'))).toEqual(['objectives: the fresh issue amount is not read, the total cannot be checked']);
  });
});

function makeDeps(switches: typeof ALL_ON) {
  const details = vi.fn(async (..._a: unknown[]) => undefined);
  const sellers = vi.fn(async (..._a: unknown[]) => undefined);
  const deps = {
    ipoRepository: {
      findById: vi.fn(async () => ({ id: 'ipo-id', companyName: 'Appl Containers Limited', segment: 'MAINBOARD', offeringType: 'IPO', status: 'UPCOMING' })),
    },
    financialStatements: { upsert: vi.fn(async (r: unknown) => r), listByIpo: vi.fn(async () => []) },
    ipoValuation: { upsert: vi.fn(async (r: unknown) => r) },
    promoters: { replacePromoters: vi.fn(async () => []), replaceAcquisitionRanges: vi.fn(async () => []) },
    intermediaries: { replaceForIpo: vi.fn(async () => []) },
    brlmTrackRecord: { upsert: vi.fn(async (r: unknown) => r) },
    peerCompanies: { replaceForIpo: vi.fn(async () => []) },
    financialData: { upsert: vi.fn(async (r: unknown) => r) },
    fieldSources: { findByField: vi.fn(async () => null), trackFieldUpdate: vi.fn(async () => ({})) },
    ipoDetailsWriter: { upsert: details },
    sellingShareholders: { replaceForIpo: sellers },
    textFactSwitches: switches,
  } as unknown as FilingPersisterDeps;
  return { deps, details, sellers };
}

const extraction = (): FilingExtraction => {
  const real = structuredClone(REAL);
  // The cover's offer for sale, which the sellers are held against (the trimmed fixture keeps four fields).
  real.fields!.ofs_shares = { value: 2515000, page: 1, check: { name: 'ofs_shares', passed: true } } as never;
  return { ...real, extraction_status: 'OK', fiscal_years: [] } as FilingExtraction;
};

describe('persistFilingExtraction with the text switches', () => {
  it('saves sellers and strengths when on', async () => {
    const s = makeDeps(ALL_ON);
    await persistFilingExtraction('ipo-id', extraction(), { docType: 'RHP', apply: true }, s.deps);
    expect(s.sellers).toHaveBeenCalledTimes(1);
    expect((s.sellers.mock.calls[0][1] as unknown[]).length).toBe(8);
    expect(JSON.stringify(s.details.mock.calls)).toContain('Experienced promoters and professional management');
  });

  // 4.1: the About paragraph taken from `about_company` is written with that field's own quote and page.
  it('carries the quote and page of the About paragraph it saves', async () => {
    const { deps } = makeDeps(ALL_ON);
    const upsert = (await import('../../../src/services/data-persister.js')).upsertIPO as ReturnType<typeof vi.fn>;
    upsert.mockClear();
    const ex = extraction();
    const about = (ex.fields as unknown as Record<string, { value: string; quote: string; page: number }>).about_company;
    await persistFilingExtraction('ipo-id', ex, { docType: 'RHP', apply: true }, deps);
    const [, written, , , , , options] = upsert.mock.calls[0] as unknown as [unknown, { companyDescription?: string }, unknown, unknown, unknown, unknown, { evidence?: Record<string, unknown> }];
    expect(written.companyDescription).toBe(about.value);
    expect(options.evidence?.companyDescription).toEqual({ quote: about.quote, page: about.page + 1 });
  });

  it('saves none of them when off', async () => {
    const s = makeDeps(ALL_OFF);
    await persistFilingExtraction('ipo-id', extraction(), { docType: 'RHP', apply: true }, s.deps);
    expect(s.sellers).not.toHaveBeenCalled();
    expect(JSON.stringify(s.details.mock.calls)).not.toContain('Experienced promoters');
    expect(JSON.stringify(s.details.mock.calls)).not.toContain('container manufacturing');
  });
});

describe('fund-use lines when the document prints no fresh issue amount (OD-302)', () => {
  async function savedObjectives(storedFresh: string | null, switches = ALL_ON) {
    const { deps } = makeDeps(switches);
    const upsert = (await import('../../../src/services/data-persister.js')).upsertIPO as ReturnType<typeof vi.fn>;
    upsert.mockClear();
    Object.assign(deps, {
      ocrPrecedence: { storedDetails: vi.fn(async () => ({ freshIssue: storedFresh })), finalDocumentRead: vi.fn(async () => false) },
    });
    await persistFilingExtraction('ipo-id', extraction(), { docType: 'RHP', apply: true }, deps);
    return JSON.stringify(upsert.mock.calls);
  }

  // The ruled-table reading carries the printed amounts 55 and 16; the text read is a different field.
  const ruled = '"amount":55';

  it('saves the ruled table checked against the stored fresh issue', async () => {
    expect(await savedObjectives('2000000000.00')).toContain(ruled);
  });

  it('saves no fund-use lines at all when the ruled table is refused (OD-325)', async () => {
    for (const stored of [null, '1000']) {
      expect(await savedObjectives(stored)).not.toContain('"objectives"');
    }
  });
});
