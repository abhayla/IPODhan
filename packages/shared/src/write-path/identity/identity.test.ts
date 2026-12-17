import { describe, expect, it } from 'vitest';
import { bindsToOffering, checkDocumentCover, matchIpo, normaliseName, resolveVenue, type IpoIdentity } from './index';

const KANOHAR_CIN = 'U31909UP1972PLC003635';
const GLASS_CIN = 'U74999MH2010PLC207187';
const mk = (o: Partial<IpoIdentity> & { id: string; name: string }): IpoIdentity => ({ offeringType: 'IPO', segment: 'MAINBOARD', ...o });
const kanohar = mk({ id: 'k', name: 'Kanohar Electricals Limited', cin: KANOHAR_CIN, nseSymbol: 'KANOHAR', openDate: '2026-09-08', priceMin: 601, priceMax: 632 });
const glass = mk({ id: 'g', name: 'Glass Wall Systems (India) Ltd', cin: GLASS_CIN, bseScripCode: '544900', openDate: '2026-09-08' });
const twinA = mk({ id: 'a', name: 'Sai Life Sciences Ltd', openDate: '2026-12-05' });
const twinB = mk({ id: 'b', name: 'Sai Life Science Ltd', openDate: '2026-12-05' });
const ipos = [kanohar, glass, twinA, twinB];

describe('matchIpo (D12, OD-89 order)', () => {
  it('matches by CIN first, case and spacing ignored', () => {
    expect(matchIpo({ cin: ' u31909up1972plc003635 ' }, ipos)).toEqual({ kind: 'MATCHED', ipoId: 'k', by: 'CIN' });
  });
  it('matches by an ACTIVE or SUPERSEDED source key, never a RELEASED or DISPUTED one', () => {
    const withKeys = (state: 'ACTIVE' | 'SUPERSEDED' | 'RELEASED' | 'DISPUTED') =>
      [{ ...twinA, sourceKeys: [{ type: 'BSE_IPO_NO' as const, value: '7794', state }] }];
    const claim = { sourceKeys: [{ type: 'BSE_IPO_NO' as const, value: '7794' }] };
    expect(matchIpo(claim, withKeys('ACTIVE'))).toEqual({ kind: 'MATCHED', ipoId: 'a', by: 'SOURCE_KEY' });
    expect(matchIpo(claim, withKeys('SUPERSEDED')).kind).toBe('MATCHED');
    expect(matchIpo(claim, withKeys('RELEASED')).kind).toBe('HOLD');
    expect(matchIpo(claim, withKeys('DISPUTED')).kind).toBe('HOLD');
  });
  it('falls to symbol or scrip code, then to name plus open date', () => {
    expect(matchIpo({ nseSymbol: 'kanohar' }, ipos)).toEqual({ kind: 'MATCHED', ipoId: 'k', by: 'SYMBOL' });
    expect(matchIpo({ bseScripCode: '544900' }, ipos)).toEqual({ kind: 'MATCHED', ipoId: 'g', by: 'SYMBOL' });
    expect(matchIpo({ name: 'GLASS WALL SYSTEMS INDIA LIMITED', openDate: '2026-09-08' }, ipos)).toEqual({ kind: 'MATCHED', ipoId: 'g', by: 'NAME_OPEN_DATE' });
  });
  it('holds, never guesses, when nothing matches or a name has no open date', () => {
    expect(matchIpo({ name: 'Unknown Co', openDate: '2026-09-08' }, ipos)).toEqual({ kind: 'HOLD', reason: 'NO_MATCH', candidates: [] });
    expect(matchIpo({ name: 'Kanohar Electricals' }, ipos).kind).toBe('HOLD');
  });
  it('keeps typo twins apart', () => {
    expect(matchIpo({ name: 'Sai Life Sciences', openDate: '2026-12-05' }, ipos)).toEqual({ kind: 'MATCHED', ipoId: 'a', by: 'NAME_OPEN_DATE' });
    expect(matchIpo({ name: 'Sai Life Scienses', openDate: '2026-12-05' }, ipos).kind).toBe('HOLD');
  });
  it('holds as ambiguous when two IPOs share name and open date', () => {
    const dup = [...ipos, { ...twinA, id: 'a2' }];
    expect(matchIpo({ name: 'Sai Life Sciences', openDate: '2026-12-05' }, dup)).toEqual({ kind: 'HOLD', reason: 'AMBIGUOUS', candidates: ['a', 'a2'] });
  });
  it('holds when the CIN names one IPO and the scrip code another', () => {
    expect(matchIpo({ cin: KANOHAR_CIN, bseScripCode: '544900' }, ipos)).toMatchObject({ kind: 'HOLD', reason: 'IDENTIFIER_CONFLICT' });
  });
  it('holds on a malformed CIN instead of falling through', () => {
    expect(matchIpo({ cin: 'U1729', nseSymbol: 'KANOHAR' }, ipos)).toEqual({ kind: 'HOLD', reason: 'CIN_INVALID', candidates: [] });
  });
  it('OD-70: a new IPO claim does not bind by CIN to the same company\'s 2025 buyback row', () => {
    const buyback = mk({ id: 'bb', name: 'Acme Ltd', cin: KANOHAR_CIN, offeringType: 'BUYBACK', openDate: '2025-03-10' });
    const claim = { cin: KANOHAR_CIN, name: 'Acme', offeringType: 'IPO', openDate: '2026-12-20' };
    expect(matchIpo(claim, [buyback])).toEqual({ kind: 'HOLD', reason: 'RECHECK_FAILED', candidates: ['bb'] });
  });
  it('picks the right offering when one CIN has an earlier issue and the new IPO', () => {
    const old = mk({ id: 'old', name: 'Acme Ltd', cin: KANOHAR_CIN, openDate: '2024-01-10' });
    const now = mk({ id: 'now', name: 'Acme Ltd', cin: KANOHAR_CIN, openDate: '2026-12-20' });
    expect(matchIpo({ cin: KANOHAR_CIN, openDate: '2026-12-22' }, [old, now])).toEqual({ kind: 'MATCHED', ipoId: 'now', by: 'CIN' });
  });
});

