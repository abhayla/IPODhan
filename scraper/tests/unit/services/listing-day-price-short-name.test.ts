/**
 * Row E-sagar-listing-price-missing (requirement 1.10): on 30 Dec 2026 Sagar Defence stayed "Closed" with no price.
 * Its record held a symbol but no ISIN, no scrip code and no issue price; BSE cuts the name to 30 characters and NSE
 * abbreviates it. Every row of the two fixtures is a line of that day's real BSE and NSE files.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decideListingDay, parseDailyFile, sharedCutNames, type DailyFileRead, type ListingDayIpo } from '../../../src/services/listing-day-price.js';
import { runListingDayPrices, type ListingDayCandidate, type ListingDayPrice } from '../../../src/scrapers/listing-day-price-step.js';

const text = (name: string) => readFileSync(new URL(`../../fixtures/exchange-daily/${name}`, import.meta.url), 'utf8');
const ok = (exchange: 'NSE' | 'BSE', csv: string): DailyFileRead => ({ state: 'ok', url: `test://${exchange}`, rows: parseDailyFile(csv, exchange)! });
const absent: DailyFileRead = { state: 'absent' };
const BSE = text('bse-20261230.csv');
const NSE = text('nse-20261230.csv');
const both = { BSE: ok('BSE', BSE), NSE: ok('NSE', NSE) };

const sagar: ListingDayIpo = {
  companyName: 'Sagar Defence Engineering', listingDate: '2026-12-30', isin: null, bseScripCode: null, symbol: 'SDE', issuePrice: null,
  priceBandMin: 93, priceBandMax: 98, listingExchanges: ['NSE', 'BSE'], designatedExchange: null,
};
const bseOnly = { ...sagar, listingExchanges: ['BSE'] };
const blank = { kind: 'none', reason: 'no-row' };
/** A first-day row reads as ours and NSE's row or our band does not prove it. */
const unprovenName = { kind: 'none', reason: 'cut-name-unproven' };

async function step(over: Partial<ListingDayCandidate>, files: { BSE: DailyFileRead; NSE: DailyFileRead }) {
  const written: ListingDayPrice[] = [];
  const candidate: ListingDayCandidate = {
    ...sagar, id: '1', slug: 'sagar', companyName: 'Sagar Defence Engineering', offeringType: 'IPO', storedSource: null, storedListingPrice: null, storedOpen: null,
    closeDate: '2026-12-24', ...over,
  };
  const summary = await runListingDayPrices([candidate], {
    today: '2026-12-30',
    fetchFile: async (exchange, day) => (day === '2026-12-30' ? files[exchange] : day === '2026-12-29' ? ok(exchange, BSE.split('\n')[0]) : absent),
    write: async (_c, price) => void written.push(price),
  });
  return { written, summary };
}

