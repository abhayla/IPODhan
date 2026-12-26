/**
 * Document reading PR 3a: which share figures of "The Issue" table are saved. The cells are the real
 * reader output for three documents (tests/fixtures/issue-share-facts/cells.json).
 */
import { describe, expect, it } from 'vitest';
import cells from '../../fixtures/issue-share-facts/cells.json';
import { shareFactsFromExtraction, shareFactSwitches, SHARE_FACT_SWITCHES, completeShareSplit, type ShareFactSwitches } from '../../../src/services/filing-share-facts';

const ALL = Object.fromEntries(Object.keys(SHARE_FACT_SWITCHES).map((k) => [k, true])) as ShareFactSwitches;
const run = (doc: keyof typeof cells, over: Partial<Parameters<typeof shareFactsFromExtraction>[0]> = {}) =>
  shareFactsFromExtraction({
    fields: cells[doc] as never,
    docType: 'PROSPECTUS',
    context: { segment: 'MAINBOARD' },
    switches: ALL,
    today: '2026-12-23',
    ...over,
  });

describe('share facts from the offer document', () => {
  it('saves nothing while the switches are off (the default)', () => {
    const got = run('hd-fire-protect-ltd-prospectus', { switches: shareFactSwitches({}) });
    expect(got.details).toEqual({});
    expect(got.reservation).toEqual([]);
    expect(got.valuation).toEqual({});
  });

  it('saves the categories, offered shares, counts and discount of a mainboard prospectus', () => {
    const got = run('hd-fire-protect-ltd-prospectus');
    expect(got.refused).toEqual([]);
    expect(got.reservation).toContainEqual({ category: 'EMPLOYEE', shares: 71138 });
    expect(got.details).toMatchObject({ qibSharesOffered: 13106680, niiSharesOffered: 3932005, retailSharesOffered: 9174677, employeeSharesOffered: 71138, employeeDiscount: 25, sharesPreIssue: 175230000, sharesPostIssue: 175230000 });
    // The anchor portion sits inside QIB; a second column for it would be counted twice on the page.
    expect(got.details.anchorSharesOffered).toBeUndefined();
    expect(got.valuation).toMatchObject({ totalSharesAtCap: 26284500, ofsShares: 26284500 });
    expect(got.fillOnly).toContain('employeeDiscount');
  });

  it("never saves a draft's share counts, so a draft cannot replace a later or a website figure", () => {
    const got = run('hd-fire-protect-ltd-prospectus', { docType: 'DRHP' });
    expect(got.details.sharesPreIssue).toBeUndefined();
    expect(got.details.sharesPostIssue).toBeUndefined();
    expect(got.valuation).toEqual({});
  });

  it('takes no employee discount above a tenth of the price (a rupee sign read as a digit)', () => {
    const fields = { ...cells['hd-fire-protect-ltd-prospectus'], employee_discount: { value: 7170, page: 1, quote: 'DISCOUNT OF 7170 PER EQUITY SHARE', check: { passed: true } } };
    const got = run('hd-fire-protect-ltd-prospectus', { fields, context: { segment: 'MAINBOARD', priceMin: 1695, priceMax: 1785 } });
    expect(got.details.employeeDiscount).toBeUndefined();
    expect(got.refused.join(' ')).toContain('employee_discount');
  });

  it('takes a discount of a tenth of the price', () => {
    const fields = { ...cells['hd-fire-protect-ltd-prospectus'], employee_discount: { value: 170, page: 1, quote: 'DISCOUNT OF 170 PER EQUITY SHARE', check: { passed: true } } };
    const got = run('hd-fire-protect-ltd-prospectus', { fields, context: { segment: 'MAINBOARD', priceMin: 1695, priceMax: 1700 } });
    expect(got.details.employeeDiscount).toBe(170);
  });

  const advert = (page: number) => ({
    employee_discount: { value: 5, page, quote: 'A DISCOUNT OF R 5 PER EQUITY SHARE IS BEING OFFERED TO ELIGIBLE EMPLOYEES', source_text: 'OCR', check: { passed: true } },
    offer_shares_total: { value: 26400000, page, quote: '2,64,00,000', check: { passed: true } },
  });

  it('takes only the employee discount from a price band advert, read by OCR off its first page', () => {
    const got = run('hd-fire-protect-ltd-prospectus', { docType: 'PRICE_BAND_AD', fields: advert(0), context: { segment: 'MAINBOARD', priceMin: 54, priceMax: 57 } });
    expect(got.refused).toEqual([]);
    expect(got.details).toEqual({ employeeDiscount: 5 });
    expect(got.fillOnly).toContain('employeeDiscount');
    expect(got.valuation).toEqual({});
  });

  it('stores a price band advert that prints no discount as none', () => {
    const fields = { employee_discount: { value: 0, page: 0, quote: 'Employee Discount: Nil', source_text: 'OCR', check: { passed: true } } };
    const got = run('hd-fire-protect-ltd-prospectus', { docType: 'PRICE_BAND_AD', fields });
    expect(got.details).toEqual({ employeeDiscount: 0 });
  });

  it('saves the market maker portion of an SME issue, and keeps it in the reservation', () => {
    const got = run('paptech-corp-ltd-rhp', { docType: 'RHP', context: { segment: 'SME' } });
    expect(got.details.marketMakerShares).toBe(204000);
    expect(got.reservation).toContainEqual({ category: 'MARKET_MAKER', shares: 204000 });
    expect(got.details.sharesPostIssue).toBe(14095899);
  });

  it('saves the two categories of a fixed-price issue, which has no institutional one', () => {
    const got = run('maharaja-polyfab-prospectus', { context: { segment: 'SME' } });
    expect(got.refused).toEqual([]);
    expect(got.details).toMatchObject({ retailSharesOffered: 2560000, niiSharesOffered: 2547200 });
    expect(got.details.qibSharesOffered).toBeUndefined();
    expect(got.reservation).toContainEqual({ category: 'MARKET_MAKER', shares: 544000 });
  });

  it('refuses a two-way split that has no offer total to add up to', () => {
    const bad = JSON.parse(JSON.stringify(cells['maharaja-polyfab-prospectus']));
    delete bad.offer_shares_total;
    const got = run('maharaja-polyfab-prospectus', { fields: bad, context: { segment: 'SME' } });
    expect(got.reservation).toEqual([]);
  });

  it('refuses a reservation whose categories do not add to the offer', () => {
    const bad = JSON.parse(JSON.stringify(cells['paptech-corp-ltd-rhp']));
    bad.rsv_qib.value = 379000;
    bad.rsv_qib.quote = 'Not more than 3,79,000 Equity Shares';
    const got = run('paptech-corp-ltd-rhp', { fields: bad, context: { segment: 'SME' } });
    expect(got.reservation).toEqual([]);
    expect(got.details.qibSharesOffered).toBeUndefined();
    expect(got.refused.join()).toContain('reservation');
  });

  it('refuses a market maker figure on a mainboard issue', () => {
    const got = run('paptech-corp-ltd-rhp');
    expect(got.details.marketMakerShares).toBeUndefined();
    expect(got.refused.join()).toContain('market_maker_shares');
  });

  it('takes the printed net offer from a final document and never from a draft', () => {
    const fields = JSON.parse(JSON.stringify(cells['paptech-corp-ltd-rhp']));
    fields.net_offer_shares = { ...fields.offer_shares_total };
    expect(run('paptech-corp-ltd-rhp', { fields }).details.netOfferShares).toBe(fields.offer_shares_total.value);
    expect(run('paptech-corp-ltd-rhp', { fields, docType: 'DRHP' }).details.netOfferShares).toBeUndefined();
    fields.net_offer_shares.value = fields.offer_shares_total.value + 1;
    expect(run('paptech-corp-ltd-rhp', { fields }).details.netOfferShares).toBeUndefined();
  });

  it('refuses post-issue shares that are not pre plus fresh', () => {
    // HD Fire is an offer for sale only, so the count after the issue cannot differ from before.
    const bad = JSON.parse(JSON.stringify(cells['hd-fire-protect-ltd-prospectus']));
    bad.shares_post_issue = { ...bad.shares_post_issue, value: 175000000, quote: '175,000,000' };
    const got = run('hd-fire-protect-ltd-prospectus', { fields: bad });
    expect(got.details.sharesPostIssue).toBeUndefined();
    expect(got.details.sharesPreIssue).toBe(175230000);
  });

  it('never uses a figure read off a scanned page', () => {
    const scanned = Object.fromEntries(Object.entries(cells['paptech-corp-ltd-rhp']).map(([k, c]) => [k, { ...c, source_text: 'OCR' }]));
    const got = run('paptech-corp-ltd-rhp', { fields: scanned as never, context: { segment: 'SME' } });
    expect(got.details).toEqual({});
    expect(got.reservation).toEqual([]);
  });

  it('reads nothing from a price band advertisement', () => {
    expect(run('paptech-corp-ltd-rhp', { docType: 'PRICE_BAND_AD' }).details).toEqual({});
  });
});