describe('bindsToOffering (OD-35, OD-68, OD-85)', () => {
  const row = mk({ id: 'r', name: 'X', openDate: '2026-06-23', priceMin: 95, priceMax: 99 });
  it('accepts a postponement within 180 days with the same band (Dhanwel 23 Jun to 19 Aug)', () => {
    expect(bindsToOffering({ openDate: '2026-08-19', priceMin: 95, priceMax: 99 }, row)).toBe(true);
  });
  it('rejects a date more than 180 days away, a different segment or a different known band', () => {
    expect(bindsToOffering({ openDate: '2027-01-30' }, row)).toBe(false);
    expect(bindsToOffering({ segment: 'SME' }, row)).toBe(false);
    expect(bindsToOffering({ priceMin: 90, priceMax: 99 }, row)).toBe(false);
  });
  it('treats unknown values as no disagreement', () => {
    expect(bindsToOffering({}, row)).toBe(true);
  });
  it('normaliseName drops company-form words and punctuation only', () => {
    expect(normaliseName('The Foo & Bar Pvt. Ltd.')).toBe('foo and bar');
  });
});

describe('checkDocumentCover missing target', () => {
  it('refuses a document whose target IPO is not in the list', () => {
    expect(checkDocumentCover('missing', GLASS_CIN, ipos)).toEqual({ kind: 'REFUSED', reason: 'TARGET_IPO_MISSING', otherIpoIds: [] });
  });
});