describe('a listing whose name both exchanges shorten', () => {
  it('Sagar Defence, mainboard on both exchanges, gets the BSE open and close and the issue price NSE states', () => {
    expect(decideListingDay(sagar, both)).toMatchObject({ kind: 'price', exchange: 'BSE', isin: 'INE0H1W01021', open: 104.9, close: 97.11, issuePrice: 98 });
  });
  it('NSE designated: the NSE open', () => {
    expect(decideListingDay({ ...sagar, designatedExchange: 'NSE' }, both)).toMatchObject({ kind: 'price', exchange: 'NSE', open: 105, issuePrice: 98 });
  });
  it('BSE SME: the cut name and the first day prove it; no issue price is made up', () => {
    expect(decideListingDay(bseOnly, { BSE: ok('BSE', BSE), NSE: absent })).toMatchObject({ kind: 'price', exchange: 'BSE', open: 104.9, issuePrice: null, gainPercent: null });
  });
  it('BSE SME with no symbol either: the name BSE cut at 30 characters and the first day prove it', () => {
    expect(decideListingDay({ ...bseOnly, symbol: null }, { BSE: ok('BSE', BSE), NSE: absent })).toMatchObject({ kind: 'price', isin: 'INE0H1W01021' });
  });
  it('NSE SME with an abbreviated name: symbol, previous close in the band and no earlier trade give the price', async () => {
    const { written } = await step({ listingExchanges: ['NSE'] }, { NSE: ok('NSE', NSE), BSE: absent });
    expect(written).toMatchObject([{ exchange: 'NSE', open: 105, close: 97.11, issuePrice: 98 }]);
  });
  it('a previous close outside the band is not the issue price: blank', async () => {
    const { written } = await step({ listingExchanges: ['NSE'], priceBandMin: 120, priceBandMax: 130 }, { NSE: ok('NSE', NSE), BSE: absent });
    expect(written).toEqual([]);
  });
  it('another company of a like name, or a security that traded before, is never picked', () => {
    expect(decideListingDay({ ...bseOnly, symbol: 'ZZZ', companyName: 'Sagar Defence Systems' }, { BSE: ok('BSE', BSE), NSE: absent })).toEqual(blank);
    const older = BSE.replace(',0.00,,97.11,', ',96.00,,97.11,');
    expect(decideListingDay(bseOnly, { BSE: ok('BSE', older), NSE: absent })).toEqual(blank);
  });
  it('a cut name never beats stored evidence against it: another symbol, or a previous close outside our band', () => {
    expect(decideListingDay({ ...sagar, symbol: 'ZZZ' }, both)).toEqual(blank);
    expect(decideListingDay({ ...sagar, symbol: null, priceBandMin: 200, priceBandMax: 210 }, both)).toEqual(blank);
  });
  it('a cut name alone never moves a listing date', async () => {
    const written: ListingDayPrice[] = [];
    const header = ok('BSE', BSE.split('\n')[0]);
    await runListingDayPrices([{
      ...bseOnly, symbol: null, listingDate: '2026-12-28', closeDate: '2026-12-24', id: '1', slug: 'sagar', companyName: 'Sagar Defence Engineering',
      offeringType: 'IPO', storedSource: null, storedListingPrice: null, storedOpen: null,
    }], {
      today: '2026-12-30',
      fetchFile: async (exchange, day) => (exchange === 'NSE' ? absent : day === '2026-12-30' ? ok('BSE', BSE) : header),
      write: async (_c, price) => void written.push(price),
    });
    expect(written).toEqual([]);
  });
  it('two companies with the same first 30 characters are held', () => {
    expect([...sharedCutNames([
      { id: 'a', companyName: 'Sagar Defence Engineering' },
      { id: 'b', companyName: 'Sagar Defence Engineering Limited' },
      { id: 'c', companyName: 'Sagar Defence Systems' },
    ])].sort()).toEqual(['a', 'b']);
    expect(decideListingDay({ ...bseOnly, symbol: null, cutNameShared: true }, { BSE: ok('BSE', BSE), NSE: absent })).toEqual(blank);
  });
});

