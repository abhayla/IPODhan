import { describe, it, expect } from 'vitest';
import { planTypoTwins, type TypoTwinRow } from '../../../src/services/typo-twin-plan.js';

const base = {
  cin: null, status: 'LISTED', segment: 'SME', offeringType: 'IPO', issueSize: null, writeBlocked: false,
  createdAt: null, symbol: null, bseScripCode: null, isin: null, listingDate: '2025-12-24',
} as const;
// Real prod pair (16 Dec 2026): page-linked row without exchange identity, exchange row with the typo name.
const page: TypoTwinRow = { ...base, id: 'a', slug: 'global-ocean-logistics-india', companyName: 'Global Ocean Logistics India Limited', openDate: '2025-12-17', closeDate: '2025-12-19' };
const exch: TypoTwinRow = { ...base, id: 'b', slug: 'global-ocean-logistics-inda-ltd', companyName: 'Global Ocean Logistics Inda Ltd.', openDate: '2025-12-16', closeDate: '2025-12-18', isin: 'INE1ITY01011', symbol: 'GLOBALLOG' };
const kids = new Map([['a', 0], ['b', 0]]);

describe('planTypoTwins (OD-233)', () => {
  it('real Global Ocean pair: the exchange-identity row survives, one-day date gap does not block', () => {
    const p = planTypoTwins([page, exch], kids).pairs;
    expect(p).toHaveLength(1);
    expect(p[0]).toMatchObject({ keepSlug: exch.slug, dropSlug: page.slug, verdict: 'MERGE' });
  });
  it('is order independent', () => {
    expect(planTypoTwins([exch, page], kids).digest).toBe(planTypoTwins([page, exch], kids).digest);
  });
  it('both rows with an exchange identity: HOLD, never guessed', () => {
    expect(planTypoTwins([{ ...page, symbol: 'X' }, exch], kids).pairs[0].verdict).toBe('HOLD');
  });
  it('neither row with an exchange identity: HOLD', () => {
    expect(planTypoTwins([page, { ...exch, isin: null, symbol: null }], kids).pairs[0].verdict).toBe('HOLD');
  });
  it('dropped row with child data or unread child data: HOLD', () => {
    expect(planTypoTwins([page, exch], new Map([['a', 2], ['b', 0]])).pairs[0].verdict).toBe('HOLD');
    expect(planTypoTwins([page, exch], null).pairs[0].verdict).toBe('HOLD');
  });
  it('ended, hidden or locked row: NOT_TWINS', () => {
    expect(planTypoTwins([{ ...page, status: 'WITHDRAWN' }, exch], kids).pairs[0].verdict).toBe('NOT_TWINS');
    expect(planTypoTwins([page, { ...exch, writeBlocked: true }], kids).pairs[0].verdict).toBe('NOT_TWINS');
  });
  it('a pair sharing an ISIN belongs to the identity-twin plan, not this one', () => {
    expect(planTypoTwins([{ ...page, isin: 'INE1ITY01011' }, exch], kids).pairs).toHaveLength(0);
  });
  it('placeholder identifiers do not name a survivor (HOLD)', () => {
    expect(planTypoTwins([page, { ...exch, isin: 'NA', symbol: '-', bseScripCode: '0' }], kids).pairs[0].verdict).toBe('HOLD');
  });
  it('two different well-formed CINs are two companies', () => {
    const a = { ...page, cin: 'U23121MH2003PLC138953' };
    const b = { ...exch, cin: 'U74999MH2010PTC200001' };
    expect(planTypoTwins([a, b], kids).pairs).toHaveLength(0);
  });
  it('a long insertion is not a typo (absolute edit cap)', () => {
    expect(planTypoTwins([{ ...page, companyName: 'Sun Pharmaceutical Industries' }, { ...exch, companyName: 'Sunrise Pharmaceutical Industries' }], kids).pairs).toHaveLength(0);
  });
  it('not a candidate: other segment, close two days apart, different listing date, dissimilar name', () => {
    expect(planTypoTwins([page, { ...exch, segment: 'MAINBOARD' }], kids).pairs).toHaveLength(0);
    expect(planTypoTwins([page, { ...exch, closeDate: '2025-12-22' }], kids).pairs).toHaveLength(0);
    expect(planTypoTwins([page, { ...exch, listingDate: '2025-12-30' }], kids).pairs).toHaveLength(0);
    expect(planTypoTwins([page, { ...exch, companyName: 'Himalayan Solar Ltd' }], kids).pairs).toHaveLength(0);
  });
});