describe('checkDocumentCover (OD-177 answer states, Kanohar case)', () => {
  it('(4) refuses a Kanohar document that prints Glass Wall\'s CIN, both opening 8 Sep 2026', () => {
    expect(checkDocumentCover('k', GLASS_CIN, ipos)).toEqual({ kind: 'REFUSED', reason: 'CIN_BELONGS_TO_OTHER_IPO', otherIpoIds: ['g'] });
  });
  it('(1) reads a document that prints the IPO\'s own CIN', () => {
    expect(checkDocumentCover('k', KANOHAR_CIN, ipos)).toEqual({ kind: 'READ' });
  });
  it('(2) reads a document with no CIN or a malformed one', () => {
    expect(checkDocumentCover('k', null, ipos)).toEqual({ kind: 'READ' });
    expect(checkDocumentCover('k', 'garbage', ipos)).toEqual({ kind: 'READ' });
  });
  it('(3) reads a CIN no row holds (private-to-public conversion)', () => {
    expect(checkDocumentCover('k', 'U99999MH2000PTC000000', ipos)).toEqual({ kind: 'READ' });
  });
  it('(5) reads when the holder opens more than 30 days apart, an open date is unknown, or it is the same company', () => {
    const far = { ...glass, openDate: '2026-12-01' };
    expect(checkDocumentCover('k', GLASS_CIN, [kanohar, far])).toEqual({ kind: 'READ' });
    expect(checkDocumentCover('k', GLASS_CIN, [kanohar, { ...glass, openDate: null }])).toEqual({ kind: 'READ' });
    const twin = { ...glass, name: 'Kanohar Electricals Pvt Ltd', cin: null };
    expect(checkDocumentCover('k', GLASS_CIN, [kanohar, twin])).toEqual({ kind: 'READ' });
  });
});

describe('checkDocumentCover same-company judgement beyond the folded name (D12: CIN > symbol > name)', () => {
  const refused = { kind: 'REFUSED', reason: 'CIN_BELONGS_TO_OTHER_IPO', otherIpoIds: ['g'] };
  it('refuses when two rows fold to the same name but carry different CINs', () => {
    const sameName = { ...glass, name: 'Kanohar Electricals Pvt Ltd' };
    expect(checkDocumentCover('k', GLASS_CIN, [kanohar, sameName])).toEqual(refused);
  });
  it('reads when the target has no CIN yet and a shared NSE symbol shows the same company', () => {
    const target = { ...kanohar, cin: null };
    const holder = { ...glass, name: 'Kanohar Electricals Industries Ltd', nseSymbol: 'KANOHAR' };
    expect(checkDocumentCover('k', GLASS_CIN, [target, holder])).toEqual({ kind: 'READ' });
  });
  it('refuses when both carry the same exchange code type with different values, even with equal names', () => {
    const target = { ...kanohar, cin: null };
    const holder = { ...glass, name: kanohar.name, nseSymbol: 'OTHERCO' };
    expect(checkDocumentCover('k', GLASS_CIN, [target, holder])).toEqual(refused);
  });
  it('holds (refuses) when both names fold to nothing and no other identity signal exists', () => {
    const target = { ...kanohar, cin: null, name: 'The Limited' };
    const holder = { ...glass, name: 'Ltd' };
    expect(checkDocumentCover('k', GLASS_CIN, [target, holder])).toEqual(refused);
  });
  it('still reads a same-name, same-window duplicate row when no CIN or code contradicts', () => {
    const target = { ...kanohar, cin: null };
    const dup = { ...glass, name: 'Kanohar Electricals Pvt Ltd' };
    expect(checkDocumentCover('k', GLASS_CIN, [target, dup])).toEqual({ kind: 'READ' });
  });
  it('reads when two CINs differ only by company class or listing flag (PTC to PLC conversion)', () => {
    const target = { ...kanohar, cin: 'U31909UP1972PTC003635' };
    const dup = { ...kanohar, id: 'g', name: 'Kanohar Electricals Ltd', cin: 'U31909UP1972PLC003635' };
    expect(checkDocumentCover('k', 'U31909UP1972PLC003635', [target, dup])).toEqual({ kind: 'READ' });
    const listed = { ...dup, cin: 'L31909UP1972PLC003635' };
    expect(checkDocumentCover('k', 'L31909UP1972PLC003635', [target, listed])).toEqual({ kind: 'READ' });
  });
  it('refuses when one exchange code is shared but the other conflicts', () => {
    const target = { ...kanohar, cin: null, bseScripCode: '111111' };
    const holder = { ...glass, name: 'Other Name Ltd', nseSymbol: 'KANOHAR', bseScripCode: '222222' };
    expect(checkDocumentCover('k', GLASS_CIN, [target, holder])).toEqual(refused);
  });
  it('fails loudly on an empty target id', () => {
    expect(checkDocumentCover('', GLASS_CIN, ipos)).toMatchObject({ kind: 'REFUSED', reason: 'TARGET_IPO_MISSING' });
  });
  it('refuses a missing target even when the document has no CIN', () => {
    expect(checkDocumentCover('missing', null, ipos)).toMatchObject({ reason: 'TARGET_IPO_MISSING' });
  });
});

