import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { lotEconomicsViolation } from '../../../src/utils/data-validation';
import { extractLotSizeFromDetailHtml, extractFaceValueDecimalFromDetailHtml } from '../../../src/scrapers/chittorgarh-detail-fields';
import { decideRegistrarFill, isRegistrarCandidate, registrarFromDetailHtml, decideLotFill, isLotCandidate, lotSizeFromDetailHtml, decideLotReplace, isLotReplaceCandidate, decideFaceValueFill, isFaceValueCandidate } from '../../../src/services/detail-registrar-fill';

const base = { stored: null, held: false, registrarSource: null, hasPageId: true, duplicatePageId: false } as const;

describe('A17 registrar fill decision', () => {
  it('fills a blank registrar from the page', () => {
    expect(decideRegistrarFill({ ...base, page: 'Kfin Technologies Ltd.' })).toBe('FILL');
  });
  it('treats a whitespace registrar as blank', () => {
    expect(decideRegistrarFill({ ...base, stored: '  ', page: 'Bigshare Services Pvt Ltd' })).toBe('FILL');
  });
  it('never replaces a stored registrar', () => {
    expect(decideRegistrarFill({ ...base, stored: 'MUFG Intime India Pvt Ltd', page: 'Kfin Technologies Ltd.' })).toBe('KEEP_STORED');
  });
  it('keeps a held or locked value', () => {
    expect(decideRegistrarFill({ ...base, held: true, page: 'Kfin Technologies Ltd.' })).toBe('KEEP_HELD');
  });
  it('keeps a blank an admin cleared out of the fill', () => {
    expect(decideRegistrarFill({ ...base, registrarSource: 'ADMIN', page: 'Kfin Technologies Ltd.' })).toBe('KEEP_OTHER_SOURCE');
    expect(isRegistrarCandidate({ ...base, registrarSource: 'ADMIN' })).toBe(false);
  });
  it('OD-223: a value-less provenance row of NSE, a document or a retired source owns nothing on a blank, so the fill proceeds', () => {
    // Real prod rows, 16 Dec 2026: vedant-poly-fabs-ltd NSE, vaibhav-vyapaar-ltd DRHP, farm-peace-ltd MONEYCONTROL, all with a NULL column.
    for (const src of ['NSE', 'BSE', 'DRHP', 'MONEYCONTROL', 'CHITTORGARH', null]) {
      expect(decideRegistrarFill({ ...base, registrarSource: src, page: 'Kfin Technologies Ltd.' })).toBe('FILL');
      expect(isRegistrarCandidate({ ...base, registrarSource: src })).toBe(true);
    }
  });
  it('OD-223: a stored registrar is still kept whatever the provenance source', () => {
    expect(decideRegistrarFill({ ...base, stored: 'MUFG Intime India Pvt Ltd', registrarSource: 'NSE', page: 'Kfin Technologies Ltd.' })).toBe('KEEP_STORED');
  });
  it('refuses without a page id and on a shared page id', () => {
    expect(decideRegistrarFill({ ...base, hasPageId: false, page: 'X Ltd' })).toBe('NO_PAGE_ID');
    expect(decideRegistrarFill({ ...base, duplicatePageId: true, page: 'X Ltd' })).toBe('DUPLICATE_PAGE_ID');
  });
  it('reports a page that prints no registrar and a failed read', () => {
    expect(decideRegistrarFill({ ...base, page: null })).toBe('PAGE_NO_REGISTRAR');
    expect(decideRegistrarFill({ ...base, page: 'FETCH_FAILED' })).toBe('FETCH_FAILED');
  });
  it('reads a page only for a blank, writable, unshared row', () => {
    expect(isRegistrarCandidate(base)).toBe(true);
    expect(isRegistrarCandidate({ ...base, stored: 'A Ltd' })).toBe(false);
    expect(isRegistrarCandidate({ ...base, held: true })).toBe(false);
    expect(isRegistrarCandidate({ ...base, hasPageId: false })).toBe(false);
    expect(isRegistrarCandidate({ ...base, duplicatePageId: true })).toBe(false);
  });
  it('extracts and cleans the registrar the page prints (real markup, 14 Dec 2026)', () => {
    const html = '<p><a title="IPO Registrar Review" class="registrar-name" href="/report/ipo-registrar-review/114/2/">Kfin Technologies Ltd.</a></p>';
    expect(registrarFromDetailHtml(html)).toBe('Kfin Technologies Ltd.');
    expect(registrarFromDetailHtml('<html>no registrar</html>')).toBeNull();
  });
});

