import { describe, it, expect, vi } from 'vitest';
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
    for (const source of ['DRHP', 'ADMIN', 'CHITTORGARH']) expect(refusesOneDayWindow(source, oneDay, stored)).toBe(false);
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

  it('drops the dates and the status read off them, and keeps a status that is not read off dates', () => {
    expect(withoutRefusedWindow({ ...oneDay, status: 'CLOSED', lotSize: 2000 })).toEqual({ lotSize: 2000 });
    expect(withoutRefusedWindow({ ...oneDay, status: 'WITHDRAWN' })).toEqual({ status: 'WITHDRAWN' });
  });

  it('records a conflict against the owning source, not against itself, and never throws', async () => {
    const upsertConflict = vi.fn().mockResolvedValue({});
    const owned = (source: string) => ({ conflicts: { upsertConflict }, fieldSources: { findByField: vi.fn().mockResolvedValue({ source }) } }) as never;
    await reportRefusedWindow('BSE', oneDay, stored, owned('CHITTORGARH'));
    expect(upsertConflict.mock.calls.map((c) => [c[0].fieldName, c[0].source1, c[0].value1, c[0].value2])).toEqual([
      ['openDate', 'CHITTORGARH', '2026-12-28', '2026-12-24'],
      ['closeDate', 'CHITTORGARH', '2026-12-30', '2026-12-24'],
    ]);
    upsertConflict.mockClear();
    await reportRefusedWindow('BSE', oneDay, stored, owned('BSE'));
    expect(upsertConflict).not.toHaveBeenCalled();
    upsertConflict.mockRejectedValue(new Error('db down'));
    await expect(reportRefusedWindow('BSE', oneDay, stored, owned('CHITTORGARH'))).resolves.toBeUndefined();
  });
});
