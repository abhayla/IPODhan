/**
 * E-fill-selling-shareholders / D94: the "Offer For Sale" table of real captured pages, and the decision to
 * store it: all the sellers or none, and only when they add up to the offer for sale we show.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { readChittorgarhSellers } from '../../../src/scrapers/chittorgarh-detail-sellers.js';
import { readChittorgarhIssuerPageName } from '../../../src/scrapers/chittorgarh-detail-issuer-contact.js';
import { planSellersFill, type StoredSellers } from '../../../src/services/chittorgarh-sellers-plan.js';

const page = (name: string) => readFileSync(join(__dirname, '../../fixtures/chittorgarh', `chittorgarh-${name}-sellers-2026-12-24.html`), 'utf8');
const OSWAL = readChittorgarhSellers(page('oswal-cables'));
const none = (over: Partial<StoredSellers> = {}): StoredSellers => ({ rows: [], ofsIssueInr: 1_350_000_000, ofsShares: null, ...over });

describe('readChittorgarhSellers (real pages)', () => {
  it('reads names, shares and rupees, promoter as the only type kept', () => {
    expect(OSWAL.refused).toEqual([]);
    expect(OSWAL.sellers).toHaveLength(4);
    expect(OSWAL.sellers[0]).toEqual({ name: 'Manak Chand Talera', holderType: 'PROMOTER', sharesOffered: 4933766, amountInr: 523000000 });
  });

  it('reads a table that prints rupees only', () => {
    const r = readChittorgarhSellers(page('sagar-defence-engineering'));
    expect(r.sellers.length).toBeGreaterThan(10);
    expect(r.sellers.every((s) => s.sharesOffered === null && s.amountInr! > 0)).toBe(true);
  });

  it('takes nothing from a table marked estimated', () => {
    const r = readChittorgarhSellers(page('encube-ethicals'));
    expect(r.sellers).toEqual([]);
    expect(r.refused[0]).toMatch(/estimated/);
  });

  it('takes nothing when one row names two holders: a cut list would not be the offer', () => {
    const r = readChittorgarhSellers(page('incred-holdings'));
    expect(r.sellers).toEqual([]);
    expect(r.refused[0]).toMatch(/more than one holder/);
  });

  it('takes nothing when the rows do not make the printed total', () => {
    const r = readChittorgarhSellers(page('oswal-cables').replace('1,27,36,000', '1,30,00,000'));
    expect(r.sellers).toEqual([]);
    expect(r.refused[0]).toMatch(/total/);
  });

  it('is empty, not refused, on a page with no such table', () => {
    expect(readChittorgarhSellers('<html><h1>X Ltd. IPO</h1></html>')).toEqual({ sellers: [], refused: [] });
  });
});

describe('planSellersFill', () => {
  it('fills a blank list whose rupees make the offer for sale', () => {
    expect(planSellersFill(OSWAL, none(), undefined)).toEqual({ rows: OSWAL.sellers.map((s) => ({ ...s, sharesOffered: null })), refused: null });
  });

  it('leaves it blank when the rupees make something else', () => {
    const r = planSellersFill(OSWAL, none({ ofsIssueInr: 1_500_000_000 }), undefined);
    expect(r.rows).toBeNull();
    expect(r.refused).toMatch(/do not add up/);
  });

  it('leaves it blank when the shares disagree with the stored offer-for-sale shares', () => {
    expect(planSellersFill(OSWAL, none({ ofsShares: 13_000_000 }), undefined).rows).toBeNull();
    expect(planSellersFill(OSWAL, none({ ofsShares: 12_736_000 }), undefined).rows).toHaveLength(4);
  });

  it('leaves it blank when we show no offer for sale, whatever the stored share count says', () => {
    const r = planSellersFill(OSWAL, none({ ofsIssueInr: null, ofsShares: 12_736_000 }), undefined);
    expect(r.rows).toBeNull();
    expect(r.refused).toMatch(/not known/);
  });

  const storedRows = OSWAL.sellers.map((s, i) => ({ id: `id-${i}`, name: s.name, sharesOffered: s.sharesOffered, amountInr: s.amountInr!.toFixed(2) }));

  it('never replaces a list someone else wrote', () => {
    expect(planSellersFill(OSWAL, none({ rows: [{ id: 'doc', name: 'From The Document', sharesOffered: 1, amountInr: null }] }), undefined)).toEqual({ rows: null, refused: null });
  });

  it('follows the page on its own list and writes nothing when unchanged', () => {
    const mine = 'id-0,id-1,id-2,id-3';
    // D103: the stored list carries no share count.
    const uncounted = storedRows.map((r) => ({ ...r, sharesOffered: null }));
    expect(planSellersFill(OSWAL, none({ rows: uncounted }), mine).rows).toBeNull();
    const changed = { ...OSWAL, sellers: OSWAL.sellers.map((s, i) => (i === 0 ? { ...s, name: 'Manak C. Talera' } : s)) };
    expect(planSellersFill(changed, none({ rows: storedRows }), mine).rows).toHaveLength(4);
  });
});

describe('planSellersFill takes back its own list (R-PR2171 W4)', () => {
  const rows = OSWAL.sellers.map((s, i) => ({ id: `id-${i}`, name: s.name, sharesOffered: s.sharesOffered, amountInr: s.amountInr!.toFixed(2) }));
  const mine = 'id-0,id-1,id-2,id-3';

  it('removes it when the page stops printing sellers', () => {
    expect(planSellersFill({ sellers: [], refused: [] }, none({ rows }), mine).rows).toEqual([]);
  });

  it('removes it when it no longer adds up to our offer for sale', () => {
    const r = planSellersFill(OSWAL, none({ rows, ofsIssueInr: 1_500_000_000 }), mine);
    expect(r.rows).toEqual([]);
    expect(r.refused).toMatch(/do not add up/);
  });

  it('leaves a list someone else wrote, whatever the page says', () => {
    expect(planSellersFill({ sellers: [], refused: [] }, none({ rows }), undefined).rows).toBeNull();
    expect(planSellersFill(OSWAL, none({ rows, ofsIssueInr: 1_500_000_000 }), 'id-9').rows).toBeNull();
  });
});

describe('readChittorgarhIssuerPageName', () => {
  it('decodes the "&" the page record escapes, so the identity check can match the company', () => {
    const html = String.raw`<script>x({\"company_name\":\"Vishwas Refoils \u0026 Consumer Ltd.\",\"address_1\":\"a\"})</script>`;
    expect(readChittorgarhIssuerPageName(html)).toBe('Vishwas Refoils & Consumer Ltd.');
  });
});

describe('a selling shareholder row with no amount (D103, Travelstack)', () => {
  it('stores no list, though the other rows add up', () => {
    const sellers = [
      { name: 'A', holderType: null, sharesOffered: 100, amountInr: 1_000_000 },
      { name: 'B', holderType: null, sharesOffered: 97, amountInr: 0 },
    ];
    const plan = planSellersFill({ sellers, refused: [] }, { rows: [], ofsIssueInr: 1_000_000, ofsShares: null }, undefined);
    expect(plan).toEqual({ rows: null, refused: 'selling shareholders: a row has no amount' });
  });
});

describe('selling shareholder share counts (D103, review B1)', () => {
  const sellers = [{ name: 'A', holderType: null, sharesOffered: 100, amountInr: 1_000_000 }];
  const offer = { ofsIssueInr: 1_000_000, ofsShares: 100 };
  it('stores no share count, and rewrites a count its own earlier list carried', () => {
    expect(planSellersFill({ sellers, refused: [] }, { rows: [], ...offer }, undefined).rows).toEqual([{ ...sellers[0], sharesOffered: null }]);
    const rows = [{ id: 'r1', name: 'A', sharesOffered: 100, amountInr: '1000000.00' }];
    expect(planSellersFill({ sellers, refused: [] }, { rows, ...offer }, 'r1').rows).toEqual([{ ...sellers[0], sharesOffered: null }]);
  });
});
