/** Part 4b: the read shareholding reaches `ipo_shareholding`, and only when it adds to 100. */
import { describe, it, expect, vi } from 'vitest';
import { persistFilingExtraction } from '../../../src/services/filing-persister.js';
import type { FilingPersisterDeps } from '../../../src/services/filing-persister.js';

const IPO_ID = '99999999-8888-7777-6666-555555555555';

/** Gujarat Victory Forgings prospectus, pp.105 and 111. */
const ROWS = [
  { holderClass: 'Promoter and promoter group', sharesPre: 67408400, pctPre: 99.94, sharesPost: 55408400, pctPost: 74.93 },
  { holderClass: 'Public and others', sharesPre: 39100, pctPre: 0.06, sharesPost: null, pctPost: 25.07 },
];

const extraction = (rows: unknown) =>
  ({ unit: 'MILLION', fields: { shareholding: { value: rows, check: { passed: true } } } }) as never;

function makeDeps() {
  const replaceForIpo = vi.fn(async () => undefined);
  const deps = {
    ipoRepository: { findById: vi.fn(async () => ({ id: IPO_ID, companyName: 'Gujarat Victory Forgings Limited', status: 'OPEN' })) },
    financialStatements: { upsert: vi.fn(), listByIpo: vi.fn(async () => []) },
    ipoValuation: { upsert: vi.fn() },
    promoters: { replacePromoters: vi.fn(), replaceAcquisitionRanges: vi.fn() },
    intermediaries: { replaceForIpo: vi.fn() },
    brlmTrackRecord: { upsert: vi.fn() },
    peerCompanies: { replaceForIpo: vi.fn() },
    financialData: { upsert: vi.fn() },
    fieldSources: { findByField: vi.fn(async () => null), trackFieldUpdate: vi.fn(async () => undefined) },
    ipoDetailsWriter: { upsert: vi.fn() },
    shareholding: { replaceForIpo },
  } as unknown as FilingPersisterDeps;
  return { deps, replaceForIpo };
}

const persist = (deps: FilingPersisterDeps, rows: unknown) =>
  persistFilingExtraction(IPO_ID, extraction(rows), { apply: true, docType: 'PROSPECTUS' } as never, deps);

describe('shareholding write', () => {
  it('writes both holder classes', async () => {
    const { deps, replaceForIpo } = makeDeps();
    await persist(deps, ROWS);
    expect(replaceForIpo).toHaveBeenCalledWith(IPO_ID, ROWS);
  });

  it('writes nothing when a percentage column does not add to 100', async () => {
    const { deps, replaceForIpo } = makeDeps();
    await persist(deps, [{ ...ROWS[0], pctPost: 45.32 }, ROWS[1]]);
    expect(replaceForIpo).not.toHaveBeenCalled();
  });
});

describe('shareholding clear (admin hold)', () => {
  it('does not clear a held table', async () => {
    const { deps, replaceForIpo } = makeDeps();
    Object.assign(deps, {
      ocrPrecedence: { tableReceipts: vi.fn(async () => [{ rowKey: 'promoter', document: { docType: 'DRHP' } }]) },
      protectionFilter: vi.fn(async (_i: string, table: string, probe: Record<string, unknown>) => ({
        filtered: table === 'ipo_shareholding' ? {} : probe,
      })),
    });
    await persist(deps, []);
    expect(replaceForIpo).not.toHaveBeenCalled();
  });
});

describe('peer table refused as incomplete', () => {
  const refused = (detail: string) =>
    ({ unit: 'MILLION', fields: { peer_companies: { value: null, check: { name: 'not_extractable', passed: true, detail } } } }) as never;
  const run = async (detail: string) => {
    const { deps } = makeDeps();
    const remove = vi.fn(async () => 2);
    Object.assign(deps, { peerCompanies: { replaceForIpo: vi.fn(), removeDraftDocumentRows: remove } });
    await persistFilingExtraction(IPO_ID, refused(detail), { apply: true, docType: 'RHP' } as never, deps);
    return remove;
  };

  it('removes the rows this document type or an older one stored', async () => {
    const remove = await run('peer_comparison_table_incomplete: highest P/E 56.3 not among the parsed rows');
    expect(remove).toHaveBeenCalledWith(IPO_ID, expect.stringContaining('incomplete'), 'RHP');
  });

  it('keeps stored rows when the table was simply not found', async () => {
    expect(await run('peer_comparison_table_not_in_document')).not.toHaveBeenCalled();
  });

  // Ecofuel: ten KPI labels stored from the RHP stayed after a newer reader read the same RHP as stating none.
  it('removes the stored document rows when a re-read proves the filing states no listed peers', async () => {
    const remove = await run('peer_comparison_issuer_states_no_listed_peers');
    expect(remove).toHaveBeenCalledWith(IPO_ID, expect.stringContaining('states no listed peers'), 'RHP');
  });

  it('removes nothing when the read of the table failed', async () => {
    const { deps } = makeDeps();
    const remove = vi.fn(async () => 0);
    Object.assign(deps, { peerCompanies: { replaceForIpo: vi.fn(), removeDraftDocumentRows: remove } });
    const failed = { unit: 'MILLION', fields: { peer_companies: { value: null, check: { name: 'x', passed: false, detail: 'peer_comparison_issuer_states_no_listed_peers' } } } };
    await persistFilingExtraction(IPO_ID, failed as never, { apply: true, docType: 'RHP' } as never, deps);
    expect(remove).not.toHaveBeenCalled();
  });
});
