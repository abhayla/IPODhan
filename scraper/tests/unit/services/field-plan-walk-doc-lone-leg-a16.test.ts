// implements: A16 (F-248, F-51 "arithmetically impossible") -- the DOC walk must not write a lone fresh or OFS leg
// larger than the whole issue. Adroit shape: OFS 1,520,900,000 against ipos.issue_size 1,507,100,000.
import { describe, it, expect, vi } from 'vitest';
import { buildDocFetcher, type DocFetcherDeps } from '../../../src/services/field-plan-walk-doc-fetcher.js';
import { EXTRACTOR_VERSION } from '../../../src/services/filing-auto-persist.js';

const IPO_ID = '00000000-0000-4000-8000-000000000a16';
const RHP_ID = '00000000-0000-4000-8000-00000000a161';
const DOCS = [{ id: RHP_ID, type: 'RHP', extractionStatus: 'COMPLETED', isActive: true, sha256: 'e'.repeat(64), filingDate: '2026-09-24' }];

function deps(o: { receipt: string; details?: Record<string, unknown>; issueSize?: string | null }): DocFetcherDeps {
  const receipts = new Map([[RHP_ID, new Map<string, string | null>([['ipo_details||ofsIssue', o.receipt]])]]);
  return {
    fieldSources: { findByField: vi.fn().mockResolvedValue(null) } as any,
    ipoRepository: { findById: vi.fn().mockResolvedValue({ id: IPO_ID, issueSize: o.issueSize === undefined ? '1507100000' : o.issueSize }) } as any,
    documentRepository: { findByIPO: vi.fn().mockResolvedValue(DOCS) } as any,
    manifestDocumentType: () => 'RHP',
    isDocCapable: () => true,
    ipoDetailsReader: { findByIpoId: vi.fn().mockResolvedValue({ issueType: 'BOOK_BUILDING', freshIssue: null, ofsIssue: null, ...(o.details ?? {}) }) } as any,
    receiptReader: vi.fn().mockResolvedValue(receipts),
    receiptMarkReader: vi.fn().mockResolvedValue('TEXT'),
    recordedVersionReader: vi.fn(async () => new Map([[RHP_ID, EXTRACTOR_VERSION]])),
  };
}

describe('A16 — the DOC walk and a lone leg larger than the issue', () => {
  it('refuses an empty OFS column filled with a value above the whole issue (lone leg)', async () => {
    const a: any = await buildDocFetcher(deps({ receipt: '1520900000' }))(IPO_ID, 'ipo_details', '', 'ofs_issue');
    expect(a.outcome).toBe('CHECK_FAILED');
    expect(a.reason).toMatch(/larger than the whole issue size/);
  });

  it('fills the empty OFS column when the value fits inside the issue', async () => {
    const a: any = await buildDocFetcher(deps({ receipt: '180900000' }))(IPO_ID, 'ipo_details', '', 'ofs_issue');
    expect(a.outcome).toBe('SUPPLIED');
  });

  it('refuses an OFS value above the whole issue even when the other leg is stored (Chittorgarh filled both)', async () => {
    const a: any = await buildDocFetcher(deps({ receipt: '1520900000', details: { freshIssue: '100' } }))(IPO_ID, 'ipo_details', '', 'ofs_issue');
    expect(a.outcome).toBe('CHECK_FAILED');
  });

  it('does not apply the rule with no stored issue size', async () => {
    const a: any = await buildDocFetcher(deps({ receipt: '1520900000', issueSize: null }))(IPO_ID, 'ipo_details', '', 'ofs_issue');
    expect(a.outcome).toBe('SUPPLIED');
  });

  it('replace path: a stored OFS (owner CHITTORGARH) is not replaced by a larger-than-issue document value', async () => {
    const d = deps({ receipt: '1520900000', details: { ofsIssue: '180900000', freshIssue: '1326200000' } });
    (d.fieldSources as any).findByField = vi.fn().mockResolvedValue({ source: 'CHITTORGARH', dataLineage: {} });
    const a: any = await buildDocFetcher(d)(IPO_ID, 'ipo_details', '', 'ofs_issue', { ranks: ['DOC', 'CHITTORGARH'] });
    expect(a.outcome).not.toBe('SUPPLIED');
    expect(a.value).not.toBe(1520900000);
  });
});
