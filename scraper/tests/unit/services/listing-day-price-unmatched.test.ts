/**
 * Row E-listing-price-open, the two classes that stayed blank after the identity fill: a listing that no identity source
 * has yet (Sobo Films, BSE SME, listed 16 Dec 2026) and one older than the current file format (CMS Info, 2021).
 * Every row is a line of a real BSE or NSE daily file.
 */
import { readFileSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { decideListingDay, parseDailyFile, type DailyFileRead, type ListingDayIpo } from '../../../src/services/listing-day-price.js';
import { fetchDailyFile } from '../../../src/scrapers/exchange-daily-file.js';

const text = (name: string) => readFileSync(new URL(`../../fixtures/exchange-daily/${name}`, import.meta.url), 'utf8');
const ok = (exchange: 'NSE' | 'BSE', csv: string): DailyFileRead => ({ state: 'ok', url: `test://${exchange}`, rows: parseDailyFile(csv, exchange)! });
const absent: DailyFileRead = { state: 'absent' };

const sobo: ListingDayIpo = {
  companyName: 'Sobo Films Holdings', listingDate: '2026-12-16', isin: null, bseScripCode: null, symbol: null, issuePrice: 81,
  listingExchanges: ['BSE'], designatedExchange: null,
};

describe('a listing no identity source has yet', () => {
  const files = { BSE: ok('BSE', text('bse-20261216.csv')), NSE: absent };

  it('is read by its own name among the securities trading for the first time that day', () => {
    expect(decideListingDay(sobo, files)).toMatchObject({ kind: 'price', exchange: 'BSE', isin: 'INE1NXX01015', open: 79, issuePrice: 81 });
  });
  it('a name never picks a security that traded before (previous close above 0)', () => {
    expect(decideListingDay({ ...sobo, companyName: 'Reliance Industries Limited' }, files)).toEqual({ kind: 'none', reason: 'no-row' });
  });
  it('a different company name, or two first-day rows of the same name, stays blank', () => {
    expect(decideListingDay({ ...sobo, companyName: 'Sobo Realty Limited' }, files)).toEqual({ kind: 'none', reason: 'no-row' });
    const twice = text('bse-20261216.csv').trimEnd() + '\n' + text('bse-20261216.csv').split('\n')[2].replace('545064,INE1NXX01015', '545999,INE999X01011');
    expect(decideListingDay(sobo, { BSE: ok('BSE', twice), NSE: absent })).toEqual({ kind: 'none', reason: 'no-row' });
  });
  it('is not used when the row already holds a scrip code that the file does not have', () => {
    expect(decideListingDay({ ...sobo, bseScripCode: '999999' }, files)).toEqual({ kind: 'none', reason: 'no-row' });
  });
});

/** A one-member deflated zip, as the old files are served. */
function zipOf(body: string): Buffer {
  const name = Buffer.from('f.csv');
  const data = deflateRawSync(Buffer.from(body));
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(8, 8);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(local.length + name.length + data.length, 16);
  return Buffer.concat([local, name, data, central, name, end]);
}

/** As the exchanges answer for a 2021 day: the current address has no file, the old address does. */
const oldFiles = async (url: string): Promise<Response> => {
  if (url.includes('EQ_ISINCODE_311221.zip')) return new Response(zipOf(text('bse-legacy-20211231.csv')));
  if (url.includes('historical/EQUITIES/2021/DEC/cm31DEC2021bhav.csv.zip')) return new Response(zipOf(text('nse-legacy-20211231.csv')));
  if (url.includes('bseindia.com')) return new Response('<!DOCTYPE html>', { status: 200 });
  return new Response('no', { status: 404 });
};

describe('a listing older than the current file format', () => {
  const cms: ListingDayIpo = {
    companyName: 'CMS Info Systems Ltd', listingDate: '2021-12-31', isin: 'INE925R01014', bseScripCode: null, symbol: 'CMSINFO', issuePrice: 216,
    listingExchanges: ['BSE'], designatedExchange: null,
  };

  it('CMS Info 2021: both exchanges are read from the old files', async () => {
    const files = { BSE: await fetchDailyFile('BSE', '2021-12-31', oldFiles), NSE: await fetchDailyFile('NSE', '2021-12-31', oldFiles) };
    expect(files.BSE).toMatchObject({ state: 'ok', rows: expect.arrayContaining([expect.objectContaining({ isin: 'INE925R01014', date: '2021-12-31', scripCode: '543441', prevClose: 0 })]) });
    expect(files.NSE).toMatchObject({ state: 'ok' });
    expect(decideListingDay(cms, files)).toMatchObject({ kind: 'price', exchange: 'BSE', open: 218.5, high: 260, low: 215, close: 237.4, issuePrice: 216 });
  });
  it('a day with no file in either format is absent; a refused old address is a failed read', async () => {
    expect(await fetchDailyFile('NSE', '2021-01-30', oldFiles)).toEqual({ state: 'absent' });
    const refused = async (url: string) => new Response('no', { status: url.includes('historical') ? 403 : 404 });
    expect(await fetchDailyFile('NSE', '2021-12-31', refused)).toMatchObject({ state: 'failed', reason: expect.stringContaining('403') });
  });
  it('a current day is never asked at the old address', async () => {
    const asked: string[] = [];
    await fetchDailyFile('NSE', '2026-12-20', async (url) => { asked.push(url); return new Response('no', { status: 404 }); });
    expect(asked).toHaveLength(1);
  });
});
