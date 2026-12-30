/** Requirement 1.11: the listing price at 10:15 and the closing price at 16:00, from the own exchange. */
import { describe, expect, it } from 'vitest';
import {
  readBseDayFigures, readNseDayFigures, runListingDayQuotes, selectQuoteCandidates,
  type DayFigures, type ListingDayQuoteDeps, type ListingDayQuoteWrite, oncePerFile,
} from '../../../src/scrapers/listing-day-quote.js';
import type { ListingDayCandidate } from '../../../src/scrapers/listing-day-price-step.js';
import type { DailyFileRead, Exchange } from '../../../src/services/listing-day-price.js';

const ist = (hhmm: string, day = '2026-12-29') => new Date(`${day}T${hhmm}:00+05:30`);

const eco: ListingDayCandidate = {
  id: 'eco', slug: 'ecofuel', companyName: 'Eco Fuel', offeringType: 'IPO', listingDate: '2026-12-29', closeDate: '2026-12-23',
  isin: 'INE1CBG01019', bseScripCode: null, symbol: 'ECOFUEL', segment: 'SME', issuePrice: null, priceBandMin: 102, priceBandMax: 108,
  listingExchanges: ['NSE'], designatedExchange: null, storedSource: null, storedListingPrice: null, storedOpen: null,
};
const neptune: ListingDayCandidate = { ...eco, id: 'nep', slug: 'neptune', isin: 'INE17CN01012', symbol: 'NEP', listingExchanges: ['BSE'], priceBandMin: 68, priceBandMax: 72 };

const figures = (over: Partial<DayFigures> = {}): DayFigures => ({
  exchange: 'NSE', url: 'u', open: 90, close: null, previousClose: 108, isin: 'INE1CBG01019', asOf: ist('10:16'), ...over,
});
const sessions = async (_e: Exchange, day: string): Promise<DailyFileRead> =>
  day === '2026-12-24' || day === '2026-12-28' ? { state: 'ok', url: 'u', rows: [] } : { state: 'absent' };

async function run(c: ListingDayCandidate, f: DayFigures, now = ist('10:16'), over: Partial<ListingDayQuoteDeps> = {}) {
  const written: ListingDayQuoteWrite[] = [];
  const summary = await runListingDayQuotes([c], {
    now,
    readNse: async () => ({ kind: 'figures', figures: f }),
    readBse: async () => ({ kind: 'figures', figures: f }),
    bseScripCode: async () => '545090',
    fetchFile: sessions,
    write: async (_c, w) => { written.push(w); return { open: true, close: w.close !== null }; },
    ...over,
  });
  return { written, summary };
}

describe('selectQuoteCandidates', () => {
  it('takes today’s listings from 10:15, whatever their status, and again from 16:00 while the close is blank', () => {
    const rows = [eco, { ...eco, id: 'priced', storedOpen: '90.00' }, { ...eco, id: 'held', adminHeld: true }, { ...eco, id: 'locked', ipoLocked: true },
      { ...eco, id: 'hidden', hidden: true }, { ...eco, id: 'manual', storedSource: 'MANUAL', storedListingPrice: 91 }, { ...eco, id: 'yesterday', listingDate: '2026-12-28' }];
    expect(selectQuoteCandidates(rows, ist('10:14'))).toEqual([]);
    expect(selectQuoteCandidates(rows, ist('10:16')).map((c) => c.id)).toEqual(['eco']);
    expect(selectQuoteCandidates(rows, ist('16:01')).map((c) => c.id)).toEqual(['eco', 'priced']);
  });
});

describe('runListingDayQuotes', () => {
  it('writes the opening price at 10:16 with the issue price NSE states, and no close', async () => {
    const { written } = await run(eco, figures({ close: 85.5 }));
    expect(written).toEqual([{ exchange: 'NSE', url: 'u', open: 90, close: null, issuePrice: 108 }]);
  });
  it('takes the closing price from 16:00 only from the closing field, never the last trade', async () => {
    expect((await run(eco, figures({ close: 87, asOf: ist('15:59') }), ist('16:01'))).written[0].close).toBe(87);
    const blank = await run(eco, figures({ asOf: ist('15:59') }), ist('16:01'));
    expect(blank.written[0].close).toBeNull();
    expect(blank.summary.blank.join()).toContain('no closing price');
  });
  it('stays blank with no opening price, a quote of another day, another ISIN, or an earlier trading day', async () => {
    for (const bad of [figures({ open: null }), figures({ asOf: ist('15:59', '2026-12-28') }), figures({ isin: 'INE000000001' })]) {
      expect((await run(eco, bad)).written).toEqual([]);
    }
    expect((await run({ ...eco, issuePrice: 108 }, figures({ previousClose: 104 }))).written).toEqual([]);
    expect((await run(eco, figures({ previousClose: 140 }))).written).toEqual([]);
    expect((await run({ ...eco, closeDate: null }, figures())).written).toEqual([]);
  });
  it('reads a BSE-only IPO from BSE by the scrip code of its ISIN, and leaves the gain blank without an issue price', async () => {
    const { written } = await run(neptune, figures({ exchange: 'BSE', open: 72, previousClose: null, isin: null }));
    expect(written).toEqual([{ exchange: 'BSE', url: 'u', open: 72, close: null, issuePrice: null }]);
    const none = await run(neptune, figures(), ist('10:16'), { bseScripCode: async () => null });
    expect(none.written).toEqual([]);
    expect(none.summary.blank).toEqual(['neptune: no BSE scrip code']);
  });
});

describe('the exchange answers', () => {
  it('reads NSE open, closing price field and previous close; a zero closing price is blank', async () => {
    const body = JSON.stringify({ equityResponse: [{ metaData: { open: 90, closePrice: 0, previousClose: 108, isinCode: 'INE1CBG01019', series: 'ST' },
      tradeInfo: { lastPrice: 85.5 }, lastUpdateTime: '29-Dec-2026 15:59:27' }] });
    const read = await readNseDayFigures('ECOFUEL', 'SME', async () => ({ status: 200, body }));
    expect(read).toMatchObject({ kind: 'figures', figures: { open: 90, close: null, previousClose: 108 } });
  });
  it('reads BSE’s opening price from its header', async () => {
    const body = JSON.stringify({ Header: { Open: '72.00', PrevClose: '72.00', LTP: '73.99', Ason: '29 Dec 26 | 10:16' }, Cmpname: { FullN: 'Neptune', EquityScrips: '545090' } });
    const read = await readBseDayFigures('545090', async () => ({ status: 200, body }));
    expect(read).toMatchObject({ kind: 'figures', figures: { exchange: 'BSE', open: 72, close: null } });
    expect(await readBseDayFigures('545090', async () => ({ status: 403, body: 'Access Denied' }))).toMatchObject({ kind: 'none' });
  });
});

describe('oncePerFile', () => {
  it('downloads each exchange and day once, and tries again after a failed download', async () => {
    const calls: string[] = [];
    let fail = true;
    const read = oncePerFile(async (exchange, day) => {
      calls.push(`${exchange}:${day}`);
      if (exchange === 'BSE' && fail) {
        fail = false;
        throw new Error('timeout');
      }
      return { kind: 'unavailable' } as never;
    });
    await Promise.all([read('NSE', '2026-12-28'), read('NSE', '2026-12-28'), read('NSE', '2026-12-24')]);
    await expect(read('BSE', '2026-12-28')).rejects.toThrow('timeout');
    await read('BSE', '2026-12-28');
    expect(calls).toEqual(['NSE:2026-12-28', 'NSE:2026-12-24', 'BSE:2026-12-28', 'BSE:2026-12-28']);
  });
});
