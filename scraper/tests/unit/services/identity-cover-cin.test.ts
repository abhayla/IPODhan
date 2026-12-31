import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { issuerCinOnCover, coverNameOf } from '../../../src/services/identity-cycle';
import { proveKeys } from '@ipodhan/shared/write-path';

/** Requirement 3.4: a CIN is filed only when the cover proves it is the issuer's own; else nothing. */
const fixture = (name: string): string[] => JSON.parse(fs.readFileSync(path.join(__dirname, '../../fixtures', name), 'utf8')).page_texts.map((p: [number, string]) => p[1]);

const REGISTRAR = 'U67190MH1999PTC118368';
const MANAGER = 'U67120MH2010PTC200000';
const OWN = 'U12345MH2015PLC123456';
const HEAD = 'RED HERRING PROSPECTUS\nDated: December 1, 2026\n100% Book Built Issue';
const TAIL = 'REGISTERED OFFICE CONTACT PERSON TELEPHONE AND EMAIL WEBSITE\nAndheri East, Mumbai\nOUR PROMOTERS: A SHAH';

const SEGMENTS = [
  { segment: 'mainboard', name: 'Ferro Mainco Widgets Limited', label: 'CORPORATE IDENTITY NUMBER:' },
  { segment: 'NSE SME', name: 'Ferro Nsme Widgets Limited', label: 'CIN:' },
  { segment: 'BSE SME', name: 'Ferro Bsme Widgets Limited', label: 'Corporate Identification Number :' },
];

describe.each(SEGMENTS)('$segment cover', ({ name, label }) => {
  const upper = name.toUpperCase();
  const cover = (...lines: string[]) => [HEAD, upper, ...lines].join('\n');

  it('takes the CIN printed under the company name', () => {
    expect(issuerCinOnCover(cover(`${label} ${OWN}`, TAIL), name)).toBe(OWN);
  });

  it('reads a CIN printed with spaces inside, and never the registrar CIN lower down (X1)', () => {
    const text = cover(`${label} U12345 MH2015PLC123456`, TAIL, 'REGISTRAR TO THE OFFER', `Link Registry Services Private Limited CIN: ${REGISTRAR}`);
    expect(issuerCinOnCover(text, name)).toBe(OWN);
  });

  it('files nothing when only the lead manager CIN is printed (X2)', () => {
    expect(issuerCinOnCover(cover(TAIL, 'LEAD MANAGER', 'Big Merchant Capital Private Limited', `CIN: ${MANAGER}`), name)).toBeNull();
  });

  it('files nothing when another company stands above its CIN with no heading', () => {
    expect(issuerCinOnCover(cover(TAIL, 'Big Merchant Capital Private Limited', `CIN: ${MANAGER}`), name)).toBeNull();
    expect(issuerCinOnCover(cover('Big Merchant Capital Private Limited', `CIN: ${MANAGER}`), name)).toBeNull();
  });

  it('files nothing for a number above another company\'s title, even where this one is named as its promoter', () => {
    const text = [`CIN: ${MANAGER}`, HEAD, 'OTHER VENTURES LIMITED', TAIL, `${upper}`].join('\n');
    expect(issuerCinOnCover(text, name)).toBeNull();
  });

  it('files nothing for an unlabelled number, or when two different CINs both qualify', () => {
    expect(issuerCinOnCover(cover(OWN, TAIL), name)).toBeNull();
    expect(issuerCinOnCover(cover(`${label} ${OWN}`, `CIN: ${MANAGER}`, TAIL), name)).toBeNull();
  });

  it('files nothing on the cover of a company whose longer name contains this one', () => {
    const text = [HEAD, `NEW ${upper}`, `${label} ${MANAGER}`, TAIL].join('\n');
    expect(issuerCinOnCover(text, name)).toBeNull();
  });

  it('keeps the CIN when former names sit between the name and the number', () => {
    const text = cover(
      '(Formerly known as Ferro Trading Private Limited)',
      'Our Company was originally incorporated as ‘Ferro Infra Construct Private Limited’ as a private limited company; it was converted into a public limited company.',
      `${label} ${OWN}`, TAIL,
    );
    expect(issuerCinOnCover(text, name)).toBe(OWN);
  });
});

describe('real stored covers', () => {
  it.each([
    ['annu-prospectus-cover-pages.json', 'Annu Projects Limited', 'U45201DL2003PLC120995'],
    ['matangi-rhp-cover-page.json', 'Matangi Rubber Limited', 'U74999DL2004PLC127108'],
    ['paptech-advert-page-ocr.json', 'Paptech Corp Limited', 'U46696MH2024PLC421392'],
  ])('%s gives the issuer CIN', (file, name, cin) => {
    const pages = fixture(file);
    expect(pages.length).toBeGreaterThan(0);
    expect(issuerCinOnCover(pages[0], name)).toBe(cin);
  });

  it('a CIN printed above the name, with a page number stuck to "Limited", is the header of the cover', () => {
    const text = `CORPORATE IDENTITY NUMBER: ${OWN}\nREGISTERED AND CORPORATE\nOFFICE\nJaipur\n${HEAD}\nFERRO CABLES LIMITED2\n24`;
    expect(issuerCinOnCover(text, 'Ferro Cables Limited')).toBe(OWN);
  });
});

describe('names under 6 letters', () => {
  const cover = (printed: string) => [HEAD, printed, `CIN: ${OWN}`, TAIL].join('\n');

  it('accepts the company\'s own cover', () => {
    expect(coverNameOf(cover('OM AXE LIMITED'), 'Om Axe Limited')).toBe('Om Axe Limited');
    expect(issuerCinOnCover(cover('OM AXE LIMITED'), 'Om Axe Limited')).toBe(OWN);
  });

  it('refuses another company\'s cover, and a longer name that contains it', () => {
    for (const printed of ['ENTIRELY DIFFERENT CHEMICALS LIMITED', 'SHRI OM AXE LIMITED', 'OM AXE INFRA LIMITED']) {
      expect(coverNameOf(cover(printed), 'Om Axe Limited')).toBeNull();
      expect(issuerCinOnCover(cover(printed), 'Om Axe Limited')).toBeNull();
    }
  });

  it('leaves long names judged as before', () => {
    expect(coverNameOf(cover('SOBO FILMS HOLDING LIMITED'), 'Sobo Films Holdings Limited')).toBe('Sobo Films Holdings Limited');
  });
});

describe('3.1: CINs that differ only in the listing letter are one company (A4)', () => {
  const name = 'Foxtrot Widgets Limited';
  it('binds', () => {
    const proof = proveKeys(name, { name, cin: `L${OWN.slice(1)}` }, { name, cin: OWN }, null);
    expect(proof).toMatchObject({ verdict: 'BIND', keys: { cin: OWN } });
  });
  it('still holds two different companies', () => {
    expect(proveKeys(name, { name, cin: MANAGER }, { name, cin: OWN }, null).verdict).toBe('HOLD');
  });
});
