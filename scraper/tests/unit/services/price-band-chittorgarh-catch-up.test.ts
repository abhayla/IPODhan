import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PRICE_BAND_CATCH_UP_TOOL,
  collectListPriceByPageId,
  decidePriceBandCatchUp,
  extractPriceBandFromDetailHtml,
  isCollapsedBookBuiltBand,
  isPriceBandCandidate,
  priceBandNeedRank,
  type ExchangeAnswer,
  type PriceBandInput,
  type PriceFieldInput,
} from '../../../src/services/price-band-chittorgarh-catch-up.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const page = (name: string) => fs.readFileSync(path.join(here, '../../fixtures/chittorgarh/price-band', `${name}.html`), 'utf8');

const own = (stored: number | null, over: Partial<PriceFieldInput> = {}): PriceFieldInput => ({
  stored, source: stored === null ? null : 'CHITTORGARH', lineage: null, held: false, witnesses: null, ...over,
});
const input = (over: Partial<PriceBandInput>): PriceBandInput => ({
  hasPageId: true, issueType: 'BOOK_BUILDING', listPrice: 239, faceValue: 10, min: own(227), max: own(227),
  page: { kind: 'BAND', min: 227, max: 239 }, ...over,
});
// OD-218: an exchange-owned end is kept when the owning exchange cannot be read (before this, it was always kept).
const NO_READ: ExchangeAnswer = { status: 'unavailable', cause: 'test: exchange not readable' };
const verdicts = (i: PriceBandInput) => decidePriceBandCatchUp(i).map((d) => `${d.field}:${d.verdict}:${d.reference}`);

describe('extractPriceBandFromDetailHtml (real pages captured 2026-12-13)', () => {
  it('reads the band of a book-built issue', () => {
    expect(extractPriceBandFromDetailHtml(page('admach-systems-ltd'))).toEqual({ kind: 'BAND', min: 227, max: 239 });
  });
  it('reads the band, not the lower final issue price, when the issue priced below the cap', () => {
    expect(extractPriceBandFromDetailHtml(page('dove-soft-ltd'))).toEqual({ kind: 'BAND', min: 104, max: 111 });
  });
  it('reads the one price of a fixed-price issue, which prints no band row', () => {
    expect(extractPriceBandFromDetailHtml(page('ajwa-projects-ltd'))).toEqual({ kind: 'SINGLE', price: 203 });
  });
  it('never reads a number from another row, a range as one price, or an unreadable band row', () => {
    const row = (label: string, cell: string) => `<tr><td><a href="#">${label}</a></td><td class="text-end"><span>${cell}</span></td></tr>`;
    const face = row('Face Value', '₹10 per share');
    expect(extractPriceBandFromDetailHtml(row('Issue Price', '') + face)).toBeNull();
    expect(extractPriceBandFromDetailHtml(row('Issue Price', '₹95 to ₹100 per share'))).toBeNull();
    expect(extractPriceBandFromDetailHtml(row('Price Band', '') + row('Issue Price', '₹203 per share'))).toBeNull();
    expect(extractPriceBandFromDetailHtml(row('Price Band', '₹95 to ₹100 per share'))).toEqual({ kind: 'BAND', min: 95, max: 100 });
    expect(extractPriceBandFromDetailHtml(row('Issue Price', '₹<!-- -->203<!-- --> <!-- -->per share'))).toEqual({ kind: 'SINGLE', price: 203 });
  });
  it('answers null for a page with neither row, and never reads the face value as a price', () => {
    expect(extractPriceBandFromDetailHtml('<a>Face Value</a></span></td><td>₹10 per share</td>')).toBeNull();
    expect(extractPriceBandFromDetailHtml('')).toBeNull();
  });
});

