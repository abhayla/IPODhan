/** W1-11: an NSE-only SME listing with no stored issue price (Eco Fuel, 29 Dec 2026, real NSE row values). */
import { describe, expect, it } from 'vitest';
import { runListingDayPrices, type ListingDayCandidate } from '../../../src/scrapers/listing-day-price-step.js';
import { exchangeOrder, type DailyFileRead, type DailyRow, type Exchange } from '../../../src/services/listing-day-price.js';

const ecoRow = (over: Partial<DailyRow> = {}): DailyRow => ({
  exchange: 'NSE', date: '2026-12-29', isin: 'INE1CBG01019', scripCode: '767794', symbol: 'ECOFUEL', series: 'ST',
  open: 90, high: 90, low: 85.5, close: 85.5, prevClose: 108, ...over,
});

const eco: ListingDayCandidate = {
  id: 'eco', slug: 'ecofuel', companyName: 'Eco Fuel Systems (India) Limited', offeringType: 'IPO', listingDate: '2026-12-29',
  isin: 'INE1CBG01019', bseScripCode: null, symbol: 'ECOFUEL', issuePrice: null, priceBandMin: 102, priceBandMax: 108,
  listingExchanges: ['NSE'], designatedExchange: null, storedSource: null, storedListingPrice: null, storedOpen: null,
  closeDate: '2026-12-23',
};

const other: DailyRow = { ...ecoRow(), isin: 'INE000000001', symbol: 'OTHER' };
/** NSE files per day; BSE publishes a file without this security; 25 Dec and the weekend have none. */
const files = (nse: Record<string, DailyRow[]>) => async (exchange: Exchange, day: string): Promise<DailyFileRead> => {
  const rows = nse[day.slice(8)];
  if (!rows) return { state: 'absent' };
  return { state: 'ok', url: `${exchange}-${day}`, rows: exchange === 'NSE' ? rows.map((r) => ({ ...r, date: day })) : [{ ...other, exchange: 'BSE' }] };
};
const run = async (c: ListingDayCandidate, nse: Record<string, DailyRow[]>) => {
  const written: unknown[] = [];
  const summary = await runListingDayPrices([c], {
    today: '2026-12-29', fetchFile: files(nse),
    write: async (_c, p) => { written.push([p.exchange, p.open, p.issuePrice, p.gainPercent]); },
  });
  return { written, summary };
};

describe('a first day proven by the files when no issue price is stored', () => {
  it('takes the open, and the issue price NSE states as previous close', async () => {
    const { written } = await run(eco, { '24': [other], '28': [other], '29': [ecoRow()] });
    expect(written).toEqual([['NSE', 90, 108, -16.67]]);
  });
  it('writes nothing when the security traded on an earlier session (wrong listing date)', async () => {
    const { written, summary } = await run(eco, { '24': [other], '28': [ecoRow({ prevClose: 104 })], '29': [ecoRow({ prevClose: 105 })] });
    expect(written).toEqual([]);
    expect(summary.none['no-issue-price']).toEqual(['ecofuel']);
  });
  it('writes nothing when the previous close is outside the price band, or the close date is unknown', async () => {
    expect((await run(eco, { '28': [other], '29': [ecoRow({ prevClose: 140 })] })).written).toEqual([]);
    expect((await run({ ...eco, closeDate: null }, { '28': [other], '29': [ecoRow()] })).written).toEqual([]);
    expect((await run(eco, { '29': [ecoRow()] })).written).toEqual([]);
  });
  it('writes nothing when an earlier file could not be read', async () => {
    const written: unknown[] = [];
    await runListingDayPrices([eco], {
      today: '2026-12-29',
      fetchFile: async (exchange, day) =>
        day === '2026-12-28' ? { state: 'failed', reason: 'HTTP 503' } : files({ '24': [other], '29': [ecoRow()] })(exchange, day),
      write: async () => { written.push(1); },
    });
    expect(written).toEqual([]);
  });
});

describe('the own exchange is one the IPO is listed on (row E-listing-price-never-confirmed)', () => {
  it('ignores a designated exchange that is not among the listing exchanges', () => {
    expect(exchangeOrder({ designatedExchange: 'BSE', listingExchanges: ['NSE'] })).toEqual(['NSE', 'BSE']);
    expect(exchangeOrder({ designatedExchange: 'NSE', listingExchanges: ['NSE', 'BSE'] })).toEqual(['NSE', 'BSE']);
    expect(exchangeOrder({ designatedExchange: 'NSE', listingExchanges: null })).toEqual(['NSE', 'BSE']);
  });
});
