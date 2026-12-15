import { describe, it, expect } from 'vitest';
import { biddingCutoffMs, biddingEnded, parseCutoffTime, BIDDING_CUTOFF_DEFAULT_IST } from './bidding-cutoff';

// 15 Dec 2026 close day. IST = UTC+5:30, so 17:00 IST = 11:30Z.
const C = '2026-12-15';
const at = (iso: string) => new Date(iso).getTime();

describe('E-status-closeday-tz: bidding cut-off instant', () => {
  it('default cut-off is 17:00 IST', () => {
    expect(BIDDING_CUTOFF_DEFAULT_IST).toBe('17:00');
    expect(biddingCutoffMs(C)).toBe(at('2026-12-15T11:30:00Z'));
    expect(biddingCutoffMs(C, null)).toBe(at('2026-12-15T11:30:00Z'));
    expect(biddingCutoffMs(C, '')).toBe(at('2026-12-15T11:30:00Z'));
  });

  it.each([
    ['16:59 IST (11:29:59Z) the close day', '2026-12-15T11:29:59Z', false],
    ['17:00 IST (11:30:00Z) the close day', '2026-12-15T11:30:00Z', true],
    ['23:59 IST (18:29:59Z) the close day', '2026-12-15T18:29:59Z', true],
    ['00:00 IST the day after (18:30Z)', '2026-12-15T18:30:00Z', true],
    ['00:00 IST on the close day (18:30Z the day before)', '2026-12-14T18:30:00Z', false],
    ['05:30 IST on the close day (00:00Z)', '2026-12-15T00:00:00Z', false],
  ])('biddingEnded at %s is %s', (_l, iso, expected) => {
    expect(biddingEnded(C, at(iso))).toBe(expected);
  });

  it('uses the IPO own upi_cutoff_time when it parses, else 17:00', () => {
    expect(biddingCutoffMs(C, '4:30 PM')).toBe(at('2026-12-15T11:00:00Z'));
    expect(biddingCutoffMs(C, '17:00')).toBe(at('2026-12-15T11:30:00Z'));
    expect(biddingCutoffMs(C, '5:00 PM on last day')).toBe(at('2026-12-15T11:30:00Z'));
    expect(biddingCutoffMs(C, '6 PM')).toBe(at('2026-12-15T12:30:00Z'));
    expect(biddingCutoffMs(C, 'garbage')).toBe(at('2026-12-15T11:30:00Z'));
    expect(biddingEnded(C, at('2026-12-15T11:15:00Z'), '4:30 PM')).toBe(true);
  });

  it('12-hour edge cases: 12 PM is noon, 12 AM is midnight', () => {
    expect(parseCutoffTime('12:00 PM')).toEqual({ hours: 12, minutes: 0 });
    expect(parseCutoffTime('12:00 AM')).toEqual({ hours: 0, minutes: 0 });
  });

  it('accepts a full ISO close date and reads its date part', () => {
    expect(biddingCutoffMs('2026-12-15T00:00:00.000Z')).toBe(at('2026-12-15T11:30:00Z'));
  });
});
