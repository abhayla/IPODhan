/** Row E-holding-from-filing: a holding figure the read filing does not support is not shown beside one it does. */
import { describe, it, expect, vi } from 'vitest';
import { staleHoldingReason, filingSupportsShares, AWAITS_PRICE_REASON } from '../../../src/services/holding-stale-clear.js';
import { persistFilingExtraction } from '../../../src/services/filing-persister.js';
import type { FilingPersisterDeps } from '../../../src/services/filing-persister.js';

const IPO_ID = '99999999-8888-7777-6666-555555555555';
const stored = (docType: string) => ({ source: 'DRHP', data_lineage: { method: 'FILING_EXTRACTION', docType, documentId: 'older' } });

/** One IPO's three holding columns and their provenance, behind the SQL the persister runs. */
function store(values: Record<string, number | null>, provenance: Record<string, ReturnType<typeof stored>>) {
  const render = (query: any): { text: string; params: unknown[] } => {
    let text = '';
    const params: unknown[] = [];
    const walk = (chunk: any): void => {
      if (chunk && Array.isArray(chunk.queryChunks)) chunk.queryChunks.forEach(walk);
      else if (chunk && Array.isArray(chunk.value)) text += chunk.value.join('');
      else if (chunk && typeof chunk.value === 'string') text += chunk.value;
      else {
        params.push(chunk);
        text += '?';
      }
    };
    walk(query);
    return { text, params };
  };
  const execute = vi.fn(async (query: any) => {
    const { text, params } = render(query);
    const column = Object.keys(values).find((c) => text.includes(c));
    if (/UPDATE/.test(text) && column) values[column] = null;
    else if (/AS v FROM/.test(text) && column) return { rows: [{ v: values[column] }] };
    else if (/SELECT source, data_lineage FROM field_sources/.test(text)) {
      const camel = params.find((p) => typeof p === 'string' && p.startsWith('promoter')) as string;
      return { rows: provenance[camel] ? [provenance[camel]] : [] };
    } else if (/protected_fields|scraper_locked|field_protection/i.test(text)) return { rows: [{ id: IPO_ID, scraper_locked: false }] };
    return { rows: [] };
  });
  const db = { transaction: async (fn: any) => fn({ execute }) };
  return { db, values };
}

describe('staleHoldingReason', () => {
  const base = { docType: 'RHP', documentId: 'rhp', writtenNow: false, preWritten: true } as const;

  it('blanks an after-issue figure when the filing gives only the before-issue one', () => {
    expect(staleHoldingReason({ ...base, column: 'promoterHoldingPostIssue', stored: stored('PRICE_BAND_AD') })).toBe(AWAITS_PRICE_REASON);
  });

  it('keeps an after-issue figure the same read wrote', () => {
    expect(staleHoldingReason({ ...base, column: 'promoterHoldingPostIssue', writtenNow: true, stored: stored('RHP') })).toBeNull();
  });

  it("keeps a prospectus figure while the RHP is read, and an admin's value", () => {
    expect(staleHoldingReason({ ...base, column: 'promoterHoldingPostIssue', stored: stored('PROSPECTUS') })).toBeNull();
    expect(staleHoldingReason({ ...base, column: 'promoterSharesHeld', stored: { source: 'ADMIN', data_lineage: {} } })).toBeNull();
  });

  it('keeps a figure the same filing gave when it is read again and missed', () => {
    const same = { source: 'DRHP', data_lineage: { method: 'FILING_EXTRACTION', docType: 'RHP', documentId: 'rhp' } };
    expect(staleHoldingReason({ ...base, column: 'promoterHoldingPostIssue', stored: same })).toBeNull();
  });

  it('blanks a website figure the filing does not give', () => {
    const cg = { source: 'CHITTORGARH', data_lineage: {} };
    expect(staleHoldingReason({ ...base, preWritten: false, column: 'promoterHoldingPreIssue', stored: cg })).toContain('website');
  });

  it('blanks an advert or draft figure the final filing does not give', () => {
    const noPre = { ...base, preWritten: false, column: 'promoterHoldingPreIssue' } as const;
    expect(staleHoldingReason({ ...noPre, stored: stored('PRICE_BAND_AD') })).toContain('one promoter row');
    expect(staleHoldingReason({ ...noPre, stored: stored('DRHP') })).toContain('draft');
    expect(staleHoldingReason({ ...noPre, docType: 'PROSPECTUS', stored: stored('RHP') })).toBeNull();
    expect(staleHoldingReason({ ...noPre, docType: 'DRHP', stored: stored('DRHP') })).toBeNull();
  });
});

describe('filingSupportsShares', () => {
  const filing = { groupShares: null, totalShares: 108338061, prePct: 84.04 };

  it("keeps the group's count and drops one promoter's row", () => {
    expect(filingSupportsShares(91050774, filing)).toBe(true);
    expect(filingSupportsShares(91050774, { ...filing, totalShares: null, groupShares: 91050774 })).toBe(true);
    expect(filingSupportsShares(57404226, filing)).toBe(false);
    expect(filingSupportsShares(91050774, { ...filing, prePct: null })).toBe(false);
  });
});

