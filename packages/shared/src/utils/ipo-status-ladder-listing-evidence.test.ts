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
    expect(hasListingEvidence({ ...facts, today: '2026-12-11' })).toBe(true);
  });
  it('is not evidence when the issue closed after that listing date (stale or corrupt)', () => {
    expect(hasListingEvidence({ ...facts, today: '2026-12-14', closeDate: '2026-12-02' })).toBe(false);
    expect(hasListingEvidence({ ...facts, today: '2026-12-14', closeDate: '2026-11-05' })).toBe(true);
  });
  it('is not evidence at exactly 30 days, or without a today', () => {
    expect(hasListingEvidence({ ...facts, today: '2026-12-10' })).toBe(false);
    expect(hasListingEvidence(facts)).toBe(false);
  });
});