/** Row E-cut-name-band-check-skipped: a cut name is checked against the band with NSE's row, so an unread NSE file holds it. */
describe('a cut name while the NSE file is not read', () => {
  const unread: DailyFileRead = { state: 'failed', reason: 'HTTP 503' };
  const held = { kind: 'none', reason: 'own-file-unread' };
  const cases: Array<[string, DailyFileRead]> = [['late (not published)', absent], ['failed', unread]];
  it.each(cases)('mainboard, NSE file %s: blank', (_label, nse) => {
    expect(decideListingDay(sagar, { BSE: ok('BSE', BSE), NSE: nse })).toEqual(held);
    expect(decideListingDay({ ...sagar, symbol: null }, { BSE: ok('BSE', BSE), NSE: nse })).toEqual(held);
  });
  it.each(cases)('exchanges not stored, NSE file %s: blank', (_label, nse) => {
    expect(decideListingDay({ ...sagar, listingExchanges: null }, { BSE: ok('BSE', BSE), NSE: nse })).toEqual(held);
  });
  it.each(cases)('BSE SME, NSE file %s: still priced, it has no NSE row', (_label, nse) => {
    expect(decideListingDay(bseOnly, { BSE: ok('BSE', BSE), NSE: nse })).toMatchObject({ kind: 'price', open: 104.9, close: 97.11 });
  });
  it.each(cases)('NSE SME, own file %s: blank', (_label, nse) => {
    expect(decideListingDay({ ...sagar, listingExchanges: ['NSE'] }, { BSE: ok('BSE', BSE), NSE: nse })).toEqual({ kind: 'none', reason: 'own-file-unread' });
  });
  it.each(cases)('a full name needs no band check, NSE file %s', (_label, nse) => {
    const header = BSE.split('\n')[0];
    const row = BSE.split('\n').find((l) => l.includes('INE0H1W01021'))!;
    const full = `${header}\n${row.replace(/SAGAR DEFENCE ENGINEERING LIMI[^,]*/i, 'SAGAR DEFENCE ENGINEERING LIMITED')}`;
    expect(decideListingDay(sagar, { BSE: ok('BSE', full), NSE: nse })).toMatchObject({ kind: 'price', open: 104.9 });
  });
  it.each(cases)('mainboard: tried again, priced once the NSE file arrives (first %s)', async (_label, nse) => {
    const first = await step({}, { BSE: ok('BSE', BSE), NSE: nse });
    expect(first.written).toEqual([]);
    expect(first.summary.moved).toEqual([]);
    const second = await step({}, both);
    expect(second.written).toMatchObject([{ exchange: 'BSE', open: 104.9, close: 97.11, issuePrice: 98 }]);
  });
  it('a held cut name never sends the listing date on to a later day', async () => {
    const row = NSE.split('\n').find((l) => l.includes(',SDE,'))!.split(',');
    const names = NSE.split('\n')[0].split(',');
    row[names.indexOf('TradDt')] = '2026-12-31';
    row[names.indexOf('PrvsClsgPric')] = '98.00';
    const next = ok('NSE', `${NSE.split('\n')[0]}\n${row.join(',')}`);
    const written: ListingDayPrice[] = [];
    const summary = await runListingDayPrices([{
      ...sagar, issuePrice: 98, id: '1', slug: 'sagar', companyName: 'Sagar Defence Engineering', offeringType: 'IPO',
      storedSource: null, storedListingPrice: null, storedOpen: null, closeDate: '2026-12-24',
    }], {
      today: '2026-12-31',
      fetchFile: async (exchange, day) => {
        if (day === '2026-12-30') return exchange === 'BSE' ? ok('BSE', BSE) : absent;
        if (day === '2026-12-31') return exchange === 'NSE' ? next : ok('BSE', BSE.split('\n')[0]);
        return day === '2026-12-29' ? ok(exchange, BSE.split('\n')[0]) : absent;
      },
      write: async (_c, price) => void written.push(price),
    });
    expect(written).toEqual([]);
    expect(summary.moved).toEqual([]);
  });
});

