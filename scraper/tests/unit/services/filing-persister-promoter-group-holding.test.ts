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

  it('writes no document holding on production, and still does on staging', async () => {
    for (const [slot, expected] of [['prod', undefined], ['staging', '84.04']] as const) {
      vi.stubEnv('DEPLOY_SLOT', slot);
      const { deps, upsert, trackFieldUpdate } = makeDeps();
      await persist(deps, {
        promoter_group_holding_pre_pct: field(84.04),
        promoter_group_holding_post_pct: field(60.5),
      });
      vi.unstubAllEnvs();
      const written = upsert.mock.calls.map((c: any[]) => c[0]);
      expect(written.find((w: any) => w.promoterHoldingPreIssue !== undefined)?.promoterHoldingPreIssue).toBe(expected);
      expect(written.every((w: any) => (w.promoterHoldingPostIssue === undefined) === (slot === 'prod'))).toBe(true);
      const tracked = trackFieldUpdate.mock.calls.map((c) => c[0].fieldName);
      expect(tracked.includes('promoterHoldingPreIssue')).toBe(slot === 'staging');
    }
  });
});
