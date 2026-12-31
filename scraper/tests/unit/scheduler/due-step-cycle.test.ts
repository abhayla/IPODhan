import { describe, it, expect } from 'vitest';
import {
  isDiscoveryDue,
  isMarketHoursIST,
  isBiddingHoursIST,
  mostRecentDiscoverySlotLabel,
  DISCOVERY_SLOTS_IST_MINUTES,
} from '../../../src/scheduler/due-step-cycle.js';

/** Build a UTC Date from explicit IST wall-clock fields (UTC = IST - 5:30). */
function istDate(year: number, month: number, day: number, hour: number, minute: number): Date {
  const utcMillis = Date.UTC(year, month - 1, day, hour, minute) - (5 * 60 + 30) * 60_000;
  return new Date(utcMillis);
}

describe('isDiscoveryDue — the data job 3 IST slots (00:00, 08:00, 14:00; OD-19) with catch-up', () => {
  it('the slot list is OD-19, read from the one shared definition', async () => {
    const shared = await import('@ipodhan/shared/scheduler/data-job-slots');
    expect([...DISCOVERY_SLOTS_IST_MINUTES]).toEqual([0, 480, 840]);
    expect(DISCOVERY_SLOTS_IST_MINUTES).toBe(shared.DATA_JOB_SLOTS_IST_MINUTES);
  });

  it('is due on first-ever run (lastRunAt null)', () => {
    expect(isDiscoveryDue(istDate(2026, 9, 3, 9, 0), null)).toBe(true);
  });

  it('is due at 00:00, 08:00 and 14:00 once the slot before has run', () => {
    expect(isDiscoveryDue(istDate(2026, 9, 3, 0, 0), istDate(2026, 9, 2, 14, 5))).toBe(true);
    expect(isDiscoveryDue(istDate(2026, 9, 3, 8, 0), istDate(2026, 9, 3, 0, 5))).toBe(true);
    expect(isDiscoveryDue(istDate(2026, 9, 3, 14, 0), istDate(2026, 9, 3, 8, 5))).toBe(true);
  });

  it('is NOT due at the retired D-13 slots 08:30, 11:00, 17:30 once the slot before has run', () => {
    expect(isDiscoveryDue(istDate(2026, 9, 3, 8, 30), istDate(2026, 9, 3, 8, 0))).toBe(false);
    expect(isDiscoveryDue(istDate(2026, 9, 3, 11, 0), istDate(2026, 9, 3, 8, 0))).toBe(false);
    expect(isDiscoveryDue(istDate(2026, 9, 3, 17, 30), istDate(2026, 9, 3, 14, 0))).toBe(false);
  });

  it('is NOT due again within the same slot window after a fresh run', () => {
    const lastRun = istDate(2026, 9, 3, 8, 5);
    expect(isDiscoveryDue(istDate(2026, 9, 3, 10, 30), lastRun)).toBe(false);
    expect(isDiscoveryDue(istDate(2026, 9, 3, 13, 59), lastRun)).toBe(false);
  });

  it('catch-up: a missed slot (process down through 08:00) still fires on the next cycle that observes it', () => {
    expect(isDiscoveryDue(istDate(2026, 9, 3, 9, 30), istDate(2026, 9, 3, 0, 5))).toBe(true);
  });

  it('runs exactly 3 times across a full day when cycles land every 30 minutes (no drift, no double-fire)', () => {
    let lastRun: Date | null = istDate(2026, 9, 2, 14, 5);
    let runCount = 0;
    for (let i = 0; i < 48; i++) {
      const totalMinutes = i * 30;
      const now = istDate(2026, 9, 3, Math.floor(totalMinutes / 60), totalMinutes % 60);
      if (isDiscoveryDue(now, lastRun)) {
        runCount++;
        lastRun = now;
      }
    }
    expect(runCount).toBe(3);
  });

  it('is timezone-safe: uses explicit IST offset arithmetic, not the machine timezone', () => {
    // A UTC instant that is 08:00 IST is 02:30 UTC the same day.
    const utcInstant = new Date(Date.UTC(2026, 8, 3, 2, 30));
    expect(isDiscoveryDue(utcInstant, null)).toBe(true);
    expect(mostRecentDiscoverySlotLabel(utcInstant)).toBe('08:00 IST');
    expect(mostRecentDiscoverySlotLabel(new Date(Date.UTC(2026, 8, 2, 18, 31)))).toBe('00:00 IST');
  });
});

describe('isMarketHoursIST — weekday 10:00-17:00 IST', () => {
  it('is true on a weekday within the window', () => {
    expect(isMarketHoursIST(istDate(2026, 9, 3, 10, 0))).toBe(true); // Thursday
    expect(isMarketHoursIST(istDate(2026, 9, 3, 13, 30))).toBe(true);
    expect(isMarketHoursIST(istDate(2026, 9, 3, 16, 59))).toBe(true);
  });

  it('is false just before 10:00 and at/after 17:00', () => {
    expect(isMarketHoursIST(istDate(2026, 9, 3, 9, 59))).toBe(false);
    expect(isMarketHoursIST(istDate(2026, 9, 3, 17, 0))).toBe(false);
    expect(isMarketHoursIST(istDate(2026, 9, 3, 20, 0))).toBe(false);
  });

  it('is false on a Saturday even during the 10:00-17:00 window', () => {
    // 2026-09-05 is a Saturday.
    expect(isMarketHoursIST(istDate(2026, 9, 5, 12, 0))).toBe(false);
  });

  it('is false on a Sunday', () => {
    // 2026-09-06 is a Sunday.
    expect(isMarketHoursIST(istDate(2026, 9, 6, 12, 0))).toBe(false);
  });
});

/**
 * D297 (requirement 1.32): every 30 minutes, 10:00 to the 19:30 scan. The wake is a cron line at :05/:35
 * (prod) and :20/:50 (staging), so the 19:30 scan is any wake of the 19:30 half hour.
 */
describe('isBiddingHoursIST — 10:00 to the 19:30 scan, any day (D297)', () => {
  it.each([
    [10, 0], [17, 30], [18, 30], [18, 35], [19, 0], [19, 5], [19, 20], [19, 30], [19, 35], [19, 50], [19, 59],
  ])('%i:%i IST is a scan wake', (h, m) => {
    expect(isBiddingHoursIST(istDate(2026, 9, 3, h, m))).toBe(true);
  });

  it('a wake that starts a few seconds after 19:30 is the 19:30 scan', () => {
    expect(isBiddingHoursIST(new Date('2026-09-03T19:30:07+05:30'))).toBe(true);
  });

  it.each([[9, 59], [20, 0], [20, 5], [22, 0]])('%i:%i IST is not', (h, m) => {
    expect(isBiddingHoursIST(istDate(2026, 9, 3, h, m))).toBe(false);
  });

  // The real cron wakes around the window end: live site :05/:35, test site :20/:50.
  it.each([
    ['live 18:35', '18:35', true], ['live 19:05', '19:05', true], ['live 19:35', '19:35', true], ['live 20:05', '20:05', false],
    ['test 19:50', '19:50', true], ['test 20:20', '20:20', false],
  ])('%s wake', (_slot, time, scans) => {
    expect(isBiddingHoursIST(new Date(`2026-09-03T${time}:00+05:30`))).toBe(scans);
  });

  it('has no weekday filter', () => {
    expect(isBiddingHoursIST(istDate(2026, 9, 5, 12, 0))).toBe(true);
    expect(isBiddingHoursIST(istDate(2026, 9, 6, 19, 30))).toBe(true);
    expect(isBiddingHoursIST(istDate(2026, 9, 6, 9, 59))).toBe(false);
  });
});