describe('completing the fresh, sold and total share counts (D105, row E-share-counts-live)', () => {
  const stated = (value: number) => ({ value, page: 1, check: { passed: true, name: 'offer_for_sale_sentence_read' } });
  const none = { value: null, check: { passed: true, name: 'not_extractable', detail: 'no_offer_for_sale' } };
  const complete = (valuation: Record<string, unknown>, fields: Record<string, unknown> = {}) => {
    completeShareSplit(valuation, fields as never);
    return valuation;
  };

  it('takes the offer-for-sale count a cover sentence states, and the fresh part as the total less it', () => {
    expect(complete({ totalSharesAtCap: 3745000 }, { ofs_stated_shares: stated(2515000) })).toEqual({ totalSharesAtCap: 3745000, ofsShares: 2515000, freshSharesAtCap: 1230000 });
    expect(complete({}, { ofs_stated_shares: stated(12736000) })).toEqual({ ofsShares: 12736000 });
  });

  it('answers none, with the whole offer fresh, when the filing states there is no offer for sale', () => {
    expect(complete({ totalSharesAtCap: 6002400 }, { selling_shareholders: none })).toEqual({ totalSharesAtCap: 6002400, ofsShares: 0, freshSharesAtCap: 6002400 });
  });

  it('never answers none against a read offer for sale, in shares or rupees', () => {
    expect(complete({ totalSharesAtCap: 5000000, ofsShares: 1500000 }, { selling_shareholders: none })).toEqual({ totalSharesAtCap: 5000000, ofsShares: 1500000, freshSharesAtCap: 3500000 });
    expect(complete({ totalSharesAtCap: 5000000 }, { selling_shareholders: none, ofs_stated_shares: stated(1500000) })).toMatchObject({ ofsShares: 1500000 });
    expect(complete({ totalSharesAtCap: 5000000 }, { selling_shareholders: none, ofs_stated_amount_rupees: stated(100000000) })).toEqual({ totalSharesAtCap: 5000000 });
    const valuation: Record<string, unknown> = { totalSharesAtCap: 5000000 };
    completeShareSplit(valuation, { selling_shareholders: none } as never, 100000000);
    expect(valuation).toEqual({ totalSharesAtCap: 5000000 });
  });

  it('takes nothing from a scanned page', () => {
    expect(complete({ totalSharesAtCap: 5000000 }, { ofs_stated_shares: { ...stated(1500000), source_text: 'OCR' } })).toEqual({ totalSharesAtCap: 5000000 });
    expect(complete({ totalSharesAtCap: 5000000 }, { selling_shareholders: { ...none, source_text: 'OCR' } })).toEqual({ totalSharesAtCap: 5000000 });
  });

  it('takes nothing from a total read off a scanned page', () => {
    const scan = { value: 100000, source_text: 'OCR', check: { passed: true } };
    expect(complete({ totalSharesAtCap: 100000, ofsShares: 40000 }, { total_offer_shares_at_cap: scan })).toEqual({ totalSharesAtCap: 100000, ofsShares: 40000 });
  });

  it('never replaces a read count, and writes nothing that does not add up', () => {
    expect(complete({ totalSharesAtCap: 100000, ofsShares: 40000 }, { ofs_stated_shares: stated(90000) })).toEqual({ totalSharesAtCap: 100000, ofsShares: 40000, freshSharesAtCap: 60000 });
    expect(complete({ totalSharesAtCap: 100000 }, { ofs_stated_shares: stated(200000) })).toEqual({ totalSharesAtCap: 100000 });
    expect(complete({ totalSharesAtCap: 100000, freshSharesAtCap: 60000 })).toEqual({ totalSharesAtCap: 100000, freshSharesAtCap: 60000, ofsShares: 40000 });
    expect(complete({ freshSharesAtCap: 60000, ofsShares: 40000 })).toEqual({ freshSharesAtCap: 60000, ofsShares: 40000, totalSharesAtCap: 100000 });
  });
});
