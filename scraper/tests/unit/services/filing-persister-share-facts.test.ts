/**
 * Document reading PR 3a: how the persister saves the share facts. Which document or exchange keeps a
 * stored value, and what happens with the switches off.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../src/services/data-persister.js', () => ({ upsertIPO: vi.fn(async () => 'ipo-id') }));
vi.mock('../../../src/services/reread-answer-clear.js', async (original) => ({
  ...(await original<typeof import('../../../src/services/reread-answer-clear.js')>()),
  clearRereadAnswers: vi.fn(async () => ({ cleared: [], held: [], notOlderRead: [], keptHoldBack: [], reopenedPlanRowIds: [] })),
}));
vi.mock('../../../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { persistFilingExtraction, type FilingPersisterDeps } from '../../../src/services/filing-persister';
import { SHARE_FACT_SWITCHES, shareFactSwitches } from '../../../src/services/filing-share-facts';
import cells from '../../fixtures/issue-share-facts/cells.json';

const IPO_ID = '0b7e81cd-3426-4376-9bc8-1b3b07fa9a93';
const DOC = 'paptech-corp-ltd-rhp';
const allOn = shareFactSwitches(Object.fromEntries(Object.values(SHARE_FACT_SWITCHES).map((name) => [name, 'true'])));

interface Setup {
  on?: boolean;
  docType?: 'RHP' | 'PROSPECTUS';
  stored?: Record<string, unknown> | null;
  /** field_sources receipt per ipo_details column. */
  receipts?: Record<string, { source: string; docType?: string }>;
  corrigendum?: boolean;
  /** The families the notices on file name. */
  held?: string[];
  extra?: Record<string, unknown>;
  sellers?: boolean;
  fields?: Record<string, unknown>;
  segment?: 'SME' | 'MAINBOARD';
  openFailures?: Array<Record<string, unknown>>;
}

async function run({ held, on = true, docType = 'RHP', stored = null, receipts = {}, corrigendum = false, extra = {}, sellers = false, fields, segment = 'SME', openFailures = [] }: Setup) {
  const failures = { recordFailure: vi.fn(async (_row: Record<string, unknown>) => undefined), markResolved: vi.fn(async () => 0), findUnresolvedForIPO: vi.fn(async () => openFailures) };
  const details = vi.fn(async (_id: string, _values: Record<string, unknown>) => undefined);
  const reservation = vi.fn(async () => undefined);
  const replaceSellers = vi.fn(async () => undefined);
  const valuationUpsert = vi.fn(async (row: unknown) => row);
  const deps = {
    ipoRepository: {
      findById: vi.fn(async () => ({
        id: IPO_ID, companyName: 'Paptech Corp Limited', slug: 'paptech-corp-ltd', segment, offeringType: 'IPO',
        status: 'OPEN', priceRangeMin: 100, priceRangeMax: 100, lotSize: 1200, issueSize: 399600000,
      })),
    },
    financialStatements: { upsert: vi.fn(), listByIpo: vi.fn(async () => []) },
    ipoValuation: { upsert: valuationUpsert },
    promoters: { replacePromoters: vi.fn(async () => []), replaceAcquisitionRanges: vi.fn(async () => []) },
    intermediaries: { replaceForIpo: vi.fn(async () => []) },
    brlmTrackRecord: { upsert: vi.fn() },
    peerCompanies: { replaceForIpo: vi.fn(async () => []) },
    financialData: { upsert: vi.fn(async (row: unknown) => row) },
    fieldSources: {
      findByField: vi.fn(async (_ipo: string, table: string, column: string) => {
        const r = table === 'ipo_details' ? receipts[column] : undefined;
        return r ? { source: r.source, dataLineage: r.docType ? { docType: r.docType, documentId: 'older' } : {} } : null;
      }),
      trackFieldUpdate: vi.fn(async () => ({})),
    },
    ipoDetailsWriter: { upsert: details },
    ocrPrecedence: { storedDetails: vi.fn(async () => stored), finalDocumentRead: vi.fn(async () => false), corrigendumOnFile: vi.fn(async () => corrigendum), ...(held && { heldByCorrigendum: vi.fn(async () => new Set(held)) }) },
    reservation: { replaceForIpo: reservation },
    sellingShareholders: { replaceForIpo: replaceSellers },
    textFactSwitches: { about: false, strengths: false, sellingShareholders: sellers, objectsQuoted: false },
    fieldExtractionFailures: failures,
    shareFactSwitches: on ? allOn : shareFactSwitches({}),
  } as unknown as FilingPersisterDeps;

  await persistFilingExtraction(
    IPO_ID,
    {
      doc_type: docType, source_doc: 'paptech.pdf', pages: 4, extraction_status: 'OK', unit: 'lakhs', fiscal_years: [],
      fields: fields ?? { ...(cells as any)[DOC], ...extra },
    } as never,
    { docType, apply: true, documentId: 'newer' },
    deps
  );
  return { written: (details.mock.calls[0]?.[1] ?? {}) as Record<string, unknown>, reservation, replaceSellers, failures, valuationUpsert };
}

