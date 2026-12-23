import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { chooseHolidayTarget } from '../../../src/services/holiday-list-sync';
import { exchangeHolidays } from '../../../../scripts/lib/exchange-holiday-lists.mjs';

const LIVE = fs.readFileSync(path.resolve(__dirname, '../../fixtures/nse/holiday-master-trading-2026-10-02.json'), 'utf8');
const ok = (body: string) => ({ ok: true as const, body });
const down = { ok: false as const, cause: 'HTTP 403' };
const dates = (year: number) => exchangeHolidays(year)!.map((h) => h.date);
const rows = (ds: string[]) => ds.map((date) => ({ date, description: 'Stored' }));

describe('chooseHolidayTarget (E-holiday-list-wrong)', () => {
  it('current year: the live list is the target and the notices back it', () => {
    const t = chooseHolidayTarget({ year: 2026, todayIst: '2026-12-23', answer: ok(LIVE), storedRows: [] });
    expect(t.holidays?.map((h) => h.date)).toEqual(dates(2026));
    expect(t).toMatchObject({ noticeBacked: true, warning: null });
  });

  it('a live list lacking a notice date writes nothing and says which date', () => {
    const cut = JSON.parse(LIVE);
    cut.CM = cut.CM.filter((r: { tradingDate: string }) => r.tradingDate !== '24-Nov-2026');
    const t = chooseHolidayTarget({ year: 2026, todayIst: '2026-12-23', answer: ok(JSON.stringify(cut)), storedRows: [] });
    expect(t.holidays).toBeNull();
    expect(t.warning).toContain('2026-11-24');
  });

  it('next year: NSE does not publish it yet, so the notices are the target', () => {
    const t = chooseHolidayTarget({ year: 2027, todayIst: '2026-12-23', answer: ok(LIVE), storedRows: [] });
    expect(t.holidays?.map((h) => h.date)).toEqual(dates(2027));
  });

  it('NSE unreachable and every notice date stored: nothing is written, an extra date is kept and named', () => {
    const t = chooseHolidayTarget({ year: 2026, todayIst: '2026-12-23', answer: down, storedRows: rows([...dates(2026), '2026-12-31']) });
    expect(t.holidays).toBeNull();
    expect(t.warning).toContain('2026-12-31');
  });

  it('NSE unreachable and a notice date missing: missing days are added, nothing stored is retired', () => {
    const t = chooseHolidayTarget({ year: 2026, todayIst: '2026-12-23', answer: down, storedRows: rows(['2026-11-25']) });
    expect(t.holidays?.map((h) => h.date)).toEqual([...dates(2026), '2026-11-25'].sort());
    expect(t.warning).toContain('HTTP 403');
    expect(t.warning).toContain('2026-11-25');
  });

  it('an unreadable NSE answer is reported with its cause, also when nothing needs writing', () => {
    const at = (answer: Parameters<typeof chooseHolidayTarget>[0]['answer']) =>
      chooseHolidayTarget({ year: 2026, todayIst: '2026-12-23', answer, storedRows: rows(dates(2026)) }).warning;
    expect(at(down)).toContain('HTTP 403');
    expect(at(ok('<html>blocked</html>'))).toContain('not JSON');
  });

  it('unpublished next year is awaited in silence before 24 December and reported from then', () => {
    const at = (todayIst: string) => chooseHolidayTarget({ year: 2028, todayIst, answer: ok(LIVE), storedRows: [] });
    expect(at('2027-12-23')).toMatchObject({ holidays: null, warning: null });
    expect(at('2027-12-24').warning).toContain('2028');
  });
});
