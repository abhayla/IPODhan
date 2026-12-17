import { describe, expect, it } from 'vitest';
import { checkDocumentCover, matchIpo, normaliseName, resolveVenue, type IpoIdentity } from './index';

const KANOHAR_CIN = 'U17299GJ2019PTC110000';
const GLASS_CIN = 'U26100MH2012PTC230001';
const kanohar: IpoIdentity = { id: 'k', name: 'Kanohar Packaging Limited', cin: KANOHAR_CIN, nseSymbol: 'KANOHAR', openDate: '2026-12-02' };
const glass: IpoIdentity = { id: 'g', name: 'Glass Wall Systems India Ltd', cin: GLASS_CIN, bseScripCode: '544900', openDate: '2026-12-02' };
const twinA: IpoIdentity = { id: 'a', name: 'Sai Life Sciences Ltd', openDate: '2026-12-05' };
const twinB: IpoIdentity = { id: 'b', name: 'Sai Life Science Ltd', openDate: '2026-12-05' };
const ipos = [kanohar, glass, twinA, twinB];

describe('matchIpo (D12)', () => {
  it('matches by CIN first, case and spacing ignored', () => {
    expect(matchIpo({ cin: ' u17299gj2019ptc110000 ' }, ipos)).toEqual({ kind: 'MATCHED', ipoId: 'k', by: 'CIN' });
  });
  it('falls to symbol or scrip code when there is no CIN', () => {
    expect(matchIpo({ nseSymbol: 'kanohar' }, ipos)).toEqual({ kind: 'MATCHED', ipoId: 'k', by: 'SYMBOL' });
    expect(matchIpo({ bseScripCode: '544900' }, ipos)).toEqual({ kind: 'MATCHED', ipoId: 'g', by: 'SYMBOL' });
  });
  it('falls to name plus open date last', () => {
    expect(matchIpo({ name: 'GLASS WALL SYSTEMS INDIA LIMITED', openDate: '2026-12-02' }, ipos)).toEqual({ kind: 'MATCHED', ipoId: 'g', by: 'NAME_OPEN_DATE' });
  });
  it('holds, never guesses, when nothing matches', () => {
    expect(matchIpo({ name: 'Unknown Co', openDate: '2026-12-02' }, ipos)).toEqual({ kind: 'HOLD', reason: 'NO_MATCH', candidates: [] });
  });
  it('does not match a name without an open date', () => {
    expect(matchIpo({ name: 'Kanohar Packaging' }, ipos).kind).toBe('HOLD');
  });
  it('keeps typo twins apart: each matches only its own exact name', () => {
    expect(matchIpo({ name: 'Sai Life Sciences', openDate: '2026-12-05' }, ipos)).toEqual({ kind: 'MATCHED', ipoId: 'a', by: 'NAME_OPEN_DATE' });
    expect(matchIpo({ name: 'Sai Life Scienses', openDate: '2026-12-05' }, ipos).kind).toBe('HOLD');
  });
  it('holds as ambiguous when two IPOs share name and open date', () => {
    const dup = [...ipos, { ...twinA, id: 'a2' }];
    expect(matchIpo({ name: 'Sai Life Sciences', openDate: '2026-12-05' }, dup)).toEqual({ kind: 'HOLD', reason: 'AMBIGUOUS', candidates: ['a', 'a2'] });
  });
  it('holds when the CIN names one IPO and the symbol another', () => {
    const r = matchIpo({ cin: KANOHAR_CIN, bseScripCode: '544900' }, ipos);
    expect(r).toMatchObject({ kind: 'HOLD', reason: 'IDENTIFIER_CONFLICT' });
  });
  it('holds on a malformed CIN instead of falling through', () => {
    expect(matchIpo({ cin: 'U1729', nseSymbol: 'KANOHAR' }, ipos)).toEqual({ kind: 'HOLD', reason: 'CIN_INVALID', candidates: [] });
  });
  it('normaliseName drops company-form words and punctuation only', () => {
    expect(normaliseName('The Foo & Bar Pvt. Ltd.')).toBe('foo and bar');
  });
});

describe('checkDocumentCover (Kanohar case)', () => {
  it('refuses a Kanohar document whose cover CIN is Glass Wall\'s', () => {
    expect(checkDocumentCover('k', GLASS_CIN, ipos)).toEqual({ kind: 'REFUSED', reason: 'CIN_BELONGS_TO_OTHER_IPO', otherIpoIds: ['g'] });
  });
  it('accepts a document whose cover CIN is the IPO\'s own', () => {
    expect(checkDocumentCover('k', KANOHAR_CIN, ipos)).toEqual({ kind: 'OK' });
  });
  it('holds a cover CIN that no IPO owns, or that is malformed', () => {
    expect(checkDocumentCover('k', 'U99999MH2000PTC000000', ipos)).toEqual({ kind: 'HOLD', reason: 'CIN_MISMATCH' });
    expect(checkDocumentCover('k', 'garbage', ipos)).toEqual({ kind: 'HOLD', reason: 'CIN_INVALID' });
  });
  it('passes a document with no cover CIN to the other rungs', () => {
    expect(checkDocumentCover('k', null, ipos)).toEqual({ kind: 'OK' });
  });
});

describe('resolveVenue (D21)', () => {
  it('exchange outranks the offer document and Chittorgarh', () => {
    const r = resolveVenue('MAINBOARD', [
      { source: 'CHITTORGARH', venue: 'BSE' }, { source: 'OFFER_DOCUMENT', venue: 'BSE' }, { source: 'EXCHANGE', venue: 'NSE' },
    ]);
    expect(r).toEqual({ status: 'RESOLVED', venue: 'NSE', ruleSet: 'NSE_MAINBOARD', decidedBy: 'EXCHANGE' });
  });
  it('uses the offer document over Chittorgarh when no exchange claim exists', () => {
    expect(resolveVenue('SME', [{ source: 'CHITTORGARH', venue: 'NSE' }, { source: 'OFFER_DOCUMENT', venue: 'BSE' }]))
      .toMatchObject({ ruleSet: 'BSE_SME', decidedBy: 'OFFER_DOCUMENT' });
  });
  it('SME board with unknown venue gets the stricter SME set, provisionally', () => {
    expect(resolveVenue('SME', [])).toEqual({ status: 'PROVISIONAL', venue: null, ruleSet: 'SME_STRICT' });
  });
  it('mainboard with unknown venue stays Awaited', () => {
    expect(resolveVenue('MAINBOARD', [])).toMatchObject({ status: 'AWAITED', reason: 'VENUE_UNKNOWN_MAINBOARD' });
  });
  it('unknown board keeps venue fields Awaited even with a venue claim', () => {
    expect(resolveVenue(null, [{ source: 'EXCHANGE', venue: 'NSE' }])).toMatchObject({ status: 'AWAITED', reason: 'BOARD_UNKNOWN' });
  });
  it('two different venues at the top rank are a conflict, not a pick', () => {
    expect(resolveVenue('MAINBOARD', [{ source: 'EXCHANGE', venue: 'NSE' }, { source: 'EXCHANGE', venue: 'BSE' }]))
      .toMatchObject({ status: 'AWAITED', reason: 'VENUE_CONFLICT' });
  });
});