// OD-241 (airpro, encube, svatantra, incred on staging, 25 Dec 2026): an emptied Chittorgarh fill leaves a
// source record with no docType; the cover-headline ranking must not read it as a stronger document.
describe('filing-persister: a Chittorgarh source record never blocks a document value', () => {
  const COVER = { headline_source: { value: 'PROSPECTUS_COVER', check: { passed: true } } };

  it('saves the shares after the issue from a final prospectus over an emptied Chittorgarh fill', async () => {
    const { written } = await run({
      docType: 'PROSPECTUS',
      stored: { sharesPostIssue: null },
      receipts: { sharesPostIssue: { source: 'CHITTORGARH' } },
      extra: COVER,
    });
    expect(written.sharesPostIssue).toEqual(expect.any(Number));
  });

  it('still keeps a value whose source record names no document', async () => {
    const { written } = await run({
      docType: 'PROSPECTUS',
      stored: { sharesPostIssue: 1 },
      receipts: { sharesPostIssue: { source: 'DRHP' } },
      extra: COVER,
    });
    expect(written).not.toHaveProperty('sharesPostIssue');
  });
});

describe('filing-persister: share facts', () => {
  it('saves nothing from them while the switches are off', async () => {
    const { written, reservation } = await run({ on: false });
    for (const col of ['marketMakerShares', 'sharesPreIssue', 'sharesPostIssue', 'qibSharesOffered']) {
      expect(written).not.toHaveProperty(col);
    }
    expect(reservation).not.toHaveBeenCalled();
  });

  // Apar Advertisers: a corrigendum revised the issue from 24,99,200 to 25,07,200 shares after the RHP.
  it('saves no share count from a filing while a corrigendum is on file for the IPO', async () => {
    const { written, reservation } = await run({ corrigendum: true });
    for (const col of ['marketMakerShares', 'sharesPreIssue', 'sharesPostIssue', 'qibSharesOffered']) {
      expect(written).not.toHaveProperty(col);
    }
    expect(reservation).not.toHaveBeenCalled();
  });

  it('takes the share counts from a filing when the notice on file names none', async () => {
    const { written, reservation } = await run({ corrigendum: true, held: ['holding'] });
    expect(written.marketMakerShares).toBe(204000);
    expect(written).toHaveProperty('sharesPostIssue');
    expect(reservation).toHaveBeenCalledTimes(1);
  });

  it('still takes the shares before the issue when the notice names the share counts', async () => {
    const { written, reservation } = await run({ corrigendum: true, held: ['shareCounts'] });
    expect(written).toHaveProperty('sharesPreIssue');
    for (const col of ['marketMakerShares', 'sharesPostIssue', 'qibSharesOffered']) expect(written).not.toHaveProperty(col);
    expect(reservation).not.toHaveBeenCalled();
  });

  it('lets a later document correct a market maker count an earlier document saved', async () => {
    const { written } = await run({
      docType: 'PROSPECTUS',
      stored: { marketMakerShares: 1 },
      receipts: { marketMakerShares: { source: 'DRHP', docType: 'RHP' } },
    });
    expect(written.marketMakerShares).toBe(204000);
  });

  it('keeps a market maker count the exchange stated', async () => {
    const { written } = await run({ stored: { marketMakerShares: 1 }, receipts: { marketMakerShares: { source: 'NSE' } } });
    expect(written).not.toHaveProperty('marketMakerShares');
  });

  it('keeps an exchange count whose source record still carries an older document type', async () => {
    // field_sources merges lineage, so NSE replacing a document's value leaves the docType behind.
    const { written } = await run({
      docType: 'PROSPECTUS',
      stored: { marketMakerShares: 1 },
      receipts: { marketMakerShares: { source: 'NSE', docType: 'RHP' } },
    });
    expect(written).not.toHaveProperty('marketMakerShares');
  });

  it('keeps a stored market maker count that has no source record', async () => {
    const { written } = await run({ stored: { marketMakerShares: 1 } });
    expect(written).not.toHaveProperty('marketMakerShares');
  });

  it('does not let a red herring replace what the prospectus printed', async () => {
    const { written, reservation } = await run({
      stored: { sharesPostIssue: 1, qibSharesOffered: 1 },
      receipts: {
        sharesPostIssue: { source: 'DRHP', docType: 'PROSPECTUS' },
        qibSharesOffered: { source: 'DRHP', docType: 'PROSPECTUS' },
      },
    });
    expect(written).not.toHaveProperty('sharesPostIssue');
    expect(written).not.toHaveProperty('qibSharesOffered');
    expect(reservation).not.toHaveBeenCalled();
  });

  it('replaces the reservation rows from a document that is allowed to', async () => {
    const { reservation } = await run({});
    expect(reservation).toHaveBeenCalledTimes(1);
  });

  it('saves no seller list while a corrigendum is on file', async () => {
    const value = [{ name: 'A Seller', holderType: 'PROMOTER', sharesOffered: 1000, amountInr: null, quote: 'A Seller 1,000', page: 0 }];
    const extra = {
      selling_shareholders: { value, page: 0, check: { passed: true, name: 'offer_for_sale_table_read' } },
      offer_shares_ofs: { value: 1000, page: 1, check: { passed: true, name: 'issue_table_arithmetic' } },
    };
    expect((await run({ sellers: true, extra })).replaceSellers).toHaveBeenCalledTimes(1);
    expect((await run({ sellers: true, extra, corrigendum: true })).replaceSellers).not.toHaveBeenCalled();
  });

  it('completes no share count from the filing while a corrigendum is on file', async () => {
    const extra = { ofs_stated_shares: { value: 1000, page: 1, check: { passed: true, name: 'offer_for_sale_sentence_read' } } };
    expect(JSON.stringify((await run({ extra })).valuationUpsert.mock.calls)).toContain('ofsShares');
    expect(JSON.stringify((await run({ extra, corrigendum: true })).valuationUpsert.mock.calls)).not.toContain('ofsShares');
  });

  it('saves no offer count from a filing whose only share facts are those counts while a corrigendum is on file', async () => {
    const extra = {
      reservation: { value: null, page: 0, check: { passed: false, name: 'not_read' } },
      shares_pre_issue: { value: null, page: 0, check: { passed: false, name: 'not_read' } },
      shares_post_issue: { value: null, page: 0, check: { passed: false, name: 'not_read' } },
      market_maker_shares: { value: null, page: 0, check: { passed: false, name: 'not_read' } },
      employee_discount: { value: null, page: 0, check: { passed: false, name: 'not_read' } },
      issue_size_shares: { value: { total: 3996000, fresh: 3996000, offer_for_sale: null }, page: 1, check: { passed: true, name: 'issue_table_arithmetic' } },
    };
    expect(JSON.stringify((await run({ extra })).valuationUpsert.mock.calls)).toContain('totalSharesAtCap');
    expect(JSON.stringify((await run({ extra, corrigendum: true })).valuationUpsert.mock.calls)).not.toContain('3996000');
  });
});

