import { describe, it, expect } from 'vitest';
import { syndicateMemberNames } from './syndicate-member-name';

/** Every input below is a member name stored and printed on a live or staging page on 25 Dec 2026. */
describe('syndicateMemberNames: only firm names come through', () => {
  it('splits names glued without a separator and drops the signature that follows (Shriram Food)', () => {
    expect(syndicateMemberNames('Anand Rathi Share & Stock Brokers Limited HDFC Securities Limited Axis Capital Limited Kotak Securities Limited. Date: December 21')).toEqual([
      'Anand Rathi Share & Stock Brokers Limited', 'HDFC Securities Limited', 'Axis Capital Limited', 'Kotak Securities Limited',
    ]);
    expect(syndicateMemberNames('2026 Company Secretary and Compliance Officer')).toEqual([]);
  });

  it.each([
    'JM Financial Date: November 12 2026 Company Secretary and Compliance Officer',
    'Anand Rathi On behalf of the Board of Directors Securities Umited',
    'On behalt of the Board of Directors',
    'ANS Pvt For TRAVELSTACK TECH LIMITED',
    'Telephone: 033 35256800 and the',
    'Motilal Oswal PUBLIC OFFERACCOUNT BANK AND SPONSOR BANK Kotak Mahindra Bank Limited',
    'All capitalisedterms used Therein and notspecifically defined shall havethe same meaning as ascribed to them in the RHP',
    'N.A.',
    'CentrumFinverseLid Dgial &BrcecheStockBroking Plivate Limited',
    'Prabhudas',
    'G Raj & Co (Constltants) Umited Date: November 28',
  ])('shows nothing for %s', (raw) => {
    expect(syndicateMemberNames(raw)).toEqual([]);
  });

  it.each([
    ['Motilal Oswal Financial Services Limited land I the select locations of the Sub-syndicate Members (as given below). SCSBs', ['Motilal Oswal Financial Services Limited']],
    ['GYR Capital Advisors Private Limited Application Forms that do not contain such details are liable to be rejected.', ['GYR Capital Advisors Private Limited']],
    ['SBICAP Securities Limited Tel +91 22 6943 2521 and Investec Capital Services (India) Private Limited Tel. + 91 2268497400; REFUND BANK: ICICI Bank Limited.', ['SBICAP Securities Limited', 'Investec Capital Services (India) Private Limited']],
    ['InCred [Money Broking Limited (Fomery knownas SouthAsian Stocks Limited. Tel: 022 684461 100 and InCred Markets Limited', ['InCred Money Broking Limited', 'InCred Markets Limited']],
    ['Choice Capital Limited and HDFC Securities Limited', ['Choice Capital Limited', 'HDFC Securities Limited']],
    ['Equirus Securities PrivateLimited', ['Equirus Securities Private Limited']],
    ['lIFL Capital Services Limited', ['IIFL Capital Services Limited']],
    ['Sd- Anhant Capital Markets Limited', ['Anhant Capital Markets Limited']],
    ['Market-Hub Stock Broking Private Limited (Telephone: 8140934000)', ['Market-Hub Stock Broking Private Limited']],
    ['Almondz Global Securities Limited. Ambit Capital Limited', ['Almondz Global Securities Limited', 'Ambit Capital Limited']],
  ])('keeps the firm and drops the rest: %s', (raw, names) => {
    expect(syndicateMemberNames(raw)).toEqual(names);
  });

  it.each([
    'Asit C. Mehta Investment Interrmediates Limited',
    'Centrum Finverse Ltd',
    'Yes Securities (India) Ltd',
    '360 ONE WAM Limited',
    '5paisa Capital Limited',
    'Anand Rathi Share And Stock Brokers Limited',
    'DB (International) Stock Brokers Ltd',
    'R K Stockholding Private Limited',
    'Eureka Stock & Share Broking Services Limited',
    'ICICI Securities',
  ])('leaves a clean name as it is: %s', (name) => {
    expect(syndicateMemberNames(name)).toEqual([name]);
  });
});

it('keeps a firm whose "Limited" OCR joined to the word before it', () => {
  expect(syndicateMemberNames('JM Financial ServicesLimited')).toEqual(['JM Financial Services Limited']);
});
