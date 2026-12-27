/**
 * One name check for every name field (write-path-spec "One name check", section 10 case 7; ruling W6).
 * Every list and single-name door below is the live function.
 */
import { describe, expect, it } from 'vitest';
import { nameFieldRefusal, nameListOrNull, nameOrNull } from '@ipodhan/shared/utils/name-check';
import { personNameShown } from '@ipodhan/shared/utils/person-name';
import { sanitizeIpoWriteFields, sanitizeLeadManagers, sanitizeRegistrar, withCheckedNames } from '../../../src/utils/validators.js';
import { marketMakerNameFromExtraction } from '../../../src/services/filing-market-maker-name.js';
import { coverLeadManagers, coverRegistrar } from '../../../src/services/filing-persister.js';

const BAD = [
  '022-2262 1234', '+91 22 6630 3030', 'and', '&', 'info@example.com', 'E-mail: ipo@example.com',
  'INM000012345', '022-22621234/35', 'Tel 022 2262 1234', 'www.example.com', 'https://example.com/ipo', 'example.co.in', '12345', 'N.A.', 'Not Applicable',
  'Registrar to the Issue', 'Advisors Private Limited', '-',
];
const GOOD = [
  '360 ONE WAM Limited', 'Bigshare', 'J. M. Financial Limited', '3P Capital Advisors Limited', 'BNP Paribas',
  'Link Intime India Private Limited', 'A. K. Sharma', 'President of India', 'Matrimony.com Limited',
  'Nuvama Wealth Management Limited (formerly known as Edelweiss Securities Limited)',
];
// Investor names as the live anchor tables print them on 27 Dec 2026 (carlsberg-india, sagar-defence-engineering).
const LIVE_INVESTORS = [
  'AXIS MAX LIFE INSURANCE LIMITED A/C ULGF00117/04/06GRATGROWTH104 1',
  'AXIS MAX LIFE INSURANCE LIMITED A/C - ULIF01311/02/08LIFEHIGHGR104 - HIGH GROWTH FUND',
  'THE MASTER TRUST BANK OF JAPAN LTD. AS TRUSTEE OF HONDA PENSION FUND MUTB400038099',
];
const FIRM = 'Quillon Capital Advisors Limited';
const field = (value: string) => ({ value, check: { passed: true }, page: 3, quote: value, source_text: 'TEXT' });
const reading = (fields: Record<string, unknown>) =>
  ({ doc_type: 'RHP', fields: Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, { value: v, check: { passed: true }, page: 1, quote: 'q' }])) }) as never;

describe.each(BAD)('%j cannot be a name', (bad) => {
  it('fails the whole list it came in, at every list door', () => {
    expect(nameListOrNull([FIRM, bad])).toBeNull();
    expect(sanitizeLeadManagers([FIRM, bad])).toBeNull();
    expect(coverLeadManagers(reading({ lead_managers: [FIRM, bad] }))).toBeNull();
  });

  it('is not saved by any single-name door', () => {
    expect(nameOrNull(bad)).toBeNull();
    expect(sanitizeRegistrar(bad)).toBeNull();
    expect(coverRegistrar(reading({ registrar_name: bad }))).toBeNull();
    expect(marketMakerNameFromExtraction({ market_maker_name: field(bad) }, 'RHP', 'SME')).toBeNull();
    expect(personNameShown(bad)).toBeNull();
    expect(nameFieldRefusal('ipos', 'registrar', bad)).toContain('not a name');
  });

  it('makes no claim, so the next source wins and a stored value stays', () => {
    expect(withCheckedNames({ registrar: bad, leadManagers: [bad] })).toEqual({});
    expect(sanitizeIpoWriteFields({ registrar: bad, leadManagers: [FIRM, bad] })).toEqual({});
  });
});

describe.each(GOOD)('%j passes', (good) => {
  it('is kept by the list and single-name doors', () => {
    expect(sanitizeLeadManagers([FIRM, good])).toEqual([FIRM, good]);
    expect(coverLeadManagers(reading({ lead_managers: [good] }))).toEqual([good]);
    expect(nameOrNull(good)).toBe(good);
    expect(nameFieldRefusal('ipos', 'leadManagers', [good])).toBeNull();
  });
});

describe('name check edges', () => {
  it('keeps an investor name that prints a fund code inside it', () => {
    expect(nameListOrNull(LIVE_INVESTORS)).toEqual(LIVE_INVESTORS);
  });
  it('judges the column name the field plan uses, not only the property name', () => {
    for (const [table, column] of [['ipos', 'lead_managers'], ['ipo_details', 'compliance_officer'], ['ipo_details', 'market_maker_name']]) {
      expect(nameFieldRefusal(table, column, ['and'])).toContain('not a name');
    }
  });
  it('keeps a numbered company and an alias written with @', () => {
    expect(nameListOrNull(['2726247 Ontario Inc.', 'Mohan Lal @ Mohan'])).toHaveLength(2);
  });
  it('judges only name columns', () => {
    expect(nameFieldRefusal('ipos', 'companyWebsite', 'www.example.com')).toBeNull();
  });
  it('ignores a blank entry and keeps an explicit clear', () => {
    expect(nameListOrNull(['', FIRM])).toEqual([FIRM]);
    expect(withCheckedNames({ registrar: null })).toEqual({ registrar: null });
  });
});
