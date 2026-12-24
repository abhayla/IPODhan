import { describe, it, expect } from 'vitest';
import { chittorgarhAgreement, decideEarlyReadingRepair, parseReport21Row, repairReason } from '../../../src/services/final-subscription-repair.js';
import { subscriptionFinality } from '@ipodhan/shared/utils/subscription-finality';
import type { ScrapedSubscription } from '../../../src/utils/validators.js';

// The real report 21 row for Everestims (read 24 Dec 2026); stored 1.66x from 1 Oct 22:30 IST, close 5 Oct.
const ROW = {
  Company: '<a href="https://www.chittorgarh.com/ipo/everestims-technologies-ipo/2063/">Everestims Technologies Ltd.</a>',
  'QIB (x)': 148.634, 'sNII (x)': 330.388, 'bNII (x)': 657.718, 'NII (x)': 548.608, 'Retail (x)': 268.292, 'Employee (x)': '', 'Total (x)': 294.2151,
  '~Issue_Close_Date': '2026-10-05', 'Subscription as on': '05-Oct-2026 17:54',
};
const cg = parseReport21Row(ROW, 'Everestims')!;
const stored = { closeDate: '2026-10-05', total: 1.66, at: '2026-10-01T17:00:00.000Z' };
const exchange = (total: number, timestamp = '2026-10-05T13:00:00.000Z') => ({ totalSubscription: total, timestamp }) as ScrapedSubscription;

describe('early-reading repair', () => {
  it('reads every category from one report row, in IST', () => {
    expect(cg.pageId).toBe('2063');
    expect(cg.reading).toMatchObject({ totalSubscription: 294.22, qibSubscription: 148.63, niiSubscription: 548.61, retailSubscription: 268.29, timestamp: '2026-10-05T12:24:00.000Z' });
    expect(cg.reading.employeeSubscription).toBeUndefined();
  });
  it('the exchange wins when it answers with an after-close figure', () => {
    expect(decideEarlyReadingRepair(stored, 'BEFORE_CLOSE', exchange(281.4), cg)).toMatchObject({ action: 'EXCHANGE', confirmed: false });
    expect(decideEarlyReadingRepair(stored, 'BEFORE_CLOSE', exchange(294.22), cg)).toMatchObject({ action: 'EXCHANGE', confirmed: true });
  });
  it.each([
    ['no answer', null],
    ['a zero total', exchange(0)],
    ['a figure from before the close', exchange(5, '2026-10-05T06:00:00.000Z')],
    ['an untimed answer', { ...exchange(281), fetchTimed: true } as ScrapedSubscription],
  ])('uses Chittorgarh when the exchange gives %s', (_n, answer) => {
    expect(decideEarlyReadingRepair(stored, 'BEFORE_CLOSE', answer, cg)).toMatchObject({ action: 'CHITTORGARH', url: cg.url });
  });
  it('never touches a reading taken after the close', () => {
    expect(decideEarlyReadingRepair({ ...stored, at: '2026-10-05T12:30:00.000Z' }, null, null, cg).action).toBe('KEEP');
  });
  it('keeps ours when Chittorgarh has nothing, another close date, or a much lower figure', () => {
    expect(decideEarlyReadingRepair(stored, 'BEFORE_CLOSE', null, null).action).toBe('KEEP');
    expect(decideEarlyReadingRepair(stored, 'BEFORE_CLOSE', null, { ...cg, closeDate: '2026-10-06' }).action).toBe('KEEP');
    expect(decideEarlyReadingRepair({ ...stored, total: 400 }, 'BEFORE_CLOSE', null, cg).action).toBe('KEEP');
  });
});

describe('which snapshot may be called final', () => {
  const marker = (source: string, method: string) => ({ source, dataLineage: { method, snapshotId: 's1', asOn: '2026-10-05T12:24:00.000Z' } });
  it('holds only for the snapshot the mark names', () => {
    expect(subscriptionFinality(marker('NSE', 'final-subscription-confirmed'), 's1').state).toBe('confirmed');
    expect(subscriptionFinality(marker('NSE', 'final-subscription-confirmed'), 's2').state).toBe('unconfirmed');
    expect(subscriptionFinality(marker('CHITTORGARH', 'x'), 's1')).toEqual({ state: 'chittorgarh', asOn: '2026-10-05T12:24:00.000Z' });
    expect(subscriptionFinality(null, 's1').state).toBe('unconfirmed');
  });
});

