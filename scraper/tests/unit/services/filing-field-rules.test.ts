import { describe, it, expect } from 'vitest';
import { documentFieldRuleDrops } from '../../../src/services/filing-field-rules.js';

const stored = { segment: 'MAINBOARD', openDate: '2026-09-01', closeDate: '2026-09-03', priceRangeMin: '168.00', priceRangeMax: '177.00', lotSize: 84 };
const today = '2026-12-23';
const drops = (written: Record<string, unknown>, row: Record<string, unknown> = stored) =>
  [...documentFieldRuleDrops(written, row, today).keys()].sort();

describe('documentFieldRuleDrops (plan PR 1 row 9: a failing document value is not saved)', () => {
  it('saves a clean document', () => {
    expect(drops({ openDate: '2026-09-01', closeDate: '2026-09-03', priceRangeMin: 168, priceRangeMax: 177, lotSize: 84 })).toEqual([]);
  });
  it('drops both dates when the document closes before it opens', () => {
    expect(drops({ openDate: '2026-09-05', closeDate: '2026-09-02' })).toEqual(['closeDate', 'openDate']);
  });
  it('drops the one written date that contradicts the stored one', () => {
    expect(drops({ closeDate: '2026-08-02' })).toEqual(['closeDate']);
  });
  it('drops an allotment or refund date that comes too early', () => {
    expect(drops({ allotmentDate: '2026-09-01' })).toEqual(['allotmentDate']);
    expect(drops({ allotmentDate: '2026-09-04', initiationOfRefundsDate: '2026-09-02' })).toEqual(['initiationOfRefundsDate']);
  });
  it('drops a listing date on or before the close date', () => {
    expect(drops({ listingDate: '2026-09-03' })).toEqual(['listingDate']);
  });
  it('drops both ends of an upside-down band', () => {
    expect(drops({ priceRangeMin: 177, priceRangeMax: 168 })).toEqual(['priceRangeMax', 'priceRangeMin']);
  });
  it('drops a lot that is not a whole number of at least 1', () => {
    expect(drops({ lotSize: 0 })).toEqual(['lotSize']);
  });
  it('never drops a field the document did not write', () => {
    expect(drops({ lotSize: 84 }, { ...stored, closeDate: '2026-08-01' })).toEqual([]);
  });
  it('keeps an extended close date when the stored listing or allotment date is the stale one', () => {
    expect(drops({ closeDate: '2026-09-10' }, { ...stored, listingDate: '2026-09-08', allotmentDate: '2026-09-04' })).toEqual([]);
  });
});
