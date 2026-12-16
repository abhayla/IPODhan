/**
 * Whose are the bytes stored on two IPOs? Real pair, staging, provenance-readings run 49023553217:
 * Kanohar Electricals' BSE PRICE_BAND_AD and Glass Wall Systems' NSE RATIOS zip share sha256 acd5ae37.
 */
import { describe, it, expect } from 'vitest';
import { decideSharedBytesOwner, decideUncertainOwner } from '../../../src/services/shared-bytes-owner';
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

/**
 * Value evidence (OD-222): the pair has no cover text, so each distinctive value the shared document wrote
 * onto IPO A is searched in the stored page text of B's other documents and of A's other documents.
 * Real values: prod provenance run 49656777566 (Kanohar fields from sha acd5ae37, Glass Wall advert text).
 */
import { decideByValueEvidence } from '../../../src/services/shared-bytes-owner';

const DESC = 'We are a facade solutions and fenestration provider in India and across markets in the USA and Australia. Our offerings include curtain wall facades, storefront wall facades, unitized and semi-unitized curtain wall facades and frameless facades.';
const GLASS_TEXT = `Glass Wall Systems Limited. Price band advertisement. ${DESC.replace(' in India', ' n India')} Company Secretary and Compliance Officer ... almondz global securities anand rathi place: mumbai sagar lambole asit c mehta compiance@glasswallsystem.com Tel: +91 226103 3456`;
const KANOHAR_TEXT = 'Kanohar Electricals Limited prospectus. We manufacture switchgear, cables, wires and electrical equipment. Compliance officer Ravi Kumar Sharma, secretary@kanohar.com, +91 11 4000 1234.';
const FIELDS = [
  { id: 'ipo_details.companyDescription', value: DESC },
  { id: 'ipo_details.complianceOfficer', value: 'Sagar Lambole' },
  { id: 'ipo_details.complianceOfficerEmail', value: 'compliance@glasswallsystem.com' },
  { id: 'ipo_details.complianceOfficerPhone', value: '+91 22 6103 3456' },
  { id: 'ipo_details.freshIssue', value: '600000000' },
  { id: 'ipo_details.upiCutoffTime', value: '17:00' },
  { id: 'ipo_details.initiationOfRefundsDate', value: '2026-09-15' },
];