describe('Chittorgarh agreement on the same definition', () => {
  // Eco Fuel Systems (SME, 24 Dec): stored 3.75x with the market maker's 301,200 shares; Chittorgarh 3.89x without.
  const ours = { total: 3.75, sharesOffered: 6_002_400, sharesBid: 22_504_800 };
  const theirs = { total: 3.89, offered: 5_701_200, bid: 22_203_600 };
  it('proves the market maker gap from both share counts, or from the total alone', () => {
    expect(chittorgarhAgreement(ours, theirs, true, 301_200)).toBe('MARKET_MAKER');
    expect(chittorgarhAgreement({ total: 3.75 }, theirs, true, 301_200)).toBe('MARKET_MAKER');
  });
  it('agrees two printed totals within rounding', () => {
    expect(chittorgarhAgreement({ total: 294.22 }, { total: 294.2151 }, false, null)).toBe('SAME');
  });
  it('confirms identical bids on a different shares-offered count (Crystal Crop, Purple Style Labs)', () => {
    expect(chittorgarhAgreement({ total: 17.06, sharesOffered: 12_170_076 }, { total: 17.6836, offered: 11_764_869 }, false, null)).toBe('SAME_BIDS');
    expect(chittorgarhAgreement({ total: 1.29, sharesOffered: 6_849_816 }, { total: 1.36, offered: 6_504_347 }, false, null)).toBe('SAME_BIDS');
    // Travelstack's bids are 0.8% apart: not identical.
    expect(chittorgarhAgreement({ total: 10, sharesOffered: 1_000_000 }, { total: 10.6, offered: 951_000 }, false, null)).toBeNull();
  });
  it('does not agree without the market maker figure, on a mainboard issue, or when the shares do not reconcile', () => {
    expect(chittorgarhAgreement(ours, theirs, true, null)).toBeNull();
    expect(chittorgarhAgreement(ours, theirs, false, 301_200)).toBeNull();
    expect(chittorgarhAgreement({ ...ours, sharesBid: 20_000_000 }, theirs, true, 301_200)).toBeNull();
  });
});

describe('which stored reading may be replaced', () => {
  const base = { closeDate: '2026-12-04', total: 0.66, at: '2026-12-06T18:04:00.000Z', combinedBook: false, twoExchanges: true };
  it('takes a close-day reading from before the exchange finished, unless the bids already agree', () => {
    const at = '2026-12-04T12:00:00.000Z';
    expect(repairReason({ ...base, at }, { total: 1.01 })).toBe('EXCHANGE_UNFINISHED');
    expect(repairReason({ ...base, at, twoExchanges: false, sharesBid: 1000 }, { total: 1.01, bid: 1000 })).toBeNull();
    // Crystal Crop: 17.06x of 12,170,076 and 17.6836x of 11,764,869 are the same bids on two share bases.
    const crystal = { ...base, at, total: 17.06, sharesOffered: 12_170_076, twoExchanges: false };
    expect(repairReason(crystal, { total: 17.6836, offered: 11_764_869 })).toBeNull();
  });
  it('takes a one-exchange total of a two-exchange issue, and nothing else', () => {
    expect(repairReason(base, { total: 1.01 })).toBe('ONE_BOOK');
    expect(repairReason({ ...base, combinedBook: true }, { total: 1.01 })).toBeNull();
    expect(repairReason({ ...base, twoExchanges: false }, { total: 1.01 })).toBeNull();
    expect(repairReason(base, { total: 0.7 })).toBeNull();
    expect(repairReason(base, null)).toBeNull();
  });
});

describe('a confirmation by Chittorgarh', () => {
  it('is final, and says on which definition it agreed', () => {
    expect(subscriptionFinality({ source: 'CHITTORGARH', dataLineage: { method: 'final-subscription-confirmed', snapshotId: 's1', basis: 'SAME' } }, 's1')).toEqual({ state: 'confirmed', agreedWithChittorgarh: 'SAME' });
  });
});
