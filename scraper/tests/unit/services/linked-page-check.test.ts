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
  it('a link to a page named for another company with another window is a name mismatch', () => {
    expect(verdicts([row()], [page({ name: 'Beta IPO', openDate: '2025-01-01', closeDate: '2025-01-05' })])).toEqual(['LINK_NAME_MISMATCH']);
  });
  it('two rows holding one page are both flagged shared', () => {
    expect(verdicts([row(), row({ id: 'r2', slug: 'alpha-2' })], [page()])).toEqual(['LINK_PAGE_SHARED', 'LINK_PAGE_SHARED']);
  });
  it('two rows holding one page are shared even when the list no longer holds it', () => {
    expect(verdicts([row(), row({ id: 'r2', slug: 'alpha-2' })], [])).toEqual(['LINK_PAGE_SHARED', 'LINK_PAGE_SHARED']);
  });
  it('a differing name with an agreeing window is a routine rename, not a review item', () => {
    expect(verdicts([row({ closeDate: '2026-05-07' })], [page({ name: 'Beta IPO' })])).toEqual(['LINK_RENAMED']);
  });
  it('a name that folds to nothing is not judged', () => {
    expect(verdicts([row({ companyName: 'Ltd' })], [page()])).toEqual(['NAME_UNCHECKABLE']);
  });
  it('a hidden holder does not make a page shared', () => {
    expect(verdicts([row(), row({ id: 'r2', slug: 'twin', inScope: false })], [page()])).toEqual(['LINK_OK']);
  });
  it('a page missing from the list read is no verdict on the link', () => {
    expect(verdicts([row()], [])).toEqual(['PAGE_NOT_IN_LIST']);
  });
  it('an unlinked row and an out-of-scope row get no decision', () => {
    expect(verdicts([row({ verifierUrl: null }), row({ id: 'r3', inScope: false })], [page()])).toEqual([]);
  });

  describe('E1684: a same-name relaunch (two list pages of one name)', () => {
    const old = page({ pageId: '100', openDate: '2025-05-03', closeDate: '2025-05-07' });
    const relaunch = page({ pageId: '200', url: 'u2', openDate: '2026-05-03', closeDate: '2026-05-07' });
    it('(a) row linked to the old page with the new window is unsafe', () => {
      expect(verdicts([row()], [old, relaunch])).toEqual(['LINK_NAMESAKE_WINDOW']);
    });
    it('(b) row whose window agrees with its own page stays OK', () => {
      expect(verdicts([row({ verifierUrl: 'https://www.chittorgarh.com/ipo/alpha-ipo/200/' })], [old, relaunch])).toEqual(['LINK_OK']);
    });
    it('(c) one day early window with a namesake stays OK', () => {
      const early = page({ pageId: '100', openDate: '2026-05-04', closeDate: '2026-05-08' });
      expect(verdicts([row({ closeDate: '2026-05-07' })], [early, relaunch])).toEqual(['LINK_OK']);
    });
    it('(d) a missing open date with a namesake is unsafe (fail closed)', () => {
      expect(verdicts([row({ openDate: null })], [old, relaunch])).toEqual(['LINK_NAMESAKE_WINDOW']);
    });
    it('(e) no namesake and a window 20 days off stays OK (the dates repair keeps working)', () => {
      expect(verdicts([row({ openDate: '2026-05-23' })], [page()])).toEqual(['LINK_OK']);
    });
    it('(f) old page outside the list read while a namesake page is in the list is unsafe', () => {
      expect(verdicts([row()], [relaunch])).toEqual(['LINK_NAMESAKE_WINDOW']);
    });
  });
});
