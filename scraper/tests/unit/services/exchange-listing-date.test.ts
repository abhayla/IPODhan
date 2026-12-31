/**
 * E-exchange-dates-unread: NSE (`ipo-detail` metaInfo.listingDate) and BSE (`Listing/w`) publish the
 * listing date; neither reader read it. Real captures: NSE MONEYVIEW 2026-10-03, BSE listings 2026-12-23.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildBseFetcher, BseFieldFetcherState } from '../../../src/services/field-plan-walk-bse-fetcher.js';
import { buildNseFetcher, NseFieldFetcherState } from '../../../src/services/field-plan-walk-nse-fetcher.js';

const dir = path.dirname(fileURLToPath(import.meta.url));
const fixture = (p: string) => JSON.parse(readFileSync(path.join(dir, '../../fixtures', p), 'utf8'));
const listings = fixture('bse/bse-listing-2026-12-23.json').Table;
const moneyview = fixture('nse/ipo-detail-MONEYVIEW.live-2026-10-03.json');

const repo = (ipo: Record<string, unknown>) => ({ findById: async () => ipo }) as never;

const svatantra = { id: 'i1', companyName: 'Svatantra Microfin Limited', closeDate: '2026-12-18', priceRangeMin: '104.00', priceRangeMax: '110.00' };

const askBse = (ipo: Record<string, unknown>, rows: unknown[] = listings) =>
  buildBseFetcher(
    { ipoRepository: repo(ipo), isBseCapable: () => true, fetchListings: async () => rows as never },
    new BseFieldFetcherState()
  )('i1', 'ipos', '', 'listing_date');

describe('BSE listing date from Listing/w', () => {
  // 23 Dec 2026, 10:00 IST: the listing day printed in the capture.
  beforeAll(() => vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-23T04:30:00Z') }));
  afterAll(() => vi.useRealTimers());

  it('supplies the printed day for the IPO the row names', async () => {
    expect(await askBse(svatantra)).toEqual({ outcome: 'SUPPLIED', value: '2026-12-23' });
  });
  it('matches on the stored scrip code', async () => {
    expect(await askBse({ ...svatantra, companyName: 'Something Else', bseScripCode: '545078', priceRangeMin: '68', priceRangeMax: '72' })).toEqual({
      outcome: 'SUPPLIED',
      value: '2026-12-23',
    });
  });
  it.each([
    ['no row for the company', { ...svatantra, companyName: 'Unrelated Limited' }],
    ['a name match whose issue price is outside the band', { ...svatantra, priceRangeMin: '200', priceRangeMax: '210' }],
    ['a name match with no stored band', { ...svatantra, priceRangeMin: null, priceRangeMax: null }],
    ['a name match with a different stored scrip code', { ...svatantra, bseScripCode: '500001' }],
    ['a listing long after this issue closed (not this IPO)', { ...svatantra, closeDate: '2024-01-10' }],
    ['no stored close date', { ...svatantra, closeDate: null }],
  ])('answers nothing for %s', async (_label, ipo) => {
    expect(await askBse(ipo)).toEqual({ outcome: 'NOT_AVAILABLE_YET' });
  });
  it('waits for the listing day: a scheduled date can still be postponed, and LISTED does not go back', async () => {
    vi.setSystemTime(new Date('2026-12-22T17:00:00Z')); // 22 Dec 22:30 IST
    expect(await askBse(svatantra)).toEqual({ outcome: 'NOT_AVAILABLE_YET' });
    vi.setSystemTime(new Date('2026-12-22T19:00:00Z')); // 23 Dec 00:30 IST
    expect((await askBse(svatantra)).outcome).toBe('SUPPLIED');
  });
  it('a reply whose rows no longer read (changed shape) is CHECK_FAILED, not a quiet "none"', async () => {
    const answer = await askBse(svatantra, listings.map((r: Record<string, unknown>) => ({ ...r, LISTING_DATE: '23-Dec-2026' })));
    expect(answer.outcome).toBe('CHECK_FAILED');
  });
  it('a failed read is CHECK_FAILED, never "not listed"', async () => {
    const answer = await buildBseFetcher(
      { ipoRepository: repo(svatantra), isBseCapable: () => true, fetchListings: async () => Promise.reject(new Error('BSE 403')) },
      new BseFieldFetcherState()
    )('i1', 'ipos', '', 'listing_date');
    expect(answer).toEqual({ outcome: 'CHECK_FAILED', reason: 'BSE 403' });
  });
});

const askNse = (ipo: Record<string, unknown>, payload: unknown = moneyview) =>
  buildNseFetcher(
    { ipoRepository: repo(ipo), isNseCapable: () => true, nseIssueKeys: async () => ['MONEYVIEW|EQ'], fetchNseDetail: async () => payload },
    new NseFieldFetcherState()
  )('i1', 'ipos', '', 'listing_date');

const mv = { id: 'i1', companyName: 'Moneyview Limited', openDate: '2026-09-24', closeDate: '2026-09-28' };

describe('NSE listing date from ipo-detail metaInfo', () => {
  it('supplies metaInfo.listingDate', async () => {
    expect(await askNse(mv)).toEqual({ outcome: 'SUPPLIED', value: '2026-10-01' });
  });
  it('waits for the listing day, as BSE does: a printed date can still be postponed', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-09-30T17:00:00Z') }); // 30 Sep 22:30 IST
    try {
      expect(await askNse(mv)).toEqual({ outcome: 'NOT_AVAILABLE_YET' });
      vi.setSystemTime(new Date('2026-09-30T19:00:00Z')); // 1 Oct 00:30 IST
      expect(await askNse(mv)).toEqual({ outcome: 'SUPPLIED', value: '2026-10-01' });
    } finally {
      vi.useRealTimers();
    }
  });
  it('ignores a listing date that is not this issue (an FPO of an already listed company)', async () => {
    expect(await askNse({ ...mv, closeDate: '2028-03-01' })).toEqual({ outcome: 'NOT_AVAILABLE_YET' });
  });
  it('abstains when NSE states none (an open issue)', async () => {
    expect(await askNse(mv, { ...moneyview, metaInfo: {} })).toEqual({ outcome: 'NOT_AVAILABLE_YET', recordBlank: true });
  });
});
