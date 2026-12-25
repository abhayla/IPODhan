/** E-sme-sub-zero item 4: "promoter holding" is promoter plus promoter group, and says so in its lineage. */
import { describe, it, expect, vi } from 'vitest';
import { persistFilingExtraction } from '../../../src/services/filing-persister.js';
import type { FilingPersisterDeps } from '../../../src/services/filing-persister.js';

const IPO_ID = '99999999-8888-7777-6666-555555555555';
const field = (value: number) => ({ value, check: { passed: true } });

function makeDeps() {
  const upsert = vi.fn(async () => undefined);
  const trackFieldUpdate = vi.fn(async (_u: any) => undefined);
  const deps = {
    ipoRepository: { findById: vi.fn(async () => ({ id: IPO_ID, companyName: 'Integris Medtech Limited', status: 'LISTED' })) },
    financialStatements: { upsert: vi.fn(), listByIpo: vi.fn(async () => []) },
    ipoValuation: { upsert: vi.fn() },
    promoters: { replacePromoters: vi.fn(), replaceAcquisitionRanges: vi.fn() },
    intermediaries: { replaceForIpo: vi.fn() },
    brlmTrackRecord: { upsert: vi.fn() },
    peerCompanies: { replaceForIpo: vi.fn() },
    financialData: { upsert },
    fieldSources: { findByField: vi.fn(async () => null), trackFieldUpdate },
    ipoDetailsWriter: { upsert: vi.fn() },
  } as unknown as FilingPersisterDeps;
  return { deps, upsert, trackFieldUpdate };
}

const persist = (deps: FilingPersisterDeps, fields: Record<string, unknown>) =>
  persistFilingExtraction(IPO_ID, { unit: 'MILLION', fields } as never, { apply: true, docType: 'RHP' } as never, deps);

describe('financial_data promoter holding', () => {
  it("stores the promoter and group figure, never one promoter's row (Integris 28.79% beside 84.04%)", async () => {
    const { deps, upsert, trackFieldUpdate } = makeDeps();
    await persist(deps, {
      promoter_holding_pre_pct: field(28.79),
      promoter_holding_post_pct_at_cap: field(16.94),
      promoter_group_holding_pre_pct: field(84.04),
    });
    const written = upsert.mock.calls.map((c: any[]) => c[0]);
    expect(written.some((w: any) => w.promoterHoldingPreIssue === '84.04')).toBe(true);
    expect(written.every((w: any) => w.promoterHoldingPostIssue === undefined)).toBe(true);
    const lineage = trackFieldUpdate.mock.calls.map((c) => c[0]).find((u) => u.fieldName === 'promoterHoldingPreIssue');
    expect(lineage?.dataLineage).toMatchObject({ basis: 'PROMOTER_AND_GROUP' });
  });

  it("writes no promoter holding when only a single promoter's row was read", async () => {
    const { deps, upsert } = makeDeps();
    await persist(deps, { promoter_holding_pre_pct: field(61.15), promoter_holding_post_pct_at_cap: field(52.02) });
    for (const [w] of upsert.mock.calls as any[]) expect(w.promoterHoldingPreIssue).toBeUndefined();
  });

});

// A corrigendum can revise the holding the offer document prints.
describe('financial_data promoter holding while a corrigendum is on file', () => {
  it('takes no holding from the document', async () => {
    const { deps, upsert } = makeDeps();
    const replaceForIpo = vi.fn(async () => undefined);
    (deps as any).shareholding = { replaceForIpo };
    (deps as any).ocrPrecedence = {
      storedDetails: vi.fn(async () => null),
      finalDocumentRead: vi.fn(async () => false),
      corrigendumOnFile: vi.fn(async () => true),
    };
    const rows = [
      { holderClass: 'Promoter and promoter group', sharesPre: null, pctPre: 84.04, sharesPost: null, pctPost: null },
      { holderClass: 'Public and others', sharesPre: null, pctPre: 15.96, sharesPost: null, pctPost: null },
    ];
    await persist(deps, {
      promoter_group_holding_pre_pct: field(84.04),
      promoter_group_holding_post_pct: field(61.5),
      shareholding: { value: rows, check: { passed: true } },
    });
    expect(replaceForIpo).not.toHaveBeenCalled();
    for (const [w] of upsert.mock.calls as any[]) {
      expect(w.promoterHoldingPreIssue).toBeUndefined();
      expect(w.promoterHoldingPostIssue).toBeUndefined();
    }
  });
});

// InCred, 2026: the 9 Dec corrigendum revised only the offer counts, and the 11 Dec prospectus was filed after it.
// The stored 0.75% (one promoter's row) must be replaced by the prospectus figure, not held. A fixed-price
// prospectus is filed before the open, so a corrigendum can still correct it: that one is held.
describe('a prospectus while a corrigendum is on file', () => {
  const run = async (priceRangeMin: string, priceRangeMax: string) => {
    const { deps, upsert } = makeDeps();
    (deps as any).ipoRepository.findById = vi.fn(async () => ({
      id: IPO_ID, companyName: 'InCred Holdings Limited', status: 'LISTED', priceRangeMin, priceRangeMax,
    }));
    (deps as any).fieldSources.findByField = vi.fn(async () => ({ source: 'DRHP', dataLineage: {} }));
    (deps as any).ocrPrecedence = {
      storedDetails: vi.fn(async () => null),
      finalDocumentRead: vi.fn(async () => false),
      documentRef: vi.fn(async () => null),
      corrigendumOnFile: vi.fn(async () => true),
    };
    await persistFilingExtraction(
      IPO_ID,
      { unit: 'MILLION', fields: { promoter_group_holding_pre_pct: field(21.05) } } as never,
      { apply: true, docType: 'PROSPECTUS' } as never,
      deps
    );
    return upsert.mock.calls.map((c: any[]) => c[0]).map((w: any) => w.promoterHoldingPreIssue).filter(Boolean);
  };

  it('replaces the stored figure when the issue is book-built', async () => {
    expect(await run('123', '130')).toEqual(['21.05']);
  });

  it('holds the figure when the issue is fixed-price', async () => {
    expect(await run('123', '123')).toEqual([]);
  });
});

// Integris, Encube, Oswal: production filed one promoter's row from the price band advert. An advert outranks
// an RHP for a figure after the issue, so without this the group figure from the RHP is never written.
describe('a holding an older reader filed from a price band advert', () => {
  const run = async (storedDocType: string) => {
    const { deps, upsert } = makeDeps();
    (deps as any).ocrPrecedence = {
      storedDetails: vi.fn(async () => null),
      finalDocumentRead: vi.fn(async () => false),
      documentRef: vi.fn(async () => null),
      corrigendumOnFile: vi.fn(async () => false),
      tableReceipts: vi.fn(async (_id: string, table: string) =>
        table === 'financial_data'
          ? [{ rowKey: '', fieldName: 'promoterHoldingPreIssue', value: '28.79', document: { documentId: 'older', docType: storedDocType } }]
          : []
      ),
    };
    await persist(deps, { promoter_group_holding_pre_pct: field(84.04) });
    return upsert.mock.calls.map((c: any[]) => c[0]).map((w: any) => w.promoterHoldingPreIssue).filter(Boolean);
  };

  it('is replaced by the RHP group figure', async () => {
    expect(await run('PRICE_BAND_AD')).toEqual(['84.04']);
  });

  it('still yields to a later offer document', async () => {
    expect(await run('PROSPECTUS')).toEqual([]);
  });
});