const lotBase = { stored: null, held: false, lotSource: null, documentReceipt: false, segment: 'SME', hasPageId: true, duplicatePageId: false, priceRangeMax: 240, economicsViolated: false } as const;
// The key-details row exactly as the live page prints it (captured 14 Dec 2026, leap-india 94 Shares, farm-peace 2,000 Shares).
const lotRow = (v: string) => `<tr><td><span class="text-end"><a title="Lot Size" href="/keyword/lot-size/213/">Lot Size</a></span></td><td class="text-end"><span class="text-end">${v} Shares</span></td></tr>`;

describe('OD-201 lot size fill decision', () => {
  it('fills a blank lot against a settled band', () => {
    expect(decideLotFill({ ...lotBase, page: 94 })).toBe('FILL');
  });
  it('never replaces a stored lot and keeps held, other-source and document-owned blanks', () => {
    expect(decideLotFill({ ...lotBase, stored: 50, page: 94 })).toBe('KEEP_STORED');
    expect(decideLotFill({ ...lotBase, held: true, page: 94 })).toBe('KEEP_HELD');
    expect(decideLotFill({ ...lotBase, lotSource: 'ADMIN', page: 94 })).toBe('KEEP_OTHER_SOURCE');
    // OD-223: any other source's value-less row on a blank lot owns nothing.
    for (const src of ['NSE', 'BSE', 'DRHP', 'MONEYCONTROL']) expect(decideLotFill({ ...lotBase, lotSource: src, page: 94 })).toBe('FILL');
    expect(decideLotFill({ ...lotBase, documentReceipt: true, page: 94 })).toBe('KEEP_DOCUMENT');
  });
  it('OD-236: fills SME and MAINBOARD blanks; a row with no segment is left alone', () => {
    expect(decideLotFill({ ...lotBase, segment: 'MAINBOARD', priceRangeMax: 1665, page: 9 })).toBe('FILL');
    expect(isLotCandidate({ ...lotBase, segment: 'MAINBOARD' })).toBe(true);
    expect(decideLotFill({ ...lotBase, segment: null, page: 94 })).toBe('NO_SEGMENT');
    expect(isLotCandidate({ ...lotBase, segment: null })).toBe(false);
  });
  it('OD-236: a mainboard blank is still refused when the page lot breaks the window, held or stored', () => {
    expect(decideLotFill({ ...lotBase, segment: 'MAINBOARD', page: 9, economicsViolated: true })).toBe('LOT_ECONOMICS_REFUSED');
    expect(decideLotFill({ ...lotBase, segment: 'MAINBOARD', stored: 9, page: 10 })).toBe('KEEP_STORED');
    expect(decideLotFill({ ...lotBase, segment: 'MAINBOARD', held: true, page: 9 })).toBe('KEEP_HELD');
  });
  it('OD-236: reads the lot from the key-stats markup the live page prints (real EAAA fixture, lot 9)', () => {
    const html = readFileSync(fileURLToPath(new URL('../../fixtures/chittorgarh/eaaa-india-alternatives-key-stats-2026-12-16.html', import.meta.url)), 'utf8');
    expect(lotSizeFromDetailHtml(html)).toBe(9);
    expect(lotEconomicsViolation({ lotSize: 9, priceRangeMax: 1665, segment: 'MAINBOARD', listingExchanges: ['NSE', 'BSE'], offeringType: 'IPO' })).toBeNull();
  });
  it('needs a page id, an unshared page and a final band', () => {
    expect(decideLotFill({ ...lotBase, hasPageId: false, page: 94 })).toBe('NO_PAGE_ID');
    expect(decideLotFill({ ...lotBase, duplicatePageId: true, page: 94 })).toBe('DUPLICATE_PAGE_ID');
    expect(decideLotFill({ ...lotBase, priceRangeMax: null, page: 94 })).toBe('NO_BAND');
    expect(decideLotFill({ ...lotBase, priceRangeMax: 0, page: 94 })).toBe('NO_BAND');
  });
  it('reports a failed read, a page without a lot and an economics refusal', () => {
    expect(decideLotFill({ ...lotBase, page: 'FETCH_FAILED' })).toBe('FETCH_FAILED');
    expect(decideLotFill({ ...lotBase, page: null })).toBe('PAGE_NO_LOT');
    expect(decideLotFill({ ...lotBase, page: 94, economicsViolated: true })).toBe('LOT_ECONOMICS_REFUSED');
  });
  it('reads a page only for a blank, writable, banded, unshared row', () => {
    expect(isLotCandidate(lotBase)).toBe(true);
    expect(isLotCandidate({ ...lotBase, stored: 10 })).toBe(false);
    expect(isLotCandidate({ ...lotBase, documentReceipt: true })).toBe(false);
    expect(isLotCandidate({ ...lotBase, priceRangeMax: null })).toBe(false);
  });
});

