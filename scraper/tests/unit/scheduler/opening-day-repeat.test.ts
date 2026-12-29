import { describe, it, expect, vi } from 'vitest';
import { openingDaySkipReason, markOpeningDayDone, openingDayDoneKey } from '../../../src/scheduler/opening-day-repeat.js';
import type { OpeningDaySummary } from '../../../src/scheduler/opening-day-discovery.js';

const DAY = '2026-12-30';
const ist = (hhmm: string) => new Date(`${DAY}T${hhmm}:00+05:30`);
const store = (value: string | null = null) => ({ get: vi.fn().mockResolvedValue(value), set: vi.fn().mockResolvedValue('OK') });
const summary = (over: Partial<OpeningDaySummary> = {}): OpeningDaySummary => ({
  todayIso: DAY,
  nseRowsChecked: 3,
  bseRowsChecked: 2,
  written: [],
  skippedNonIpo: [],
  storedOpeningToday: [],
  failures: [],
  ...over,
});
const row = (outcome: OpeningDaySummary['written'][number]['outcome'], source: 'NSE' | 'BSE' = 'NSE') => ({ source, companyName: 'X Ltd', key: null, outcome });

describe('requirement 1.7: the opening-day check repeats until it works, never at or after 14:00', () => {
  it.each(['09:45', '09:52', '13:52', '13:59'])('runs at %s IST when the day is not done', async (at) => {
    expect(await openingDaySkipReason(store(), DAY, ist(at))).toBeNull();
  });

  it.each(['14:00', '14:07', '23:00'])('never runs at %s IST', async (at) => {
    expect(await openingDaySkipReason(store(), DAY, ist(at))).toBe('after-14:00');
  });

  it('stops for the day once marked done, and runs again the next day', async () => {
    const s = store();
    expect(await markOpeningDayDone(s, summary({ written: [row('inserted'), row('updated'), row('unchanged')] }))).toBe(true);
    expect(s.set.mock.calls[0][0]).toBe(openingDayDoneKey(DAY));
    expect(await openingDaySkipReason(store('x'), DAY, ist('09:52'))).toBe('already-done');
    expect(openingDayDoneKey('2026-12-31')).not.toBe(openingDayDoneKey(DAY));
  });

  it.each([
    ['one list fails', summary({ failures: ['NSE list: 503'] })],
    ['an IPO opening today fails to save', summary({ written: [row('failed')], failures: ['NSE X Ltd: boom'] })],
    ['a failed outcome alone', summary({ written: [row('inserted'), row('failed')] })],
  ])('keeps repeating when %s', async (_name, s1) => {
    const s = store();
    expect(await markOpeningDayDone(s, s1)).toBe(false);
    expect(s.set).not.toHaveBeenCalled();
  });

  it('a BSE-only or segment-less newcomer, a held or a skipped row does not keep it repeating', async () => {
    const written = [row('deferred', 'BSE'), row('deferred'), row('held'), row('skipped')];
    expect(await markOpeningDayDone(store(), summary({ written }))).toBe(true);
  });

  it('an unreadable or unwritable marker means one more run, never a lost one', async () => {
    const down = { get: vi.fn().mockRejectedValue(new Error('redis')), set: vi.fn().mockRejectedValue(new Error('redis')) };
    expect(await openingDaySkipReason(down, DAY, ist('10:07'))).toBeNull();
    expect(await markOpeningDayDone(down, summary())).toBe(false);
  });
});
