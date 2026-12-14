/**
 * Stuck-CLOSED classifier. Rows and list rows are REAL values read 2026-12-12 from
 * https://staging.ipodhan.com/api/ipos and Chittorgarh report 82 (webnodejs.chittorgarh.com).
 */
import { describe, it, expect } from 'vitest';
import {
  classifyStuckClosed,
  listCoversRow,
  editDistance,
  type StuckClosedRow,
  type ListRow,
} from '../../../src/services/stuck-closed-classifier.js';

const TODAY = '2026-12-12';
const NONE: ReadonlySet<string> = new Set();
const bare = { hasSubscription: false, hasDocuments: false, hasListingPerformance: false };

const row = (o: Partial<StuckClosedRow> & Pick<StuckClosedRow, 'companyName' | 'closeDate'>): StuckClosedRow => ({
  id: o.companyName,
  slug: o.companyName.toLowerCase().replace(/\W+/g, '-'),
  verifierUrl: null,
  ...bare,
  ...o,
});

const LIST: ListRow[] = [
  {
    companyName: 'Green Asia Impex IPO',
    verifierUrl: 'https://www.chittorgarh.com/ipo/green-asia-impex-ipo/2963/',
    closeDate: '2026-10-01',
    listingDate: '2026-10-07',
  },
  { companyName: 'Stanbik Agro IPO', verifierUrl: 'https://www.chittorgarh.com/ipo/stanbik-agro-ipo/2700/', closeDate: '2025-12-16', listingDate: '2025-12-19' },
  { companyName: 'Shipwaves Online IPO', verifierUrl: 'https://www.chittorgarh.com/ipo/shipwaves-online-ipo/2701/', closeDate: '2025-12-12', listingDate: '2025-12-17' },
  { companyName: 'Dhanwel Hybrid Seeds IPO', verifierUrl: 'https://www.chittorgarh.com/ipo/dhanwel-hybrid-seeds-ipo/2900/', closeDate: '2026-08-21', listingDate: '2026-08-26' },
  { companyName: 'Veritas Finance IPO', verifierUrl: 'https://www.chittorgarh.com/ipo/veritas-finance-ipo/3000/', closeDate: '2026-12-11', listingDate: '2026-12-16' },
];

describe('classifyStuckClosed on the 2026-12-12 staging rows', () => {
  it('Green Asia Impex (CLOSED 2026-10-01, Chittorgarh page on the row) is LISTED 2026-10-07', () => {
    const v = classifyStuckClosed(
      row({ companyName: 'Green Asia Impex Ltd.', closeDate: '2026-10-01', verifierUrl: 'https://www.chittorgarh.com/ipo/green-asia-impex-ipo/2963/' }),
      LIST,
      TODAY,
      NONE
    );
    expect(v).toMatchObject({ kind: 'LISTED', listingDate: '2026-10-07', matchedBy: 'verifierUrl' });
  });

  it('Shipwaves (no page, close date a day off the list) is LISTED by name', () => {
    const v = classifyStuckClosed(row({ companyName: 'SHIPWAVES ONLINE LIMITED', closeDate: '2025-12-11' }), LIST, TODAY, NONE);
    expect(v).toMatchObject({ kind: 'LISTED', listingDate: '2025-12-17', matchedBy: 'name' });
  });

  it('Dhanwel Hybird Seeds is a DUPLICATE of the listed Dhanwel Hybrid Seeds', () => {
    const v = classifyStuckClosed(row({ companyName: 'Dhanwel Hybird Seeds Limited', closeDate: '2026-06-29' }), LIST, TODAY, NONE);
    expect(v).toMatchObject({ kind: 'DUPLICATE', canonicalName: 'Dhanwel Hybrid Seeds IPO' });
  });

  it.each([
    ['LIGHT OF LIFE TRUST', '2026-08-21'],
    ['PIYUSH LIMITED', '2026-05-18'],
    ['MUTHOOT FINCOTP LIMITED', '2026-03-22'],
    ['SANMITRA COMMERCIAL LTD', '2026-01-20'],
  ])('%s is an ORPHAN: nothing on the list, no page, no child rows', (companyName, closeDate) => {
    expect(classifyStuckClosed(row({ companyName, closeDate }), LIST, TODAY, NONE).kind).toBe('ORPHAN');
  });
});