// What extract_filing.py emits for Lalbaba's RHP: every category row prints [●] in place of its count.
const blankCell = { value: null, page: 88, check: { name: 'not_extractable', passed: true, detail: 'category_counts_printed_blank' } };
const DOTS = { rsv_qib: blankCell, rsv_nii: blankCell, rsv_retail: blankCell };
const countFailures = (failures: { recordFailure: { mock: { calls: unknown[][] } } }) =>
  failures.recordFailure.mock.calls.map((c) => c[0] as Record<string, unknown>).filter((r) => r.fieldName === 'qibSharesOffered');

describe('filing-persister: category counts the filing prints as dots', () => {
  it('records the printed blank as a stated absence on the count column', async () => {
    const { failures } = await run({ fields: DOTS });
    expect(countFailures(failures)).toEqual([
      expect.objectContaining({ tableName: 'ipo_details', ruleId: 'NOT_PRINTED', cause: 'RHP rsv_qib: category_counts_printed_blank' }),
    ]);
  });

  it('closes an earlier open row before recording again, so one row stays open', async () => {
    const { failures } = await run({ fields: DOTS });
    expect(failures.markResolved.mock.invocationCallOrder[0]).toBeLessThan(failures.recordFailure.mock.invocationCallOrder[0]);
  });

  it('records nothing while the reservation switch is off', async () => {
    const { failures } = await run({ on: false, fields: DOTS });
    expect(countFailures(failures)).toEqual([]);
  });

  it('keeps the record beside a count stored from another source, which stands on it', async () => {
    const { failures } = await run({ fields: DOTS, stored: { qibSharesOffered: 1000 } });
    expect(countFailures(failures)).toHaveLength(1);
  });

  it('records nothing when the filing was only not read', async () => {
    const miss = { value: null, check: { name: 'not_extractable', passed: false, detail: 'rsv_not_found' } };
    const { failures } = await run({ fields: { rsv_qib: miss, rsv_nii: miss } });
    expect(countFailures(failures)).toEqual([]);
  });

  it('closes the record when a later document prints the counts', async () => {
    const { failures, reservation } = await run({ docType: 'PROSPECTUS' });
    expect(reservation).toHaveBeenCalled();
    expect(failures.markResolved).toHaveBeenCalledWith(IPO_ID, 'ipo_details', 'qibSharesOffered', '', 'NOT_PRINTED');
  });
});

