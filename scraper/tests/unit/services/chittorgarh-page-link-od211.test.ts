import { describe, it, expect } from 'vitest';
import { planPageLinks } from '../../../src/services/chittorgarh-page-link-plan.js';

const fold = (s: string) => s.toLowerCase().replace(/\b(ltd|limited|ipo)\b/g, '').replace(/[^a-z0-9]/g, '');
// Stanbik shape: stored open 9 days before the list's, close equal, nothing behind the open date.
const row = (over = {}) => ({ id: 'r1', slug: 'stanbik', companyName: 'STANBIK AGRO LIMITED', status: 'LISTED', openDate: '2025-12-03', closeDate: '2025-12-16', verifierUrl: null, held: false, inScope: true, openDateUnwitnessed: true, ...over });
const page = (over = {}) => ({ pageId: '2602', url: 'https://www.chittorgarh.com/ipo/stanbik-agro-ipo/2602/', name: 'Stanbik Agro IPO', openDate: '2025-12-12', closeDate: '2025-12-16', ...over });
const plan = (rows: unknown[], pages: unknown[], bound = new Map<string, string>()) => planPageLinks(rows as never, pages as never, bound, fold);

describe('OD-211 link past an unwitnessed open date', () => {
  it('links the Stanbik shape and tags the decision', () => {
    const [d] = plan([row()], [page()]);
    expect(d.verdict).toBe('LINK');
    expect(d.via).toBe('OD-211');
  });
  it('keeps OPEN_DATE_DIFFERS when a BSE, NSE or document stated the open date', () => {
    expect(plan([row({ openDateUnwitnessed: false })], [page()])[0].verdict).toBe('OPEN_DATE_DIFFERS');
  });
  it('keeps OPEN_DATE_DIFFERS when the witness state is unknown', () => {
    expect(plan([row({ openDateUnwitnessed: undefined })], [page()])[0].verdict).toBe('OPEN_DATE_DIFFERS');
  });
  it('keeps OPEN_DATE_DIFFERS when the close date differs', () => {
    expect(plan([row({ closeDate: '2025-12-15' })], [page()])[0].verdict).toBe('OPEN_DATE_DIFFERS');
  });
  it('keeps OPEN_DATE_DIFFERS when the stored close date is missing', () => {
    expect(plan([row({ closeDate: null })], [page()])[0].verdict).toBe('OPEN_DATE_DIFFERS');
  });
  it('keeps OPEN_DATE_DIFFERS when two pages carry the name', () => {
    expect(plan([row()], [page(), page({ pageId: '9999', openDate: '2025-06-01', closeDate: '2025-06-04' })])[0].verdict).toBe('OPEN_DATE_DIFFERS');
  });
  it('keeps OPEN_DATE_DIFFERS for a row that is still open or upcoming', () => {
    expect(plan([row({ status: 'OPEN' })], [page()])[0].verdict).toBe('OPEN_DATE_DIFFERS');
    expect(plan([row({ status: 'UPCOMING' })], [page()])[0].verdict).toBe('OPEN_DATE_DIFFERS');
  });
  it('keeps OPEN_DATE_DIFFERS when the list page has no open date', () => {
    expect(plan([row()], [page({ openDate: null })])[0].verdict).toBe('OPEN_DATE_DIFFERS');
  });
  it('does not link a page another row owns', () => {
    expect(plan([row()], [page()], new Map([['2602', 'other']]))[0].verdict).toBe('PAGE_TAKEN');
  });
  it('links neither of two twins that reach the page this way', () => {
    const v = plan([row(), row({ id: 'r2', slug: 'stanbik-2' })], [page()]).map((d) => d.verdict);
    expect(v).toEqual(['STORED_AMBIGUOUS', 'STORED_AMBIGUOUS']);
  });
  it('an agreeing open date still links the ordinary way, with no tag', () => {
    const [d] = plan([row({ openDate: '2025-12-12' })], [page()]);
    expect(d.verdict).toBe('LINK');
    expect(d.via).toBeUndefined();
  });
});
