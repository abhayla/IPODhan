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
  extra?: Record<string, unknown>;
  sellers?: boolean;
}

async function run({ on = true, docType = 'RHP', stored = null, receipts = {}, corrigendum = false, extra = {}, sellers = false }: Setup) {
  const details = vi.fn(async (_id: string, _values: Record<string, unknown>) => undefined);
  const reservation = vi.fn(async () => undefined);
  const replaceSellers = vi.fn(async () => undefined);
  const valuationUpsert = vi.fn(async (row: unknown) => row);
  const deps = {
    ipoRepository: {
      findById: vi.fn(async () => ({
        id: IPO_ID, companyName: 'Paptech Corp Limited', slug: 'paptech-corp-ltd', segment: 'SME', offeringType: 'IPO',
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
    ocrPrecedence: { storedDetails: vi.fn(async () => stored), finalDocumentRead: vi.fn(async () => false), corrigendumOnFile: vi.fn(async () => corrigendum) },
    reservation: { replaceForIpo: reservation },
    sellingShareholders: { replaceForIpo: replaceSellers },
    textFactSwitches: { about: false, strengths: false, sellingShareholders: sellers, objectsQuoted: false },
    shareFactSwitches: on ? allOn : shareFactSwitches({}),
  } as unknown as FilingPersisterDeps;

  await persistFilingExtraction(
    IPO_ID,
    {
      doc_type: docType, source_doc: 'paptech.pdf', pages: 4, extraction_status: 'OK', unit: 'lakhs', fiscal_years: [],
      fields: { ...(cells as any)[DOC], ...extra },
    } as never,
    { docType, apply: true, documentId: 'newer' },
    deps
  );
  return { written: (details.mock.calls[0]?.[1] ?? {}) as Record<string, unknown>, reservation, replaceSellers, valuationUpsert };
}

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