/** Requirement 1.10: a name BSE shortened gets the band check even when it still reads as the same name. */
describe('every name BSE has shortened, by length', () => {
  const unread: DailyFileRead = { state: 'failed', reason: 'HTTP 503' };
  const header = (csv: string) => csv.split('\n')[0];
  const sde = (csv: string) => csv.split('\n').find((l) => l.includes('INE0H1W01021'))!;
  /** The real first-day rows under another name, with NSE's stated previous close. */
  const files = (bseName: string, nsePrev: string): { BSE: DailyFileRead; NSE: DailyFileRead } => {
    const bse = sde(BSE).split(',');
    bse[header(BSE).split(',').indexOf('FinInstrmNm')] = bseName;
    const nse = sde(NSE).split(',');
    nse[header(NSE).split(',').indexOf('PrvsClsgPric')] = nsePrev;
    return { BSE: ok('BSE', `${header(BSE)}\n${bse.join(',')}`), NSE: ok('NSE', `${header(NSE)}\n${nse.join(',')}`) };
  };
  /** A name of exactly `letters` characters before "Limited", and BSE's 30-character print of it. */
  const named = (letters: number) => {
    const companyName = 'Juliet Speciality Chemical Works And Allied'.slice(0, letters).replace(/ $/, 's');
    return { companyName, printed: `${companyName} Limited`.slice(0, 30).trim() };
  };
  const held = { kind: 'none', reason: 'own-file-unread' };
  const lengths = [29, 30, 31, 32, 40];

  describe.each(lengths)('%i letters before Limited', (letters) => {
    const { companyName, printed } = named(letters);
    const ipo: ListingDayIpo = { ...sagar, companyName, symbol: null };
    const right = files(printed, '98.00');

    it('mainboard: priced only with a previous close inside our band', () => {
      expect(decideListingDay(ipo, right)).toMatchObject({ kind: 'price', open: 104.9 });
      expect(decideListingDay(ipo, files(printed, '300.00'))).toEqual(blank);
    });
    it.each([['late', absent], ['failed', unread]] as Array<[string, DailyFileRead]>)('mainboard, NSE file %s: blank, tried again', (_l, nse) => {
      expect(decideListingDay(ipo, { BSE: right.BSE, NSE: nse })).toEqual(held);
      expect(decideListingDay({ ...ipo, listingExchanges: null }, { BSE: right.BSE, NSE: nse })).toEqual(held);
    });
    it.each([['read', null], ['late', absent], ['failed', unread]] as Array<[string, DailyFileRead | null]>)('BSE SME, NSE file %s: priced', (_l, nse) => {
      const nseFile = nse ?? ok('NSE', header(NSE));
      expect(decideListingDay({ ...ipo, listingExchanges: ['BSE'] }, { BSE: right.BSE, NSE: nseFile })).toMatchObject({ kind: 'price', open: 104.9 });
    });
    it.each([['late', absent], ['failed', unread]] as Array<[string, DailyFileRead]>)('NSE SME, own file %s: blank', (_l, nse) => {
      expect(decideListingDay({ ...ipo, listingExchanges: ['NSE'] }, { BSE: right.BSE, NSE: nse })).toEqual(held);
    });
    it('another symbol, a shared cut name or an unproven date: not matched by name', () => {
      expect(decideListingDay({ ...ipo, symbol: 'ZZZ' }, right)).toEqual(blank);
      expect(decideListingDay({ ...ipo, cutNameShared: true }, right)).toEqual(blank);
    });
  });

  it('a like-named company, 31 letters: its price is never ours', () => {
    const ipo = { ...sagar, companyName: 'Juliet Speciality Chemical Work', symbol: null, priceBandMin: 100, priceBandMax: 105 };
    const theirs = files('Juliet Speciality Chemical Wor', '300.00');
    expect(decideListingDay(ipo, theirs)).toEqual(blank);
    for (const nse of [absent, unread]) expect(decideListingDay(ipo, { BSE: theirs.BSE, NSE: nse })).toEqual(held);
  });

  it.each([['late', absent], ['failed', unread]] as Array<[string, DailyFileRead]>)('a name BSE printed whole is priced by name, NSE file %s, BSE-designated unchanged', (_l, nse) => {
    const companyName = 'Juliet Speciality Chemical';
    const { BSE: bse } = files(`${companyName} Ltd`, '98.00');
    expect(decideListingDay({ ...sagar, companyName, symbol: null, listingExchanges: ['BSE'] }, { BSE: bse, NSE: nse })).toMatchObject({ kind: 'price' });
  });
});

