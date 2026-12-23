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