describe('decidePriceBandCatchUp (OD-184)', () => {
  it("replaces Chittorgarh's own collapsed band: floor kept, cap corrected", () => {
    expect(verdicts(input({}))).toEqual(['priceRangeMin:NOOP_SAME:227', 'priceRangeMax:WRITE:239']);
  });
  it('fills both blank ends of a fixed-price issue from its one price', () => {
    expect(verdicts(input({ issueType: 'FIXED_PRICE', listPrice: 203, min: own(null), max: own(null), page: { kind: 'SINGLE', price: 203 } })))
      .toEqual(['priceRangeMin:FILL:203', 'priceRangeMax:FILL:203']);
  });
  it('never writes one price as the band of an issue not stored as fixed-price', () => {
    for (const issueType of ['BOOK_BUILDING', null]) {
      expect(verdicts(input({ issueType, min: own(null), max: own(null), page: { kind: 'SINGLE', price: 203 } })))
        .toEqual(['priceRangeMin:SINGLE_PRICE_BOOK_BUILT:null', 'priceRangeMax:SINGLE_PRICE_BOOK_BUILT:null']);
    }
  });
  it('keeps a stored cap that already equals the page cap when the list prints a lower final price', () => {
    expect(verdicts(input({ listPrice: 103, min: own(104), max: own(111), page: { kind: 'BAND', min: 104, max: 111 } })))
      .toEqual(['priceRangeMin:NOOP_SAME:104', 'priceRangeMax:NOOP_SAME:111']);
  });
  it('keeps every value that is not Chittorgarh\'s alone', () => {
    const cases: Array<[Partial<PriceFieldInput>, string]> = [
      [{ source: 'ADMIN' }, 'KEEP_ADMIN'],
      [{ source: 'DRHP' }, 'KEEP_DOCUMENT'],
      [{ source: 'BSE', exchange: NO_READ }, 'KEEP_EXCHANGE'],
      [{ source: 'NSE', exchange: NO_READ }, 'KEEP_EXCHANGE'],
      [{ source: 'MONEYCONTROL' }, 'KEEP_OTHER_SOURCE'],
      [{ source: null }, 'KEEP_UNTRACKED'],
      [{ held: true }, 'KEEP_HELD'],
      [{ witnesses: [{ source: 'BSE', value: 235, outcome: 'ANSWERED' }] }, 'KEEP_CREDIBLE_WITNESS'],
      [{ witnesses: [{ source: 'DOC', value: 235, outcome: 'SUPPLIED', docType: 'RHP' }] }, 'KEEP_CREDIBLE_WITNESS'],
      [{ lineage: { tool: PRICE_BAND_CATCH_UP_TOOL } }, 'ALREADY_CAUGHT_UP'],
    ];
    // A stored band with two different ends (227 to 235): the owner of each end decides. A band stored
    // as one price is OD-197's case and is tested below.
    for (const [over, verdict] of cases) {
      expect(decidePriceBandCatchUp(input({ max: own(235, over) }))[1].verdict, verdict).toBe(verdict);
    }
  });
  it('a witness that answered nothing is not a credible witness', () => {
    const witnesses = [{ source: 'BSE', value: null, outcome: 'NOT_AVAILABLE_YET' }, { source: 'DOC', value: null }];
    expect(decidePriceBandCatchUp(input({ max: own(227, { witnesses }) }))[1].verdict).toBe('WRITE');
  });
  it('a blank is not filled when an admin owns it or a credible source stated another price', () => {
    const fixed = { issueType: 'FIXED_PRICE', listPrice: 203, page: { kind: 'SINGLE', price: 203 } as const };
    expect(decidePriceBandCatchUp(input({ ...fixed, min: own(203), max: own(null, { source: 'ADMIN' }) }))[1].verdict).toBe('KEEP_ADMIN');
    const other = [{ source: 'DOC', value: 250 }];
    expect(decidePriceBandCatchUp(input({ ...fixed, min: own(203), max: own(null, { witnesses: other }) }))[1].verdict).toBe('KEEP_CREDIBLE_WITNESS');
    const agreeing = [{ source: 'BSE', value: '203' }];
    expect(decidePriceBandCatchUp(input({ ...fixed, min: own(203), max: own(null, { witnesses: agreeing }) }))[1].verdict).toBe('FILL');
  });
  it('a held blank end is not filled, and the other end is then not written alone', () => {
    const out = decidePriceBandCatchUp(input({ min: own(null, { held: true }), max: own(null) }));
    expect(out.map((d) => d.verdict)).toEqual(['KEEP_HELD', 'REVIEW_IMPLAUSIBLE']);
  });
  it('refuses a write that would leave the floor above a kept cap', () => {
    const out = decidePriceBandCatchUp(input({ min: own(100), max: own(110, { source: 'BSE', exchange: NO_READ }), page: { kind: 'BAND', min: 120, max: 126 }, listPrice: 126 }));
    expect(out.map((d) => d.verdict)).toEqual(['REVIEW_IMPLAUSIBLE', 'KEEP_EXCHANGE']);
  });
  it('leaves an implausible page band for review', () => {
    const bad: Array<Partial<PriceBandInput>> = [
      { page: { kind: 'BAND', min: 239, max: 227 } },
      { page: { kind: 'BAND', min: 100, max: 121 } },
      { page: { kind: 'BAND', min: 5, max: 6 }, faceValue: 10 },
      { page: { kind: 'BAND', min: 100.5, max: 105 } },
      { issueType: 'FIXED_PRICE', page: { kind: 'BAND', min: 227, max: 239 } },
      { min: own(20), max: own(20), page: { kind: 'BAND', min: 227, max: 239 } },
    ];
    for (const over of bad) {
      const out = decidePriceBandCatchUp(input(over));
      expect(out.some((d) => d.verdict === 'WRITE' || d.verdict === 'FILL'), JSON.stringify(over)).toBe(false);
      expect(out.some((d) => d.verdict === 'REVIEW_IMPLAUSIBLE'), JSON.stringify(over)).toBe(true);
    }
  });
  it('concludes nothing from a missing page id, a duplicate, a failed read or an empty page', () => {
    expect(verdicts(input({ hasPageId: false }))[0]).toBe('priceRangeMin:NO_PAGE_ID:null');
    expect(verdicts(input({ duplicatePageId: true }))[0]).toBe('priceRangeMin:DUPLICATE_PAGE_ID:null');
    expect(verdicts(input({ page: 'FETCH_FAILED' }))[1]).toBe('priceRangeMax:FETCH_FAILED:null');
    expect(verdicts(input({ page: undefined }))[1]).toBe('priceRangeMax:FETCH_FAILED:null');
    expect(verdicts(input({ page: null }))[1]).toBe('priceRangeMax:NO_BAND_ON_PAGE:null');
  });
});

