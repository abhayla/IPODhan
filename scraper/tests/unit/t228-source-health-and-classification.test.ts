/**
 * T-228 regressions: defects that made every scraper cycle exit 1.
 *
 * (The Investorgain financial-year-label case that used to be item 1 here was
 * deleted with the GMP source itself, OD-172, SEBI PR No. 76/2026.)
 * 2. The offering-type auto-fixer emitted display labels ('InvIT' / 'REIT')
 *    into a field constrained to the DB enum ('INVITS' / 'REITS'), so every
 *    real trust it correctly detected was then rejected outright.
 * 3. An unannounced price band arrived as 0 and was passed to a
 *    positive-number schema, dropping the entire IPO record.
 */
import { describe, it, expect } from 'vitest';
import { detectOfferingType } from '../../src/utils/data-validation.js';
import { ScrapedIPOSchema } from '../../src/utils/validators.js';

describe('T-228 / trust classification uses canonical enum values', () => {
  const enumValues = ScrapedIPOSchema.shape.offeringType;

  it('detects an InvIT as INVITS and that value survives schema validation', () => {
    const detected = detectOfferingType(
      { companyName: 'Cube Highways Trust (Cube Highways Trust InvIT)' } as never,
      'CHITTORGARH'
    );
    expect(detected.detectedType).toBe('INVITS');
    expect(enumValues.safeParse(detected.detectedType).success).toBe(true);
  });

  it('detects a REIT as REITS and that value survives schema validation', () => {
    const detected = detectOfferingType(
      { companyName: 'Bagmane Prime Office REIT (Bagmane REIT)' } as never,
      'CHITTORGARH'
    );
    expect(detected.detectedType).toBe('REITS');
    expect(enumValues.safeParse(detected.detectedType).success).toBe(true);
  });

  it('rejects the old display labels so the regression cannot silently return', () => {
    expect(enumValues.safeParse('InvIT').success).toBe(false);
    expect(enumValues.safeParse('REIT').success).toBe(false);
  });

  it('still classifies an ordinary company as IPO', () => {
    const detected = detectOfferingType(
      { companyName: 'Annu Projects Ltd.' } as never,
      'CHITTORGARH'
    );
    expect(detected.detectedType).toBe('IPO');
  });
});

describe('T-228 / an unannounced price band must not drop the record', () => {
  const baseIPO = {
    companyName: 'Rays of Belief Ltd.',
    issueSize: 250000000,
    openDate: '2026-09-01',
    closeDate: '2026-09-03',
    listingExchange: 'BSE' as const,
    segment: 'SME' as const,
    offeringType: 'IPO' as const,
    status: 'UPCOMING' as const,
  };

  it('accepts a record whose price band is not published yet', () => {
    const result = ScrapedIPOSchema.safeParse({
      ...baseIPO,
      priceRangeMin: undefined,
      priceRangeMax: undefined,
    });
    expect(result.success).toBe(true);
  });

  // T-236 supersedes this: the T-228 design assumed every caller would
  // normalize 0 -> undefined before reaching this schema (chittorgarh-scraper.ts
  // does, at line 372-373). It didn't hold - chittorgarh-rights-debt-adapter.ts
  // (line 341-342) passes price.min/price.max raw, so a literal 0 DOES reach
  // this schema in production and dropped a real IPO (Rays of Belief Ltd.,
  // Kwick Forensic Solutions Ltd. - see t236-rays-of-belief-price-band.test.ts).
  // The schema now normalizes 0 -> undefined itself, so every caller is safe
  // regardless of whether it normalizes first.
  it('normalizes a zero price band to unannounced, so 0 can never masquerade as a real price', () => {
    const result = ScrapedIPOSchema.safeParse({
      ...baseIPO,
      priceRangeMin: 0,
      priceRangeMax: 0,
    });
    expect(result.success).toBe(true);
    expect(result.success && result.data.priceRangeMin).toBeUndefined();
    expect(result.success && result.data.priceRangeMax).toBeUndefined();
  });
});
