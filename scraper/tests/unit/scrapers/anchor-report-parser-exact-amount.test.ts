/**
 * E-anchor-amount-not-exact: a row's amount must be its shares at the bid price, to the unit the letter
 * prints it in. A 0.5% allowance let a share count with one wrong digit through (4,36,050 as 4,36,080).
 */
import { describe, it, expect } from 'vitest';
import { parseAnchorReport, amountMatchesPrice } from '../../../src/scrapers/anchor-report-parser';

const letter = (rows: string[]): string[] => [['# 1 | ' + rows[0], '# 2 | ' + rows[1], '# 3 | ' + rows[2]].join('\n')];

const WHOLE = [
  'ALPHA FUND | 4,36,050 | 40.00% | 172 | 7,50,00,600',
  'BRAVO FUND | 3,27,000 | 30.00% | 172 | 5,62,44,000',
  'CHARLIE FUND | 3,27,000 | 30.00% | 172 | 5,62,44,000',
];

describe('anchor amounts are exact in the printed unit', () => {
  it('reads a letter whose rows multiply out', () => {
    const result = parseAnchorReport(letter(WHOLE));
    expect(result.ok && result.value.rowErrors).toBe(0);
    expect(result.ok && result.value.totalShares).toBe(1090050);
  });

  it('never publishes a share count that is off by one digit', () => {
    const rows = [...WHOLE];
    rows[0] = rows[0].replace('4,36,050', '4,36,080');
    const result = parseAnchorReport(letter(rows));
    const read = result.ok ? result.value.rows.map((r) => r.shares) : [];
    expect(read).not.toContain(436080);
  });

  it('refuses an amount one rupee off a whole-rupee print', () => {
    expect(amountMatchesPrice('7,50,00,600', 436050, 172)).toBe(75000600);
    expect(amountMatchesPrice('7,50,00,601', 436050, 172)).toBeNull();
  });

  it('refuses an amount one paisa off a print with paise', () => {
    expect(amountMatchesPrice('7,50,00,600.00', 436050, 172)).toBe(75000600);
    expect(amountMatchesPrice('7,50,00,600.01', 436050, 172)).toBeNull();
    expect(amountMatchesPrice('7,50,00,601.00', 436050, 172)).toBeNull();
  });

  it('accepts a whole-rupee print rounded from a price with paise', () => {
    expect(amountMatchesPrice('41,75,000', 50000, 83.5)).toBe(4175000);
    expect(amountMatchesPrice('41,75,084', 50001, 83.5)).toBe(4175084);
  });
});

// Adroit Industries, 22 Sep 2026: the letter itself prints 7,50,09,852 for 5,59,773 shares at Rs 134
// (the product is 7,50,09,582). Its Total row prints the share count the rows add up to.
describe('a mistyped amount in a letter whose printed total proves the share counts', () => {
  const rows = [...WHOLE];
  rows[1] = rows[1].replace('5,62,44,000', '5,62,44,270');
  const withTotal = (lines: string[], shares: string): string[] =>
    [letter(lines)[0] + `\n#  | Total | ${shares} | 100% |  | 18,74,88,600`];

  it('keeps the row, with the amount as printed', () => {
    const result = parseAnchorReport(withTotal(rows, '10,90,050'));
    expect(result.ok && result.value.rowErrors).toBe(0);
    expect(result.ok && result.value.rows[1].amountRupees).toBe(56244270);
  });

  it('refuses it when nothing printed proves the share counts', () => {
    expect(parseAnchorReport(letter(rows)).ok).toBe(false);
  });

  it('refuses it when the rows do not add up to the printed total', () => {
    expect(parseAnchorReport(withTotal(rows, '10,90,080')).ok).toBe(false);
  });
});

describe('an exact amount beats a near one', () => {
  it('takes the exact cut even when the printed total allows a mistyped amount', () => {
    // The price and amount share one cell, so an earlier cut of the digits lands within 0.5%.
    expect(amountMatchesPrice('75 75,60,000', 100800, 75, true)).toBe(7560000);
  });
});