describe('isPriceBandCandidate', () => {
  const c = (over: Partial<PriceBandInput>) => isPriceBandCandidate(input(over));
  it('reads the page only where something is blank, collapsed or disagrees with the list', () => {
    expect(c({ min: own(null), max: own(null) })).toBe(true);
    expect(c({ min: own(227), max: own(227), listPrice: 227 })).toBe(true);
    expect(c({ min: own(227), max: own(230), listPrice: 239 })).toBe(true);
    expect(c({ min: own(227), max: own(239), listPrice: 239 })).toBe(false);
    expect(c({ min: own(227), max: own(239), listPrice: 233 })).toBe(false);
    expect(c({ min: own(227), max: own(239), listPrice: null })).toBe(false);
    expect(c({ issueType: 'FIXED_PRICE', min: own(203), max: own(203), listPrice: 203 })).toBe(false);
  });
});

describe('collectListPriceByPageId', () => {
  const pageIdOf = (href: string | undefined) => /\/(\d+)\/?$/.exec(href ?? '')?.[1] ?? null;
  const row = (id: string, price: string) => ({ Company: `<a href="/ipo/x-ipo/${id}/">X IPO</a>`, 'Issue Price (Rs.)': price });
  it('takes the last price of a cell and gives null when two rows of one page disagree', () => {
    const m = collectListPriceByPageId([row('1', '239.00'), row('2', '120.00 to 125.00'), row('3', '50.00'), row('3', '55.00'), row('4', '')], pageIdOf);
    expect([m.get('1'), m.get('2'), m.get('3'), m.get('4')]).toEqual([239, 125, null, null]);
  });
});

