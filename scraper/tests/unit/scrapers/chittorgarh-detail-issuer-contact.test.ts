// implements: OD-241 (spec rows 61-66, CHITTORGARH rank 2). Real page excerpt, provenance in the sibling .meta.json.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readChittorgarhIssuerContact, readChittorgarhIssuerPageName, type IssuerContactColumn } from '../../../src/scrapers/chittorgarh-detail-issuer-contact.js';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'fixtures', 'chittorgarh');
const real = readFileSync(path.join(FIXTURES, 'issuer-contact-infrax-renewable-3163.txt'), 'utf8');

const rec = (o: Record<string, string | number>) =>
  '{\\"ipo_id\\":1,' + Object.entries(o).map(([k, v]) => `\\"${k}\\":${typeof v === 'number' ? v : `\\"${v}\\"`}`).join(',') + '}';
const base = { address_1: '1 Main Road', address_2: 'Sector 5', address_3: '', pin_code: 360004, state: 'Gujarat', city: 'Rajkot', phone: '+91 7874074000', email: 'a@b.com' };

describe('readChittorgarhIssuerContact (OD-241)', () => {
  it('reads the real Infrax Renewable record, one column each, as the page prints it', () => {
    const v = (c: IssuerContactColumn) => readChittorgarhIssuerContact(real, c);
    expect(v('companyAddress')).toEqual({ value: '402-403, R K Prime 2, Mahapuja Dham Chok, 150 Feet Road, Malviyanagar' });
    expect(v('companyCity')).toEqual({ value: 'Rajkot' });
    expect(v('companyState')).toEqual({ value: 'Gujarat' });
    expect(v('companyPincode')).toEqual({ value: '360004' });
    expect(v('companyPhone')).toEqual({ value: '+91 7874074000' });
    expect(v('companyEmail')).toEqual({ value: 'investor@infraxrenewable.com' });
  });

  it('joins only the non-empty lines and strips trailing commas', () => {
    const html = rec({ ...base, address_1: '610/6th floor Park,', address_2: 'Kirol Road,', address_3: 'Vidyavihar West,' });
    expect(readChittorgarhIssuerContact(html, 'companyAddress')).toEqual({ value: '610/6th floor Park, Kirol Road, Vidyavihar West' });
    expect(readChittorgarhIssuerContact(rec(base), 'companyAddress')).toEqual({ value: '1 Main Road, Sector 5' });
  });

  it('answers absent for a blank part, a placeholder, no record or no page', () => {
    expect(readChittorgarhIssuerContact(rec({ ...base, email: '' }), 'companyEmail')).toEqual({ absent: true });
    expect(readChittorgarhIssuerContact(rec({ ...base, phone: 'N/A' }), 'companyPhone')).toEqual({ absent: true });
    expect(readChittorgarhIssuerContact('<html>no record</html>', 'companyAddress')).toEqual({ absent: true });
    expect(readChittorgarhIssuerContact('', 'companyAddress')).toEqual({ absent: true });
  });

  it('refuses a malformed value and never guesses', () => {
    expect(readChittorgarhIssuerContact(rec({ ...base, pin_code: 36000 }), 'companyPincode')).toHaveProperty('refused');
    expect(readChittorgarhIssuerContact(rec({ ...base, email: 'not-an-email' }), 'companyEmail')).toHaveProperty('refused');
    expect(readChittorgarhIssuerContact(rec({ ...base, address_1: 'x', address_2: '' }), 'companyAddress')).toHaveProperty('refused');
  });

  it('refuses a page that prints two different records, and accepts the same record repeated', () => {
    const other = rec({ ...base, city: 'Surat' });
    expect(readChittorgarhIssuerContact(rec(base) + other, 'companyCity')).toHaveProperty('refused');
    expect(readChittorgarhIssuerContact(rec(base) + rec(base), 'companyCity')).toEqual({ value: 'Rajkot' });
  });

  it('reads the page record name for the identity check, nothing when there is no record', () => {
    expect(readChittorgarhIssuerPageName(real)).toBe('Infrax Renewable Ltd.');
    expect(readChittorgarhIssuerPageName('<html></html>')).toBeNull();
  });
});