/** Row E-cut-name-no-nse-row: without the exchange's code or ISIN, a shortened name needs a band check that ran. */
describe('a cut name when the read NSE file or our band cannot check it', () => {
  const header = (csv: string) => csv.split('\n')[0];
  const noRow = { BSE: ok('BSE', BSE), NSE: ok('NSE', header(NSE)) };
  const noBand = { priceBandMin: null, priceBandMax: null };

  it.each([
    ['mainboard', ['NSE', 'BSE']],
    ['NSE SME', ['NSE']],
    ['exchanges not stored', null],
  ])('%s, NSE file read with no row for the ISIN: blank', (_label, listingExchanges) => {
    for (const symbol of ['SDE', null]) {
      expect(decideListingDay({ ...sagar, listingExchanges, symbol }, noRow)).toEqual(unprovenName);
    }
  });
  it.each([
    ['mainboard', ['NSE', 'BSE']],
    ['NSE SME', ['NSE']],
  ])('%s, no price band stored: blank, even with NSE\'s row there', (_label, listingExchanges) => {
    expect(decideListingDay({ ...sagar, ...noBand, listingExchanges, symbol: null }, { BSE: ok('BSE', BSE), NSE: ok('NSE', NSE.replace(',SDE,', ',OTHER,')) }))
      .toEqual(unprovenName);
  });
  it('BSE SME keeps its price, but an ISIN read by a shortened name is not proven', () => {
    expect(decideListingDay(bseOnly, noRow)).toMatchObject({ kind: 'price', open: 104.9, isinProven: false });
    expect(decideListingDay({ ...bseOnly, ...noBand }, { BSE: ok('BSE', BSE), NSE: absent })).toMatchObject({ kind: 'price', isinProven: false });
  });
  it('a band check that passed, a stored ISIN or a BSE code proves the ISIN', () => {
    expect(decideListingDay(sagar, both)).toMatchObject({ isinProven: true });
    expect(decideListingDay({ ...bseOnly, isin: 'INE0H1W01021' }, noRow)).toMatchObject({ isinProven: true });
    const code = both.BSE.state === 'ok' ? both.BSE.rows.find((r) => r.isin === 'INE0H1W01021')!.scripCode : '';
    expect(decideListingDay({ ...bseOnly, bseScripCode: code }, noRow)).toMatchObject({ isinProven: true });
  });
  it('blank is tried again, and priced once NSE\'s row is there; the listing date is not moved', async () => {
    const first = await step({}, noRow);
    expect(first.written).toEqual([]);
    expect(first.summary.moved).toEqual([]);
    expect(first.summary.none['cut-name-unproven']).toEqual(['sagar']);
    expect((await step({}, both)).written).toMatchObject([{ exchange: 'BSE', open: 104.9, isinProven: true }]);
  });
});