describe('daily job inputs (OD-187)', () => {
  const page: PriceBandInput['page'] = { kind: 'BAND', min: 227, max: 239 };
  it('recorrect lets a Chittorgarh figure the one-time tool already corrected be corrected again; the tool still freezes', () => {
    const lineage = { tool: 'repair-price-band-from-chittorgarh-detail' };
    const base = { page, min: own(227), max: own(230, { lineage }) };
    expect(decidePriceBandCatchUp(input(base))[1].verdict).toBe('ALREADY_CAUGHT_UP');
    expect(decidePriceBandCatchUp(input({ ...base, recorrect: true }))[1].verdict).toBe('WRITE');
  });
  it('recorrect never lets a website replace an exchange value', () => {
    const d = decidePriceBandCatchUp(input({ page, recorrect: true, min: own(227, { source: 'NSE', exchange: NO_READ }), max: own(230, { source: 'NSE', exchange: NO_READ }) }));
    expect(d.map((x) => x.verdict)).toEqual(['NOOP_SAME', 'KEEP_EXCHANGE']);
  });
  it('a written end beside a kept end that disagrees with the page goes to review (no mixed band)', () => {
    const d = decidePriceBandCatchUp(input({ page: { kind: 'BAND', min: 100, max: 110 }, min: own(105, { source: 'BSE', exchange: NO_READ }), max: own(108) }));
    expect(d.map((x) => x.verdict)).toEqual(['KEEP_EXCHANGE', 'REVIEW_IMPLAUSIBLE']);
  });
  it('orders blanks before collapsed bands before list mismatches', () => {
    expect(priceBandNeedRank(input({ min: own(null), max: own(null) }))).toBe(0);
    expect(priceBandNeedRank(input({ min: own(227), max: own(227) }))).toBe(1);
    expect(priceBandNeedRank(input({ min: own(227), max: own(230), listPrice: 239 }))).toBe(2);
  });
});

