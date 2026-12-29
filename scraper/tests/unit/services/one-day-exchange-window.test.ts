import { describe, it, expect } from 'vitest';
import { refusesOneDayWindow, withoutRefusedWindow, reportRefusedWindow } from '../../../src/services/one-day-exchange-window.js';

const stored = { id: 'ipo-1', offeringType: 'IPO', openDate: '2026-12-28', closeDate: '2026-12-30' };
const oneDay = { openDate: '2026-12-24', closeDate: '2026-12-24' };

describe('one-day exchange window decision (E-utazzo-dates-conflict)', () => {
  it('refuses a one-day NSE or BSE window over a longer stored one', () => {
    expect(refusesOneDayWindow('BSE', oneDay, stored)).toBe(true);
    expect(refusesOneDayWindow('NSE', oneDay, stored)).toBe(true);
    expect(refusesOneDayWindow('BSE', { openDate: '2026-12-24', closeDate: new Date('2026-12-24T00:00:00Z') }, stored)).toBe(true);
  });

  it('a document, correction notice or admin still moves the window', () => {
    for (const source of ['DRHP', 'ADMIN']) expect(refusesOneDayWindow(source, oneDay, stored)).toBe(false);
  });

  // E-one-day-window-sets-closed: a website's one-day window is never taken, even over blank stored dates.
  it("refuses a website's one-day window for any stored row", () => {
    expect(refusesOneDayWindow('CHITTORGARH', oneDay, stored)).toBe(true);
    expect(refusesOneDayWindow('CHITTORGARH', oneDay, { ...stored, openDate: '2026-12-28', closeDate: null })).toBe(true);
  });

  // E-one-day-window-on-create
  it("refuses a website's one-day window on a new row of an IPO or FPO, keeps a Closed label and starts any other as UPCOMING", () => {
    for (const offeringType of ['IPO', 'FPO', undefined]) expect(refusesOneDayWindow('CHITTORGARH', { ...oneDay, offeringType } as never, null)).toBe(true);
    expect(refusesOneDayWindow('CHITTORGARH', { ...oneDay, offeringType: 'OFS' } as never, null)).toBe(false);
    expect(withoutRefusedWindow({ ...oneDay, status: 'CLOSED' }, null)).toEqual({ status: 'CLOSED' });
    for (const status of ['UPCOMING', 'OPEN']) expect(withoutRefusedWindow({ ...oneDay, status }, null)).toEqual({ status: 'UPCOMING' });
  });

  // E-exchange-one-day-closes-early
  it('refuses an exchange one-day window when the stored row holds only one of its two dates', () => {
    expect(refusesOneDayWindow('BSE', oneDay, { ...stored, openDate: null })).toBe(true);
    expect(refusesOneDayWindow('NSE', oneDay, { ...stored, closeDate: null })).toBe(true);
  });

  it('a real one-day window is accepted when nothing longer is stored', () => {
    expect(refusesOneDayWindow('BSE', oneDay, null)).toBe(false);
    expect(refusesOneDayWindow('BSE', oneDay, { ...stored, openDate: null, closeDate: null })).toBe(false);
    expect(refusesOneDayWindow('BSE', oneDay, { ...stored, openDate: '2026-12-24', closeDate: '2026-12-24' })).toBe(false);
  });

  it('an offer for sale or rights issue may move to one day', () => {
    for (const offeringType of ['OFS', 'RIGHTS', 'NCD']) expect(refusesOneDayWindow('BSE', oneDay, { ...stored, offeringType })).toBe(false);
  });

  it('a longer exchange window (postponed or extended) is not judged', () => {
    expect(refusesOneDayWindow('BSE', { openDate: '2026-12-28', closeDate: '2027-01-01' }, stored)).toBe(false);
  });

  it.each(['NSE', 'BSE'])('accepts a real one-day extension from %s: the close moves a day later', (source) => {
    expect(refusesOneDayWindow(source, { openDate: '2026-12-28', closeDate: '2026-12-31' }, stored)).toBe(false);
  });

  it('drops the dates and the status read off them, and keeps a status that is not read off dates', () => {
    expect(withoutRefusedWindow({ ...oneDay, status: 'CLOSED', lotSize: 2000 })).toEqual({ lotSize: 2000 });
    expect(withoutRefusedWindow({ ...oneDay, status: 'WITHDRAWN' })).toEqual({ status: 'WITHDRAWN' });
  });

  it('only logs the refusal, so no open conflict can hold the status', () => {
    expect(reportRefusedWindow('BSE', oneDay, stored)).toBeUndefined();
  });
});
