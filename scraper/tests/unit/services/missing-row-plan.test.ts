import { describe, it, expect } from 'vitest';
import { planMissingRows, recordsOfPages } from '../../../src/services/missing-row-plan.js';

const fold = (n: string) => n.toLowerCase().replace(/[^a-z0-9]/g, '');
const row = (over: Record<string, unknown>) => ({ id: 'r1', slug: 's', companyName: 'Alpha Ltd', status: 'CLOSED', openDate: '2026-05-04', verifierUrl: null, held: false, ...over }) as never;
const page = (over: Record<string, unknown>) => ({ pageId: '100', url: 'https://www.chittorgarh.com/ipo/alpha/100/', name: 'Alpha Ltd', openDate: '2026-05-04', closeDate: '2026-05-06', ...over }) as never;

describe('planMissingRows', () => {
  it('a page with a stored row of the same name and open day is not missing', () => {
    expect(planMissingRows([row({})], [page({})], fold, '2026-12-13')).toEqual([]);
  });
  it('a one-day-early stored open date still counts as stored', () => {
    expect(planMissingRows([row({ openDate: '2026-05-03' })], [page({})], fold, '2026-12-13')).toEqual([]);
  });
  it('a page whose id is linked on any row is stored whatever the name', () => {
    expect(planMissingRows([row({ companyName: 'Other', verifierUrl: 'https://www.chittorgarh.com/ipo/alpha/100/' })], [page({})], fold, '2026-12-13')).toEqual([]);
  });
  it('a closed page with no row is MISSING_CLOSED', () => {
    expect(planMissingRows([], [page({})], fold, '2026-12-13').map((m) => m.verdict)).toEqual(['MISSING_CLOSED']);
  });
  it('a same-name row from another issue (different open day) does not hide the page', () => {
    expect(planMissingRows([row({ openDate: '2025-01-10' })], [page({})], fold, '2026-12-13').map((m) => m.verdict)).toEqual(['MISSING_CLOSED']);
  });
  it('an open or upcoming page is NOT_YET_CLOSED, and a page without dates is NO_DATES', () => {
    expect(planMissingRows([], [page({ closeDate: '2027-01-02' })], fold, '2026-12-13')[0].verdict).toBe('NOT_YET_CLOSED');
    expect(planMissingRows([], [page({ closeDate: undefined })], fold, '2026-12-13')[0].verdict).toBe('NO_DATES');
  });
  it('a same-name row with no open date hides the page (conservative; documented)', () => {
    expect(planMissingRows([row({ openDate: null })], [page({})], fold, '2026-12-13')).toEqual([]);
  });
  it('a page with no open date, or an explicit null close date, is NO_DATES when nothing stored matches', () => {
    expect(planMissingRows([], [page({ openDate: null })], fold, '2026-12-13')[0].verdict).toBe('NO_DATES');
    expect(planMissingRows([], [page({ closeDate: null })], fold, '2026-12-13')[0].verdict).toBe('NO_DATES');
  });
  it('the close day itself is not yet closed', () => {
    expect(planMissingRows([], [page({ closeDate: '2026-12-13' })], fold, '2026-12-13')[0].verdict).toBe('NOT_YET_CLOSED');
  });
  it('a same-name row opening a day after the page does not count as stored', () => {
    expect(planMissingRows([row({ openDate: '2026-05-05' })], [page({})], fold, '2026-12-13')[0].verdict).toBe('MISSING_CLOSED');
  });
  it('recordsOfPages keeps only the named pages and drops records with no page link', () => {
    const recs = [
      { verifierUrl: 'https://www.chittorgarh.com/ipo/a/100/' },
      { verifierUrl: 'https://www.chittorgarh.com/ipo/b/200/' },
      { verifierUrl: undefined },
      { verifierUrl: 'https://example.com/ipo/c/100/' },
    ];
    expect(recordsOfPages(recs, new Set(['100']))).toEqual([recs[0]]);
    expect(recordsOfPages(recs, new Set())).toEqual([]);
  });
});