describe('OD-197: a book-built band stored as one price is restored from the page band (A35)', () => {
  const doc = (stored: number, over: Partial<PriceFieldInput> = {}): PriceFieldInput => own(stored, { source: 'DRHP', ...over });
  const mehta = (over: Partial<PriceBandInput> = {}): PriceBandInput =>
    input({ listPrice: 240, min: doc(240), max: doc(240), page: { kind: 'BAND', min: 225, max: 240 }, ...over });

  it('restores the floor a prospectus overwrote with its one offer price (Mehta Hitech 240/240, page 225 to 240)', () => {
    const out = decidePriceBandCatchUp(mehta());
    expect(out.map((d) => `${d.field}:${d.verdict}:${d.reference}`)).toEqual(['priceRangeMin:WRITE:225', 'priceRangeMax:NOOP_SAME:240']);
    expect(out[0].restoresCollapsedBand).toBe(true);
    expect(out[0].reason).toMatch(/OD-197/);
  });

  it('restores whoever wrote the one price: an exchange, no recorded writer, another source', () => {
    for (const source of ['NSE', 'BSE', null, 'MONEYCONTROL']) {
      expect(verdicts(mehta({ min: doc(240, { source }), max: doc(240, { source }) }))[0]).toBe('priceRangeMin:WRITE:225');
    }
  });

  it('restores both ends when the one price sits inside the band, and with no stored issue type', () => {
    expect(verdicts(mehta({ issueType: null, min: doc(230), max: doc(230) }))).toEqual(['priceRangeMin:WRITE:225', 'priceRangeMax:WRITE:240']);
  });

  it('keeps an admin value, a held field and a locked IPO', () => {
    expect(verdicts(mehta({ min: doc(240, { source: 'ADMIN' }) }))[0]).toBe('priceRangeMin:KEEP_ADMIN:225');
    expect(verdicts(mehta({ min: doc(240, { held: true }) }))[0]).toBe('priceRangeMin:KEEP_HELD:225');
  });

  it('is not used for a fixed-price issue, a stored band with two different ends, or a price outside the page band', () => {
    expect(isCollapsedBookBuiltBand(mehta({ issueType: 'FIXED_PRICE' }), { kind: 'BAND', min: 225, max: 240 })).toBe(false);
    expect(isCollapsedBookBuiltBand(mehta({ min: doc(228) }), { kind: 'BAND', min: 225, max: 240 })).toBe(false);
    expect(isCollapsedBookBuiltBand(mehta({ min: doc(300), max: doc(300) }), { kind: 'BAND', min: 225, max: 240 })).toBe(false);
    expect(isCollapsedBookBuiltBand(mehta(), { kind: 'SINGLE', price: 240 })).toBe(false);
    expect(isCollapsedBookBuiltBand(mehta(), { kind: 'BAND', min: 240, max: 240 })).toBe(false);
    // The ordinary rule still decides those rows: a document's two-ended band is kept.
    expect(verdicts(mehta({ listPrice: 250, min: doc(228) }))[0]).toBe('priceRangeMin:KEEP_DOCUMENT:225');
    expect(verdicts(mehta({ min: doc(300), max: doc(300) }))[0]).toBe('priceRangeMin:KEEP_DOCUMENT:225');
  });

  it('writes the free end when the other end is held but already right, and nothing when a kept end would leave a mixed band', () => {
    expect(verdicts(mehta({ max: doc(240, { held: true }) }))).toEqual(['priceRangeMin:WRITE:225', 'priceRangeMax:NOOP_SAME:240']);
    const mixed = decidePriceBandCatchUp(mehta({ min: doc(230), max: doc(230, { held: true }) }));
    expect(mixed.map((d) => d.verdict)).toEqual(['REVIEW_IMPLAUSIBLE', 'KEEP_HELD']);
  });

  it('restores again a row the pass already wrote once (no write-once freeze for this case)', () => {
    const lineage = { tool: PRICE_BAND_CATCH_UP_TOOL };
    expect(verdicts(mehta({ min: doc(240, { lineage }), max: doc(240, { lineage }) }))[0]).toBe('priceRangeMin:WRITE:225');
  });

  it('leaves the row for review when a credible source has stated a third floor', () => {
    const witnesses = [{ source: 'NSE', value: 228 }];
    expect(verdicts(mehta({ min: doc(240, { witnesses }) }))[0]).toBe('priceRangeMin:KEEP_CREDIBLE_WITNESS:225');
    // The witness that repeats the collapsed price is the collapse itself, not a third opinion.
    expect(verdicts(mehta({ min: doc(240, { witnesses: [{ source: 'DOC', value: 240 }] }) }))[0]).toBe('priceRangeMin:WRITE:225');
  });
});

