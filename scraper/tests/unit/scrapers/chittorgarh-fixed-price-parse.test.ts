/**
 * Fixed-price SME issues lost their price (2026-12-12): report 82 prints ONE
 * price ("77.00") for them, and parseChittorgarhPrice only understood
 * "X to Y", so Meta Tech Ventures (Rs.77) and Sobo Films (Rs.81), both BSE SME
 * fixed price, reached staging with no price.
 *
 * Class: every report-82 row whose own `Pricing Method` cell says "Fixed Price"
 * (SME and mainboard, any listing status). Bookbuilding rows keep T-308:
 * a lone price on a book-built row is the post-close final price, not a band,
 * and must not collapse a published band.
 */
import { describe, it, expect } from 'vitest';
import { parseChittorgarhPrice } from '../../../src/scrapers/chittorgarh-scraper.js';
import fixture from '../../../../docs/design/probes/fixtures/chittorgarh/report-82-pricing-method.json' with { type: 'json' };

describe('parseChittorgarhPrice: fixed-price issues', () => {
  it('a lone price on a "Fixed Price" row is min = max = that price', () => {
    expect(parseChittorgarhPrice('77.00', 'Fixed Price')).toEqual({ min: 77, max: 77 });
    expect(parseChittorgarhPrice('81.00', 'Fixed Price')).toEqual({ min: 81, max: 81 });
  });

  it('tolerates padding and case in the Pricing Method cell', () => {
    expect(parseChittorgarhPrice(' 102.00 ', ' fixed  price ')).toEqual({ min: 102, max: 102 });
  });

  it('T-308 stays closed: a lone price on a Bookbuilding row is NOT a band', () => {
    expect(parseChittorgarhPrice('305.00', 'Bookbuilding')).toEqual({ min: 0, max: 0 });
  });

  it('T-308 stays closed: a lone price with no Pricing Method is NOT a band', () => {
    expect(parseChittorgarhPrice('305.00')).toEqual({ min: 0, max: 0 });
    expect(parseChittorgarhPrice('305.00', '')).toEqual({ min: 0, max: 0 });
  });

  it('a "Fixed Price" row with a blank or non-numeric price stays unannounced (0,0)', () => {
    expect(parseChittorgarhPrice('', 'Fixed Price')).toEqual({ min: 0, max: 0 });
    expect(parseChittorgarhPrice('TBA', 'Fixed Price')).toEqual({ min: 0, max: 0 });
    expect(parseChittorgarhPrice('0.00', 'Fixed Price')).toEqual({ min: 0, max: 0 });
  });

  it('real ranges still parse whatever the method says', () => {
    expect(parseChittorgarhPrice('104.00 to 111.00', 'Bookbuilding')).toEqual({ min: 104, max: 111 });
  });

  it('every row of the captured report-82 sample parses to the shape its Pricing Method implies', () => {
    const rows = (fixture as any).sampleRows as Array<Record<string, string>>;
    const fixedRows = rows.filter((r) => r['Pricing Method'] === 'Fixed Price');
    expect(fixedRows.length).toBeGreaterThan(0);
    for (const r of rows) {
      const p = parseChittorgarhPrice(r['Issue Price (Rs.)'], r['Pricing Method']);
      if (r['Pricing Method'] === 'Fixed Price') {
        expect(p.min).toBeGreaterThan(0);
        expect(p.max).toBe(p.min);
      } else {
        expect(p.max).toBeGreaterThan(p.min);
      }
    }
  });
});