// Travelstack (draft 90.42, final 25.48) and Supreet (draft 81.26, final 73.22), in both reading orders.
describe.each([
  ['Travelstack', 90.42, 25.48],
  ['Supreet', 81.26, 73.22],
])("%s: a draft's holding is never shown once the final filing is read", (_name, draft, final) => {
  const run = async (
    docType: string,
    pre: number | null,
    db: unknown,
    finalRead: boolean,
    extra: { receipts?: unknown[]; post?: number } = {}
  ) => {
    const upsert = vi.fn(async () => undefined);
    const deps = {
      ipoRepository: { findById: vi.fn(async () => ({ id: IPO_ID, companyName: 'X Limited', status: 'CLOSED' })) },
      financialStatements: { upsert: vi.fn(), listByIpo: vi.fn(async () => []) },
      ipoValuation: { upsert: vi.fn() },
      promoters: { replacePromoters: vi.fn(), replaceAcquisitionRanges: vi.fn() },
      intermediaries: { replaceForIpo: vi.fn() },
      brlmTrackRecord: { upsert: vi.fn() },
      peerCompanies: { replaceForIpo: vi.fn() },
      financialData: { upsert },
      fieldSources: { findByField: vi.fn(async () => null), trackFieldUpdate: vi.fn() },
      ipoDetailsWriter: { upsert: vi.fn() },
      rereadAnswerDb: db,
      ocrPrecedence: {
        storedDetails: vi.fn(async () => null),
        finalDocumentRead: vi.fn(async () => finalRead),
        documentRef: vi.fn(async () => null),
        corrigendumOnFile: vi.fn(async () => false),
        tableReceipts: vi.fn(async (_id: string, table: string) => (table === 'financial_data' ? (extra.receipts ?? []) : [])),
      },
    } as unknown as FilingPersisterDeps;
    const fields = {
      ...(pre === null ? {} : { promoter_group_holding_pre_pct: { value: pre, check: { passed: true } } }),
      ...(extra.post ? { promoter_group_holding_post_pct: { value: extra.post, check: { passed: true } } } : {}),
    };
    await persistFilingExtraction(IPO_ID, { unit: 'MILLION', fields } as never, { apply: true, docType } as never, deps);
    return (upsert.mock.calls as any[])
      .flatMap((c) => [c[0].promoterHoldingPreIssue, c[0].promoterHoldingPostIssue])
      .filter(Boolean);
  };

  it('draft first: the final figure replaces it', async () => {
    const { db } = store({ promoter_holding_pre_issue: draft, promoter_holding_post_issue: null, promoter_shares_held: null }, {});
    expect(await run('RHP', final, db, false)).toEqual([String(final)]);
  });

  it('draft first, and the final filing gives no figure: the draft figure is blanked', async () => {
    const { db, values } = store(
      { promoter_holding_pre_issue: draft, promoter_holding_post_issue: null, promoter_shares_held: null },
      { promoterHoldingPreIssue: stored('DRHP') }
    );
    await run('RHP', null, db, false);
    expect(values.promoter_holding_pre_issue).toBeNull();
  });

  it('final first: the draft read later writes nothing and clears nothing', async () => {
    const { db, values } = store(
      { promoter_holding_pre_issue: final, promoter_holding_post_issue: null, promoter_shares_held: null },
      { promoterHoldingPreIssue: stored('RHP') }
    );
    expect(await run('DRHP', draft, db, true)).toEqual([]);
    expect(values.promoter_holding_pre_issue).toBe(final);
  });

  // A version bump reads the prospectus first and the RHP after it.
  it('writes no after-issue figure from an RHP read after the prospectus', async () => {
    const { db } = store({ promoter_holding_pre_issue: final, promoter_holding_post_issue: null, promoter_shares_held: null }, {});
    const receipts = [{ rowKey: '', fieldName: 'promoterHoldingPreIssue', value: String(final), document: { documentId: 'pro', docType: 'PROSPECTUS' } }];
    const written = await run('RHP', final, db, false, { receipts, post: 20 });
    expect(written).toEqual([]);
  });

  it('blanks the older after-issue figure and shares line beside a new before-issue figure', async () => {
    const { db, values } = store(
      { promoter_holding_pre_issue: 28.79, promoter_holding_post_issue: 16.94, promoter_shares_held: 57404226 },
      {
        promoterHoldingPreIssue: stored('PRICE_BAND_AD'),
        promoterHoldingPostIssue: stored('PRICE_BAND_AD'),
        promoterSharesHeld: stored('PRICE_BAND_AD'),
      }
    );
    await run('RHP', final, db, false);
    expect(values.promoter_holding_post_issue).toBeNull();
    expect(values.promoter_shares_held).toBeNull();
  });
});
