import { describe, it, expect } from 'vitest';
import { sebiRegistrarContact, publicCompanyWebsite, SEBI_RTA_LIST_URL } from '@/lib/registrars/sebi-registrar-contacts';

// Names are the ones the open and upcoming IPOs carry on 23 Dec 2026; contacts are SEBI's list rows.
describe('sebiRegistrarContact', () => {
  it.each([
    ['MUFG Intime India Private Limited', 'INR000004058', '+91 22 4918 6000'],
    ['Link Intime India Pvt Ltd', 'INR000004058', '+91 22 4918 6000'],
    ['Bigshare Services Pvt. Ltd.', 'INR000001385', '+91 22 6263 8200'],
    ['KFin Technologies Limited', 'INR000000221', '+91 22 4962 0337'],
    ['Maashitla Securities Private Limited', 'INR000004370', '+91 11 4512 1795'],
  ])('%s -> SEBI row %s', (name, regNo, phone) => {
    expect(sebiRegistrarContact(name)).toMatchObject({ regNo, phone });
  });

  it('gives a phone without an email where SEBI prints none (Skyline)', () => {
    const c = sebiRegistrarContact('Skyline Financial Services Private Limited');
    expect(c).toMatchObject({ phone: '011 3085 7557', email: null });
  });

  it('stays blank where SEBI prints neither (Purva, Integrated), and for unknown or empty names', () => {
    for (const n of ['Purva Sharegistry (India) Private Limited', 'Integrated Registry Management Services Private Limited', 'Some New RTA', '', null]) {
      expect(sebiRegistrarContact(n)).toBeNull();
    }
  });

  it('points at the official list', () => {
    expect(SEBI_RTA_LIST_URL).toMatch(/^https:\/\/www\.sebi\.gov\.in\//);
  });
});

describe('publicCompanyWebsite', () => {
  it('returns the https link and a readable host', () => {
    expect(publicCompanyWebsite('https://www.sagardefence.com')).toEqual({ href: 'https://www.sagardefence.com/', label: 'sagardefence.com' });
    expect(publicCompanyWebsite('www.acme.in/')).toEqual({ href: 'https://www.acme.in/', label: 'acme.in' });
  });

  it('refuses a missing value, a non-web scheme and a third-party site that is not the company', () => {
    for (const v of [null, '', '   ', 'NA', 'javascript:alert(1)', 'mailto:a@b.com', 'https://www.chittorgarh.com/ipo/x', 'https://www.bseindia.com/x']) {
      expect(publicCompanyWebsite(v)).toBeNull();
    }
  });
});
