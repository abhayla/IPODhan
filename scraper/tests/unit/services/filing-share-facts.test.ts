/**
 * Document reading PR 3a: which share figures of "The Issue" table are saved. The cells are the real
 * reader output for three documents (tests/fixtures/issue-share-facts/cells.json).
 */
import { describe, expect, it } from 'vitest';
import cells from '../../fixtures/issue-share-facts/cells.json';
import { shareFactsFromExtraction, shareFactSwitches, SHARE_FACT_SWITCHES, type ShareFactSwitches } from '../../../src/services/filing-share-facts';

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
