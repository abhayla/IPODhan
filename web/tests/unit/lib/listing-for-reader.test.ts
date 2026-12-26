import { describe, it, expect } from 'vitest';
import { listingForReader } from '@/lib/ipo-detail/listing-for-reader';
import { generateFinancialProductSchema } from '@/lib/seo/structured-data';

const today = '2026-12-26';
const twinkle = { status: 'WITHDRAWN', listingDate: '2026-07-06' };

describe('OD-388 what a reader is told about listing', () => {
  it('a withdrawn offer has no listing date', () => {
    expect(listingForReader(twinkle, today)).toEqual({ date: null, state: 'none' });
  });
  it('a closed offer whose website date has passed reads awaited', () => {
    expect(listingForReader({ status: 'CLOSED', listingDate: '2026-12-24' }, today)).toEqual({ date: null, state: 'awaited' });
  });
  it('a closed offer listing today or later, and a listed one, keep the date', () => {
    expect(listingForReader({ status: 'CLOSED', listingDate: today }, today).date).toBe(today);
    expect(listingForReader({ status: 'LISTED', listingDate: '2026-07-06' }, today).date).toBe('2026-07-06');
    expect(listingForReader({ status: 'LISTED', listingDate: '2026-07-06' }, today, true).date).toBeNull();
  });
  it('structured data offers nothing for a withdrawn issue', () => {
    const ipo = { companyName: 'Twinkle Papers', priceRangeMin: 64, priceRangeMax: 69, openDate: '2026-06-29', closeDate: '2026-07-01', status: 'WITHDRAWN' };
    expect(generateFinancialProductSchema(ipo as never).offers).toBeUndefined();
    expect(generateFinancialProductSchema({ ...ipo, status: 'CLOSED' } as never).offers?.availability).toBe('https://schema.org/SoldOut');
  });
});
