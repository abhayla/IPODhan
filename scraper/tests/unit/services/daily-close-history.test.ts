/**
 * Share price after listing (row E-mockup-after-listing). The rows are lines of real BSE and NSE daily files; the day
 * change and both ranges a reader sees must equal what those files say.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { priceSinceListing, type DailyClose } from '@ipodhan/shared/utils/price-since-listing';
import { DAYS_PER_RUN, runDailyCloses, type DailyCloseCandidate } from '../../../src/scrapers/daily-close-step.js';
import { parseDailyFile, type DailyFileRead, type Exchange } from '../../../src/services/listing-day-price.js';

const fixtureDays = new Set(['BSE 2026-12-17', 'BSE 2026-12-18', 'BSE 2026-12-22', 'NSE 2026-12-17', 'NSE 2026-12-18', 'NSE 2026-12-22']);

function fromFixtures(overrides: Record<string, DailyFileRead> = {}) {
  return async (exchange: Exchange, day: string): Promise<DailyFileRead> => {
    const key = `${exchange} ${day}`;
    if (overrides[key]) return overrides[key];
    if (!fixtureDays.has(key)) return { state: 'absent' };
    const file = new URL(`../../fixtures/exchange-daily/${exchange.toLowerCase()}-${day.replace(/-/g, '')}.csv`, import.meta.url);
    return { state: 'ok', url: key, rows: parseDailyFile(readFileSync(file, 'utf8'), exchange)! };
  };
}

const fibe: DailyCloseCandidate = {
  id: 'fibe', slug: 'fibe', listingDate: '2026-12-17', isin: 'INE563X01029', bseScripCode: '545067',
  listingExchanges: ['NSE', 'BSE'], designatedExchange: null, issuePrice: 179, lastDate: null,
};

async function run(candidate: DailyCloseCandidate, today: string, overrides: Record<string, DailyFileRead> = {}) {
  const saved: DailyClose[] = [];
  const summary = await runDailyCloses([candidate], today, {
    fetchFile: fromFixtures(overrides),
    save: async (_c, rows) => { saved.push(...rows); },
  });
  return { saved, summary };
}

describe('runDailyCloses', () => {
  it('stores each day of the own exchange exactly as the file states it, volume included', async () => {
    const { saved } = await run(fibe, '2026-12-18');
    expect(saved).toEqual([
      { date: '2026-12-17', exchange: 'BSE', high: 194.5, low: 175.1, close: 193, prevClose: 0, volume: 3344589 },
      { date: '2026-12-18', exchange: 'BSE', high: 196.7, low: 187.85, close: 190.7, prevClose: 193, volume: 537201 },
    ]);
  });

  it('starts after the last stored day, and reads NSE first when NSE is the designated exchange', async () => {
    const { saved } = await run({ ...fibe, designatedExchange: 'NSE', lastDate: '2026-12-18' }, '2026-12-22');
    expect(saved).toEqual([expect.objectContaining({ date: '2026-12-22', exchange: 'NSE', close: 198.5, prevClose: 197.74 })]);
  });

  it('stops at a day whose own-exchange file could not be read, so no day is skipped over', async () => {
    const { saved, summary } = await run(fibe, '2026-12-22', { 'BSE 2026-12-18': { state: 'failed', reason: 'HTTP 503' } });
    expect(saved.map((r) => r.date)).toEqual(['2026-12-17']);
    expect(summary.fileErrors).toEqual(['HTTP 503']);
  });

  it('marks a day both exchanges traded without this share, and stores nothing for a share never found', async () => {
    const gone = { ...fibe, isin: 'INE000000000', bseScripCode: null };
    const marked = await run({ ...gone, lastDate: '2026-12-17' }, '2026-12-18');
    expect(marked.saved).toEqual([expect.objectContaining({ date: '2026-12-18', close: null })]);
    const never = await run(gone, '2026-12-18');
    expect(never.saved).toEqual([]);
    expect(never.summary.noTradeFound).toEqual(['fibe']);
  });

  it('reads no more than its share of days in one run', async () => {
    const { summary } = await run({ ...fibe, listingDate: '2025-12-17' }, '2026-12-22');
    expect(summary.days).toBe(DAYS_PER_RUN);
  });
});

describe('priceSinceListing', () => {
  const ipo = { listingDate: '2026-12-17', issuePrice: 179, today: '2026-12-19' };

  it('Fibe: day change, day range and since-listing range equal the two file rows', async () => {
    const { saved } = await run(fibe, '2026-12-18');
    expect(priceSinceListing(saved, ipo)).toEqual({
      date: '2026-12-18', noTradeSince: false, exchange: 'BSE', close: 190.7, previousClose: 193,
      dayChange: -2.3, dayChangePercent: -1.19, dayLow: 187.85, dayHigh: 196.7, volume: 537201,
      sinceListing: { low: 175.1, high: 196.7 }, changeSinceIssuePercent: 6.54,
      chart: [{ date: '2026-12-17', close: 193 }, { date: '2026-12-18', close: 190.7 }],
    });
  });

  const row = (date: string, close: number | null, prevClose: number | null): DailyClose => ({
    date, exchange: 'BSE', high: close, low: close, close, prevClose, volume: close === null ? null : 10,
  });
  const listed = row('2026-12-17', 100, 0);

  it('one close gives no chart, no day change on the first BSE day', () => {
    expect(priceSinceListing([listed], ipo)).toMatchObject({ chart: null, dayChange: null });
  });

  it('a split or a missed day hides every figure that spans days', () => {
    for (const second of [row('2026-12-18', 40, 40), row('2026-12-18', 108, 105)]) {
      expect(priceSinceListing([listed, second], ipo)).toMatchObject({
        close: second.close, sinceListing: null, changeSinceIssuePercent: null, chart: null,
      });
    }
  });

  it('history that does not start on a proven listing day shows only the last day', () => {
    expect(priceSinceListing([row('2026-12-18', 101, 100)], ipo)).toMatchObject({ dayChange: 1, sinceListing: null, chart: null });
    expect(priceSinceListing([row('2026-12-17', 100, 90)], ipo)).toMatchObject({ sinceListing: null });
  });

  it('keeps the date of the last trade when later days had none', () => {
    expect(priceSinceListing([listed, row('2026-12-18', null, null)], ipo)).toMatchObject({ date: '2026-12-17', noTradeSince: true });
  });

  it('shows nothing when there is no trade row, or when reading is more than 7 days behind', () => {
    expect(priceSinceListing([], ipo)).toBeNull();
    expect(priceSinceListing([row('2026-12-18', null, null)], ipo)).toBeNull();
    expect(priceSinceListing([listed], { ...ipo, today: '2026-12-25' })).toBeNull();
  });
});
