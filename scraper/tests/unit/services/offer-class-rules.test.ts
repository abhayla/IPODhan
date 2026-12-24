import { describe, it, expect } from 'vitest';
import { isNotCompanyWebsite } from '../../../src/services/company-website-rule.js';
import { compareNameLists } from '../../../src/services/promoter-list-rule.js';

// Stored values read from ipodhan.com on 24 Dec 2026.
const LMS = ['ARYAMAN FINANCIAL SERVICES LIMITED', 'Erudore Capital Pvt.Ltd.', 'Narnolia Financial Services Limited', 'Share India Capital Services Private Limited', 'JM Financial Limited'];

describe('isNotCompanyWebsite', () => {
  it('refuses a lead manager domain and address text read as a domain', () => {
    expect(isNotCompanyWebsite('https://www.afsl.co.in', 'Paptech Corp Ltd', LMS)).toBe(true);
    expect(isNotCompanyWebsite('https://www.erudorecapital.com', 'Shree Siddhivinayak Greentech Industries Ltd', LMS)).toBe(true);
    expect(isNotCompanyWebsite('https://www.narnolia.com', 'Exim Routes Limited', LMS)).toBe(true);
    expect(isNotCompanyWebsite('https://www.shareindia.com', 'Pooja Logistics Ltd', LMS)).toBe(true);
    expect(isNotCompanyWebsite('https://h.no', 'Logiciel Solutions Ltd', LMS)).toBe(true);
  });
  it('keeps a company site, including a brand domain and one sharing a lead manager word', () => {
    expect(isNotCompanyWebsite('https://www.kissht.com', 'OnEMI Technology Solutions Ltd', LMS)).toBe(false);
    expect(isNotCompanyWebsite('https://www.jmflooring.in', 'JM Flooring Limited', LMS)).toBe(false);
    expect(isNotCompanyWebsite('https://www.ajpack.net', 'A J Packaging Ltd', LMS)).toBe(false);
  });
});

describe('compareNameLists', () => {
  it('completes a cut or short list only when every held name is in the fuller one', () => {
    expect(compareNameLists(['Sangita Mehta', 'Spectron'], ['Sangita Mehta', 'Spectron Lasers LLP'])).toBe('completes');
    expect(compareNameLists(['Vaibhav Vallabhbhai Viradiya'], ['Hasmukhbhai Viradiya', 'Vaibhav Vallabhbhai Viradiya'])).toBe('completes');
    expect(compareNameLists(['Mr. Chandrakant'], ['Chandrakant Ramswaroop Mishra'])).toBe('completes');
  });
  it('leaves a list with a mangled or missing name alone', () => {
    expect(compareNameLists(['Mr. Gaurav Chordiaand Ms. Kirti'], ['Gaurav Chordia', 'Kirti'])).toBe('differs');
    expect(compareNameLists(['A Patel', 'B Shah'], ['A Patel'])).toBe('differs');
    expect(compareNameLists(['Vandana Rubber', 'Chemicals Private'], ['Vandana Rubber & Chemicals Pvt.Ltd.'])).toBe('differs');
  });
  it('gains nothing from the same names written differently', () => {
    expect(compareNameLists(['Mr. Sangita Shailesh Mehta'], ['Sangita Mehta'])).toBe('differs');
    expect(compareNameLists(['Mrs. Sangita Mehta'], ['Sangita Shailesh Mehta'])).toBe('same');
  });
});
