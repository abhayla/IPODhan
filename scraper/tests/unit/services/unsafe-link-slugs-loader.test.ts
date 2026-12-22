import { describe, it, expect, vi } from 'vitest';

const checks = [
  { row: { slug: 'a' }, verdict: 'LINK_NAME_MISMATCH' },
  { row: { slug: 'b' }, verdict: 'LINK_OK' },
  { row: { slug: 'c' }, verdict: 'LINK_PAGE_SHARED' },
];
vi.mock('../../../src/services/chittorgarh-page-link.js', () => ({ loadPageLinkRows: async () => [], reportPagesOf: () => [] }));
vi.mock('../../../src/services/linked-page-check.js', () => ({ planLinkedPageChecks: () => checks }));
vi.mock('../../../src/services/page-link-judge.js', () => ({ judgeLinkedChecks: async (d: { checks: unknown }) => d.checks }));
const built = vi.hoisted(() => ({ value: new Set<string>() }));
vi.mock('../../../src/services/unsafe-link-slugs.js', async (orig) => ({ ...(await orig() as object), unsafeLinkSlugs: () => built.value }));

import { loadUnsafeLinkVerdicts } from '../../../src/services/unsafe-link-slugs-loader.js';

describe('E1675: loadUnsafeLinkVerdicts', () => {
  it('returns the unsafe slugs when the builder agrees with the independent count', async () => {
    built.value = new Set(['a', 'c']);
    const v = await loadUnsafeLinkVerdicts({} as never, []);
    expect(v.sizeMismatch).toBe(false);
    expect([...v.slugs].sort()).toEqual(['a', 'c']);
  });
  it('fails closed: a builder that returns too few makes EVERY linked row unsafe', async () => {
    built.value = new Set(['a']);
    const v = await loadUnsafeLinkVerdicts({} as never, []);
    expect(v.sizeMismatch).toBe(true);
    expect([...v.slugs].sort()).toEqual(['a', 'b', 'c']);
  });
});
