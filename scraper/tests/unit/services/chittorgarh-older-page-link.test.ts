import { describe, expect, it, vi } from 'vitest';
import { linkOlderUnprovenPages, yearPagesOf, type OlderPageLinkDeps } from '../../../src/services/chittorgarh-older-page-link.js';
import type { ReportPage, StoredRow } from '../../../src/services/chittorgarh-page-link-plan.js';

const row = (id: string, companyName: string, openDate: string, extra: Partial<StoredRow> = {}): StoredRow => ({
  id, slug: id, companyName, status: 'LISTED', openDate, closeDate: openDate, verifierUrl: null, held: false, inScope: true, ...extra,
});
const page = (pageId: string, name: string, openDate: string): ReportPage => ({
  pageId, name, openDate, closeDate: openDate, url: `https://www.chittorgarh.com/ipo/x/${pageId}/`,
});

function deps(over: Partial<OlderPageLinkDeps> = {}) {
  const applied: string[] = [];
  const years: number[] = [];
  const d: OlderPageLinkDeps = {
    loadWanted: async () => new Set(['cms', 'gone']),
    loadRows: async () => [row('cms', 'CMS Info Systems', '2021-12-21'), row('gone', 'No Page', '2022-02-03'), row('proven', 'Proven Co', '2021-05-05')],
    loadKeys: async () => ({ bound: new Map(), rowsWithKey: new Set() }),
    fetchYear: async (year) => {
      years.push(year);
      return year === 2021 ? [page('1203', 'CMS Info Systems Ltd.', '2021-12-21'), page('9', 'Proven Co Ltd.', '2021-05-05')] : [page('5', 'Other Ltd.', '2022-01-01')];
    },
    apply: async (r, p) => { applied.push(`${r.slug}:${p.pageId}`); return true; },
    ...over,
  };
  return { d, applied, years };
}

describe('older IPOs holding unproven figures get their Chittorgarh page link (OD-325)', () => {
  it('links only the wanted rows, by name and open date, and names the rest with a reason', async () => {
    const { d, applied, years } = deps();
    const out = await linkOlderUnprovenPages(d);
    expect(applied).toEqual(['cms:1203']);
    expect(years.sort()).toEqual([2021, 2022]);
    expect(out.linked).toEqual(['cms']);
    expect(out.notLinked).toEqual([expect.objectContaining({ slug: 'gone', verdict: 'NO_NAME_MATCH' })]);
  });

  it('asks Chittorgarh nothing when no older row needs a link', async () => {
    const fetchYear = vi.fn();
    await linkOlderUnprovenPages(deps({ loadWanted: async () => new Set(), fetchYear }).d);
    expect(fetchYear).not.toHaveBeenCalled();
  });

  it('a write that fails is named with its cause and does not stop the next row', async () => {
    const { d } = deps({ apply: async () => { throw new Error('write refused', { cause: { code: '23505' } }); } });
    const out = await linkOlderUnprovenPages(d);
    expect(out.failed).toEqual(['cms: write refused (23505)']);
  });

  it('reads a yearly list row into a page', () => {
    expect(yearPagesOf([{ '~id': 1203, Company: 'CMS Info Systems Ltd.', '~urlrewrite_folder_name': 'cms-info-systems-ipo', '~Issue_Open_Date': '2021-12-21T00:00:00.000Z', '~Issue_Close_Date': '2021-12-23T00:00:00.000Z' }])).toEqual([
      { pageId: '1203', name: 'CMS Info Systems Ltd.', openDate: '2021-12-21', closeDate: '2021-12-23', url: 'https://www.chittorgarh.com/ipo/cms-info-systems-ipo/1203/' },
    ]);
  });
});
