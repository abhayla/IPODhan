import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { chooseHolidayTarget } from '../../../src/services/holiday-list-sync';
import { exchangeHolidays } from '../../../../scripts/lib/exchange-holiday-lists.mjs';

const LIVE = fs.readFileSync(path.resolve(__dirname, '../../fixtures/nse/holiday-master-trading-2026-10-02.json'), 'utf8');
const ok = (body: string) => ({ ok: true as const, body });
const down = { ok: false as const, cause: 'HTTP 403' };
const dates = (year: number) => exchangeHolidays(year)!.map((h) => h.date);

describe('chooseHolidayTarget (E-holiday-list-wrong)', () => {
  it('current year: the live list is the target and the notices back it', () => {
    const t = chooseHolidayTarget({ year: 2026, todayIst: '2026-12-23', answer: ok(LIVE), storedDates: [] });
    expect(t.holidays?.map((h) => h.date)).toEqual(dates(2026));
    expect(t).toMatchObject({ noticeBacked: true, warning: null });
  });

  it('a live list lacking a notice date writes nothing and says which date', () => {
    const cut = JSON.parse(LIVE);
    cut.CM = cut.CM.filter((r: { tradingDate: string }) => r.tradingDate !== '24-Nov-2026');
    const t = chooseHolidayTarget({ year: 2026, todayIst: '2026-12-23', answer: ok(JSON.stringify(cut)), storedDates: [] });
    expect(t.holidays).toBeNull();
    expect(t.warning).toContain('2026-11-24');
  });

  it('next year: NSE does not publish it yet, so the notices are the target', () => {
    const t = chooseHolidayTarget({ year: 2027, todayIst: '2026-12-23', answer: ok(LIVE), storedDates: [] });
    expect(t.holidays?.map((h) => h.date)).toEqual(dates(2027));
  });

  it('NSE unreachable and every notice date stored: nothing to do, an added circular day is kept', () => {
    const t = chooseHolidayTarget({ year: 2026, todayIst: '2026-12-23', answer: down, storedDates: [...dates(2026), '2026-12-31'] });
    expect(t).toMatchObject({ holidays: null, warning: null });
  });

  it('NSE unreachable and a notice date missing: the notices are the target', () => {
    const t = chooseHolidayTarget({ year: 2026, todayIst: '2026-12-23', answer: down, storedDates: ['2026-11-25'] });
    expect(t.holidays?.map((h) => h.date)).toEqual(dates(2026));
  });

  it('unpublished next year is awaited in silence before 24 December and reported from then', () => {
    const at = (todayIst: string) => chooseHolidayTarget({ year: 2028, todayIst, answer: ok(LIVE), storedDates: [] });
    expect(at('2027-12-23')).toMatchObject({ holidays: null, warning: null });
    expect(at('2027-12-24').warning).toContain('2028');
  });
});
