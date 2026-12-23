import { describe, expect, it } from 'vitest';
import { decideExchangeIssueSize, type ExchangeSizeRow } from '../../../src/services/exchange-issue-size-repair.js';
import { pairContradictsIssueSize } from '../../../src/services/fresh-ofs-issue-size-guard.js';

// Integris Medtech on production: BSE stored shares x floor (Rs 587.01 cr); RHP and advert print Rs 1,112.60 cr.
const row = (over: Partial<ExchangeSizeRow> = {}): ExchangeSizeRow => ({
  stored: '5870100000.00', offeringType: 'IPO', held: false,
  receipts: [{ docType: 'RHP', value: '11126030000', sourceText: 'TEXT', documentId: 'd1' }],
  fresh: null, ofs: null, websiteReadings: [], sameOfferSizes: [], ...over,
});
const advert = (value: string, sourceText = 'OCR') => ({ docType: 'PRICE_BAND_AD', value, sourceText, documentId: 'd2' });

describe('decideExchangeIssueSize: a stored exchange size becomes the document value or blank', () => {
  it('writes the figure the offer document prints', () => {
    expect(decideExchangeIssueSize(row())).toMatchObject({ action: 'WRITE', value: '11126030000', documentId: 'd1', docType: 'RHP' });
  });

  it('leaves it blank with no document figure and nothing behind it; a website reading alone is never written', () => {
    expect(decideExchangeIssueSize(row({ receipts: [], websiteReadings: [11126000000] }))).toMatchObject({ action: 'BLANK', reason: 'NO_DOCUMENT_VALUE' });
  });

  // Review 20261223-R-PR2052-1 B1: an empty website reply must never turn a shown size into a blank.
  it('keeps, for review, a shown figure that nothing was available to check', () => {
    expect(decideExchangeIssueSize(row({ receipts: [] }))).toMatchObject({ action: 'KEEP', reason: 'UNCHECKED_NEEDS_REVIEW' });
    expect(decideExchangeIssueSize(row({ receipts: [], stored: '0.00' }))).toMatchObject({ action: 'BLANK' });
  });

  // Augmont on production: filed as NSE, yet Rs 825 cr is the issue total (fresh 620 + OFS 205), not shares x floor.
  it('keeps a stored figure the website total confirms when no document figure exists', () => {
    const augmont = row({ stored: '8250000000.00', receipts: [], websiteReadings: [8250000000] });
    expect(decideExchangeIssueSize(augmont)).toMatchObject({ action: 'KEEP', reason: 'CONFIRMED_BY_CHECK' });
    expect(decideExchangeIssueSize({ ...augmont, websiteReadings: [8250000000, 9000000000] }).action).toBe('BLANK');
  });

  it('leaves it blank when two documents disagree, or a document reads less than the exchange figure', () => {
    expect(decideExchangeIssueSize(row({ receipts: [...row().receipts, advert('9000000000')] }))).toMatchObject({ action: 'BLANK', reason: 'DOCUMENTS_DISAGREE' });
    expect(decideExchangeIssueSize(row({ receipts: [{ ...row().receipts[0], value: '3000000000' }] }))).toMatchObject({ action: 'BLANK', reason: 'BELOW_EXCHANGE_FIGURE' });
  });

  it('trusts an OCR-only figure only when a split or a website reading backs it', () => {
    const only = [advert('11126030000')];
    expect(decideExchangeIssueSize(row({ receipts: only }))).toMatchObject({ action: 'BLANK', reason: 'OCR_UNCONFIRMED' });
    expect(decideExchangeIssueSize(row({ receipts: only, websiteReadings: [11126000000] })).action).toBe('WRITE');
    expect(decideExchangeIssueSize(row({ receipts: only, fresh: '6000000000', ofs: '5000000000' })).action).toBe('WRITE');
  });

  it('never writes a figure that would get a stored fresh/OFS split blanked (OD-261)', () => {
    const split = { fresh: '9000000000', ofs: '8000000000' };
    expect(decideExchangeIssueSize(row(split))).toMatchObject({ action: 'BLANK', reason: 'SPLIT_DISAGREES' });
    // ...and the blank itself contradicts no split.
    expect(pairContradictsIssueSize(split.fresh, split.ofs, Number(null), null)).toBe(false);
  });

  it('keeps a rights issue (one fixed price) and an admin-held row; blanks a stored zero', () => {
    expect(decideExchangeIssueSize(row({ offeringType: 'RIGHTS' }))).toMatchObject({ action: 'KEEP', reason: 'RIGHTS' });
    expect(decideExchangeIssueSize(row({ held: true }))).toMatchObject({ action: 'KEEP', reason: 'HELD_BY_ADMIN' });
    expect(decideExchangeIssueSize(row({ offeringType: 'NCD', stored: '0.00', receipts: [] }))).toMatchObject({ action: 'BLANK' });
  });

  // Production 23 Dec: Rays of Belief held Rs 74.99 cr on the NSE row (31,37,810 shares x Rs 239, the anchor's
  // 20,92,190 left out) and Rs 125 cr on a second row of the same CIN. The RHP states 52,30,000 shares.
  it('blanks an exchange figure that a second row of the same offer contradicts from above', () => {
    const rays = row({ stored: '749936590.00', receipts: [], sameOfferSizes: [1250000000] });
    expect(decideExchangeIssueSize(rays)).toEqual({ action: 'BLANK', reason: 'SAME_OFFER_ROW_LARGER' });
  });

  it('does not blank on a second row that is smaller or agrees: shares x price can only be too small', () => {
    const smaller = row({ stored: '1250000000.00', receipts: [], sameOfferSizes: [749936590] });
    expect(decideExchangeIssueSize(smaller)).toMatchObject({ action: 'KEEP', reason: 'UNCHECKED_NEEDS_REVIEW' });
    const agrees = row({ stored: '1250000000.00', receipts: [], sameOfferSizes: [1249970000] });
    expect(decideExchangeIssueSize(agrees)).toMatchObject({ action: 'KEEP', reason: 'UNCHECKED_NEEDS_REVIEW' });
  });
});