describe('OD-201 anchored lot extractor', () => {
  it('reads the key-details row, with a thousands separator', () => {
    expect(lotSizeFromDetailHtml(lotRow('94'))).toBe(94);
    expect(lotSizeFromDetailHtml(lotRow('2,000'))).toBe(2000);
  });
  it('repeated identical rows are one value', () => {
    expect(lotSizeFromDetailHtml(lotRow('94') + lotRow('94'))).toBe(94);
  });
  it('gives null for no row, for loose text and for conflicting values', () => {
    expect(lotSizeFromDetailHtml('<html>no lot here</html>')).toBeNull();
    expect(lotSizeFromDetailHtml('<p>Minimum lot size is 500 Shares for market makers</p>')).toBeNull();
    expect(lotSizeFromDetailHtml(lotRow('94') + lotRow('188'))).toBeNull();
  });
  it('refuses the placeholder 1 and an implausible lot', () => {
    expect(lotSizeFromDetailHtml(lotRow('1'))).toBeNull();
    expect(lotSizeFromDetailHtml(lotRow('9,999,999'))).toBeNull();
  });
});

describe('OD-201 anchored extractor on captured live pages', () => {
  const dir = fileURLToPath(new URL('../../fixtures/chittorgarh/', import.meta.url));
  const names = ['chittorgarh-dove-soft-detail', 'chittorgarh-paluck-technologies-detail', 'chittorgarh-paramount-syntex-detail', 'chittorgarh-horizon-reclaim-india-detail', 'chittorgarh-kwick-forensic-solutions-detail', 'chittorgarh-runwal-enterprises-detail'];
  it.each(names)('reads the same lot as the live detail extractor from %s', (n) => {
    const html = readFileSync(`${dir}${n}.html`, 'utf8');
    const expected = extractLotSizeFromDetailHtml(html);
    expect(expected).toBeGreaterThan(1);
    expect(lotSizeFromDetailHtml(html)).toBe(expected);
  });
});

