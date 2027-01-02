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

describe('4.4: a share set that does not give the rupee issue size is not saved in part', () => {
  // The paptech counts add up among themselves; only the rupee size can tell that they are wrong.
  const total = (cells['paptech-corp-ltd-rhp'] as unknown as { offer_shares_total: { value: number } }).offer_shares_total.value;
  const at = (issueSizeInr: number) =>
    run('paptech-corp-ltd-rhp', { docType: 'RHP', context: { segment: 'SME', priceMax: 100, lotSize: 1200, issueSizeInr } });

  it('saves the set when the counts give the rupee size', () => {
    const got = at(total * 100);
    expect(got.reservation).toContainEqual({ category: 'MARKET_MAKER', shares: 204000 });
    expect(got.details.marketMakerShares).toBe(204000);
    expect(got.details.qibSharesOffered).toBeDefined();
  });

  it('saves no category, offered column or market maker count when the issue was resized', () => {
    const got = at(Math.round(total * 100 * 1.25));
    expect(got.reservation).toEqual([]);
    expect(got.details.marketMakerShares).toBeUndefined();
    expect(got.details.qibSharesOffered).toBeUndefined();
    expect(got.details.retailSharesOffered).toBeUndefined();
    expect(got.valuation).toEqual({});
    expect(got.refused.join()).toContain('do not give the issue size');
    // The counts outside the set are judged on their own.
    expect(got.details.sharesPostIssue).toBe(14095899);
  });

  it('keeps a mainboard set whose size is lower by the employee discount', () => {
    const got = run('hd-fire-protect-ltd-prospectus', {
      context: { segment: 'MAINBOARD', priceMax: 300, lotSize: 50, issueSizeInr: 26284500 * 300 - 71138 * 25 },
    });
    expect(got.details).toMatchObject({ qibSharesOffered: 13106680, employeeSharesOffered: 71138 });
    expect(got.reservation).toContainEqual({ category: 'EMPLOYEE', shares: 71138 });
  });
});
