import { describe, it, expect } from 'vitest';
import { decideEarlyReadingRepair, parseReport21Row } from '../../../src/services/final-subscription-repair.js';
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
    expect(decideEarlyReadingRepair(stored, exchange(281.4), cg)).toMatchObject({ action: 'EXCHANGE', confirmed: false });
    expect(decideEarlyReadingRepair(stored, exchange(294.22), cg)).toMatchObject({ action: 'EXCHANGE', confirmed: true });
  });
  it.each([
    ['no answer', null],
    ['a zero total', exchange(0)],
    ['a figure from before the close', exchange(5, '2026-10-05T06:00:00.000Z')],
    ['an untimed answer', { ...exchange(281), fetchTimed: true } as ScrapedSubscription],
  ])('uses Chittorgarh when the exchange gives %s', (_n, answer) => {
    expect(decideEarlyReadingRepair(stored, answer, cg)).toMatchObject({ action: 'CHITTORGARH', url: cg.url });
  });
  it('never touches a reading taken after the close', () => {
    expect(decideEarlyReadingRepair({ ...stored, at: '2026-10-05T12:30:00.000Z' }, null, cg).action).toBe('KEEP');
  });
  it('keeps ours when Chittorgarh has nothing, another close date, or a much lower figure', () => {
    expect(decideEarlyReadingRepair(stored, null, null).action).toBe('KEEP');
    expect(decideEarlyReadingRepair(stored, null, { ...cg, closeDate: '2026-10-06' }).action).toBe('KEEP');
    expect(decideEarlyReadingRepair({ ...stored, total: 400 }, null, cg).action).toBe('KEEP');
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