describe('OD-207 replace a Chittorgarh-written lot that breaks the SEBI window', () => {
  const rep = { stored: 100, storedViolates: true, held: false, lotSource: 'CHITTORGARH', documentReceipt: false, hasPageId: true, duplicatePageId: false, page: 240, pageViolates: false } as const;
  it('replaces when the page lot passes the window (real narmadesh, stallion and om-power cases)', () => {
    expect(decideLotReplace(rep)).toBe('REPLACE'); // narmadesh SME 100 x 515 = 51,500 -> page 240 x 515 = 123,600
    expect(decideLotReplace({ ...rep, stored: 4000, page: 165 })).toBe('REPLACE'); // stallion MAINBOARD 4000 x 90 -> 165 x 90 = 14,850
    expect(decideLotReplace({ ...rep, stored: 100, page: 85 })).toBe('REPLACE'); // om-power MAINBOARD 100 x 175 -> 85 x 175 = 14,875
  });
  it('keeps every lot that is not provably a Chittorgarh impossible lot', () => {
    expect(decideLotReplace({ ...rep, lotSource: 'BSE' })).toBe('KEEP_OTHER_SOURCE'); // aaa-technologies
    for (const src of ['NSE', 'DRHP', 'DOC', 'ADMIN', 'MONEYCONTROL']) expect(decideLotReplace({ ...rep, lotSource: src })).toBe('KEEP_OTHER_SOURCE');
    expect(decideLotReplace({ ...rep, storedViolates: false })).toBe('KEEP_IN_WINDOW');
    expect(decideLotReplace({ ...rep, held: true })).toBe('KEEP_HELD');
    expect(decideLotReplace({ ...rep, documentReceipt: true })).toBe('KEEP_DOCUMENT');
    expect(decideLotReplace({ ...rep, stored: null })).toBe('NOT_STORED');
  });
  it('keeps the stored lot when the page cannot confirm a better one', () => {
    expect(decideLotReplace({ ...rep, pageViolates: true })).toBe('STILL_OUT_OF_WINDOW');
    expect(decideLotReplace({ ...rep, page: null })).toBe('PAGE_NO_LOT');
    expect(decideLotReplace({ ...rep, page: undefined })).toBe('PAGE_NO_LOT');
    expect(decideLotReplace({ ...rep, page: 'FETCH_FAILED' })).toBe('FETCH_FAILED');
    expect(decideLotReplace({ ...rep, page: 100 })).toBe('PAGE_SAME');
    expect(decideLotReplace({ ...rep, hasPageId: false })).toBe('NO_PAGE_ID');
    expect(decideLotReplace({ ...rep, duplicatePageId: true })).toBe('DUPLICATE_PAGE_ID');
  });
  it('OD-217: a lot with no provenance row is replaced like a Chittorgarh lot, unless the band is a mis-filed face value', () => {
    expect(decideLotReplace({ ...rep, lotSource: null })).toBe('REPLACE'); // Stanbik once its band is 30: 100 x 30 = 3,000 -> page 4000 x 30 = 120,000
    expect(decideLotReplace({ ...rep, lotSource: null, held: true })).toBe('KEEP_HELD');
    expect(decideLotReplace({ ...rep, lotSource: null, documentReceipt: true })).toBe('KEEP_DOCUMENT');
    expect(decideLotReplace({ ...rep, lotSource: null, pageViolates: true })).toBe('STILL_OUT_OF_WINDOW');
    expect(decideLotReplace({ ...rep, lotSource: null, page: null })).toBe('PAGE_NO_LOT');
    // Stanbik today: cap 1000 = face value 1000, so 100 x 1000 says nothing about the lot; the band repair runs first.
    expect(decideLotReplace({ ...rep, lotSource: null, capIsFaceValue: true })).toBe('KEEP_BAND_UNSETTLED');
    expect(decideLotReplace({ ...rep, capIsFaceValue: true })).toBe('KEEP_BAND_UNSETTLED');
  });
  it('reads a page only for a row that could be replaced', () => {
    const { page: _p, pageViolates: _v, ...pre } = rep;
    expect(isLotReplaceCandidate(pre)).toBe(true);
    expect(isLotReplaceCandidate({ ...pre, lotSource: 'BSE' })).toBe(false);
    expect(isLotReplaceCandidate({ ...pre, lotSource: null })).toBe(true);
    expect(isLotReplaceCandidate({ ...pre, lotSource: null, capIsFaceValue: true })).toBe(false);
    expect(isLotReplaceCandidate({ ...pre, storedViolates: false })).toBe(false);
  });
});

