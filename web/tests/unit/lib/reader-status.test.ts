import { describe, it, expect } from 'vitest';
import { readerStatus, lastEndedCloseDay } from '@/lib/utils/reader-status';

// 15 Dec 2026 close day. 17:00 IST = 11:30Z.
const C = '2026-12-15';
const at = (iso: string) => Date.parse(iso);

describe('requirement 9.3: readerStatus and lastEndedCloseDay', () => {
  it.each([
    ['16:59 IST on the close day', '2026-12-15T11:29:00Z', 'OPEN', '2026-12-14'],
    ['17:00 IST on the close day', '2026-12-15T11:30:00Z', 'CLOSED', '2026-12-15'],
    ['17:01 IST on the close day', '2026-12-15T11:31:00Z', 'CLOSED', '2026-12-15'],
    ['next morning, status job not yet run', '2026-12-16T03:00:00Z', 'CLOSED', '2026-12-15'],
  ])('at %s a stored OPEN reads %s', (_l, iso, expected, lastEnded) => {
    expect(readerStatus('OPEN', C, at(iso))).toBe(expected);
    expect(lastEndedCloseDay(at(iso))).toBe(lastEnded);
  });

  it('a later close date set by the exchange keeps it open', () => {
    expect(readerStatus('OPEN', '2026-12-17', at('2026-12-15T13:00:00Z'))).toBe('OPEN');
  });

  it.each(['UPCOMING', 'CLOSED', 'LISTED', 'WITHDRAWN', 'POSTPONED', 'DELISTED'])('never changes %s', (s) => {
    expect(readerStatus(s, C, at('2026-12-16T03:00:00Z'))).toBe(s);
  });

  it('leaves a stored OPEN with no close date, and honours the IPO own cut-off', () => {
    expect(readerStatus('OPEN', null, at('2026-12-16T03:00:00Z'))).toBe('OPEN');
    expect(readerStatus('OPEN', C, at('2026-12-15T11:31:00Z'), '7:00 PM')).toBe('OPEN');
    expect(readerStatus('OPEN', C, at('2026-12-15T13:31:00Z'), '7:00 PM')).toBe('CLOSED');
  });
});
