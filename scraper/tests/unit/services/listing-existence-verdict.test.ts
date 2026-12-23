import { existenceInput, buildNseIndex, buildBseIndex, isTrustUnits, type ExistenceCandidate } from '../../../src/services/listing-existence-match';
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

// Review warnings W4, W5, W6 of PR 2051 (row E-witness-smreit-warns).
const bse = (name: string, scripCode: string, group = 'B') => ({ name, scripCode, group, isin: '', status: 'Active' });
const candidate = (extra: Partial<ExistenceCandidate>): ExistenceCandidate => ({
  slug: 's', company_name: 'Sobo Films Holdings Limited', symbol: null, isin: null, bse_scrip_code: null, offering_type: 'IPO', segment: 'MAINBOARD',
  open_date: null, close_date: null, listing_date: null, listing_date_source: null, ...extra,
});
const input = (c: ExistenceCandidate, rows: ReturnType<typeof bse>[]) => existenceInput(c, [], buildNseIndex([]), buildBseIndex(rows), { nseUp: true, bseUp: true });

describe('listing check edge cases', () => {
  it('W4: TBD and NONE are placeholders, not a symbol to look up', () => {
    for (const symbol of ['TBD', 'tbd', 'NONE']) expect(input(candidate({ symbol }), []).hasIdentifier).toBe(false);
    expect(input(candidate({ symbol: 'SOBOFILMS' }), []).hasIdentifier).toBe(true);
  });
  it('W5: the plural-name match does not pick a row while the exact name is ambiguous', () => {
    const rows = [bse('Sobo Films Holdings Ltd', '500001'), bse('Sobo Films Holdings Limited', '500002', 'M')];
    const out = input(candidate({}), rows);
    expect(out.ambiguous).toBe(true);
    expect(out.bse).toBeNull();
    expect(input(candidate({}), [bse('Sobo Films Holding Ltd', '500003')]).bse).toMatchObject({ code: '500003' });
  });
  it('W6: a company with Trust inside its name and no Ltd is not read as a trust', () => {
    const trust = (company_name: string) => isTrustUnits({ company_name, offering_type: 'IPO' });
    for (const n of ['Trust Fintech', 'Capital Trust Finance']) expect(trust(n)).toBe(false);
    for (const n of ['Nexus Select Trust', 'Cube Highways Trust', 'Property Share Investment Trust-Propshare Celestia', 'IRB InvIT Fund', 'Knowledge Realty Trust']) expect(trust(n)).toBe(true);
  });
});
