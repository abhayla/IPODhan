/**
 * E-live-wrong-values-1224: a mainboard anchor letter whose amount column is too narrow wraps the last
 * paise digit to the next line, so every amount reads "34,54,84,678.0". Dropping the point and taking
 * the last two digits as paise divided every amount by 10: the page showed Rs 42.43 Cr for a letter
 * allocating Rs 424.32 Cr at Rs 179.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, it, expect } from 'vitest';
import { parseAnchorReport, splitPriceAndAmount, amountMatchesPrice } from '../../../src/scrapers/anchor-report-parser';
import { bidPriceOutsideBand } from '../../../src/scrapers/anchor-investors-scraper';

const fixture = JSON.parse(
  readFileSync(join(__dirname, '../../fixtures/anchor/social-worth-anchor-pages.json'), 'utf8')
) as { pages: string[] };

describe('anchor amounts with one printed decimal', () => {
  it('reads the Social Worth letter at Rs 179 and Rs 424.32 Cr', () => {
    const result = parseAnchorReport(fixture.pages);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.bidPrice).toBe(179);
    expect(result.value.totalShares).toBe(23704912);
    expect(result.value.totalAmountRupees).toBeCloseTo(23704912 * 179, 0);
  });

  it('keeps the point of a one-decimal amount', () => {
    expect(splitPriceAndAmount('34,54,84,678.0', 1930082)).toContainEqual({ price: 179, amount: 345484678 });
    expect(amountMatchesPrice('34,54,84,678.0', 1930082, 179)).toBe(345484678);
  });
});

describe('anchor bid price against the price band', () => {
  it('refuses a price outside the band and accepts one inside it', () => {
    expect(bidPriceOutsideBand(17.9, 170, 179)).toMatch(/outside the price band/);
    expect(bidPriceOutsideBand(179, 170, 179)).toBeNull();
    expect(bidPriceOutsideBand(179, null, null)).toBeNull();
  });
});
