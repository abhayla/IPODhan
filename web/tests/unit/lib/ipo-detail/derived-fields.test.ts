/**
 * E-derive-small-fields: net offer to public and the UPI cut-off, worked out from stored values. Blank when an
 * input is missing or the parts do not agree; off outside staging.
 */
import { describe, it, expect } from 'vitest';
import { computedUpiCutoff, netOfferShares, shownPrintedNetOffer, type NetOfferInput } from '@/lib/ipo-detail/derived-fields';

// Runwal Enterprises as its page prints it: 1,63,98,962 shares, 1,20,274 reserved for employees.
const RUNWAL: NetOfferInput = {
  segment: 'MAINBOARD', issueShares: 16398962, issueSizeInr: 5000000000, capPrice: 305,
  qib: 8139343, nii: 2441804, retail: 5697541, anchor: 4883605, employee: 120274, marketMaker: null,
};
// Kwick Forensic (SME): 56,41,600 shares, 2,83,200 for the market maker.
const KWICK: NetOfferInput = {
  segment: 'SME', issueShares: 5641600, issueSizeInr: 507744000, capPrice: 90,
  qib: 2678400, nii: 806400, retail: 1873600, anchor: null, employee: null, marketMaker: 283200,
};

describe('netOfferShares', () => {
  it('is the issue less the employee portion when the categories make the rest', () => {
    expect(netOfferShares(RUNWAL)).toBe(16278688);
  });

  it('is the issue less the market maker on an SME issue', () => {
    expect(netOfferShares(KWICK)).toBe(5358400);
  });

  it('accepts categories that list the anchor portion apart from the rest of QIB', () => {
    expect(netOfferShares({ ...RUNWAL, qib: 3255738 })).toBe(16278688);
  });

  it('is blank when an input is missing', () => {
    expect(netOfferShares({ ...RUNWAL, issueShares: null })).toBeNull();
    expect(netOfferShares({ ...RUNWAL, retail: null })).toBeNull();
    expect(netOfferShares({ ...KWICK, marketMaker: null })).toBeNull();
  });

  it('is blank when the parts do not add up, as with a reservation we do not hold', () => {
    expect(netOfferShares({ ...RUNWAL, employee: null })).toBeNull();
    expect(netOfferShares({ ...RUNWAL, nii: 2000000 })).toBeNull();
  });

  it('is blank when the share count disagrees with the issue size at the cap price', () => {
    expect(netOfferShares({ ...RUNWAL, issueSizeInr: 8000000000 })).toBeNull();
    expect(netOfferShares({ ...RUNWAL, capPrice: null })).toBeNull();
  });
});

describe('computedUpiCutoff', () => {
  const ipo = { offeringType: 'IPO', openDate: '2026-12-28', closeDate: '2026-12-30', stored: null };

  it('is 5 PM on the close date when none is stored', () => {
    expect(computedUpiCutoff(ipo)).toBe('5:00 PM on the last day (SEBI rule)');
  });

  it('leaves a stored value alone', () => {
    expect(computedUpiCutoff({ ...ipo, stored: '17:00' })).toBeNull();
  });

  it('is blank with no close date, dates that conflict, or an issue the rule is not for', () => {
    expect(computedUpiCutoff({ ...ipo, closeDate: null })).toBeNull();
    expect(computedUpiCutoff({ ...ipo, openDate: '2027-01-02' })).toBeNull();
    expect(computedUpiCutoff({ ...ipo, offeringType: 'RIGHTS' })).toBeNull();
  });
});

describe('shownPrintedNetOffer (OD-351)', () => {
  const base = { stored: 26_300_000, documents: [{ type: 'RHP' }], issueShares: 26_400_000, employee: 100_000, marketMaker: null };

  it('shows the printed row', () => {
    expect(shownPrintedNetOffer(base)).toBe(26_300_000);
    expect(shownPrintedNetOffer({ ...base, issueShares: null })).toBe(26_300_000);
  });

  it('withholds it while a corrigendum is on file', () => {
    expect(shownPrintedNetOffer({ ...base, documents: [{ type: 'CORRIGENDUM' }] })).toBeNull();
    expect(shownPrintedNetOffer({ ...base, documents: [{ type: 'RHP', url: 'https://x/corrigendum.pdf' }] })).toBeNull();
  });

  it('withholds a figure above the offer less the reservations held', () => {
    expect(shownPrintedNetOffer({ ...base, issueShares: 20_000_000 })).toBeNull();
    expect(shownPrintedNetOffer({ ...base, issueShares: 26_300_000 })).toBeNull();
  });
});