describe('OD-218: an exchange-owned end the page disputes is put back to the owning exchange (Runwal 302 vs 305)', () => {
  const nse = (stored: number | null, over: Partial<PriceFieldInput> = {}): PriceFieldInput => ({
    stored, source: 'NSE', lineage: null, held: false, witnesses: null, ...over,
  });
  // Runwal Enterprises, 14 Dec 2026 prod read: floor 290 (BSE), cap 302 (NSE, written 30 Sep), page and NSE detail say 290 to 305.
  const runwal = (maxOver: Partial<PriceFieldInput> = {}): PriceBandInput => input({
    listPrice: 305, min: { ...nse(290), source: 'BSE' }, max: nse(302, maxOver), page: { kind: 'BAND', min: 290, max: 305 },
  });
  const read = (value: number | null, exchange: 'NSE' | 'BSE' = 'NSE'): ExchangeAnswer => ({ status: 'read', exchange, value });
  const dec = (i: PriceBandInput) => decidePriceBandCatchUp(i).find((d) => d.field === 'priceRangeMax')!;

  it('asks the exchange first: no write, verdict EXCHANGE_RECHECK', () => {
    expect(dec(runwal()).verdict).toBe('EXCHANGE_RECHECK');
    expect(decidePriceBandCatchUp(runwal()).some((d) => d.verdict === 'WRITE')).toBe(false);
  });
  it('exchange now states the page figure -> WRITE, source is that exchange', () => {
    const d = dec(runwal({ exchange: read(305) }));
    expect(d).toMatchObject({ verdict: 'WRITE', reference: 305, writeSource: 'NSE' });
  });
  it('exchange still states the stored figure -> keep and review, nothing written', () => {
    expect(dec(runwal({ exchange: read(302) })).verdict).toBe('REVIEW_EXCHANGE_CONFIRMS_STORED');
  });
  it('exchange states a third figure -> keep and review', () => {
    expect(dec(runwal({ exchange: read(300) })).verdict).toBe('REVIEW_THREE_FIGURES');
  });
  it('read failed, no key, capped, or no statement for the end -> KEEP_EXCHANGE; a statement by the other exchange never counts', () => {
    expect(dec(runwal({ exchange: { status: 'unavailable', cause: 'no ACTIVE NSE_ISSUE key' } })).verdict).toBe('KEEP_EXCHANGE');
    expect(dec(runwal({ exchange: read(null) })).verdict).toBe('KEEP_EXCHANGE');
    expect(dec(runwal({ exchange: read(305, 'BSE') })).verdict).toBe('KEEP_EXCHANGE');
  });
  it('a BSE-owned end is corrected only by BSE', () => {
    const i = runwal();
    i.max = { ...nse(302), source: 'BSE', exchange: read(305, 'BSE') };
    expect(dec(i)).toMatchObject({ verdict: 'WRITE', writeSource: 'BSE' });
  });
  it('held, ADMIN and DRHP ends are unchanged and never asked', () => {
    expect(dec(runwal({ held: true })).verdict).toBe('KEEP_HELD');
    expect(dec(runwal({ source: 'ADMIN' })).verdict).toBe('KEEP_ADMIN');
    expect(dec(runwal({ source: 'DRHP' })).verdict).toBe('KEEP_DOCUMENT');
  });
  it('a credible witness of another figure (a document, code DOC) is checked before the exchange and nothing is written over it', () => {
    const w = [{ source: 'DOC', value: 300, confidence: 100 }];
    expect(dec(runwal({ witnesses: w, exchange: read(305) })).verdict).toBe('KEEP_CREDIBLE_WITNESS');
  });
  it("the owning exchange's own earlier statement of the stored figure (a witness) does not block the re-check; BSE's 305 beside it is the page's figure", () => {
    const w = [{ source: 'NSE', value: 302, confidence: 90 }, { source: 'BSE', value: 305, confidence: 90 }];
    expect(dec(runwal({ witnesses: w, exchange: read(305) }))).toMatchObject({ verdict: 'WRITE', writeSource: 'NSE' });
    expect(dec(runwal({ witnesses: [{ source: 'NSE', value: 302, confidence: 90 }], exchange: read(302) })).verdict).toBe('REVIEW_EXCHANGE_CONFIRMS_STORED');
    // the OTHER exchange's old statement of the stored figure is still a third voice
    expect(dec(runwal({ witnesses: [{ source: 'BSE', value: 302, confidence: 90 }], exchange: read(305) })).verdict).toBe('KEEP_CREDIBLE_WITNESS');
  });
  it('E-band-xchg-3: a witness-kept decision carries the witness it was kept for (source and value), the verdict is unchanged', () => {
    expect(dec(runwal({ witnesses: [{ source: 'BSE', value: 302, confidence: 90 }], exchange: read(305) }))).toMatchObject({ verdict: 'KEEP_CREDIBLE_WITNESS', witness: { source: 'BSE', value: 302 } });
    expect(dec(runwal({ witnesses: [{ source: 'DOC', value: 300, confidence: 100 }], exchange: read(305) }))).toMatchObject({ verdict: 'KEEP_CREDIBLE_WITNESS', witness: { source: 'DOC', value: 300 } });
    // collapsed OD-197 path on an NSE-owned end with a third figure
    const collapsed = decidePriceBandCatchUp(input({
      listPrice: 305, min: nse(305, { witnesses: [{ source: 'DOC', value: 290, confidence: 100 }] }), max: nse(305), page: { kind: 'BAND', min: 280, max: 305 },
    })).find((d) => d.field === 'priceRangeMin')!;
    expect(collapsed.verdict === 'KEEP_CREDIBLE_WITNESS' ? collapsed.witness : null).toMatchObject({ source: 'DOC', value: 290 });
  });
  it('the one-time freeze does not apply to an exchange-owned end (order pinned)', () => {
    const lineage = { tool: PRICE_BAND_CATCH_UP_TOOL };
    expect(dec(runwal({ lineage, exchange: read(305) }))).toMatchObject({ verdict: 'WRITE', writeSource: 'NSE' });
  });
  it('an implausible page figure is still refused before any exchange question', () => {
    const i = runwal();
    i.page = { kind: 'BAND', min: 290, max: 900 };
    expect(dec(i).verdict).toBe('REVIEW_IMPLAUSIBLE');
  });
  it('Chittorgarh-owned and other-source ends are decided exactly as before', () => {
    expect(dec(input({ min: own(100), max: own(100, { source: 'CHITTORGARH' }), page: { kind: 'BAND', min: 100, max: 105 }, listPrice: 105 })).verdict).toBe('WRITE');
  });
});