describe('resolveVenue (D21, D27, D22)', () => {
  it('mainboard dual-listed on NSE and BSE is decided by the designated exchange in the RHP, not a conflict', () => {
    const r = resolveVenue('MAINBOARD', [
      { source: 'EXCHANGE', venue: 'NSE' }, { source: 'EXCHANGE', venue: 'BSE' }, { source: 'OFFER_DOCUMENT', venue: 'NSE' },
    ]);
    expect(r).toEqual({ status: 'RESOLVED', venue: 'NSE', ruleSet: 'NSE_MAINBOARD', decidedBy: 'OFFER_DOCUMENT', disagreesWith: null });
  });
  it('flags when the only exchange claim disagrees with the designated exchange', () => {
    expect(resolveVenue('MAINBOARD', [{ source: 'EXCHANGE', venue: 'BSE' }, { source: 'OFFER_DOCUMENT', venue: 'NSE' }]))
      .toMatchObject({ venue: 'NSE', disagreesWith: 'BSE' });
  });
  it('mainboard on both exchanges with no designated claim waits for the RHP', () => {
    expect(resolveVenue('MAINBOARD', [{ source: 'EXCHANGE', venue: 'NSE' }, { source: 'EXCHANGE', venue: 'BSE' }]))
      .toMatchObject({ status: 'AWAITED', reason: 'DESIGNATED_EXCHANGE_UNKNOWN' });
  });
  it('SME: the exchange outranks the document, which outranks Chittorgarh', () => {
    expect(resolveVenue('SME', [{ source: 'CHITTORGARH', venue: 'BSE' }, { source: 'OFFER_DOCUMENT', venue: 'BSE' }, { source: 'EXCHANGE', venue: 'NSE' }]))
      .toMatchObject({ ruleSet: 'NSE_SME', decidedBy: 'EXCHANGE' });
    expect(resolveVenue('SME', [{ source: 'CHITTORGARH', venue: 'NSE' }, { source: 'OFFER_DOCUMENT', venue: 'BSE' }]))
      .toMatchObject({ ruleSet: 'BSE_SME', decidedBy: 'OFFER_DOCUMENT' });
  });
  it('SME with an unknown venue gets the stricter SME set, provisionally', () => {
    expect(resolveVenue('SME', [])).toEqual({ status: 'PROVISIONAL', venue: null, ruleSet: 'SME_STRICT' });
  });
  it('mainboard with unknown venue, and unknown board, stay Awaited', () => {
    expect(resolveVenue('MAINBOARD', [])).toMatchObject({ reason: 'VENUE_UNKNOWN_MAINBOARD' });
    expect(resolveVenue(null, [{ source: 'EXCHANGE', venue: 'NSE' }])).toMatchObject({ reason: 'BOARD_UNKNOWN' });
  });
  it('two different venues at one rank on SME, or two designated venues, are a conflict', () => {
    expect(resolveVenue('SME', [{ source: 'EXCHANGE', venue: 'NSE' }, { source: 'EXCHANGE', venue: 'BSE' }])).toMatchObject({ reason: 'VENUE_CONFLICT' });
    expect(resolveVenue('MAINBOARD', [{ source: 'OFFER_DOCUMENT', venue: 'NSE' }, { source: 'OFFER_DOCUMENT', venue: 'BSE' }])).toMatchObject({ reason: 'VENUE_CONFLICT' });
  });
});
