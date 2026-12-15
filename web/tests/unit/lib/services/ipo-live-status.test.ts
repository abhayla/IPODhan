import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { hubDefaultYear, keepForHubYear, istDayMinus, isLiveIPO } from '@/lib/services/ipo-live-status';

const table = JSON.parse(
  readFileSync(join(process.cwd(), '..', 'scripts/lib/fixtures/hub-keep-table.json'), 'utf8')
) as {
  todayIst: string;
  year: number;
  rows: { name: string; status: string; openDate: string | null; closeDate: string | null; keep: boolean }[];
};

describe('hubDefaultYear (one IST clock)', () => {
  it('is already 2027 at 00:30 IST on 1 Jan (19:00Z on 31 Dec)', () => {
    expect(hubDefaultYear(new Date('2026-12-31T19:00:00Z'))).toBe(2027);
  });
  it('is still 2026 at 23:59 IST on 31 Dec', () => {
    expect(hubDefaultYear(new Date('2026-12-31T18:29:00Z'))).toBe(2026);
  });
});

describe('istDayMinus', () => {
  it('crosses the year boundary', () => {
    expect(istDayMinus('2027-01-02', 30)).toBe('2026-12-03');
  });
});

describe('keepForHubYear truth table (shared fixture)', () => {
  for (const row of table.rows) {
    it(`${row.name}: keep=${row.keep}`, () => {
      expect(keepForHubYear(row, table.year, true, table.todayIst)).toBe(row.keep);
    });
  }
  it('a ?year view (flag off) keeps only rows opening in that year', () => {
    for (const row of table.rows) {
      const inYear = !!row.openDate && Number(row.openDate.slice(0, 4)) === table.year;
      expect(keepForHubYear(row, table.year, false, table.todayIst)).toBe(inYear);
    }
  });
  it('keeps the January opener and December closer at 00:30 IST on 1 Jan', () => {
    const now = new Date('2026-12-31T19:00:00Z');
    const year = hubDefaultYear(now);
    const today = '2027-01-01';
    expect(keepForHubYear({ status: 'UPCOMING', openDate: '2027-01-05', closeDate: '2027-01-07' }, year, true, today)).toBe(true);
    expect(keepForHubYear({ status: 'CLOSED', openDate: '2026-12-24', closeDate: '2026-12-29' }, year, true, today)).toBe(true);
  });
});

describe('isLiveIPO (IST day, live to the end of the close day)', () => {
  const ipo = { status: 'UPCOMING', openDate: '2026-12-10', closeDate: '2026-12-15' };
  it('is not live before the open day ends in IST (18:29:59Z the day before)', () => {
    expect(isLiveIPO(ipo, new Date('2026-12-09T18:29:59Z'))).toBe(false);
  });
  it('is live from 00:00 IST of the open day (18:30Z the day before)', () => {
    expect(isLiveIPO(ipo, new Date('2026-12-09T18:30:00Z'))).toBe(true);
  });
  it('is still live at 23:59 IST on the close day (18:29:59Z)', () => {
    expect(isLiveIPO(ipo, new Date('2026-12-15T18:29:59Z'))).toBe(true);
  });
  it('is not live from 00:00 IST the day after the close day (18:30Z)', () => {
    expect(isLiveIPO(ipo, new Date('2026-12-15T18:30:00Z'))).toBe(false);
  });
  it('close day 00:00-05:30 IST (UTC still the day before) counts as the close day', () => {
    expect(isLiveIPO({ ...ipo, closeDate: '2026-12-14', openDate: '2026-12-12' }, new Date('2026-12-14T18:29:59Z'))).toBe(true);
    expect(isLiveIPO({ ...ipo, closeDate: '2026-12-14', openDate: '2026-12-12' }, new Date('2026-12-14T18:30:00Z'))).toBe(false);
  });
  it('reads ISO timestamps as their day', () => {
    expect(isLiveIPO({ ...ipo, openDate: '2026-12-10T00:00:00.000Z', closeDate: '2026-12-15T00:00:00.000Z' }, new Date('2026-12-15T10:00:00Z'))).toBe(true);
  });
  it('stored OPEN is live whatever the dates', () => {
    expect(isLiveIPO({ status: 'OPEN', openDate: null, closeDate: null }, new Date('2026-12-30T00:00:00Z'))).toBe(true);
  });
  it('works through Array.filter without the index becoming the clock', () => {
    const rows = [ipo, { status: 'CLOSED', openDate: '2026-01-01', closeDate: '2026-01-05' }];
    expect(rows.filter((row) => isLiveIPO(row, new Date('2026-12-12T00:00:00Z')))).toHaveLength(1);
    expect(() => rows.map((row) => isLiveIPO(row))).not.toThrow();
  });
});