describe('OD-225: an impossible pair (cap below the final issue price) when no exchange request can be made (Runwal 302 vs 305)', () => {
  const nse = (stored: number, over: Partial<PriceFieldInput> = {}): PriceFieldInput => ({ stored, source: 'NSE', lineage: null, held: false, witnesses: null, ...over });
  const runwal = (maxOver: Partial<PriceFieldInput> = {}, listPrice = 305): PriceBandInput => input({
    listPrice, min: { ...nse(290), source: 'BSE' }, max: nse(302, maxOver), page: { kind: 'BAND', min: 290, max: 305 },
  });
  const noKey = (cause: string): ExchangeAnswer => ({ status: 'unavailable', cause, noKey: true });
  const dec = (i: PriceBandInput) => decidePriceBandCatchUp(i).find((d) => d.field === 'priceRangeMax')!;

  it.each([
    'no ACTIVE NSE_ISSUE key',
    '2 ACTIVE NSE keys',
    'NSE key ABC|IPO is not a mainboard (EQ or EQUITY) or SME issue',
  ])('no request made (%s) and cap 302 under price 305 -> WRITE 305 flagged impossiblePair', (cause) => {
    expect(dec(runwal({ exchange: noKey(cause) }))).toMatchObject({ verdict: 'WRITE', reference: 305, impossiblePair: true });
  });
  it('a failed, capped or unwired read (no noKey) stays KEEP_EXCHANGE: unknown, nothing concluded', () => {
    for (const cause of ['fetch failed', 'exchange read cap reached this run', 'exchange reads stopped after repeated failures', 'no exchange reader wired']) {
      expect(dec(runwal({ exchange: { status: 'unavailable', cause } })).verdict).toBe('KEEP_EXCHANGE');
    }
  });
  it('the list price is not the page cap -> not an impossible pair, KEEP_EXCHANGE', () => {
    expect(dec(runwal({ exchange: noKey('no ACTIVE NSE_ISSUE key') }, 303)).verdict).toBe('KEEP_EXCHANGE');
  });
  it('stored cap not below the price -> unchanged path (no impossiblePair)', () => {
    const d = dec(input({ listPrice: 305, min: nse(290), max: nse(305), page: { kind: 'BAND', min: 290, max: 305 } }));
    expect(d.verdict).toBe('NOT_A_CANDIDATE');
  });
  it('a credible witness of a third figure keeps the end before anything', () => {
    const d = dec(runwal({ exchange: noKey('no ACTIVE NSE_ISSUE key'), witnesses: [{ source: 'DOC', value: 304, at: '2026-10-04T00:00:00Z' }] }));
    expect(d.verdict).toBe('KEEP_CREDIBLE_WITNESS');
  });
  it('an ADMIN-owned cap and a held cap are kept', () => {
    expect(dec(runwal({ source: 'ADMIN', exchange: noKey('x') })).verdict).toBe('KEEP_ADMIN');
    expect(dec(runwal({ held: true, exchange: noKey('x') })).verdict).toBe('KEEP_HELD');
  });
  it('only the cap is judged: a floor end is untouched', () => {
    const floor = decidePriceBandCatchUp(runwal({ exchange: noKey('x') })).find((d) => d.field === 'priceRangeMin')!;
    expect(floor.verdict).toBe('NOOP_SAME');
  });
});