describe('decideByValueEvidence', () => {
  it('FOREIGN: distinctive values are in B\'s text (OCR noise included) and absent from A\'s own text', () => {
    const v = decideByValueEvidence({ fields: FIELDS, otherText: GLASS_TEXT, ownText: KANOHAR_TEXT });
    expect(v).toMatchObject({ verdict: 'FOREIGN', by: 'value_match' });
    expect(v.matched).toEqual(expect.arrayContaining(['ipo_details.companyDescription', 'ipo_details.complianceOfficer', 'ipo_details.complianceOfficerEmail', 'ipo_details.complianceOfficerPhone']));
    expect(v.matched).not.toContain('ipo_details.freshIssue'); // numbers and times are never distinctive
  });
  it('UNDECIDED: only one distinctive value is found in B\'s text', () => {
    const v = decideByValueEvidence({ fields: [FIELDS[1], FIELDS[4]], otherText: GLASS_TEXT, ownText: KANOHAR_TEXT });
    expect(v.verdict).toBe('UNDECIDED');
  });
  it('UNDECIDED: A\'s own documents also print one of the values (mixed)', () => {
    const v = decideByValueEvidence({ fields: FIELDS, otherText: GLASS_TEXT, ownText: `${KANOHAR_TEXT} Sagar Lambole` });
    expect(v.verdict).toBe('UNDECIDED');
    expect(v.ownHits).toContain('ipo_details.complianceOfficer');
  });
  it('UNDECIDED: B has no page text, or only non-distinctive fields exist', () => {
    expect(decideByValueEvidence({ fields: FIELDS, otherText: '', ownText: KANOHAR_TEXT }).verdict).toBe('UNDECIDED');
    expect(decideByValueEvidence({ fields: [FIELDS[4], FIELDS[5], FIELDS[6]], otherText: GLASS_TEXT, ownText: '' }).verdict).toBe('UNDECIDED');
  });
  it('a value found in neither text is neutral, not a mismatch', () => {
    const v = decideByValueEvidence({ fields: [...FIELDS, { id: 'ipo_details.companyAddress', value: 'Plot 77 Unseen Industrial Estate, Nowhere City' }], otherText: GLASS_TEXT, ownText: KANOHAR_TEXT });
    expect(v.verdict).toBe('FOREIGN');
    expect(v.neutral).toContain('ipo_details.companyAddress');
  });
  it('a long unrelated text is not found by word coverage: the words must sit in one window', () => {
    // every word of DESC occurs somewhere in this long prospectus text, but spread over thousands of words
    const words = DESC.toLowerCase().replace(/[^a-z ]/g, '').split(' ');
    const filler = Array.from({ length: 4000 }, (_, i) => `filler${i}`);
    const spread = words.flatMap((w, i) => [w, ...filler.slice(i * 100, i * 100 + 100)]).join(' ');
    const v = decideByValueEvidence({ fields: [FIELDS[0], FIELDS[1]], otherText: spread, ownText: '' });
    expect(v.verdict).toBe('UNDECIDED');
  });
  it('never both FOREIGN: the other copy\'s own values are in its own text', () => {
    // Glass Wall holds the same document's values; Kanohar's text has none of them, Glass Wall's text has all
    const v = decideByValueEvidence({ fields: FIELDS, otherText: KANOHAR_TEXT, ownText: GLASS_TEXT });
    expect(v.verdict).toBe('UNDECIDED');
  });
  it('a free-mail domain is not distinctive: gmail.com in both texts proves nothing', () => {
    const v = decideByValueEvidence({
      fields: [{ id: 'ipo_details.complianceOfficerEmail', value: 'cs.abc@gmail.com' }, { id: 'ipo_details.complianceOfficerPhone', value: '98200 12345' }],
      otherText: 'Contact ipo.xyz@gmail.com. Issue size Rs 98 crore; 200 shares; lot 12345 equity', ownText: '',
    });
    expect(v.verdict).toBe('UNDECIDED');
    expect(v.matched).toEqual([]);
  });
  it('a phone is found only inside one printed number, never across separate numbers', () => {
    const f = [{ id: 'ipo_details.complianceOfficerPhone', value: '+91 22 6103 3456' }, { id: 'ipo_details.complianceOfficer', value: 'Sagar Lambole' }];
    expect(decideByValueEvidence({ fields: f, otherText: 'Rs 91 crore, 22 shares 6103 and 3456 lots; Sagar Lambole', ownText: '' }).matched).toEqual(['ipo_details.complianceOfficer']);
    expect(decideByValueEvidence({ fields: f, otherText: 'Tel +91 22 6103 3456; Sagar Lambole', ownText: '' }).verdict).toBe('FOREIGN');
  });
  it('an exchange or place name alone is not distinctive', () => {
    const f = [{ id: 'ipo_details.designatedExchange', value: 'NSE Emerge' }, { id: 'ipos.registrar', value: 'Mumbai Pune' }, { id: 'ipo_details.complianceOfficer', value: 'Sagar Lambole' }];
    const v = decideByValueEvidence({ fields: f, otherText: 'Listing on NSE Emerge, Mumbai Pune; Sagar Lambole', ownText: '' });
    expect(v.matched).toEqual(['ipo_details.complianceOfficer']);
    expect(v.verdict).toBe('UNDECIDED');
  });
  it('a phone is never joined across a dot or a line break (probe from the diff review)', () => {
    const f = [{ id: 'ipo_details.complianceOfficerPhone', value: '98200 12345' }, { id: 'ipo_details.complianceOfficer', value: 'Sagar Lambole' }];
    const v = decideByValueEvidence({ fields: f, otherText: 'Revenue 98.2 0012 345.1\nSagar Lambole', ownText: '' });
    expect(v.matched).toEqual(['ipo_details.complianceOfficer']);
    expect(v.verdict).toBe('UNDECIDED');
  });
  it('registrar and lead managers shared by many IPOs are not evidence (probe from the diff review)', () => {
    const f = [{ id: 'ipos.registrar', value: 'Bigshare Services Private Limited' }, { id: 'ipos.leadManagers', value: 'Hem Securities Limited' }];
    const v = decideByValueEvidence({ fields: f, otherText: 'Registrar Bigshare Services Private Limited. Lead manager Hem Securities Limited', ownText: '' });
    expect(v.verdict).toBe('UNDECIDED');
    expect(v.matched).toEqual([]);
  });
  it('one fact stored in two columns counts once (E-fl-evidence-hardening W5)', () => {
    const f = [{ id: 'ipo_details.companyDescription', value: DESC }, { id: 'ipos.companyDescription', value: DESC }];
    const v = decideByValueEvidence({ fields: f, otherText: GLASS_TEXT, ownText: '' });
    expect(v.matched).toHaveLength(2);
    expect(v.verdict).toBe('UNDECIDED');
    expect(v.reason).toContain('1 distinct');
  });
  it('a description inside a longer description counts once; one email domain in two columns counts once', () => {
    const desc = [{ id: 'ipo_details.companyDescription', value: DESC }, { id: 'ipos.companyDescription', value: `${DESC} Founded in 1999.` }];
    const d = decideByValueEvidence({ fields: desc, otherText: GLASS_TEXT + ' Founded in 1999.', ownText: '' });
    expect(d.matched).toHaveLength(2);
    expect(d.verdict).toBe('UNDECIDED');
    const mail = [{ id: 'ipo_details.companyEmail', value: 'info@glasswallsystem.com' }, { id: 'ipo_details.complianceOfficerEmail', value: 'compliance@glasswallsystem.com' }];
    const m = decideByValueEvidence({ fields: mail, otherText: GLASS_TEXT, ownText: '' });
    expect(m.matched).toHaveLength(2);
    expect(m.verdict).toBe('UNDECIDED');
    const both = decideByValueEvidence({ fields: [...desc, ...mail], otherText: GLASS_TEXT + ' Founded in 1999.', ownText: '' });
    expect(both.verdict).toBe('FOREIGN');
    expect(both.reason).toContain('2 distinct facts');
  });
  it('a phone in both phone columns counts once; a different second fact makes it FOREIGN', () => {
    const f = [{ id: 'ipo_details.companyPhone', value: '+91 22 6103 3456' }, { id: 'ipo_details.complianceOfficerPhone', value: '+91 22 6103 3456' }];
    expect(decideByValueEvidence({ fields: f, otherText: 'Tel +91 22 6103 3456', ownText: '' }).verdict).toBe('UNDECIDED');
    const g = [...f, { id: 'ipo_details.complianceOfficer', value: 'Sagar Lambole' }];
    expect(decideByValueEvidence({ fields: g, otherText: 'Tel +91 22 6103 3456 Sagar Lambole', ownText: '' }).verdict).toBe('FOREIGN');
  });
  it("B's text reads a phone with exactly one separator between digit groups (W4)", () => {
    const f = [{ id: 'ipo_details.complianceOfficerPhone', value: '98200 12345' }, { id: 'ipo_details.complianceOfficer', value: 'Sagar Lambole' }];
    expect(decideByValueEvidence({ fields: f, otherText: 'Rs 98200  12345 Sagar Lambole', ownText: '' }).matched).toEqual(['ipo_details.complianceOfficer']);
    expect(decideByValueEvidence({ fields: f, otherText: 'Tel 98200 12345 Sagar Lambole', ownText: '' }).verdict).toBe('FOREIGN');
    for (const p of ['(022) 2345 6789', '+91-98765-43210']) {
      const g = [{ id: 'ipo_details.companyPhone', value: p.replace(/[()]/g, '') }, { id: 'ipo_details.complianceOfficer', value: 'Sagar Lambole' }];
      expect(decideByValueEvidence({ fields: g, otherText: `${p} Sagar Lambole`, ownText: '' }).verdict).toBe('FOREIGN');
    }
  });
  it("A's own text is still read loosely: a phone with a double space or spaced hyphen there keeps the pair UNDECIDED", () => {
    const f = [{ id: 'ipo_details.companyPhone', value: '022 2345 6789' }, { id: 'ipo_details.complianceOfficer', value: 'Sagar Lambole' }, { id: 'ipo_details.complianceOfficerEmail', value: 'compliance@glasswallsystem.com' }];
    for (const own of ['Tel 022  2345 6789', 'Tel 022 - 2345 6789']) {
      const v = decideByValueEvidence({ fields: f, otherText: 'Tel 022 2345 6789 Sagar Lambole compliance@glasswallsystem.com', ownText: own });
      expect(v.verdict).toBe('UNDECIDED');
      expect(v.ownHits).toContain('ipo_details.companyPhone');
    }
  });
  it('one phone with and without its country or trunk prefix counts once; a subdomain of one mail domain counts once (P review of PR 1780)', () => {
    const ph = [{ id: 'ipo_details.companyPhone', value: '+91 22 6103 3456' }, { id: 'ipo_details.complianceOfficerPhone', value: '022 6103 3456' }];
    const p = decideByValueEvidence({ fields: ph, otherText: 'Tel +91 22 6103 3456 or 022 6103 3456', ownText: '' });
    expect(p.matched).toHaveLength(2);
    expect(p.verdict).toBe('UNDECIDED');
    const em = [{ id: 'ipo_details.companyEmail', value: 'info@glasswallsystem.com' }, { id: 'ipo_details.complianceOfficerEmail', value: 'cs@mail.glasswallsystem.com' }];
    const e = decideByValueEvidence({ fields: em, otherText: 'info@glasswallsystem.com cs@mail.glasswallsystem.com', ownText: '' });
    expect(e.matched).toHaveLength(2);
    expect(e.verdict).toBe('UNDECIDED');
  });
});

