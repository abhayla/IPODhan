import { describe, it, expect } from 'vitest';
import { planPageLinks, collectReportPages, normalizeIsin } from '../../../src/services/chittorgarh-page-link-plan.js';
import { planMissingRows } from '../../../src/services/missing-row-plan.js';

const fold = (s: string) => s.toLowerCase().replace(/\b(ltd|limited|ipo|company)\b/g, '').replace(/[^a-z0-9]/g, '');
// ICICI Prudential AMC shape (OD-235): the list prints "Asset Management (ICICI Prudential AMC)", the row says "Asset Management Company Limited".
const row = (over = {}) => ({ id: 'r1', slug: 'icici-prudential-asset-management-company-ltd', companyName: 'ICICI Prudential Asset Management Company Limited', status: 'LISTED', openDate: '2025-12-11', closeDate: '2025-12-15', verifierUrl: null, isin: 'INE346A01027', held: false, inScope: true, ...over });
const page = (over = {}) => ({ pageId: '2525', url: 'https://www.chittorgarh.com/ipo/icici-prudential-amc-ipo/2525/', name: 'ICICI Prudential Asset Management (ICICI Prudential AMC) IPO', openDate: '2025-12-12', closeDate: '2025-12-16', isin: 'INE346A01027', ...over });
const plan = (rows: unknown[], pages: unknown[]) => planPageLinks(rows as never, pages as never, new Map(), fold);

describe('OD-235 page link by ISIN when the folded names differ', () => {
  it('links a row whose name differs but whose ISIN and one-day-early window agree', () => {
    const [d] = plan([row()], [page()]);
    expect(d.verdict).toBe('LINK');
    expect(d.score).toBeGreaterThanOrEqual(9);
    expect(d.page?.pageId).toBe('2525');
  });
  it('links on the same open day too', () => {
    expect(plan([row({ openDate: '2025-12-12', closeDate: '2025-12-16' })], [page()])[0].verdict).toBe('LINK');
  });
  it('is held when the row stores no ISIN and only the near name and window remain', () => {
    expect(plan([row({ isin: null })], [page()])[0].verdict).toBe('SCORE_HELD');
  });
  it('is held when the ISIN differs', () => {
    expect(plan([row({ isin: 'INE000A01010' })], [page()])[0].verdict).toBe('SCORE_HELD');
  });
  it('does not link a re-listed offering of the same ISIN whose window differs', () => {
    expect(plan([row({ openDate: '2026-03-01', closeDate: '2026-03-04' })], [page()])[0].verdict).toBe('SCORE_HELD');
  });
  it('reads only a well-formed ISIN', () => {
    expect(normalizeIsin(' ine346a01027 ')).toBe('INE346A01027');
    expect(normalizeIsin('x')).toBeNull();
  });
  it('an equal ISIN outweighs a page that only carries the name', () => {
    const named = page({ pageId: '77', url: 'https://www.chittorgarh.com/ipo/x-ipo/77/', name: 'ICICI Prudential Asset Management Company Limited IPO', isin: null });
    expect(plan([row()], [named, page()])[0].page?.pageId).toBe('2525');
  });
  it('links neither of two stored twins that reach the page by ISIN', () => {
    const v = plan([row(), row({ id: 'r2', slug: 'twin' })], [page()]).map((d) => d.verdict);
    expect(v).toEqual(['STORED_AMBIGUOUS', 'STORED_AMBIGUOUS']);
  });
  it('reads the list row ISIN into the page', () => {
    const rec = { Company: '<a href="https://www.chittorgarh.com/ipo/icici-prudential-amc-ipo/2525/">ICICI Prudential AMC IPO</a>', '~isin': 'INE346A01027' };
    const pages = collectReportPages([rec], { href: () => 'https://www.chittorgarh.com/ipo/icici-prudential-amc-ipo/2525/', text: () => 'ICICI Prudential AMC IPO', openDate: () => '2025-12-12', isin: (r) => (r['~isin'] as string) });
    expect(pages[0].isin).toBe('INE346A01027');
  });
});

describe('OD-235 part 2: edge states named by the review (R-1850-W1, W2)', () => {
  it('a name claimant and an ISIN-only claimant of one page: neither is linked (duplicate rows, left for review)', () => {
    const nameRow = row({ id: 'n', slug: 'by-name', companyName: 'ICICI Prudential Asset Management (ICICI Prudential AMC)', isin: null, openDate: '2025-12-12', closeDate: '2025-12-16' });
    const isinRow = row({ id: 'i', slug: 'by-isin', openDate: '2025-12-12', closeDate: '2025-12-16' });
    const v = plan([nameRow, isinRow], [page()]).map((d) => d.verdict);
    expect(v).toEqual(['STORED_AMBIGUOUS', 'STORED_AMBIGUOUS']);
  });
  it('OD-211 is a score input: an unwitnessed wrong open date with the exact close date and ISIN links', () => {
    const stale = row({ openDate: '2025-12-03', closeDate: '2025-12-16', openDateUnwitnessed: true });
    const [d] = plan([stale], [page()]);
    expect(d.verdict).toBe('LINK');
    expect(d.via).toBe('OD-211');
  });
  it('the OD-211 rescue runs for a name match too', () => {
    const stale = row({ companyName: 'ICICI Prudential Asset Management (ICICI Prudential AMC)', openDate: '2025-12-03', closeDate: '2025-12-16', openDateUnwitnessed: true });
    const [d] = plan([stale], [page()]);
    expect(d.verdict).toBe('LINK');
    expect(d.via).toBe('OD-211');
  });
});

describe('OD-235 a page whose ISIN a stored row holds is not a missing row', () => {
  it('is stored by ISIN', () => {
    expect(planMissingRows([row()] as never, [page()] as never, fold, '2026-12-16')).toEqual([]);
  });
  it('is missing when no row carries the name or the ISIN', () => {
    expect(planMissingRows([row({ isin: null })] as never, [page()] as never, fold, '2026-12-16').map((d) => d.verdict)).toEqual(['MISSING_CLOSED']);
  });
});
