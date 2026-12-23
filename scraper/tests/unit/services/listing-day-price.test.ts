/**
 * Listing price = the exchange's opening price on listing day (row E-listing-price-open). Every row below is a line of
 * a real BSE or NSE daily file. Before this module the stored "listing price" was an aggregator's day-1 CLOSE: Fibe
 * read ₹193 "+7.82%" while it opened at ₹175.10 (BSE), below its ₹179 issue price.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  decideListingDay,
  parseDailyFile,
  type DailyFileRead,
  type Exchange,
  type ListingDayIpo,
} from '../../../src/services/listing-day-price.js';
import { fetchDailyFile } from '../../../src/scrapers/exchange-daily-file.js';

const fixture = (name: string) => new URL(`../../fixtures/exchange-daily/${name}`, import.meta.url);
const read = (exchange: Exchange, day: string): DailyFileRead => ({
  state: 'ok',
  url: `test://${exchange}/${day}`,
  rows: parseDailyFile(readFileSync(fixture(`${exchange.toLowerCase()}-${day}.csv`), 'utf8'), exchange)!,
});
const files = (day: string): Record<Exchange, DailyFileRead> => ({ NSE: read('NSE', day), BSE: read('BSE', day) });

const base: ListingDayIpo = {
  listingDate: '2026-12-17', isin: null, bseScripCode: null, symbol: null, issuePrice: null,
  listingExchanges: ['NSE', 'BSE'], designatedExchange: null,
};
const fibe = { ...base, isin: 'INE563X01029', symbol: 'FIBE', issuePrice: 179 };
const atomberg = { ...base, listingDate: '2026-12-18', symbol: 'ATOMBERG', issuePrice: 127 };
const dasra = { ...base, listingDate: '2026-12-22', isin: 'INE0XR701016', symbol: 'DASRA', issuePrice: 194, listingExchanges: ['NSE'] };

describe('parseDailyFile', () => {
  it('reads open, high, low, close and previous close of a real line', () => {
    const row = parseDailyFile(readFileSync(fixture('bse-20261217.csv'), 'utf8'), 'BSE')!.find((r) => r.scripCode === '545067');
    expect(row).toMatchObject({ isin: 'INE563X01029', open: 175.1, high: 194.5, low: 175.1, close: 193, prevClose: 0, date: '2026-12-17' });
  });
  it('answers null for a page that is not the daily file (BSE serves its home page on a holiday)', () => {
    expect(parseDailyFile('<!DOCTYPE html><html><body>BSE</body></html>', 'BSE')).toBeNull();
  });
});

describe('decideListingDay', () => {
  it('Fibe: the listing price is the open (175.10), below the 179 issue price, with the close beside it', () => {
    expect(decideListingDay(fibe, files('20261217'))).toMatchObject({
      kind: 'price', exchange: 'BSE', open: 175.1, close: 193, isin: 'INE563X01029', gainPercent: -2.18,
    });
  });
  it('takes the designated exchange first when the RHP names one', () => {
    expect(decideListingDay({ ...fibe, designatedExchange: 'NSE' }, files('20261217'))).toMatchObject({
      exchange: 'NSE', open: 177.95, close: 193.24, gainPercent: -0.59,
    });
  });
  it('NSE SME: Dasra opened at 180, not the 171 it closed at', () => {
    expect(decideListingDay(dasra, files('20261222'))).toMatchObject({ exchange: 'NSE', open: 180, close: 171, gainPercent: -7.22 });
  });
  it('Atomberg has no stored ISIN: the NSE symbol row whose previous close is the issue price gives it, then BSE is read by ISIN', () => {
    expect(decideListingDay(atomberg, files('20261218'))).toMatchObject({
      kind: 'price', exchange: 'BSE', open: 164.9, close: 177.95, isin: 'INE0PF101013',
    });
  });
  it('a symbol row whose previous close is not the issue price is not trusted', () => {
    expect(decideListingDay({ ...atomberg, issuePrice: 130 }, files('20261218'))).toMatchObject({ kind: 'none', reason: 'no-row' });
  });
  it('never matches by name or symbol on BSE: no ISIN, no scrip code and no NSE row means blank', () => {
    const none = { ...base, symbol: 'FIBE', issuePrice: 179, listingExchanges: ['BSE'] };
    expect(decideListingDay(none, { ...files('20261217'), NSE: { state: 'ok', url: 'x', rows: [] } })).toMatchObject({ kind: 'none', reason: 'no-row' });
  });
  it('matches by BSE scrip code', () => {
    expect(decideListingDay({ ...base, bseScripCode: '545067', issuePrice: 179 }, files('20261217'))).toMatchObject({ exchange: 'BSE', open: 175.1 });
  });
  it('a stored listing date that is not the first trading day gives nothing (the file row is a later day)', () => {
    expect(decideListingDay({ ...fibe, listingDate: '2026-12-18' }, files('20261218'))).toMatchObject({ kind: 'none', reason: 'not-first-day' });
  });
  it('a failed read of the own exchange is unknown: the other exchange does not stand in', () => {
    const f = files('20261217');
    expect(decideListingDay(fibe, { ...f, BSE: { state: 'failed', reason: 'HTTP 503' } })).toMatchObject({ kind: 'none', reason: 'own-file-unread' });
  });
  it('an SME listed only on NSE is not held back by the BSE file', () => {
    expect(decideListingDay(dasra, { ...files('20261222'), BSE: { state: 'failed', reason: 'HTTP 503' } })).toMatchObject({ exchange: 'NSE', open: 180 });
  });
  it('without an issue price there is no first-day proof on NSE and no gain', () => {
    expect(decideListingDay({ ...dasra, issuePrice: null }, files('20261222'))).toMatchObject({ kind: 'none' });
  });
});

describe('fetchDailyFile', () => {
  it('unzips the NSE file', async () => {
    const zip = readFileSync(fixture('nse-20261217.csv.zip'));
    const got = await fetchDailyFile('NSE', '2026-12-17', async (url) => {
      expect(url).toBe('https://nsearchives.nseindia.com/content/cm/BhavCopy_NSE_CM_0_0_0_20261217_F_0000.csv.zip');
      return new Response(new Uint8Array(zip));
    });
    expect(got.state === 'ok' && got.rows.find((r) => r.symbol === 'FIBE')?.open).toBe(177.95);
  });
  it('a 404 or a home page is an absent file; a 503 or a thrown error is a failed read', async () => {
    expect(await fetchDailyFile('BSE', '2026-12-20', async () => new Response('<!DOCTYPE html>', { status: 200 }))).toEqual({ state: 'absent' });
    expect(await fetchDailyFile('NSE', '2026-12-20', async () => new Response('no', { status: 404 }))).toEqual({ state: 'absent' });
    expect(await fetchDailyFile('NSE', '2026-12-17', async () => new Response('no', { status: 503 }))).toMatchObject({ state: 'failed' });
    expect(await fetchDailyFile('BSE', '2026-12-17', async () => { throw new Error('socket'); })).toMatchObject({ state: 'failed', reason: expect.stringContaining('socket') });
  });
});

// Dove Soft, BSE SME, listed 8 Oct 2026: band cap 111, issue price 110, opened 110.30 (BSE daily file).
describe('issue price not yet sourced', () => {
  const dove = { ...base, listingDate: '2026-10-08', isin: 'INE0NXJ01016', symbol: 'DSL', listingExchanges: ['BSE'] };
  const bseOnly = (): Record<Exchange, DailyFileRead> => ({ BSE: read('BSE', '20261008'), NSE: { state: 'absent' } });
  it('stores the open with no gain, never a gain worked from the band cap', () => {
    expect(decideListingDay(dove, bseOnly())).toMatchObject({ kind: 'price', open: 110.3, issuePrice: null, gainPercent: null });
  });
  it('works the gain from the sourced issue price (111 would have read a loss)', () => {
    expect(decideListingDay({ ...dove, issuePrice: 110 }, bseOnly())).toMatchObject({ issuePrice: 110, gainPercent: 0.27 });
  });
  it('takes the issue price NSE states as the previous close over a wrong stored one', () => {
    // Fibe: BSE proves the first day (previous close 0), NSE states 179; a stored 185 is wrong.
    expect(decideListingDay({ ...fibe, issuePrice: 185 }, files('20261217'))).toMatchObject({ issuePrice: 179, gainPercent: -2.18 });
  });
});
