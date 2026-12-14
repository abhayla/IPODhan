import { describe, it, expect } from 'vitest';
import { hasListingEvidence } from './ipo-status-ladder';

const base = { listingDate: '2026-12-09', listingDateSource: 'CHITTORGARH', listingDateWitnesses: null, listingPrice: null };

describe('OD-190 hasListingEvidence', () => {
  it('a Chittorgarh or retired-website listing date alone is not evidence', () => {
    expect(hasListingEvidence(base)).toBe(false);
    expect(hasListingEvidence({ ...base, listingDateSource: 'MONEYCONTROL' })).toBe(false);
  });
  it('an exchange-labelled listing date is evidence', () => {
    expect(hasListingEvidence({ ...base, listingDateSource: 'NSE' })).toBe(true);
    expect(hasListingEvidence({ ...base, listingDateSource: 'BSE' })).toBe(true);
  });
  it('an exchange witness of the same date is evidence; of another date or another source is not', () => {
    expect(hasListingEvidence({ ...base, listingDateWitnesses: [{ source: 'BSE', value: '2026-12-09', outcome: 'SUPPLIED' }] })).toBe(true);
    expect(hasListingEvidence({ ...base, listingDateWitnesses: [{ source: 'BSE', value: '2026-12-08' }] })).toBe(false);
    expect(hasListingEvidence({ ...base, listingDateWitnesses: [{ source: 'CHITTORGARH', value: '2026-12-09' }] })).toBe(false);
  });
  it('a stored listing price is evidence even with no date provenance; zero or blank is not', () => {
    expect(hasListingEvidence({ ...base, listingPrice: '212.50' })).toBe(true);
    expect(hasListingEvidence({ ...base, listingPrice: 0 })).toBe(false);
    expect(hasListingEvidence({ ...base, listingPrice: null })).toBe(false);
  });
  it('no listing date and no price: no evidence', () => {
    expect(hasListingEvidence({ ...base, listingDate: null, listingDateSource: 'NSE' })).toBe(false);
  });
});

describe('OD-199 aged listing date', () => {
  const facts = { listingDate: '2026-11-10', listingDateSource: 'CHITTORGARH', listingDateWitnesses: null, listingPrice: null };
  it('is evidence when more than 30 days before today', () => {
    expect(hasListingEvidence({ ...facts, today: '2026-12-11', closeDate: '2026-11-05' })).toBe(true);
  });
  it('is not evidence when the issue closed after that listing date (stale or corrupt)', () => {
    expect(hasListingEvidence({ ...facts, today: '2026-12-14', closeDate: '2026-12-02' })).toBe(false);
    expect(hasListingEvidence({ ...facts, today: '2026-12-14', closeDate: '2026-11-05' })).toBe(true);
  });
  it('is not evidence at exactly 30 days, or without a today', () => {
    expect(hasListingEvidence({ ...facts, today: '2026-12-10', closeDate: '2026-11-05' })).toBe(false);
    expect(hasListingEvidence(facts)).toBe(false);
  });
});

describe('A46 aged listing date guards', () => {
  const facts = { listingDate: '2026-11-10', listingDateSource: 'CHITTORGARH', listingDateWitnesses: null, listingPrice: null, today: '2026-12-14', closeDate: '2026-11-05' };
  it('needs a close date', () => {
    expect(hasListingEvidence({ ...facts, closeDate: null })).toBe(false);
    expect(hasListingEvidence({ ...facts, closeDate: undefined })).toBe(false);
  });
  it('is refused when the open date is after the listing date', () => {
    expect(hasListingEvidence({ ...facts, openDate: '2026-11-20' })).toBe(false);
    expect(hasListingEvidence({ ...facts, openDate: '2026-11-01' })).toBe(true);
  });
  it.each(['WITHDRAWN', 'POSTPONED', 'DELISTED', 'withdrawn'])('is refused for a %s row', (status) => {
    expect(hasListingEvidence({ ...facts, status })).toBe(false);
  });
  it.each(['UPCOMING', 'OPEN', 'CLOSED'])('still counts for a %s row with a close date', (status) => {
    expect(hasListingEvidence({ ...facts, status })).toBe(true);
  });
  it('is unchanged for a price or an exchange date, whatever the close date', () => {
    expect(hasListingEvidence({ ...facts, closeDate: null, listingPrice: 100 })).toBe(true);
    expect(hasListingEvidence({ ...facts, closeDate: null, listingDateSource: 'NSE' })).toBe(true);
    expect(hasListingEvidence({ ...facts, status: 'WITHDRAWN', listingPrice: 100 })).toBe(true);
  });
  it('close equal to listing (archive row with a fallback close) still counts', () => {
    expect(hasListingEvidence({ ...facts, closeDate: '2026-11-10' })).toBe(true);
  });
});
