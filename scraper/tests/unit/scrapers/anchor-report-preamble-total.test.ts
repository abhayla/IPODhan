/** The letter's preamble total. A J Packaging's scanned letter lost a digit: "8,40,00" was read as 84,000. */
import { describe, it, expect } from 'vitest';
import { parsePreambleTotalShares } from '../../../src/scrapers/anchor-report-parser';

const sentence = (n: string) => `Out of the total allocation of ${n} Equity Shares to the Anchor Investors`;

describe('parsePreambleTotalShares', () => {
  it.each(['8,40,00', '8,400,00', '87,7,869'])('refuses the broken grouping %s', (n) => {
    expect(parsePreambleTotalShares(sentence(n))).toBeNull();
  });

  it.each([
    ['8,40,000', 840000],
    ['87,76,869', 8776869],
    ['8,776,869', 8776869],
    ['840000', 840000],
    ['87,76, 869', 8776869],
    ['8.40.000', 840000],
    ['1,23,45,678', 12345678],
  ])('reads %s', (n, value) => {
    expect(parsePreambleTotalShares(sentence(n))).toBe(value);
  });
});
