/**
 * E-shareholding-rhp-overwrite: only a DRHP was stopped after a final document, so an RHP read after
 * the prospectus replaced the prospectus's shareholding and every other table it had printed.
 * Spec basis: §1 document type order (OD-30, OD-154).
 */
import { describe, it, expect, vi } from 'vitest';
vi.mock('../../../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
import { persistFilingExtraction } from '../../../src/services/filing-persister.js';
import type { FilingPersisterDeps } from '../../../src/services/filing-persister.js';

const IPO_ID = '11111111-2222-3333-4444-555555555555';
const f = (value: unknown) => ({ value, check: { passed: true } });

/** Gujarat Victory Forgings prospectus, pp.105 and 111. */
const HOLDING = [
  { holderClass: 'Promoter and promoter group', sharesPre: 67408400, pctPre: 99.94, sharesPost: 55408400, pctPost: 74.93 },
  { holderClass: 'Public and others', sharesPre: 39100, pctPre: 0.06, sharesPost: null, pctPost: 25.07 },
];
/** The same table as an earlier document estimated it. */
const RHP_HOLDING = [{ ...HOLDING[0], sharesPost: 55000000, pctPost: 74.38 }, { ...HOLDING[1], pctPost: 25.62 }];

const fields = (holding: unknown, promoter: string, extra: Record<string, unknown> = {}) =>
  ({
    unit: 'MILLION',
    fields: {
      shareholding: f(holding),
      promoter_names: f([promoter]),
      waca_last_1y: f(10),
      risk_factors: f([{ heading: `Risk named by ${promoter}` }]),
      peer_companies: f([{ name: 'Peer Ltd', pe: promoter === 'Right Name' ? '14.58' : '99' }]),
      ...extra,
    },
  }) as never;

type Receipt = { rowKey: string; fieldName: string; value: string; document: { documentId: string; docType: string; filingDate: null } };

function makeDeps(receipts: Record<string, Receipt[]> | 'unreadable') {
  const calls = {
    shareholding: vi.fn(),
    promoters: vi.fn(),
    ranges: vi.fn(),
    risk: vi.fn(),
    peers: vi.fn(),
    valuation: vi.fn(),
    details: vi.fn(),
  };
  const deps = {
    ipoRepository: { findById: vi.fn(async () => ({ id: IPO_ID, companyName: 'Fixture Ltd', status: 'UPCOMING', registrar: null })) },
    financialStatements: { upsert: vi.fn(), listByIpo: vi.fn(async () => []) },
    ipoValuation: { upsert: calls.valuation },
    promoters: { replacePromoters: calls.promoters, replaceAcquisitionRanges: calls.ranges },
    riskFactors: { replaceForIpo: calls.risk },
    intermediaries: { replaceForIpo: vi.fn() },
    brlmTrackRecord: { upsert: vi.fn() },
    peerCompanies: { replaceForIpo: calls.peers, removeDraftDocumentRows: vi.fn() },
    financialData: { upsert: vi.fn() },
    fieldSources: { findByField: vi.fn(async () => null), trackFieldUpdate: vi.fn() },
    ipoDetailsWriter: { upsert: calls.details },
    shareholding: { replaceForIpo: calls.shareholding },
    ocrPrecedence: {
      textReceipts: vi.fn(async () => []),
      documentRef: vi.fn(async () => null),
      storedDetails: vi.fn(async () => null),
      finalDocumentRead: vi.fn(async () => true),
      tableReceipts: vi.fn(async (_ipo: string, table: string) => {
        if (receipts === 'unreadable') throw new Error('connection lost');
        return receipts[table] ?? [];
      }),
    },
  } as unknown as FilingPersisterDeps;
  return { deps, calls };
}

const persist = (deps: FilingPersisterDeps, x: never, docType: 'RHP' | 'PROSPECTUS') =>
  persistFilingExtraction(IPO_ID, x, { docType, documentId: `${docType}-doc`, apply: true }, deps);

const printed = (docType: string, rowKey: string, fieldName: string, value: string): Receipt => ({
  rowKey,
  fieldName,
  value,
  document: { documentId: `${docType}-doc`, docType, filingDate: null },
});

/** What the persister itself records for a document, so the receipts match the real row keys. */
async function receiptsOf(docType: 'RHP' | 'PROSPECTUS', x: never) {
  const summary = await persist(makeDeps({}).deps, x, docType);
  const out: Record<string, Receipt[]> = {};
  for (const r of summary.receipt_fields) {
    if (r.value === null) continue;
    (out[r.tableName] ??= []).push(printed(docType, r.rowKey, r.fieldName, r.value));
  }
  return out;
}

const LISTS = ['shareholding', 'promoters', 'ranges', 'risk', 'peers'] as const;

describe('an RHP read after the prospectus', () => {
  it('replaces none of the tables the prospectus printed', async () => {
    const receipts = await receiptsOf('PROSPECTUS', fields(HOLDING, 'Right Name'));
    const { deps, calls } = makeDeps(receipts);
    const summary = await persist(deps, fields(RHP_HOLDING, 'Wrong Name', { waca_last_1y: f(12) }), 'RHP');
    for (const name of LISTS) expect(calls[name], name).not.toHaveBeenCalled();
    expect(summary.skipped_lower_priority_source.join('\n')).toContain('ipo_shareholding (');
  });

  it('writes the tables when it prints what the prospectus printed (control)', async () => {
    const x = fields(HOLDING, 'Right Name');
    const { deps, calls } = makeDeps(await receiptsOf('PROSPECTUS', x));
    await persist(deps, x, 'RHP');
    for (const name of LISTS) expect(calls[name], name).toHaveBeenCalled();
  });

  it('writes a table the prospectus never printed (control)', async () => {
    const receipts = await receiptsOf('PROSPECTUS', fields(HOLDING, 'Right Name'));
    delete receipts.ipo_shareholding;
    const { deps, calls } = makeDeps(receipts);
    await persist(deps, fields(RHP_HOLDING, 'Wrong Name'), 'RHP');
    expect(calls.shareholding).toHaveBeenCalledWith(IPO_ID, RHP_HOLDING);
    expect(calls.promoters).not.toHaveBeenCalled();
  });

  it('the prospectus replaces what the RHP printed (control)', async () => {
    const receipts = await receiptsOf('RHP', fields(RHP_HOLDING, 'Wrong Name'));
    const { deps, calls } = makeDeps(receipts);
    await persist(deps, fields(HOLDING, 'Right Name'), 'PROSPECTUS');
    for (const name of LISTS) expect(calls[name], name).toHaveBeenCalled();
  });

  it('keeps the stored tables when the records cannot be read', async () => {
    const { deps, calls } = makeDeps('unreadable');
    await persist(deps, fields(RHP_HOLDING, 'Wrong Name'), 'RHP');
    for (const name of LISTS) expect(calls[name], name).not.toHaveBeenCalled();
  });

  // Valuation figures are price-dependent, where the spec ranks the RHP above the prospectus; the promoter's
  // share count is a post-issue fact, where the prospectus ranks first.
  it('keeps a post-issue ipo_details column the prospectus printed, and writes the columns it did not', async () => {
    const x = (held: number, extra: Record<string, unknown> = {}) =>
      ({ unit: 'MILLION', fields: { promoter_shares_held: f(held), ...extra } }) as never;
    const { deps, calls } = makeDeps(await receiptsOf('PROSPECTUS', x(1000)));
    await persist(deps, x(2000, { upi_cutoff_time: f('5 pm') }), 'RHP');
    const written = calls.details.mock.calls.map((c) => c[1] as Record<string, unknown>);
    expect(written.map((w) => w.promoterSharesHeld).filter((v) => v !== undefined)).toEqual([]);
    expect(written.map((w) => w.upiCutoffTime)).toContain('5 pm');
  });

  it('keeps a price-dependent valuation figure the RHP printed when the prospectus is read after it', async () => {
    const x = (shares: number) => ({ unit: 'MILLION', fields: { ofs_shares: f(shares) } }) as never;
    const { deps, calls } = makeDeps(await receiptsOf('RHP', x(1000)));
    await persist(deps, x(2000), 'PROSPECTUS');
    expect(calls.valuation).not.toHaveBeenCalled();
  });
});
