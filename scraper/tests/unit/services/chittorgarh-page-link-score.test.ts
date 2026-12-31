/** Requirement 3.8 (D41, OD-250): a new Chittorgarh page link is chosen by score; 9 or more and 3 ahead, else held. */
import { describe, it, expect } from 'vitest';
import { planPageLinks, type ReportPage, type StoredRow } from '../../../src/services/chittorgarh-page-link-plan.js';
import { foldListIdentity } from '../../../src/services/list-name-fold.js';

const row = (over: Partial<StoredRow> = {}): StoredRow => ({
  id: 'r1', slug: 'acme-solar', companyName: 'Acme Solar Holdings Limited', status: 'OPEN', openDate: '2026-12-28', closeDate: '2026-12-30', verifierUrl: null, held: false, ...over,
});
const page = (pageId: string, over: Partial<ReportPage> = {}): ReportPage => ({
  pageId, url: `https://www.chittorgarh.com/ipo/p-ipo/${pageId}/`, name: 'Acme Solar Holdings', openDate: '2026-12-28', closeDate: '2026-12-30', ...over,
});
const plan = (rows: StoredRow[], pages: ReportPage[]) => planPageLinks(rows, pages, new Map(), foldListIdentity);
const one = (r: StoredRow, pages: ReportPage[]) => plan([r], pages)[0];

describe('page link by score (requirement 3.8)', () => {
  it('same name and dates: linked, and the decision carries its score and the next one', () => {
    const d = one(row(), [page('1'), page('2', { name: 'Zed Foods', openDate: '2026-01-05', closeDate: '2026-01-07' })]);
    expect(d).toMatchObject({ verdict: 'LINK', score: 14, nextScore: -12 });
    expect(d.page?.pageId).toBe('1');
  });

  it('a shortened name that no exact-name fold joins is linked when the dates agree', () => {
    const d = one(row({ companyName: 'Oravel Stays Limited' }), [page('1', { name: 'Oravel Stays (OYO)' })]);
    expect(d).toMatchObject({ verdict: 'LINK', score: 10.5 });
  });

  it('a tie is held', () => {
    const d = one(row(), [page('1'), page('2')]);
    expect(d).toMatchObject({ verdict: 'SCORE_HELD', score: 14, nextScore: 14 });
    expect(d.reason).toContain('NO_CLEAR_LEAD');
  });

  it('a lead under 3 is held; a lead of 3 links', () => {
    const sized = row({ issueSize: 1_000_000_000 });
    expect(one(sized, [page('1'), page('2', { name: 'Acme Solar Holding', issueSize: null })]).verdict).toBe('SCORE_HELD');
    const d = one(sized, [page('1', { issueSize: 1_000_000_000 }), page('2', { name: 'Acme Solar Holding' })]);
    expect(d).toMatchObject({ verdict: 'LINK', score: 17, nextScore: 14 });
  });

  it('below 9 is held: name and a one-day-early window alone prove too little', () => {
    const d = one(row({ openDate: '2026-12-27', closeDate: '2026-12-29' }), [page('1')]);
    expect(d).toMatchObject({ verdict: 'SCORE_HELD', score: 7 });
    expect(one(row({ openDate: '2026-12-27', closeDate: '2026-12-29', issueSize: 5e8 }), [page('1', { issueSize: 5e8 })]).verdict).toBe('LINK');
  });

  it('two companies with similar names opening the same days: each takes its own page', () => {
    const rows = [
      row({ id: 'a', slug: 'a', companyName: 'Patel Foods Limited', issueSize: 5e8 }),
      row({ id: 'b', slug: 'b', companyName: 'Patel Tools Limited', issueSize: 9e8 }),
    ];
    const pages = [page('1', { name: 'Patel Foods', issueSize: 5e8 }), page('2', { name: 'Patel Tools', issueSize: 9e8 })];
    expect(plan(rows, pages).map((x) => [x.verdict, x.page?.pageId])).toEqual([['LINK', '1'], ['LINK', '2']]);
  });

  it('similar names whose pages the figures cannot tell apart: both held, never swapped', () => {
    const rows = [row({ id: 'a', slug: 'a', companyName: 'Patel Foods Limited' }), row({ id: 'b', slug: 'b', companyName: 'Patel Food Limited' })];
    const d = plan(rows, [page('1', { name: 'Patel Foods' })]);
    expect(d.map((x) => x.verdict)).toEqual(['STORED_AMBIGUOUS', 'STORED_AMBIGUOUS']);
  });

  it("a relaunch is not linked to the earlier offering's page that prints no close date", () => {
    const old = page('1', { openDate: '2025-03-01', closeDate: null, isin: 'INE000A01010' });
    const d = one(row({ isin: 'INE000A01010' }), [old]);
    expect(d).toMatchObject({ verdict: 'SCORE_HELD', score: 10 });
    expect(d.reason).toContain('no close date');
  });

  it('a page that prints neither an open nor a close date is held, whatever its ISIN scores', () => {
    const d = one(row({ isin: 'INE000A01010' }), [page('1', { openDate: null, closeDate: null, isin: 'INE000A01010' })]);
    expect(d).toMatchObject({ verdict: 'SCORE_HELD', score: 16 });
    expect(d.reason).toContain('no close date');
  });

  it('a page with no close date that opens within 3 days of the row still links', () => {
    const d = one(row({ isin: 'INE000A01010' }), [page('1', { openDate: '2026-12-25', closeDate: null, isin: 'INE000A01010' })]);
    expect(d.verdict).toBe('LINK');
  });

  it("an earlier offering's page of the same name and ISIN is not taken, even when size agrees", () => {
    const old = page('1', { openDate: '2025-03-01', closeDate: '2025-03-04', isin: 'INE000A01010', issueSize: 5e8 });
    const d = one(row({ isin: 'INE000A01010', issueSize: 5e8 }), [old]);
    expect(d.verdict).toBe('SCORE_HELD');
    expect(d.reason).toContain('contradict');
  });

  it('a row with no open date is never linked, whatever its ISIN scores', () => {
    const d = one(row({ openDate: null, closeDate: null, isin: 'INE000A01010' }), [page('1', { isin: 'INE000A01010' })]);
    expect(d.verdict).toBe('NO_OPEN_DATE');
  });

  it('two stored rows that both score on one page: neither is linked', () => {
    const d = plan([row(), row({ id: 'r2', slug: 'twin', companyName: 'Acme Solar Holding Ltd' })], [page('1')]);
    expect(d.map((x) => x.verdict)).toEqual(['STORED_AMBIGUOUS', 'STORED_AMBIGUOUS']);
  });

  it('an already linked row gets no new decision', () => {
    expect(plan([row({ verifierUrl: 'https://www.chittorgarh.com/ipo/a-ipo/77/' })], [page('1')])).toEqual([]);
  });
});
