/**
 * E-fill-anchor: four exchange anchor letters that read correctly were refused, so their pages showed no
 * anchor round. Each refusal was the parser's, not the scan's.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, it, expect } from 'vitest';
import { parseAnchorReport, parsePercent, parseAmount, parseLetterDate } from '../../../src/scrapers/anchor-report-parser';

const read = (name: string) =>
  parseAnchorReport(
    (JSON.parse(readFileSync(join(__dirname, `../../fixtures/anchor/${name}-anchor-pages.json`), 'utf8')) as { pages: string[] })
      .pages
  );

describe('anchor letters refused by the parser', () => {
  // company, investors, shares, bid price (each total is the letter's own printed or preamble figure)
  it.each([
    ['encube-ethicals', 86, 12885843, 657], // the header cell "a %" read as 8% and moved the 100% point
    ['swara-baby-products', 13, 21587837, 111], // same header misread
    ['lalbaba-engineering', 28, 6874405, 422], // "r,59,670" lost its 1; a sub-table total was taken as the total
    ['aditya-creative-ornaments', 3, 591600, 106], // one row voted twice for a decoy price
  ])('%s', (name, investors, shares, price) => {
    const result = read(name);
    expect(result.ok ? null : result.reason).toBeNull();
    if (!result.ok) return;
    expect(result.value.rows).toHaveLength(investors);
    expect(result.value.totalShares).toBe(shares);
    expect(result.value.bidPrice).toBe(price);
    expect(result.value.totalAmountRupees).toBeCloseTo(shares * price, -1);
    if (result.value.printedTotalShares !== null) expect(result.value.printedTotalShares).toBe(shares);
  });
});

describe('anchor cell glyphs', () => {
  it('does not read a header word as a percentage', () => {
    expect(parsePercent('a %')).toBeNull();
    expect(parsePercent('lOO.OOo/o')).toBe(100);
  });

  it('restores a percentage whose decimal point the scan dropped', () => {
    expect(parsePercent('1176%')).toBe(11.76);
    expect(parsePercent('050%')).toBe(0.5);
    expect(parsePercent('100%')).toBe(100);
  });

  it('reads a lone "r" inside a number as 1 and leaves words alone', () => {
    expect(parseAmount('r,59,670')).toBe(159670);
    expect(parseAmount('1.r8.510')).toBe(118510);
    expect(parseAmount('Under 5,000')).toBe(5000);
  });
});

// The first lines of real letters (carlsberg-india, krishna-buildspace). Both were read as the RHP date
// quoted further down the page, so a re-read would have moved a correct bid date.
describe('the letter date', () => {
  it.each([
    ['To, Date: 16.12.2026\nNational Stock Exchange of India Limited,\n... Red Herring Prospectus dated December 12, 2026', '2026-12-16'],
    ['Date:December21,2026\nTo\n... the Red Herring Prospectus dated December 15, 2026 filed', '2026-12-21'],
    ['December 01, 2026\nTo,\nGeneral Manager', '2026-12-01'],
  ])('reads the letter head of %#', (page, day) => {
    expect(parseLetterDate(page)?.toISOString().slice(0, 10)).toBe(day);
  });
});
