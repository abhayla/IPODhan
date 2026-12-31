/** E-advert-holding-shares-borrowings: the price band advert's holding, and the two ends of the band after the issue. */
import { describe, it, expect, vi } from 'vitest';
import { persistFilingExtraction } from '../../../src/services/filing-persister.js';
import type { FilingPersisterDeps } from '../../../src/services/filing-persister.js';
import { staleHoldingReason } from '../../../src/services/holding-stale-clear.js';

const IPO_ID = '99999999-8888-7777-6666-555555555555';
const field = (value: number) => ({ value, check: { passed: true } });
const OSWAL = {
  promoter_group_holding_pre_pct: field(93),
  promoter_group_holding_post_pct_at_floor: field(74.45),
  promoter_group_holding_post_pct_at_cap: field(75.03),
};

async function persistAdvert(ownerDocType: string | null, fields: Record<string, unknown> = OSWAL) {
  const track = vi.fn(async (_row: any) => undefined);
  const upsert = vi.fn(async (_row: any) => undefined);
  const valuation = vi.fn(async (_row: any) => undefined);
  const owner = ownerDocType ? { source: 'DRHP', dataLineage: { docType: ownerDocType } } : null;
  const deps = {
    ipoRepository: { findById: vi.fn(async () => ({ id: IPO_ID, companyName: 'Oswal Cables Limited', status: 'UPCOMING' })) },
    financialStatements: { upsert: vi.fn(), listByIpo: vi.fn(async () => []) },
    ipoValuation: { upsert: valuation },
    promoters: { replacePromoters: vi.fn(), replaceAcquisitionRanges: vi.fn() },
    intermediaries: { replaceForIpo: vi.fn() },
    brlmTrackRecord: { upsert: vi.fn() },
    peerCompanies: { replaceForIpo: vi.fn() },
    financialData: { upsert },
    fieldSources: { findByField: vi.fn(async () => owner), trackFieldUpdate: track },
    ipoDetailsWriter: { upsert: vi.fn() },
  } as unknown as FilingPersisterDeps;
  await persistFilingExtraction(IPO_ID, { unit: 'MILLION', fields } as never, { apply: true, docType: 'PRICE_BAND_AD' } as never, deps);
  return { lineage: track.mock.calls.map((c) => c[0]).find((c) => c.tableName === 'ipo_valuation')?.dataLineage, financial: upsert.mock.calls.map((c) => c[0]), valuation: valuation.mock.calls.map((c) => c[0]) };
}

describe('a price band advert gives the promoter and group holding', () => {
  it('stores before the issue, both ends of the band, and no single figure after it', async () => {
    const out = await persistAdvert(null);
    expect(out.financial).toEqual([expect.objectContaining({ promoterHoldingPreIssue: '93' })]);
    expect(out.financial[0].promoterHoldingPostIssue).toBeUndefined();
    expect(out.valuation).toEqual([expect.objectContaining({ holdingPostPctAtFloor: '74.45', holdingPostPctAtCap: '75.03' })]);
  });

  it('leaves the offer document figure in place', async () => {
    const out = await persistAdvert('RHP');
    for (const row of out.financial) expect(row.promoterHoldingPreIssue).toBeUndefined();
  });
});

describe('the mark the page needs before it shows the range (2B.15)', () => {
  const proven = (value: number) => ({ value, check: { passed: true, name: 'advert_holding_is_count_over_post_issue_capital' } });

  it('records both ends when the reader proved them over the post-issue capital', async () => {
    const out = await persistAdvert(null, { ...OSWAL,
      promoter_group_holding_post_pct_at_floor: proven(74.45), promoter_group_holding_post_pct_at_cap: proven(75.03) });
    expect(out.lineage).toMatchObject({ advertHoldingPost: { floor: 74.45, cap: 75.03 } });
  });

  it('records no mark for figures read under the older check', async () => {
    const out = await persistAdvert(null);
    expect(out.lineage).toBeDefined();
    expect(out.lineage).not.toHaveProperty('advertHoldingPost');
  });
});

describe('a stored advert figure when the offer document gives no holding', () => {
  const base = { column: 'promoterHoldingPreIssue', docType: 'RHP', documentId: 'rhp', writtenNow: false, preWritten: false } as const;
  const advert = (basis?: string) => ({ source: 'DRHP', data_lineage: { method: 'FILING_EXTRACTION', docType: 'PRICE_BAND_AD', documentId: 'ad', basis } });

  it('stays when it came from the total rows', () => {
    expect(staleHoldingReason({ ...base, stored: advert('PROMOTER_AND_GROUP') })).toBeNull();
  });

  it("is blanked when it is one person's row", () => {
    expect(staleHoldingReason({ ...base, stored: advert() })).toContain('one promoter row');
  });
});