describe('OD-243 face value fill decision', () => {
  const fv = { stored: null, held: false, faceSource: null, documentReceipt: false, hasPageId: true, duplicatePageId: false } as const;
  it('fills a blank face value the page prints, from the allowed set only', () => {
    for (const v of [1, 2, 5, 10]) expect(decideFaceValueFill({ ...fv, page: v })).toBe('FILL');
    expect(decideFaceValueFill({ ...fv, page: 2.5 })).toBe('FACE_VALUE_NOT_ALLOWED');
    expect(decideFaceValueFill({ ...fv, page: 100 })).toBe('FACE_VALUE_NOT_ALLOWED');
  });
  it('never replaces a stored face value, even one that differs from the page', () => {
    expect(decideFaceValueFill({ ...fv, stored: 10, page: 2 })).toBe('KEEP_STORED');
  });
  it('keeps held, admin-cleared, document-covered and unlinked rows out', () => {
    expect(decideFaceValueFill({ ...fv, held: true, page: 2 })).toBe('KEEP_HELD');
    expect(decideFaceValueFill({ ...fv, faceSource: 'ADMIN', page: 2 })).toBe('KEEP_OTHER_SOURCE');
    expect(decideFaceValueFill({ ...fv, documentReceipt: true, page: 2 })).toBe('KEEP_DOCUMENT');
    expect(decideFaceValueFill({ ...fv, hasPageId: false, page: 2 })).toBe('NO_PAGE_ID');
    expect(decideFaceValueFill({ ...fv, duplicatePageId: true, page: 2 })).toBe('DUPLICATE_PAGE_ID');
  });
  it('a value-less provenance row of another source owns nothing on a blank (OD-223 reading)', () => {
    for (const src of ['NSE', 'BSE', 'DRHP', 'CHITTORGARH', null]) expect(decideFaceValueFill({ ...fv, faceSource: src, page: 2 })).toBe('FILL');
  });
  it('reports a page without a face value and a failed read', () => {
    expect(decideFaceValueFill({ ...fv, page: null })).toBe('PAGE_NO_FACE_VALUE');
    expect(decideFaceValueFill({ ...fv, page: 'FETCH_FAILED' })).toBe('FETCH_FAILED');
    expect(isFaceValueCandidate(fv)).toBe(true);
    expect(isFaceValueCandidate({ ...fv, stored: 2 })).toBe(false);
  });
  it('reads face value and lot from the real Sagar Defence page excerpt (UPCOMING mainboard, 18 Dec 2026)', () => {
    const html = readFileSync(fileURLToPath(new URL('../../fixtures/chittorgarh/sagar-defence-engineering-key-stats-2026-12-18.html', import.meta.url)), 'utf8');
    expect(extractFaceValueDecimalFromDetailHtml(html)).toBe(2);
    expect(lotSizeFromDetailHtml(html)).toBe(153);
    // lot x cap 98 = 14,994: inside the mainboard window, so the lot fill passes the economics check
    expect(lotEconomicsViolation({ lotSize: 153, priceRangeMax: 98, segment: 'MAINBOARD', listingExchanges: ['NSE', 'BSE'], offeringType: 'IPO' })).toBeNull();
  });
});

describe('face value rule: any whole rupee from 1 to 10', () => {
  const fv = { stored: null, held: false, faceSource: null, documentReceipt: false, hasPageId: true, duplicatePageId: false } as const;
  it('fills the Rs 4 Tempsens prints', () => {
    expect(decideFaceValueFill({ ...fv, page: 4 })).toBe('FILL');
  });
});
