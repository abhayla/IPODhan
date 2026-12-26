import { describe, it, expect } from 'vitest';
import { selectOpeningToday } from '../../../src/scheduler/opening-day-discovery.js';

const row = (start: string, end: string) =>
  ({ Scrip_name: 'Same Day Window Limited', IPO_NO: 8177, Start_Dt: start, End_Dt: end, Status: 'L' }) as never;

describe('opening-day check: a BSE board row is opening today only with a real window', () => {
  it.each([
    ['same day', '2026-12-24T00:00:00'],
    ['close before open', '2026-12-23T00:00:00'],
  ])('%s is not selected, so no date and no status is written', (_name, end) => {
    expect(selectOpeningToday([], [row('2026-12-24T00:00:00', end)], '2026-12-24')).toEqual([]);
  });

  it('control: a real window opening today is selected with both dates', () => {
    const got = selectOpeningToday([], [row('2026-12-28T00:00:00', '2026-12-30T00:00:00')], '2026-12-28');
    expect(got.map((g) => [g.payload.openDate, g.payload.closeDate])).toEqual([['2026-12-28', '2026-12-30']]);
  });
});