describe('filing-persister: market maker name', () => {
  // market_maker_name as scripts/market_maker_name.py emits it for the Paptech RHP.
  const named = {
    market_maker_name: {
      value: 'Aryaman Capital Markets Limited', page: 10, source_text: 'TEXT', check: { passed: true },
      quote: 'Aryaman Capital Markets Limited will act as the Market Maker',
    },
  };

  it('saves the name an SME offer document appoints, whatever the share count switch says', async () => {
    const { written } = await run({ on: false, extra: named });
    expect(written.marketMakerName).toBe('Aryaman Capital Markets Limited');
  });

  it('saves no name on a mainboard issue', async () => {
    const { written } = await run({ segment: 'MAINBOARD', extra: named });
    expect(written).not.toHaveProperty('marketMakerName');
  });

  it('saves no name read off a scanned page', async () => {
    const { written } = await run({ extra: { market_maker_name: { ...named.market_maker_name, source_text: 'OCR' } } });
    expect(written).not.toHaveProperty('marketMakerName');
  });

  it('replaces a Chittorgarh name and keeps an exchange one', async () => {
    const stored = { marketMakerName: 'Some Other Broking Limited' };
    const overCg = await run({ extra: named, stored, receipts: { marketMakerName: { source: 'CHITTORGARH' } } });
    expect(overCg.written.marketMakerName).toBe('Aryaman Capital Markets Limited');
    const overNse = await run({ extra: named, stored, receipts: { marketMakerName: { source: 'NSE' } } });
    expect(overNse.written).not.toHaveProperty('marketMakerName');
  });
});

const noAnchor = { value: null, page: 36, check: { name: 'not_extractable', passed: true, detail: 'offer_has_no_anchor_portion' } };
const anchorRecords = (failures: { recordFailure: { mock: { calls: unknown[][] } } }) =>
  failures.recordFailure.mock.calls.map((c) => c[0] as Record<string, unknown>).filter((r) => r.fieldName === 'anchorSharesOffered');

describe('filing-persister: an offer that states it has no anchor portion', () => {
  it('records the statement on the anchor column, whatever the share switches say', async () => {
    const { failures } = await run({ on: false, fields: { anchor_portion: noAnchor } });
    expect(anchorRecords(failures)).toEqual([
      expect.objectContaining({ tableName: 'ipo_details', ruleId: 'NOT_PRINTED', cause: 'RHP anchor_portion: offer_has_no_anchor_portion' }),
    ]);
  });

  it('closes the record when a later read of a final document no longer states it', async () => {
    const { failures } = await run({ fields: {} });
    expect(anchorRecords(failures)).toEqual([]);
    expect(failures.markResolved).toHaveBeenCalledWith(expect.anything(), 'ipo_details', 'anchorSharesOffered', '', 'NOT_PRINTED');
  });

  it('leaves a Prospectus record alone when the RHP is read again', async () => {
    const { failures } = await run({
      fields: {},
      openFailures: [{ tableName: 'ipo_details', fieldName: 'anchorSharesOffered', cause: 'PROSPECTUS anchor_portion: offer_has_no_anchor_portion' }],
    });
    expect(failures.markResolved).not.toHaveBeenCalledWith(expect.anything(), 'ipo_details', 'anchorSharesOffered', '', 'NOT_PRINTED');
    expect(anchorRecords(failures)).toEqual([]);
  });
});

// Eco Fuel: the red herring's "we have allocated 1.03/34.98/63.99" was corrected to 50/15/35 by a corrigendum.
describe('filing-persister: a split the offer document says it made', () => {
  const split = (check: string) => ({
    ...Object.fromEntries(Object.entries({ qib_pct: 1.03, nii_pct: 34.98, retail_pct: 63.99 }).map(([name, value]) =>
      [name, { value, page: 56, check: { name: check, passed: true } }])),
  });

  it('is not saved while a corrigendum is on file', async () => {
    const { written } = await run({ corrigendum: true, fields: split('allocation_split_as_made') });
    expect(written).not.toHaveProperty('allocationPct');
  });

  it.each([
    ['no corrigendum is on file', false, 'allocation_split_as_made'],
    ['the split is the one the offer states', true, 'allocation_sums_and_qib_floor'],
  ])('is saved when %s', async (_case, corrigendum, check) => {
    const { written } = await run({ corrigendum, fields: split(check) });
    expect(written.allocationPct).toEqual({ qib: 1.03, nii: 34.98, retail: 63.99 });
  });
});
