import { describe, it, expect } from 'vitest';
import { computeListingNotConfirmed } from '@/lib/services/listing-not-confirmed';

const nl = (source: string) => ({ source, value: null, outcome: 'NOT_LISTED', at: '2026-12-15T10:00:00.000Z' });
const base = {
  ipo: { status: 'LISTED', openDate: '2026-10-29', closeDate: '2026-11-01', listingDate: '2026-11-06', listingPriceHistorical: null as string | number | null },
  listingPerformancePrice: null as string | number | null,
  dateRow: { source: 'CHITTORGARH', witnesses: [nl('NSE'), nl('BSE')] as unknown },
  today: '2026-12-16',
};

describe('computeListingNotConfirmed (page and ladder share the evidence facts)', () => {
  it('labels a LISTED row with both fresh NOT_LISTED answers and no price', () => {
    expect(computeListingNotConfirmed(base)).toBe(true);
  });
  it('a listing price on the IPO row (no listing_performance row) keeps it confirmed, as the ladder loader does', () => {
    expect(computeListingNotConfirmed({ ...base, ipo: { ...base.ipo, listingPriceHistorical: '212.50' } })).toBe(false);
  });
  it('a listing_performance price keeps it confirmed; a zero price does not', () => {
    expect(computeListingNotConfirmed({ ...base, listingPerformancePrice: '120.00' })).toBe(false);
    expect(computeListingNotConfirmed({ ...base, listingPerformancePrice: '0' })).toBe(true);
  });
  it('an exchange-stated listing date source keeps it confirmed', () => {
    expect(computeListingNotConfirmed({ ...base, dateRow: { ...base.dateRow, source: 'BSE' } })).toBe(false);
  });
  it('no field_sources row, or a Date-typed ipo date, does not throw', () => {
    expect(computeListingNotConfirmed({ ...base, dateRow: null })).toBe(false);
    expect(computeListingNotConfirmed({ ...base, ipo: { ...base.ipo, listingDate: new Date('2026-11-06T00:00:00Z') } })).toBe(true);
  });
});
