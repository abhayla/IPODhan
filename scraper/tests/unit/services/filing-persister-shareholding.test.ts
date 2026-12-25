/** Part 4b: the read shareholding reaches `ipo_shareholding`, and only when it adds to 100. */
import { describe, it, expect, vi } from 'vitest';
import { persistFilingExtraction } from '../../../src/services/filing-persister.js';
import type { FilingPersisterDeps } from '../../../src/services/filing-persister.js';
import { hasCountingNotice, hasUncheckedCorrigendum } from '../../../src/services/unchecked-corrigendum.js';
import { documentPeerMayBeRemoved } from '../../../src/repositories/peer-company-repository.js';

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

describe('a correction notice that touches only the promoter holding (OD-316)', () => {
  const documents = [
    { id: 'rhp', type: 'RHP', url: 'https://x/RHP.zip', filing_date: '2026-12-11' },
    {
      id: 'notice', type: 'CORRIGENDUM', url: 'https://x/notice.pdf', filing_date: '2026-12-16',
      pages: [
        'Corrigendum: the promoter shareholding after the issue should be read as 71.20% instead of 73.71%. The number of Equity Shares offered remains unchanged.',
      ],
    },
  ];
  const db = { execute: vi.fn(async () => ({ rows: documents })) };

  it('lifts the share-figure hold but still takes no holding from the older filing', async () => {
    expect(await hasUncheckedCorrigendum(db, IPO_ID)).toBe(false);
    const { deps, replaceForIpo } = makeDeps();
    Object.assign(deps, {
      ocrPrecedence: {
        corrigendumOnFile: (id: string) => hasUncheckedCorrigendum(db, id),
        noticeOnFile: (id: string) => hasCountingNotice(db, id),
      },
    });
    await persistFilingExtraction(IPO_ID, extraction(ROWS), { apply: true, docType: 'RHP' } as never, deps);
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
  /** Harit Industries RHP, pp.147-148 lists three peers; the reader returned none, and production holds this one. */
  const HARIT_DETAIL = "peer_comparison_table_incomplete: the document's highest P/E 24.75 is above every peer read";
  const row = (sourceDocumentType: string) => ({ companyName: 'Orbit Exports Limited', dataSource: 'DRHP', sourceDocumentType });

  const refused = (detail: string) =>
    ({ unit: 'MILLION', fields: { peer_companies: { value: null, check: { name: 'not_extractable', passed: true, detail } } } }) as never;

  /** The stored rows left after the read, using the repository's own removal rule. */
  const run = async (docType: string, storedType: string, detail = HARIT_DETAIL) => {
    const { deps } = makeDeps();
    let stored = [row(storedType)];
    const removeDraftDocumentRows = vi.fn(async (_id: string, _why: string, incoming = 'DRHP') => {
      const before = stored.length;
      stored = stored.filter((r) => !documentPeerMayBeRemoved(r, incoming));
      return before - stored.length;
    });
    Object.assign(deps, { peerCompanies: { replaceForIpo: vi.fn(), removeDraftDocumentRows } });
    await persistFilingExtraction(IPO_ID, refused(detail), { apply: true, docType } as never, deps);
    return stored.length;
  };

  it('keeps the row the same RHP stored (Harit, Orbit Exports)', async () => {
    expect(await run('RHP', 'RHP')).toBe(1);
  });

  it.each([
    ['RHP', 'PROSPECTUS'],
    ['PROSPECTUS', 'RHP'],
    ['PROSPECTUS', 'PROSPECTUS'],
    ['DRHP', 'DRHP'],
    ['DRHP', 'RHP'],
  ])('a %s read keeps a row stored from the %s', async (docType, storedType) => {
    expect(await run(docType, storedType)).toBe(1);
  });

  it.each(['RHP', 'PROSPECTUS'])('a %s read removes a row only the draft stored', async (docType) => {
    expect(await run(docType, 'DRHP')).toBe(0);
  });

  it('keeps a draft row when the table was simply not found', async () => {
    expect(await run('RHP', 'DRHP', 'peer_comparison_table_not_in_document')).toBe(1);
  });

  // Ecofuel: ten KPI labels stored from the RHP stayed after a newer reader read the same RHP as stating none.
  it('removes the stored document rows when a re-read proves the filing states no listed peers', async () => {
    expect(await run('RHP', 'RHP', 'peer_comparison_issuer_states_no_listed_peers')).toBe(0);
    expect(await run('RHP', 'PROSPECTUS', 'peer_comparison_issuer_states_no_listed_peers')).toBe(1);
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
