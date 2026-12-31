import { describe, it, expect } from 'vitest';
import { readNSEPageTables } from '../../../src/scrapers/nse-page-rows.js';

const NOW = new Date('2026-12-31T06:00:00+05:30');
const HEADERS = ['Company Name', 'Security Type', 'Issue Price', 'Issue Start Date', 'Issue End Date', 'Status'];
const read = (rows: string[][], headers = HEADERS) => readNSEPageTables([{ headers, rows }], NOW);

describe('readNSEPageTables', () => {
  it('takes the band from a range and leaves a lone price blank (T-308)', () => {
    const { ipos } = read([
      ['Range Limited', 'EQ', 'Rs.100 to Rs.106', '30-Dec-2026', '02-Jan-2027', 'Active'],
      ['Lone Limited', 'EQ', 'Rs.106', '30-Dec-2026', '02-Jan-2027', 'Active'],
    ]);
    expect(ipos.map((i) => [i.priceRangeMin, i.priceRangeMax])).toEqual([[100, 106], [undefined, undefined]]);
    expect(ipos[0]).toMatchObject({ segment: 'MAINBOARD', issueSize: undefined, lotSize: undefined });
  });

  it('reads columns by heading, not by position', () => {
    const { ipos } = read(
      [['Active', '02-Jan-2027', 'Swapped Company Limited', '30-Dec-2026', 'EQ']],
      ['Status', 'Issue End Date', 'COMPANY NAME', 'Issue Start Date', 'SECURITY TYPE']
    );
    expect(ipos[0]).toMatchObject({
      companyName: 'Swapped Company Limited',
      openDate: '2026-12-30',
      closeDate: '2027-01-02',
      status: 'OPEN',
    });
  });

  it('ignores a table that is not an issue list, and the "no records" line', () => {
    expect(read([['QIB', '1.2']], ['Category', 'Times'])).toEqual({ ipos: [], brokenRows: [], blankedCells: [], issueTables: 0 });
    expect(read([['No Records']])).toEqual({ ipos: [], brokenRows: [], blankedCells: [], issueTables: 1 });
  });

  it('marks debt as NCD, keeps blank dates blank, drops issues closed over 7 days ago', () => {
    const { ipos, brokenRows } = read([
      ['Debt Limited', 'DEBT', '-', '-', '-', 'Forthcoming'],
      ['Old Limited', 'EQ', '-', '01-Dec-2026', '23-Dec-2026', 'Closed'],
      ['Recent Limited', 'EQ', '-', '20-Dec-2026', '24-Dec-2026', 'Closed'],
    ]);
    expect(ipos.map((i) => i.companyName)).toEqual(['Debt Limited', 'Recent Limited']);
    expect(ipos[0]).toMatchObject({ offeringType: 'NCD', openDate: undefined, status: 'UPCOMING' });
    expect(brokenRows).toEqual([]);
  });

  it('lists each row once across tabs and reports short or nameless rows', () => {
    const table = {
      headers: HEADERS,
      rows: [
        ['Twice Limited', 'EQ', '-', '30-Dec-2026', '02-Jan-2027', 'Active'],
        ['', 'EQ', '-', '30-Dec-2026', '02-Jan-2027', 'Active'],
        ['Short Limited', 'EQ'],
      ],
    };
    const { ipos, brokenRows } = readNSEPageTables([table, table], NOW);
    expect(ipos).toHaveLength(1);
    expect(brokenRows).toHaveLength(2);
  });
});

describe('readNSEPageTables: numbers printed with commas (R-NSEPAGE-1-W1)', () => {
  const headers = [...HEADERS, 'No. of Shares Offered'];
  const one = (price: string, shares: string) =>
    read([['Comma Limited', 'EQ', price, '30-Dec-2026', '02-Jan-2027', 'Active', shares]], headers);

  it.each([
    ['Rs.1,000 to Rs.1,050', '1,00,000', 1000, 1050, 100_000_000],
    ['₹1,000 - ₹1,050', '100,000', 1000, 1050, 100_000_000],
    ['Rs.100 to Rs.106', '1,76,83,000', 100, 106, 1_768_300_000],
  ])('reads %s with %s shares whole', (price, shares, min, max, size) => {
    const { ipos, blankedCells } = one(price, shares);
    expect(ipos[0]).toMatchObject({ priceRangeMin: min, priceRangeMax: max, issueSize: size });
    expect(blankedCells).toEqual([]);
  });

  it.each(['Rs.1,00 to Rs.1,050', 'Rs.1, 000 to Rs.1, 050'])('leaves the band %s blank with a reason', (price) => {
    const { ipos, blankedCells } = one(price, '1,00,000');
    expect(ipos[0]).toMatchObject({ priceRangeMin: undefined, priceRangeMax: undefined, issueSize: undefined });
    expect(blankedCells).toEqual([`NSE page number unreadable (Comma Limited): price "${price}"`]);
  });

  it('leaves an unreadable share count blank with a reason and keeps the band', () => {
    const { ipos, blankedCells } = one('Rs.1,000 to Rs.1,050', '1,0000');
    expect(ipos[0]).toMatchObject({ priceRangeMin: 1000, priceRangeMax: 1050, issueSize: undefined });
    expect(blankedCells).toEqual(['NSE page number unreadable (Comma Limited): shares offered "1,0000"']);
  });

  it('skips a row whose type it does not read, a bad date included, without calling the reading failed', () => {
    const { ipos, brokenRows } = read([
      ['Tender Limited', 'Tender Offer', 'Rs.500', 'not a date', '05-Jan-2027', 'Active'],
      ['Blank Limited', '-', '-', '30-Dec-2026', '05-Jan-2027', 'Active'],
      ['Kept Limited', 'Equity', '-', '30-Dec-2026', '05-Jan-2027', 'Active'],
    ]);
    expect([ipos.map((i) => i.companyName), brokenRows]).toEqual([['Kept Limited'], []]);
  });
});
