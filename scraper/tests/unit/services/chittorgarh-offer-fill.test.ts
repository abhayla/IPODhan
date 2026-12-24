import { describe, it, expect } from 'vitest';
import { readChittorgarhOfferFacts, readChittorgarhFinalSubscription } from '../../../src/scrapers/chittorgarh-detail-offer.js';
import { planOfferFill, planFinalSubscription, type StoredOffer } from '../../../src/services/chittorgarh-offer-plan.js';

// The shape the live pages embed (Mehta Hitech, id 2833, read 24 Dec 2026), escaped inside a script string.
const record = (o: Record<string, unknown>) => JSON.stringify(o).slice(1, -1).replace(/"/g, '\\"');
const issuer = { address_1: 'Plot No. 3', phone: '7486902560', email: 'cs@mehtaindia.com', website: 'https://www.mehtaindia.com/' };
const leadManager = { name: 'BeeLine', website: 'https://beelinemb.com/' };
const bids = {
  bid_date: 'Dec 10, 2026 17:53',
  qib_offered: 8783783, nii_offered: 6587838, nii_offered_big: 4391892, nii_offered_small: 2195946, rii_offered: 15371621, emp_offered: 0, other_offered: 0, total_offered: 43918915, shares_offered_anchor_investor: 13175673,
  qib_shares_bid_for: 25169555, nii_shares_bid_for: 2021859, nii_shares_bid_for_big: 982555, nii_shares_bid_for_small: 1039304, rii_shares_bid_for: 5287104, emp_shares_bid_for: 0, other_shares_bid_for: 0, total_shares_bid_for: 32478518,
};
const page = (extra: Record<string, unknown> = {}) =>
  `<script>self.__x("{${record({ promoters: '<p>Shailesh Narayanchand Mehta, Sangita Mehta, Spectron Lasers LLP</p>', discount_employee: '22.00', issue_price_upper: 240, ...issuer, ...bids, ...extra })}},{${record(leadManager)}}")</script>`;

describe('readChittorgarhOfferFacts', () => {
  it('reads promoter names and the employee discount', () => {
    expect(readChittorgarhOfferFacts(page())).toEqual({
      promoters: ['Shailesh Narayanchand Mehta', 'Sangita Mehta', 'Spectron Lasers LLP'],
      employeeDiscount: 22,
    });
  });
  it('leaves a promoter list it cannot split safely blank', () => {
    expect(readChittorgarhOfferFacts(page({ promoters: '<p>Amit Shah and Ravi Shah</p>' })).promoters).toEqual([]);
    expect(readChittorgarhOfferFacts(page({ promoters: '' })).promoters).toEqual([]);
  });
  it('leaves an unprinted or implausible discount blank', () => {
    expect(readChittorgarhOfferFacts(page({ discount_employee: '' })).employeeDiscount).toBeNull();
    expect(readChittorgarhOfferFacts(page({ discount_employee: '200.00' })).employeeDiscount).toBeNull();
  });
});

describe('readChittorgarhFinalSubscription', () => {
  it('reads the closing bid book with times worked from the shares', () => {
    const r = readChittorgarhFinalSubscription(page())!;
    expect(r).toMatchObject({
      timestamp: '2026-12-10T12:23:00.000Z', totalSubscription: 1.06, sharesOffered: 30743242, totalSharesBid: 32478518,
      qibSubscription: 2.87, qibSharesOffered: 8783783, qibSharesBid: 25169555, retailSubscription: 0.34,
      bNIISubscription: 0.22, sNIISubscription: 0.47,
    });
    // A category with no shares offered was not read: null, never 0.
    expect(r.employeeSubscription).toBeUndefined();
  });
  it('reads a book with no anchor round, where the printed total is the categories', () => {
    expect(readChittorgarhFinalSubscription(page({ total_offered: 30743242, shares_offered_anchor_investor: 0 }))!.sharesOffered).toBe(30743242);
  });
  it('refuses a bid book that does not add up', () => {
    expect(readChittorgarhFinalSubscription(page({ total_shares_bid_for: 99478518 }))).toBeNull();
    expect(readChittorgarhFinalSubscription(page({ total_offered: 0 }))).toBeNull();
    expect(readChittorgarhFinalSubscription('<html></html>')).toBeNull();
  });
});

describe('planFinalSubscription', () => {
  const reading = readChittorgarhFinalSubscription(page())!;
  const base = { closeDate: '2026-12-10', today: '2026-12-24', exchangeReading: false, latest: null };
  it('fills an IPO that has no figure at all', () => {
    expect(planFinalSubscription(reading, base)).toEqual({ write: true });
  });
  it('fills the share counts behind a total that agrees', () => {
    expect(planFinalSubscription(reading, { ...base, latest: { total: 1.06, hasShares: false } }).write).toBe(true);
  });
  it('never follows an exchange reading (OD-268)', () => {
    expect(planFinalSubscription(reading, { ...base, exchangeReading: true }).write).toBe(false);
  });
  it('keeps a row that already has shares, and a total that disagrees', () => {
    expect(planFinalSubscription(reading, { ...base, latest: { total: 1.06, hasShares: true } }).write).toBe(false);
    expect(planFinalSubscription(reading, { ...base, latest: { total: 1.01, hasShares: false } })).toMatchObject({ write: false, reason: expect.stringContaining('1.01') });
  });
  it('waits for the exchange pass window and refuses a bid book from before the close', () => {
    expect(planFinalSubscription(reading, { ...base, today: '2026-12-12' }).write).toBe(false);
    expect(planFinalSubscription(reading, { ...base, closeDate: '2026-12-11' }).write).toBe(false);
  });
});

describe('planOfferFill', () => {
  const facts = readChittorgarhOfferFacts(page());
  const blank: StoredOffer = { employeeDiscount: null, promoters: [], priceUpper: 240, marks: {} };
  it('fills blanks only', () => {
    // D103: promoter names are not filled from the page.
    expect(planOfferFill(facts, blank)).toEqual({ employeeDiscount: 22 });
    expect(planOfferFill(facts, { ...blank, employeeDiscount: '20.00', promoters: ['A B'] })).toEqual({});
  });
  it('follows the page for a value it wrote itself, and not after someone else changed it', () => {
    const marks = { employeeDiscount: '20', promoters: 'Old Name' };
    expect(planOfferFill(facts, { ...blank, employeeDiscount: '20.00', promoters: ['Old Name'], marks })).toEqual({ employeeDiscount: 22, promoters: [] });
    expect(planOfferFill(facts, { ...blank, employeeDiscount: '18.00', promoters: ['Filed Name'], marks })).not.toHaveProperty('employeeDiscount');
  });
  it('refuses a discount that is not small against the price', () => {
    expect(planOfferFill(facts, { ...blank, priceUpper: 40 })).not.toHaveProperty('employeeDiscount');
  });
});

describe('promoter names the fill wrote earlier (D103)', () => {
  const facts = readChittorgarhOfferFacts(page());
  const own: StoredOffer = { employeeDiscount: null, promoters: ['Asha Mehta'], priceUpper: 240, marks: { promoters: 'Asha Mehta' } };
  it('takes back its own list, and no list a document has added to', () => {
    expect(planOfferFill(facts, own).promoters).toEqual([]);
    expect(planOfferFill(facts, { ...own, promotersDocumented: true })).not.toHaveProperty('promoters');
    expect(planOfferFill(facts, { ...own, marks: {} })).not.toHaveProperty('promoters');
  });
});
