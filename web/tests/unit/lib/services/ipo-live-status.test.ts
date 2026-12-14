import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { hubDefaultYear, keepForHubYear, istDayMinus } from '@/lib/services/ipo-live-status';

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
