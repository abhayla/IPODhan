import { describe, it, expect } from 'vitest';
import { unsafeLinkSlugs, countLinkVerdicts, requireSkipSlugs, UNSAFE_LINK_VERDICTS, unsafeVerdictCount } from '../../../src/services/unsafe-link-slugs';

const check = (slug: string, verdict: string) => ({ row: { slug }, verdict }) as never;
const seven = [check('a', 'LINK_OK'), check('b', 'LINK_RENAMED'), check('c', 'LINK_NAME_MISMATCH'), check('d', 'LINK_PAGE_SHARED'), check('e', 'PAGE_NOT_IN_LIST'), check('f', 'NAME_UNCHECKABLE'), check('g', 'LINK_NAMESAKE_WINDOW'), check('h', 'LINK_SCORE_FAIL'), check('i', 'LINK_NEVER_JUDGED'), check('j', 'NO_SECOND_SOURCE')];

describe('E1674 unsafe-link set', () => {
  it('holds exactly the verdicts that could not prove the page is the row\'s own', () => {
    expect([...unsafeLinkSlugs(seven)].sort()).toEqual(['c', 'd', 'f', 'g', 'h', 'i', 'j']);
    expect([...UNSAFE_LINK_VERDICTS].sort()).toEqual(['LINK_NAMESAKE_WINDOW', 'LINK_NAME_MISMATCH', 'LINK_NEVER_JUDGED', 'LINK_PAGE_SHARED', 'LINK_SCORE_FAIL', 'NAME_UNCHECKABLE', 'NO_SECOND_SOURCE']);
  });
  it('counts every verdict, zero where none', () => {
    expect(countLinkVerdicts(seven)).toEqual({ LINK_OK: 1, LINK_RENAMED: 1, LINK_NAME_MISMATCH: 1, LINK_PAGE_SHARED: 1, NAME_UNCHECKABLE: 1, PAGE_NOT_IN_LIST: 1, LINK_NAMESAKE_WINDOW: 1, LINK_SCORE_FAIL: 1, LINK_NEVER_JUDGED: 1, NO_SECOND_SOURCE: 1 });
    expect(countLinkVerdicts([])).toEqual({ LINK_OK: 0, LINK_RENAMED: 0, LINK_NAME_MISMATCH: 0, LINK_PAGE_SHARED: 0, NAME_UNCHECKABLE: 0, PAGE_NOT_IN_LIST: 0, LINK_NAMESAKE_WINDOW: 0, LINK_SCORE_FAIL: 0, LINK_NEVER_JUDGED: 0, NO_SECOND_SOURCE: 0 });
  });
  it('size equals the independent count, so a builder that drops a verdict is detectable', () => {
    const c = countLinkVerdicts(seven);
    expect(unsafeLinkSlugs(seven).size).toBe(unsafeVerdictCount(c));
  });
  it('a missing set throws, never reads as an empty set', () => {
    expect(() => requireSkipSlugs(undefined, 'dates pass')).toThrow(/skipSlugs is required/);
    expect(() => requireSkipSlugs([] as never, 'dates pass')).toThrow(/skipSlugs is required/);
    expect(requireSkipSlugs(new Set(), 'dates pass').size).toBe(0);
  });
});