describe('decideUncertainOwner (OD-232): no provable owner, never show a value that may be another company\'s', () => {
  const undecided = (over: Partial<ReturnType<typeof decideByValueEvidence>> = {}) =>
    ({ verdict: 'UNDECIDED' as const, reason: 'no page text stored for the other IPO\'s other documents', matched: [], ownHits: [], neutral: [], ...over });
  it('FOREIGN by uncertain_owner: no text to decide, the document wrote values here, none is in this IPO\'s own documents', () => {
    expect(decideUncertainOwner({ evidence: undecided(), writtenValues: 11 })).toMatchObject({ verdict: 'FOREIGN', by: 'uncertain_owner' });
  });
  it('also when the other IPO has text but fewer than two facts match', () => {
    expect(decideUncertainOwner({ evidence: undecided({ reason: '1 distinct fact(s) of 3 distinctive values', matched: ['ipo_details.complianceOfficer'] }), writtenValues: 5 }).verdict).toBe('FOREIGN');
  });
  it('UNDECIDED (kept) when this IPO\'s own documents print one of the values: a mixed document', () => {
    expect(decideUncertainOwner({ evidence: undecided({ ownHits: ['ipo_details.complianceOfficer'] }), writtenValues: 5 }).verdict).toBe('UNDECIDED');
  });
  it('UNDECIDED when the document wrote nothing here: nothing to blank', () => {
    expect(decideUncertainOwner({ evidence: undecided(), writtenValues: 0 }).verdict).toBe('UNDECIDED');
  });
  it('a FOREIGN value_match verdict passes through unchanged', () => {
    const v = decideByValueEvidence({ fields: FIELDS, otherText: GLASS_TEXT, ownText: KANOHAR_TEXT });
    expect(decideUncertainOwner({ evidence: v, writtenValues: FIELDS.length })).toMatchObject({ verdict: 'FOREIGN', by: 'value_match' });
  });
  it('own hits are read even when the other IPO has no text (the mixed-document guard is not vacuous)', () => {
    const v = decideByValueEvidence({ fields: FIELDS, otherText: '', ownText: `${KANOHAR_TEXT} Sagar Lambole` });
    expect(v.ownHits).toContain('ipo_details.complianceOfficer');
    expect(decideUncertainOwner({ evidence: v, writtenValues: FIELDS.length }).verdict).toBe('UNDECIDED');
  });
});
