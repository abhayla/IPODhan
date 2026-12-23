/**
 * Row E-listing-date-hannah: the listing date is the first day the shares traded. Chittorgarh's hidden date field
 * disagreed with the date it shows (1 Feb 2026, a Sunday session Hannah did not trade in), and nothing corrected it
 * from the exchange's daily files.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runListingDayPrices, type ListingDayCandidate } from '../../../src/scrapers/listing-day-price-step.js';
import { parseDailyFile, type DailyFileRead, type Exchange } from '../../../src/services/listing-day-price.js';
import { scrapeChittorgarhIPOs } from '../../../src/scrapers/chittorgarh-scraper.js';
import { collectWindowsByPageId } from '../../../src/services/timetable-dates-report82-catch-up.js';

const fixture = (name: string) => readFileSync(new URL(`../../fixtures/${name}`, import.meta.url), 'utf8');
const day = (exchange: Exchange, iso: string): DailyFileRead => {
  try {
    return { state: 'ok', url: `${exchange} ${iso}`, rows: parseDailyFile(fixture(`exchange-daily/${exchange.toLowerCase()}-${iso.replace(/-/g, '')}.csv`), exchange)! };
  } catch {
    return { state: 'absent' };
  }
};

const hannah: ListingDayCandidate = {
  id: 'h', slug: 'hannah', companyName: 'Hannah Joseph Hospital', offeringType: 'IPO', listingDate: '2026-02-01',
  closeDate: '2026-01-28', isin: 'INE0JVH01012', bseScripCode: '544687', symbol: 'HANNAH', issuePrice: 70,
  listingExchanges: ['BSE'], designatedExchange: null, storedSource: 'SCRAPER', storedListingPrice: null, storedOpen: null,
};

async function run(candidate: ListingDayCandidate, fetch = async (e: Exchange, d: string) => day(e, d)) {
  const written: Array<{ date: string; from: string | undefined; open: number }> = [];
  const summary = await runListingDayPrices([candidate], {
    fetchFile: fetch,
    write: async (c, p) => { written.push({ date: c.listingDate, from: c.movedFrom, open: p.open }); },
    today: '2026-02-10',
  });
  return { written, summary };
}

describe('the exchange first trading day wins over a stored listing date', () => {
  it('moves Hannah from Sunday 1 Feb to 2 Feb, the first day BSE traded it', async () => {
    const { written, summary } = await run(hannah);
    expect(written).toEqual([{ date: '2026-02-02', from: '2026-02-01', open: 65 }]);
    expect(summary.moved).toEqual(['hannah 2026-02-01 -> 2026-02-02']);
  });
  it('a stored date on a day with no session (a Saturday) is moved too', async () => {
    expect((await run({ ...hannah, listingDate: '2026-01-31' })).written).toEqual([{ date: '2026-02-02', from: '2026-01-31', open: 65 }]);
  });
  it('an admin date is never moved', async () => {
    expect((await run({ ...hannah, dateHeld: true })).written).toEqual([]);
  });
  it('an earlier file that could not be read leaves the date: the first day is unknown', async () => {
    const { written } = await run(hannah, async (e, d) => (d === '2026-01-30' ? { state: 'failed', reason: 'HTTP 500' } : day(e, d)));
    expect(written).toEqual([]);
  });
  it('a security that traded earlier without being on its first day moves nothing', async () => {
    const { written } = await run(hannah, async (e, d) => {
      const file = day(e, '2026-02-02');
      return d === '2026-01-30' && e === 'BSE' && file.state === 'ok'
        ? { ...file, rows: file.rows.map((r) => ({ ...r, date: d, prevClose: 61 })) }
        : day(e, d);
    });
    expect(written).toEqual([]);
  });
  it('without a close date there is no window to search', async () => {
    expect((await run({ ...hannah, closeDate: null })).written).toEqual([]);
  });
});

const report82 = JSON.parse(fixture('chittorgarh-report82-listing-date-rows.json')) as Array<Record<string, string>>;

describe('report 82 listing date is the date the list shows', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('the scraper reads 2 Feb for Hannah and 1 Aug for Shree, not the hidden field', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ msg: 1, reportTableData: report82 }), { status: 200 })));
    const { ipos } = await scrapeChittorgarhIPOs();
    const listed = Object.fromEntries(ipos.map((i) => [i.companyName.split(' ')[0], i.listingDate]));
    expect(listed.Hannah).toBe('2026-02-02');
    expect(listed.Shree).toBe('2025-08-01');
    expect(listed.Cube).toBe('2026-07-31');
  });
  it('the closed-row dates pass reads the same date, with the badge markup stripped', () => {
    const dates = [...collectWindowsByPageId(report82).values()].map((w) => (w === 'AMBIGUOUS' ? w : w.listingDate));
    expect(dates.sort()).toEqual(['2025-08-01', '2026-02-02', '2026-07-31']);
  });
});