/** Row E-cut-name-no-nse-row, F1 and F3: which blanks may send the step looking for a later first day. */
describe('a blank cut name and the listing-date search', () => {
  const header = (csv: string) => csv.split('\n')[0];
  const noBand = { priceBandMin: null, priceBandMax: null };
  const outside = { priceBandMin: 120, priceBandMax: 130 };
  /** The stored day is the 29th; on it another company debuts under our cut name, with its own NSE row. Ours trades the 30th. */
  async function fromWrongDay(listingExchanges: string[] | null, over: Partial<ListingDayCandidate>, them: { code?: string; nseRow?: boolean } = {}) {
    const on29 = (csv: string, isinRow: string) => {
      const names = header(csv).split(',');
      const cells = isinRow.split(',');
      cells[names.indexOf('TradDt')] = '2026-12-29';
      cells[names.indexOf('ISIN')] = 'INE000THEM01';
      cells[names.indexOf('TckrSymb')] = 'THEM';
      if (them.code) cells[names.indexOf('FinInstrmId')] = them.code;
      return cells;
    };
    const line = (csv: string) => csv.split('\n').find((l) => l.includes('INE0H1W01021'))!;
    const theirBse = on29(BSE, line(BSE));
    const theirNse = on29(NSE, line(NSE));
    theirNse[header(NSE).split(',').indexOf('PrvsClsgPric')] = '300.00';
    const theirs = { BSE: ok('BSE', `${header(BSE)}\n${theirBse.join(',')}`), NSE: ok('NSE', them.nseRow === false ? header(NSE) : `${header(NSE)}\n${theirNse.join(',')}`) };
    /** Ours on the 30th under its whole name, which is what may move a date. */
    const whole = (exchange: 'NSE' | 'BSE', csv: string) => {
      const cells = line(csv).split(',');
      cells[header(csv).split(',').indexOf('FinInstrmNm')] = 'SAGAR DEFENCE ENGINEERING LIMITED';
      return ok(exchange, `${header(csv)}\n${cells.join(',')}`);
    };
    const ours = { BSE: whole('BSE', BSE), NSE: whole('NSE', NSE) };
    const written: ListingDayPrice[] = [];
    const summary = await runListingDayPrices([{
      ...sagar, symbol: null, issuePrice: 98, listingExchanges, ...over, listingDate: '2026-12-29', closeDate: '2026-12-24', id: '1', slug: 'sagar',
      companyName: 'Sagar Defence Engineering', offeringType: 'IPO', storedSource: null, storedListingPrice: null, storedOpen: null,
    }], {
      today: '2026-12-30',
      fetchFile: async (exchange, day) => (day === '2026-12-30' ? ours[exchange] : day === '2026-12-29' ? theirs[exchange] : absent),
      write: async (_c, price) => void written.push(price),
    });
    return { written, summary };
  }

  /**
   * Every identity an IPO can have stored, against a look-alike debuting on the stored day (the 29th) under our cut name
   * with ISIN INE000THEM01, BSE code 544001, symbol THEM and no NSE row. Ours trades the 30th. "moved": the look-alike
   * is another company, the date is corrected. "theirs": the row is taken on the 29th. "held": nothing is written.
   */
  type Outcome = 'moved' | 'theirs' | 'held';
  const ourCode = BSE.split('\n').find((l) => l.includes('INE0H1W01021'))!.split(',')[header(BSE).split(',').indexOf('FinInstrmId')];
  const identities: Array<[string, Partial<ListingDayCandidate>, Outcome, Outcome]> = [
    // stored identity, candidate, listed on NSE or not stored, BSE only
    ['ISIN, the same', { isin: 'INE000THEM01' }, 'theirs', 'theirs'],
    ['ISIN, a different one', { isin: 'INE0H1W01021' }, 'moved', 'moved'],
    ['BSE code, the same', { bseScripCode: '544001' }, 'theirs', 'theirs'],
    ['BSE code, a different one', { bseScripCode: ourCode }, 'moved', 'moved'],
    ['NSE symbol, the same', { symbol: 'THEM' }, 'held', 'theirs'],
    ['NSE symbol, a different one', { symbol: 'SDE' }, 'moved', 'moved'],
    ['nothing', {}, 'held', 'theirs'],
  ];
  const venues: Array<[string, string[] | null]> = [['mainboard', ['NSE', 'BSE']], ['NSE SME', ['NSE']], ['exchanges not stored', null], ['BSE only', ['BSE']]];
  const table = identities.flatMap(([label, stored, onNse, bseOnlyOutcome]) =>
    venues.map(([venue, listingExchanges]) => [label, venue, stored, listingExchanges, venue === 'BSE only' ? bseOnlyOutcome : onNse] as const));

  it.each(table)('stored %s, %s', async (_label, _venue, stored, listingExchanges, outcome) => {
    const { written, summary } = await fromWrongDay(listingExchanges, stored, { code: '544001', nseRow: false });
    expect(summary.moved).toEqual(outcome === 'moved' ? ['sagar 2026-12-29 -> 2026-12-30'] : []);
    expect(written.map((w) => w.isin)).toEqual(outcome === 'held' ? [] : [outcome === 'moved' ? 'INE0H1W01021' : 'INE000THEM01']);
  });

  it.each([
    ['mainboard', ['NSE', 'BSE']],
    ['NSE SME', ['NSE']],
    ['BSE only', ['BSE']],
  ])('%s: a look-alike NSE shows outside our band is another company, so the wrong date is still corrected', async (_label, listingExchanges) => {
    const { written, summary } = await fromWrongDay(listingExchanges, {});
    expect(summary.moved).toEqual(['sagar 2026-12-29 -> 2026-12-30']);
    expect(written).toMatchObject([{ isin: 'INE0H1W01021' }]);
  });

  it.each([
    ['mainboard', ['NSE', 'BSE']],
    ['NSE SME', ['NSE']],
    ['BSE only', ['BSE']],
    ['exchanges not stored', null],
  ])('%s, NSE row there and no band stored: unproven, never a date search', (_label, listingExchanges) => {
    const ipo = { ...sagar, symbol: null, issuePrice: 98, listingExchanges, ...noBand };
    const noNseName = { BSE: ok('BSE', BSE), NSE: ok('NSE', NSE.replace(',SDE,', ',OTHER,')) };
    expect(decideListingDay(ipo, noNseName)).toEqual(unprovenName);
  });

  it.each([
    ['mainboard', ['NSE', 'BSE']],
    ['NSE SME', ['NSE']],
    ['BSE only', ['BSE']],
  ])('%s, NSE row outside our band: "no-row" as before this row', (_label, listingExchanges) => {
    expect(decideListingDay({ ...sagar, symbol: null, listingExchanges, ...outside }, both)).toEqual(blank);
  });
});
