/** The live listing step and the stored-row repair: which IPOs are read, and what is written for them. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  runListingDayPrices,
  selectListingDayCandidates,
  type ListingDayCandidate,
} from '../../../src/scrapers/listing-day-price-step.js';
import { parseDailyFile, type DailyFileRead, type Exchange } from '../../../src/services/listing-day-price.js';

const rows = (exchange: Exchange, day: string) =>
  parseDailyFile(readFileSync(new URL(`../../fixtures/exchange-daily/${exchange.toLowerCase()}-${day}.csv`, import.meta.url), 'utf8'), exchange)!;

const fibe: ListingDayCandidate = {
  id: 'fibe', slug: 'fibe', companyName: 'Fibe', offeringType: 'IPO', listingDate: '2026-12-17', isin: null,
  bseScripCode: null, symbol: 'FIBE', issuePrice: 179, listingExchanges: ['NSE', 'BSE'], designatedExchange: null,
  storedSource: 'SCRAPER', storedListingPrice: 193, storedOpen: null,
};

describe('selectListingDayCandidates', () => {
  const at = (over: Partial<ListingDayCandidate>) => ({ ...fibe, ...over });
  it('the live step reads recent listings that have no exchange price yet, and nothing else', () => {
    const list = [
      at({ id: 'due' }),
      at({ id: 'done', storedOpen: '175.10', storedClose: '193.00', fileConfirmedBy: 'BSE' }),
      at({ id: 'old', listingDate: '2026-10-01' }),
      at({ id: 'future', listingDate: '2026-12-30' }),
      at({ id: 'rights', offeringType: 'RIGHTS' }),
      at({ id: 'admin', storedSource: 'MANUAL' }),
      at({ id: 'admin-held-confirmed-by-the-file', adminHeld: true, storedOpen: '175.10', storedClose: '193.00', fileConfirmedBy: 'BSE' }),
            at({ id: 'locked-confirmed', ipoLocked: true, storedOpen: '175.10', storedClose: '193.00', storedHigh: '200.00', storedLow: '170.00', fileConfirmedBy: 'BSE' }),
      at({ id: 'confirmed-with-no-exchange-stated', storedOpen: '175.10', storedClose: '193.00', fileConfirmedBy: 'NSE', listingExchanges: null }),
    ];
    expect(selectListingDayCandidates(list, '2026-12-23', 45).map((c) => c.id)).toEqual(['due']);
  });
  it('reads a confirmed price again while the close is blank, and a locked row with any blank figure (W1, W2)', () => {
    const list = [
      at({ id: 'close-blank', storedOpen: '175.10', fileConfirmedBy: 'BSE' }),
      at({ id: 'manual-file-confirmed', storedSource: 'MANUAL', storedListingPrice: 175.1, storedOpen: '175.10', fileConfirmedBy: 'BSE' }),
      at({ id: 'locked-with-no-price', ipoLocked: true, storedListingPrice: null }),
      at({ id: 'locked-high-blank', ipoLocked: true, storedOpen: '175.10', storedClose: '193.00', storedLow: '170.00', fileConfirmedBy: 'BSE' }),
    ];
    expect(selectListingDayCandidates(list, '2026-12-23', 45).map((c) => c.id)).toEqual(['close-blank', 'manual-file-confirmed', 'locked-with-no-price', 'locked-high-blank']);
  });
  it('still reads an admin-held row that has no day close, for high, low and close', () => {
    expect(selectListingDayCandidates([at({ id: 'held', adminHeld: true, storedOpen: '200.00' })], '2026-12-23', 45)).toHaveLength(1);
  });
  it('reads an admin-held or locked price until the file has confirmed it, so it can replace it (D233)', () => {
    const list = [
      at({ id: 'held', adminHeld: true, storedOpen: '200.00', storedClose: '193.00' }),
      at({ id: 'locked', ipoLocked: true, storedOpen: '200.00' }),
      at({ id: 'locked-manual', ipoLocked: true, storedSource: 'MANUAL' }),
    ];
    expect(selectListingDayCandidates(list, '2026-12-23', 45).map((c) => c.id)).toEqual(['held', 'locked', 'locked-manual']);
  });
  it('the repair (no window) takes the older ones too', () => {
    expect(selectListingDayCandidates([at({ id: 'old', listingDate: '2026-10-01' })], '2026-12-23', null)).toHaveLength(1);
  });
});

describe('runListingDayPrices', () => {
  it('writes the open for Fibe, finds its ISIN, and reads each day file once', async () => {
    const asked: string[] = [];
    const written: unknown[] = [];
    const summary = await runListingDayPrices([fibe, { ...fibe, id: 'twin', slug: 'twin', symbol: 'NOPE' }], {
      fetchFile: async (exchange, day) => {
        asked.push(`${exchange} ${day}`);
        return { state: 'ok', url: 'u', rows: rows(exchange, '20261217') };
      },
      write: async (c, d) => { written.push([c.id, d.open, d.close, d.isin, d.exchange]); },
    });
    expect(written).toEqual([['fibe', 175.1, 193, 'INE563X01029', 'BSE']]);
    expect(asked.sort()).toEqual(['BSE 2026-12-17', 'NSE 2026-12-17']);
    expect(summary).toMatchObject({ written: ['fibe'], none: { 'no-row': ['twin'] }, failed: [] });
  });
  it('one failed write is named with its cause and does not stop the next', async () => {
    const summary = await runListingDayPrices([{ ...fibe, id: 'a', slug: 'a' }, { ...fibe, id: 'b', slug: 'b' }], {
      fetchFile: async (exchange) => ({ state: 'ok', url: 'u', rows: rows(exchange, '20261217') }),
      write: async (c) => { if (c.id === 'a') throw new Error('boom'); },
    });
    expect(summary.written).toEqual(['b']);
    expect(summary.failed[0]).toContain('a: boom');
  });
});

/** Row W1-10 (D216): a price read before the daily file is out stays selected until its own exchange's file confirms it. */
describe('confirmation by the daily file of the own exchange', () => {
  // Rows as the NSE and BSE files of 24 Dec and 22 Dec 2026 state them.
  const file = (exchange: Exchange, date: string, isin: string, scripCode: string, symbol: string, series: string, open: number, high: number, low: number, close: number, prevClose: number) =>
    ({ exchange, date, isin, scripCode, symbol, series, open, high, low, close, prevClose });
  const applNse = file('NSE', '2026-12-24', 'INE1HT701013', '767711', 'APPLCONTNR', 'EQ', 850, 1008, 836.65, 974, 819);
  const applBse = file('BSE', '2026-12-24', 'INE1HT701013', '545080', 'APPLCONTNR', 'B', 865, 1009, 836.15, 970.8, 0);
  const harit = file('NSE', '2026-12-24', 'INE1OFO01027', '767710', 'HARITIND', 'ST', 114, 114, 108.3, 109.5, 120);
  const paptech = file('BSE', '2026-12-22', 'INE2WC201013', '545072', 'PAPTECH', 'MT', 100.08, 102, 100.08, 100.57, 0);

  // Dual-listed mainboard, designated BSE: the NSE figures are stored, as a quote of the other exchange would leave them.
  const appl: ListingDayCandidate = {
    ...fibe, id: 'appl', slug: 'appl', companyName: 'Appl Containers', listingDate: '2026-12-24', isin: 'INE1HT701013', bseScripCode: '545080',
    symbol: 'APPLCONTNR', issuePrice: 819, listingExchanges: ['NSE', 'BSE'], designatedExchange: 'BSE', storedListingPrice: 850, storedOpen: '850.00', storedClose: '974.00',
  };
  const nseSme: ListingDayCandidate = {
    ...appl, id: 'harit', slug: 'harit', companyName: 'Harit Industries', isin: 'INE1OFO01027', bseScripCode: null, symbol: 'HARITIND', issuePrice: 120,
    listingExchanges: ['NSE'], designatedExchange: 'NSE', storedListingPrice: 113, storedOpen: '113.00', storedClose: null,
  };
  const bseSme: ListingDayCandidate = {
    ...appl, id: 'paptech', slug: 'paptech', companyName: 'Paptech Corp', listingDate: '2026-12-22', isin: 'INE2WC201013', bseScripCode: '545072', symbol: 'PAPTECH',
    issuePrice: 100, listingExchanges: ['BSE'], designatedExchange: 'BSE', storedListingPrice: 100.08, storedOpen: '100.08', storedClose: '101.00',
  };
  const ids = (list: ListingDayCandidate[]) => selectListingDayCandidates(list, '2026-12-28', 45).map((c) => c.id);

  it('keeps a price no daily file has confirmed, mainboard, NSE SME and BSE SME', () => {
    expect(ids([appl, nseSme, bseSme])).toEqual(['appl', 'harit', 'paptech']);
  });
  it('drops it once its own exchange file has confirmed open and close', () => {
    expect(ids([{ ...appl, fileConfirmedBy: 'BSE' }, { ...nseSme, fileConfirmedBy: 'NSE', storedClose: '109.50' }, { ...bseSme, fileConfirmedBy: 'BSE' }])).toEqual([]);
  });
  it('the other exchange confirming does not count, and neither does a close read after the file', () => {
    expect(ids([{ ...appl, fileConfirmedBy: 'NSE' }])).toEqual(['appl']);
    expect(ids([{ ...appl, fileConfirmedBy: 'BSE', closeUnconfirmed: true }])).toEqual(['appl']);
    expect(ids([{ ...appl, adminHeld: true, closeUnconfirmed: true }])).toEqual(['appl']);
  });

  const run = async (candidates: ListingDayCandidate[], fetchFile: (e: Exchange, day: string) => Promise<DailyFileRead>) => {
    const written: unknown[] = [];
    const summary = await runListingDayPrices(candidates, { today: '2026-12-28', fetchFile, write: async (c, d) => { written.push([c.id, d.open, d.close, d.exchange]); } });
    return { summary, written };
  };
  const files = (all: ReturnType<typeof file>[]) => async (exchange: Exchange, day: string): Promise<DailyFileRead> =>
    ({ state: 'ok', url: 'u', rows: all.filter((r) => r.exchange === exchange && r.date === day) });

  it('the own file wins on a difference, and the difference is reported', async () => {
    const { summary, written } = await run([appl, nseSme, bseSme], files([applNse, applBse, harit, paptech]));
    expect(written).toEqual([['appl', 865, 970.8, 'BSE'], ['harit', 114, 109.5, 'NSE'], ['paptech', 100.08, 100.57, 'BSE']]);
    expect(summary.changed).toEqual([
      'appl open 850 -> 865, close 974 -> 970.8 (BSE)',
      'harit open 113 -> 114 (NSE)',
      'paptech close 101 -> 100.57 (BSE)',
    ]);
  });
  it('a missing or unread own file changes nothing', async () => {
    for (const state of [{ state: 'absent' }, { state: 'failed', reason: 'HTTP 503' }] as DailyFileRead[]) {
      const { written } = await run([appl], async (e, day) => (e === 'BSE' ? state : files([applNse])(e, day)));
      expect(written).toEqual([]);
    }
  });
  it('the other exchange never replaces a stored price when the own file has no row for it', async () => {
    const { summary, written } = await run([appl], files([applNse]));
    expect(written).toEqual([]);
    expect(summary.otherExchange).toEqual(['appl']);
  });
});
