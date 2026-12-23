import { describe, it, expect } from 'vitest';
import { planTypoTwins, type TwinProof, type TypoTwinRow } from '../../../src/services/typo-twin-plan.js';

const base = {
  cin: null, status: 'LISTED', segment: 'SME', offeringType: 'IPO', issueSize: null, writeBlocked: false,
  createdAt: null, symbol: null, bseScripCode: null, isin: null, listingDate: '2025-12-24',
} as const;
// Real prod pair (16 Dec 2026): page-linked row without exchange identity, exchange row with the typo name.
const page: TypoTwinRow = { ...base, id: 'a', slug: 'global-ocean-logistics-india', companyName: 'Global Ocean Logistics India Limited', openDate: '2025-12-17', closeDate: '2025-12-19' };
const exch: TypoTwinRow = { ...base, id: 'b', slug: 'global-ocean-logistics-inda-ltd', companyName: 'Global Ocean Logistics Inda Ltd.', openDate: '2025-12-16', closeDate: '2025-12-18', isin: 'INE1ITY01011', symbol: 'GLOBALLOG' };
const kids = new Map([['a', 0], ['b', 0]]);
// OD-254(b): BSE scrip master read 18 Dec 2026 (research q8-twin-proof-2026-12-18.md): ISIN INE1ITY01011 is
// listed as "Global Ocean Logistics India Limited" (scrip 544665). The ISIN stored on the typo row is exchange-written.
const proof: TwinProof = {
  officialNameByIsin: new Map([['INE1ITY01011', 'Global Ocean Logistics India Limited']]),
  isinSource: new Map([['b', 'BSE']]),
};

describe('planTypoTwins (OD-233)', () => {
  it('real Global Ocean pair: the exchange-identity row survives, one-day date gap does not block', () => {
    const p = planTypoTwins([page, exch], kids, proof).pairs;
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

describe('planTypoTwins: identifier proof only (OD-254)', () => {
  const verdict = (p: TwinProof | null, rows: TypoTwinRow[] = [page, exch]) => planTypoTwins(rows, kids, p).pairs[0];

  it('a name match with no official-list proof is HELD, never merged', () => {
    expect(verdict(null)).toMatchObject({ verdict: 'HOLD' });
    expect(verdict({ ...proof, officialNameByIsin: new Map() })).toMatchObject({ verdict: 'HOLD' });
  });
  it('the official list naming some other company for that ISIN is HELD', () => {
    expect(verdict({ ...proof, officialNameByIsin: new Map([['INE1ITY01011', 'Global Ocean Shipping Limited']]) }).verdict).toBe('HOLD');
  });
  it('an ISIN written by no official source is HELD (two official readings are needed)', () => {
    expect(verdict({ ...proof, isinSource: new Map([['b', 'CHITTORGARH']]) }).verdict).toBe('HOLD');
    expect(verdict({ ...proof, isinSource: new Map() }).verdict).toBe('HOLD');
  });
  it('a symbol with no ISIN cannot be proven', () => {
    expect(verdict(proof, [page, { ...exch, isin: null }]).verdict).toBe('HOLD');
  });
  it('the survivor takes the official name and the proof is recorded', () => {
    expect(verdict(proof)).toMatchObject({ verdict: 'MERGE', correctedName: 'Global Ocean Logistics India Limited' });
    expect(verdict(proof).proof).toContain('INE1ITY01011');
  });
  it('a survivor newer than the dropped row merges and takes the older page link (OD-253)', () => {
    const older = { ...page, createdAt: new Date('2025-12-10T00:00:00Z') };
    const newer = { ...exch, createdAt: new Date('2025-12-16T00:00:00Z') };
    expect(verdict(proof, [older, newer])).toMatchObject({ verdict: 'MERGE', takeOlderSlug: true });
    expect(verdict(proof, [{ ...older, createdAt: newer.createdAt }, { ...newer, createdAt: older.createdAt }]).takeOlderSlug).toBeUndefined();
  });
});

describe('planTypoTwins: review R2049 (the proof must be independent of the survivor)', () => {
  const merge = (name: string, p: TwinProof = proof) =>
    planTypoTwins([page, exch], kids, { ...p, officialNameByIsin: new Map([['INE1ITY01011', name]]) }).pairs[0];

  it('the list naming the ISIN under the survivor\'s own name is HELD: that is only the name match again', () => {
    expect(merge('GLOBAL OCEAN LOGISTICS INDA LIMITED').verdict).toBe('HOLD');
  });
  it('a name merely close to the other row\'s name is HELD', () => {
    expect(merge('Global Ocean Logistics Indias Limited').verdict).toBe('HOLD');
  });
  it('an ADMIN-typed ISIN is not one of the two official readings', () => {
    expect(planTypoTwins([page, exch], kids, { ...proof, isinSource: new Map([['b', 'ADMIN']]) }).pairs[0].verdict).toBe('HOLD');
  });
});

