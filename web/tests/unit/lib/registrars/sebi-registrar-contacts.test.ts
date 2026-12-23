import { describe, it, expect } from 'vitest';
import { sebiRegistrarContact, isRoleMailbox, publicCompanyWebsite, SEBI_RTA_LIST_URL } from '@/lib/registrars/sebi-registrar-contacts';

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

  it('copes with an "M/s" style prefix on the stored name (Transline: "M/s Bigshare Services Private Limited")', () => {
    for (const n of ['M/s Bigshare Services Private Limited', 'M/S. Bigshare Services Pvt Ltd', 'M/s.Bigshare Services Private Limited', 'Messrs Bigshare Services Private Limited']) {
      expect(sebiRegistrarContact(n)).toMatchObject({ regNo: 'INR000001385' });
    }
  });

  it('a stripped prefix never turns one registrar into another', () => {
    expect(sebiRegistrarContact('M/s Purva Sharegistry (India) Private Limited')).toBeNull();
    expect(sebiRegistrarContact('MS Kfin Look-alike Registry')).toBeNull();
    expect(sebiRegistrarContact('M/s')).toBeNull();
  });

  it('shows an email only when it is a role mailbox, never a named officer\'s, and keeps the phone', () => {
    expect(sebiRegistrarContact('MUFG Intime India Private Limited')).toMatchObject({ email: null, phone: '+91 22 4918 6000' });
    expect(sebiRegistrarContact('Bigshare Services Pvt. Ltd.')).toMatchObject({ email: null, phone: '+91 22 6263 8200' });
    expect(sebiRegistrarContact('KFin Technologies Limited')).toMatchObject({ email: 'compliance.corp@kfintech.com' });
    expect(sebiRegistrarContact('Maashitla Securities Private Limited')).toMatchObject({ email: 'compliance@maashitla.com' });
    expect(sebiRegistrarContact('Niche Technologies Private Limited')).toMatchObject({ email: 'compliance@nichetechpl.com' });
  });

  it.each([
    ['ipo@rta.com', true], ['investor@rta.com', true], ['investor.relations@rta.com', true], ['investors_grievance@rta.com', true],
    ['mohan@rta.com', false], ['bn.ramakrishnan@rta.com', false], ['ipo.mohan@rta.com', false], ['compliance.officer.sharma@rta.com', false], ['', false],
  ])('isRoleMailbox(%s) = %s', (email, expected) => {
    expect(isRoleMailbox(email)).toBe(expected);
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
