import { describe, it, expect } from 'vitest';
import { planLinkedPageChecks } from '../../../src/services/linked-page-check.js';

const fold = (s: string) => s.toLowerCase().replace(/\b(ltd|limited|ipo)\b/g, '').replace(/[^a-z0-9]/g, '');
const row = (over = {}) => ({ id: 'r1', slug: 'alpha', companyName: 'Alpha Ltd', status: 'CLOSED', openDate: '2026-05-03', verifierUrl: 'https://www.chittorgarh.com/ipo/alpha-ipo/100/', held: false, ...over });
const page = (over = {}) => ({ pageId: '100', url: 'u', name: 'Alpha IPO', openDate: '2026-05-03', closeDate: '2026-05-07', ...over });
const verdicts = (rows: unknown[], pages: unknown[]) => planLinkedPageChecks(rows as never, pages as never, fold).map((d) => d.verdict);

describe('planLinkedPageChecks', () => {
  it('a link whose page folds to the stored name is OK', () => {
    expect(verdicts([row()], [page()])).toEqual(['LINK_OK']);
  });
  it('a link to a page named for another company is a name mismatch', () => {
    expect(verdicts([row()], [page({ name: 'Beta IPO' })])).toEqual(['LINK_NAME_MISMATCH']);
  });
  it('two rows holding one page are both flagged shared', () => {
    expect(verdicts([row(), row({ id: 'r2', slug: 'alpha-2' })], [page()])).toEqual(['LINK_PAGE_SHARED', 'LINK_PAGE_SHARED']);
  });
  it('a page missing from the list read is no verdict on the link', () => {
    expect(verdicts([row()], [])).toEqual(['PAGE_NOT_IN_LIST']);
  });
  it('an unlinked row and an out-of-scope row get no decision', () => {
    expect(verdicts([row({ verifierUrl: null }), row({ id: 'r3', inScope: false })], [page()])).toEqual([]);
  });
});
