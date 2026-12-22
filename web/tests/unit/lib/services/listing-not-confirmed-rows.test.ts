import { describe, expect, it } from 'vitest';
import {
  dropListingNotConfirmed,
  loadListingNotConfirmedIds,
  markListingNotConfirmed,
} from '@/lib/services/listing-not-confirmed-rows';
import { getDisplayStatus } from '@/components/listing/ipo-status';

// Real rows (prod listing-existence run 51140451959, 23 Dec 2026): NSE and BSE do not hold either SME issue.
const notListed = (at: string) => [
  { source: 'NSE', value: null, outcome: 'NOT_LISTED', at },
  { source: 'BSE', value: null, outcome: 'NOT_LISTED', at },
];
const twinkle = {
  id: 't', status: 'LISTED', open_date: '2026-06-26', close_date: '2026-07-03', listing_date: '2026-07-06',
  listing_price_historical: null, listing_price: null, source: 'CHITTORGARH', witnesses: notListed('2026-12-22T19:06:00Z'),
};
const priced = { ...twinkle, id: 'p', listing_price: '120.00' };
const stale = { ...twinkle, id: 's', witnesses: notListed('2026-12-01T00:00:00Z') };
const fakeDb = (rows: unknown[]) => ({ execute: async () => ({ rows }) });
const now = new Date('2026-12-23T00:00:00+05:30');

describe('listing-not-confirmed rows (OD-234: lists and filters)', () => {
  it('takes only the rows with two fresh NOT_LISTED answers and no other evidence', async () => {
    const ids = await loadListingNotConfirmedIds(fakeDb([twinkle, priced, stale]), now);
    expect([...ids]).toEqual(['t']);
  });

  it('a failed read marks nothing', async () => {
    const ids = await loadListingNotConfirmedIds({ execute: async () => { throw new Error('db down'); } }, now);
    expect(ids.size).toBe(0);
  });

  it('marks the row, blanks its listing date and leaves the others alone', () => {
    const rows = [{ id: 't', status: 'LISTED', listingDate: '2026-07-06' }, { id: 'o', status: 'LISTED', listingDate: '2026-01-02' }];
    expect(markListingNotConfirmed(rows, new Set(['t']))).toEqual([
      { id: 't', status: 'LISTED', listingDate: null, listingNotConfirmed: true },
      { id: 'o', status: 'LISTED', listingDate: '2026-01-02' },
    ]);
    expect(dropListingNotConfirmed(rows, new Set(['t']))).toEqual([rows[1]]);
  });

  it('the list chip reads "Listing not confirmed", so the Listed count and filter leave it out', () => {
    const meta = getDisplayStatus({ openDate: '2026-06-26', closeDate: '2026-07-03', status: 'LISTED', listingNotConfirmed: true });
    expect(meta).toEqual({ status: 'unconfirmed', label: 'Listing not confirmed' });
  });
});