describe('classifyStuckClosed never acts on thin evidence', () => {
  it('SIS (close 2026-11-20, 22 days ago) waits: NOT_STALE until the 30-day window passes', () => {
    expect(classifyStuckClosed(row({ companyName: 'SIS', closeDate: '2026-11-20' }), LIST, TODAY, NONE).kind).toBe('NOT_STALE');
  });

  it('an IPO that closed 1 day ago is NOT_STALE', () => {
    expect(classifyStuckClosed(row({ companyName: 'Veritas Finance Ltd.', closeDate: '2026-12-11' }), LIST, TODAY, NONE)).toEqual({
      kind: 'NOT_STALE',
      daysSinceClose: 1,
    });
  });

  it('a near-name row with subscription rows is REVIEW, never DUPLICATE', () => {
    const v = classifyStuckClosed(row({ companyName: 'Dhanwel Hybird Seeds Limited', closeDate: '2026-06-29', hasSubscription: true }), LIST, TODAY, NONE);
    expect(v.kind).toBe('REVIEW');
  });

  it('a row with subscription rows and no list match goes to REVIEW, not ORPHAN', () => {
    const v = classifyStuckClosed(row({ companyName: 'Unlisted Co Ltd', closeDate: '2026-06-01', hasSubscription: true }), LIST, TODAY, NONE);
    expect(v.kind).toBe('REVIEW');
  });

  it('a same-name list row whose close date is 40 days apart is not a match', () => {
    const v = classifyStuckClosed(row({ companyName: 'Stanbik Agro Limited', closeDate: '2026-01-26' }), LIST, TODAY, NONE);
    expect(v.kind).not.toBe('LISTED');
  });

  it('a list row with no listing date is REVIEW', () => {
    const v = classifyStuckClosed(
      row({ companyName: 'Open Ended Ltd', closeDate: '2026-06-01' }),
      [{ companyName: 'Open Ended IPO', verifierUrl: null, closeDate: '2026-06-01', listingDate: null }],
      TODAY
    );
    expect(v.kind).toBe('REVIEW');
  });

  it('two list rows with the same name are REVIEW', () => {
    const dup: ListRow = { companyName: 'Twin IPO', verifierUrl: null, closeDate: '2026-06-01', listingDate: '2026-06-05' };
    expect(classifyStuckClosed(row({ companyName: 'Twin Ltd', closeDate: '2026-06-01' }), [dup, dup], TODAY, NONE).kind).toBe('REVIEW');
  });
});

describe('helpers', () => {
  it('listCoversRow: absence from a list that starts after the close proves nothing', () => {
    expect(listCoversRow(row({ companyName: 'A', closeDate: '2025-11-01' }), '2026-01-08')).toBe(false);
    expect(listCoversRow(row({ companyName: 'A', closeDate: '2026-03-22' }), '2026-01-08')).toBe(true);
    expect(listCoversRow(row({ companyName: 'A', closeDate: '2026-03-22' }), null)).toBe(false);
  });
  it('editDistance counts single-letter differences', () => {
    expect(editDistance('hybird', 'hybrid')).toBe(2);
    expect(editDistance('same', 'same')).toBe(0);
  });
});

describe('E1681: a row whose stored page fails the link check (OD-204) is never moved to LISTED', () => {
  const green = row({ companyName: 'Green Asia Impex Ltd.', closeDate: '2026-10-01', verifierUrl: 'https://www.chittorgarh.com/ipo/green-asia-impex-ipo/2963/' });
  const ship = row({ companyName: 'SHIPWAVES ONLINE LIMITED', closeDate: '2025-12-11' });

  it('matched by its stored page: REVIEW, not LISTED', () => {
    const v = classifyStuckClosed(green, LIST, TODAY, new Set([green.slug]));
    expect(v).toMatchObject({ kind: 'REVIEW' });
    expect((v as { reason: string }).reason).toContain('OD-204');
  });

  it('matched by name: also REVIEW (the set is by slug, not by match type)', () => {
    expect(classifyStuckClosed(ship, LIST, TODAY, new Set([ship.slug])).kind).toBe('REVIEW');
  });

  it('a row not in the set is LISTED as before', () => {
    expect(classifyStuckClosed(green, LIST, TODAY, new Set(['someone-else'])).kind).toBe('LISTED');
    expect(classifyStuckClosed(ship, LIST, TODAY, NONE).kind).toBe('LISTED');
  });
});
