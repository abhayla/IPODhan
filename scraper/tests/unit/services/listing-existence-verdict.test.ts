import { describe, it, expect } from 'vitest';
import { listingExistenceVerdict, hitConflict, type ListingExistenceInput } from '../../../src/services/listing-existence-verdict.js';

const base: ListingExistenceInput = {
  companyName: 'Twinkle Papers Limited',
  openDate: '2026-06-26',
  closeDate: '2026-07-03',
  nse: null,
  bse: null,
  nseUp: true,
  bseUp: true,
  hasIdentifier: true,
  trustUnits: false,
};

describe('listingExistenceVerdict', () => {
  it('FOUND when an NSE symbol hit has the same company and a listing date right after close', () => {
    const r = listingExistenceVerdict({ ...base, nse: { by: 'symbol', name: 'Twinkle Papers Ltd', listingIso: '2026-07-06' } });
    expect(r.verdict).toBe('FOUND_ON_EXCHANGE');
  });

  it('CONFLICT when the symbol belongs to a different company', () => {
    const r = listingExistenceVerdict({ ...base, nse: { by: 'symbol', name: 'Twinkle Textiles Limited', listingIso: '2026-07-06' } });
    expect(r.verdict).toBe('FOUND_CONFLICT');
    expect(r.conflicts[0]).toContain('different company');
  });

  it('CONFLICT when the exchange listing date is before the issue opened (an older listed company)', () => {
    const r = listingExistenceVerdict({ ...base, nse: { by: 'name', name: 'Twinkle Papers Limited', listingIso: '2011-03-10' } });
    expect(r.verdict).toBe('FOUND_CONFLICT');
    expect(r.conflicts[0]).toContain('before the issue opened');
  });

  it('CONFLICT when the listing date is long after close', () => {
    expect(hitConflict(base, { by: 'name', name: 'Twinkle Papers Limited', listingIso: '2026-12-01' })).toContain('days after close');
  });

  it('a confirmed BSE hit wins over a conflicting NSE hit', () => {
    const r = listingExistenceVerdict({
      ...base,
      nse: { by: 'symbol', name: 'Other Co Limited', listingIso: '2020-01-01' },
      bse: { by: 'isin', name: 'TWINKLE PAPERS LTD' },
    });
    expect(r.verdict).toBe('FOUND_ON_EXCHANGE');
    expect(r.conflicts).toHaveLength(1);
  });

  it('NOT_FOUND only when both exchange lists were read', () => {
    expect(listingExistenceVerdict(base).verdict).toBe('NOT_FOUND_ON_NSE_OR_BSE');
  });

  it('UNDETERMINED when an exchange list was unavailable and nothing matched', () => {
    expect(listingExistenceVerdict({ ...base, bseUp: false }).verdict).toBe('UNDETERMINED_EXCHANGE_LIST_UNAVAILABLE');
    expect(listingExistenceVerdict({ ...base, nseUp: false }).verdict).toBe('UNDETERMINED_EXCHANGE_LIST_UNAVAILABLE');
  });

  it('a hit still counts as FOUND when the other exchange list failed', () => {
    const r = listingExistenceVerdict({ ...base, nseUp: false, bse: { by: 'scripcode', name: 'Twinkle Papers Limited' } });
    expect(r.verdict).toBe('FOUND_ON_EXCHANGE');
  });

  it('no dates on the stored row: only the name check applies', () => {
    const r = listingExistenceVerdict({ ...base, openDate: null, closeDate: null, nse: { by: 'name', name: 'Twinkle Papers Limited', listingIso: '2011-03-10' } });
    expect(r.verdict).toBe('FOUND_ON_EXCHANGE');
  });

  it('an ambiguous exchange key with no single hit is never NOT_FOUND', () => {
    expect(listingExistenceVerdict({ ...base, ambiguous: true }).verdict).toBe('UNDETERMINED_AMBIGUOUS_MATCH');
  });

  it('a single confirmed hit still wins even when another key was ambiguous', () => {
    const r = listingExistenceVerdict({ ...base, ambiguous: true, bse: { by: 'isin', name: 'Twinkle Papers Ltd' } });
    expect(r.verdict).toBe('FOUND_ON_EXCHANGE');
  });
});
