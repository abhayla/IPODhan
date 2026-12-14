/**
 * Whose are the bytes stored on two IPOs? Real pair, staging, provenance-readings run 49023553217:
 * Kanohar Electricals' BSE PRICE_BAND_AD and Glass Wall Systems' NSE RATIOS zip share sha256 acd5ae37.
 */
import { describe, it, expect } from 'vitest';
import { decideSharedBytesOwner } from '../../../src/services/shared-bytes-owner';
import type { GuardIpo } from '../../../src/services/document-other-ipo-guard';

const KANOHAR: GuardIpo = { id: 'k', cin: 'U31909UP1972PLC003635', slug: 'kanohar-electricals-ltd', companyName: 'Kanohar Electricals Limited', openDate: '2026-09-08' };
const GLASS: GuardIpo = { id: 'g', cin: 'U74999MH2010PLC207187', slug: 'glass-wall-systems-india-ltd', companyName: 'Glass Wall Systems (India) Limited', openDate: '2026-09-08' };

describe('decideSharedBytesOwner', () => {
  it('FOREIGN by CIN: the cover prints the other IPO\'s CIN only', () => {
    const v = decideSharedBytesOwner({ ipo: KANOHAR, other: GLASS, coverText: 'GLASS WALL SYSTEMS (INDIA) LIMITED CIN: U74999MH2010PLC207187 Price Band' });
    expect(v).toMatchObject({ verdict: 'FOREIGN', by: 'cin' });
  });
  it('the owner side of the same pair is UNDECIDED (this copy is the owner)', () => {
    const v = decideSharedBytesOwner({ ipo: GLASS, other: KANOHAR, coverText: 'CIN: U74999MH2010PLC207187' });
    expect(v.verdict).toBe('UNDECIDED');
  });
  it('FOREIGN by cover name when no CIN is printed', () => {
    const v = decideSharedBytesOwner({ ipo: KANOHAR, other: GLASS, coverText: 'Glass Wall Systems (India) Limited Price Band Advertisement' });
    expect(v).toMatchObject({ verdict: 'FOREIGN', by: 'cover_name' });
  });
  it('near-twin: a cover that names this company too is UNDECIDED', () => {
    const v = decideSharedBytesOwner({ ipo: KANOHAR, other: GLASS, coverText: 'Kanohar Electricals Limited and Glass Wall Systems (India) Limited' });
    expect(v.verdict).toBe('UNDECIDED');
  });
  it('UNDECIDED: no page text', () => {
    expect(decideSharedBytesOwner({ ipo: KANOHAR, other: GLASS, coverText: null }).verdict).toBe('UNDECIDED');
    expect(decideSharedBytesOwner({ ipo: KANOHAR, other: GLASS, coverText: '   ' }).verdict).toBe('UNDECIDED');
  });
  it('UNDECIDED: the cover names neither company', () => {
    expect(decideSharedBytesOwner({ ipo: KANOHAR, other: GLASS, coverText: 'Some Other Company Limited public issue' }).verdict).toBe('UNDECIDED');
  });
  it('UNDECIDED: a CIN that is neither IPO\'s, and both CINs printed', () => {
    expect(decideSharedBytesOwner({ ipo: KANOHAR, other: GLASS, coverText: 'CIN U12345MH2001PLC123456' }).verdict).toBe('UNDECIDED');
    expect(decideSharedBytesOwner({ ipo: KANOHAR, other: GLASS, coverText: 'U31909UP1972PLC003635 and U74999MH2010PLC207187' }).verdict).toBe('UNDECIDED');
  });
  it('UNDECIDED: a short company name is never matched by cover text', () => {
    const tiny: GuardIpo = { ...GLASS, companyName: 'ABC Ltd' };
    expect(decideSharedBytesOwner({ ipo: KANOHAR, other: tiny, coverText: 'ABC Ltd price band' }).verdict).toBe('UNDECIDED');
  });
  it('UNDECIDED: a name with 10+ raw letters that folds under 6 (Kross Limited) and a cover naming neither company', () => {
    const kross: GuardIpo = { ...GLASS, companyName: 'Kross Limited' };
    expect(decideSharedBytesOwner({ ipo: KANOHAR, other: kross, coverText: 'Some Unrelated Company Limited price band advertisement' }).verdict).toBe('UNDECIDED');
    expect(decideSharedBytesOwner({ ipo: kross, other: KANOHAR, coverText: 'Some Unrelated Company Limited price band advertisement' }).verdict).toBe('UNDECIDED');
  });
});
