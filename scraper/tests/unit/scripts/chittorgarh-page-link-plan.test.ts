import { describe, it, expect } from 'vitest';
import { foldCompanyIdentity } from '@ipodhan/shared/utils/company-identity-fold';
import { collectReportPages, pageIdOfLink, planPageLinks, type ReportPage, type StoredRow } from '../../../scripts/lib/chittorgarh-page-link-plan';
import { extractHrefFromAnchor, extractTextFromAnchor } from '../../../src/scrapers/chittorgarh-scraper';
import { openDateFromRecord } from '../../../src/scrapers/chittorgarh-report82-fields';

const row = (over: Partial<StoredRow>): StoredRow => ({
  id: 'r1', slug: 'ksh-international-ltd', companyName: 'KSH International Limited', status: 'LISTED', openDate: '2025-12-16', verifierUrl: null, held: false, ...over,
});
const page = (over: Partial<ReportPage>): ReportPage => ({
  pageId: '2454', url: 'https://www.chittorgarh.com/ipo/ksh-international-ipo/2454/', name: 'KSH International', openDate: '2025-12-16', ...over,
});
const plan = (rows: StoredRow[], pages: ReportPage[], bound = new Map<string, string>()) => planPageLinks(rows, pages, bound, foldCompanyIdentity);
const verdicts = (d: ReturnType<typeof plan>) => d.map((x) => `${x.row.id}:${x.verdict}`);

describe('OD-182 page link plan', () => {
  it('links when the folded name and the open date agree with exactly one list page', () => {
    const d = plan([row({})], [page({})]);
    expect(verdicts(d)).toEqual(['r1:LINK']);
    expect(d[0].page?.pageId).toBe('2454');
  });

  it('never links on a name alone: a one-day open date difference is refused (real: K.V.Toys 2025-12-07 vs 12-08)', () => {
    expect(verdicts(plan([row({ openDate: '2025-12-15' })], [page({})]))).toEqual(['r1:OPEN_DATE_DIFFERS']);
    expect(verdicts(plan([row({ openDate: null })], [page({})]))).toEqual(['r1:NO_OPEN_DATE']);
    expect(verdicts(plan([row({})], [page({ openDate: null })]))).toEqual(['r1:OPEN_DATE_DIFFERS']);
  });

  it('reports a row no list page names, an ended offering and a held row', () => {
    expect(verdicts(plan([row({ companyName: 'SIS' })], [page({})]))).toEqual(['r1:NO_NAME_MATCH']);
    expect(verdicts(plan([row({ status: 'WITHDRAWN' })], [page({})]))).toEqual(['r1:ENDED']);
    expect(verdicts(plan([row({ held: true })], [page({})]))).toEqual(['r1:KEEP_HELD']);
  });

  it('a refile is told apart by its open date; two pages on one date are ambiguous', () => {
    const refile = page({ pageId: '3001', url: 'https://www.chittorgarh.com/ipo/ksh-international-ipo/3001/', openDate: '2026-06-01' });
    const d = plan([row({})], [page({}), refile]);
    expect(d[0].verdict).toBe('LINK');
    expect(d[0].page?.pageId).toBe('2454');
    expect(verdicts(plan([row({})], [page({}), { ...refile, openDate: '2025-12-16' }]))).toEqual(['r1:REPORT_AMBIGUOUS']);
  });

  it('refuses a page another row already holds, by link or by source key', () => {
    const owner = row({ id: 'r2', slug: 'other', companyName: 'Other Ltd', verifierUrl: 'https://www.chittorgarh.com/ipo/x-ipo/2454/' });
    expect(verdicts(plan([row({}), owner], [page({})]))).toEqual(['r1:PAGE_TAKEN']);
    expect(verdicts(plan([row({})], [page({})], new Map([['2454', 'r9']])))).toEqual(['r1:PAGE_TAKEN']);
    expect(verdicts(plan([row({})], [page({})], new Map([['2454', 'r1']])))).toEqual(['r1:LINK']);
  });

  it('two unlinked rows reaching one page: neither is linked', () => {
    const twin = row({ id: 'r2', slug: 'ksh-international', companyName: 'KSH INTERNATIONAL LTD' });
    expect(verdicts(plan([row({}), twin], [page({})]))).toEqual(['r1:STORED_AMBIGUOUS', 'r2:STORED_AMBIGUOUS']);
  });

  it('a held, ended or hidden twin still makes the page ambiguous (review finding 1)', () => {
    const twin = (over: Partial<StoredRow>) => row({ id: 'r2', slug: 'ksh-international', companyName: 'KSH INTERNATIONAL LTD', ...over });
    expect(verdicts(plan([row({ held: true }), twin({})], [page({})]))).toEqual(['r1:KEEP_HELD', 'r2:STORED_AMBIGUOUS']);
    expect(verdicts(plan([row({ status: 'WITHDRAWN' }), twin({})], [page({})]))).toEqual(['r1:ENDED', 'r2:STORED_AMBIGUOUS']);
    expect(verdicts(plan([row({ inScope: false }), twin({})], [page({})]))).toEqual(['r2:STORED_AMBIGUOUS']);
  });

  it('a row with a non-Chittorgarh link or with a page key in any state is left for review', () => {
    expect(verdicts(plan([row({ verifierUrl: 'https://example.com/x' })], [page({})]))).toEqual(['r1:OTHER_LINK']);
    expect(verdicts(planPageLinks([row({})], [page({})], new Map(), foldCompanyIdentity, new Set(['r1'])))).toEqual(['r1:KEY_ON_ROW']);
  });

  it('two list rows for one page that disagree on the open date link nothing', () => {
    const pages = collectReportPages(
      [
        { Company: '<a href="/ipo/ksh-international-ipo/2454/">KSH International IPO</a>', '~Issue_Open_Date': '2025-12-16' },
        { Company: '<a href="/ipo/ksh-international-ipo/2454/">KSH International IPO</a>', '~Issue_Open_Date': '2025-12-17' },
      ],
      { href: extractHrefFromAnchor, text: extractTextFromAnchor, openDate: openDateFromRecord }
    );
    expect(verdicts(plan([row({})], pages))).toEqual(['r1:OPEN_DATE_DIFFERS']);
  });

  it('a row that already holds a chittorgarh.com page id gets no decision; a foreign host does not count', () => {
    expect(plan([row({ verifierUrl: 'https://www.chittorgarh.com/ipo/a-ipo/77/' })], [page({})])).toEqual([]);
    expect(pageIdOfLink('https://evil.example/ipo/a-ipo/77/')).toBeNull();
    expect(pageIdOfLink('https://www.chittorgarh.com/ipo/a-ipo/77/')).toBe('77');
  });

  it('reads pages from real-shaped list rows and drops rows with no usable link', () => {
    const pages = collectReportPages(
      [
        { Company: '<a href="/ipo/ksh-international-ipo/2454/" title="x">KSH International IPO</a>', '~Issue_Open_Date': '2025-12-16T00:00:00' },
        { Company: '<a href="/ipo/ksh-international-ipo/2454/">KSH International IPO</a>', '~Issue_Open_Date': '2025-12-16' },
        { Company: 'No Link IPO', '~Issue_Open_Date': '2025-12-16' },
      ],
      { href: extractHrefFromAnchor, text: extractTextFromAnchor, openDate: openDateFromRecord }
    );
    expect(pages).toEqual([{ pageId: '2454', url: 'https://www.chittorgarh.com/ipo/ksh-international-ipo/2454/', name: 'KSH International', openDate: '2025-12-16' }]);
  });
});
