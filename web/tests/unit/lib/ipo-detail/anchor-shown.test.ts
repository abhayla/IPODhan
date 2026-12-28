import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { anchorBlockShown } from '@/lib/ipo-detail/anchor-shown';

const exchange = { bidDate: '2026-12-08', totalSharesOffered: 591600, totalAmountRaised: '6.27' };
const sme = (anchor: Parameters<typeof anchorBlockShown>[0]['anchor']) =>
  anchorBlockShown({ segment: 'SME', frozen: false, anchor });

describe('anchorBlockShown (OD-315)', () => {
  it('shows an SME round read from the exchange report', () => {
    expect(sme(exchange)).toBe(true);
  });

  it('hides an SME round known only from the second site, or without its figures', () => {
    expect(sme({ ...exchange, fromSecondSite: true })).toBe(false);
    expect(sme({ ...exchange, totalAmountRaised: null })).toBe(false);
    expect(sme({ ...exchange, bidDate: null })).toBe(false);
    expect(sme(null)).toBe(false);
  });

  it('keeps the mainboard rule, and shows nothing for a withdrawn or delisted IPO', () => {
    expect(anchorBlockShown({ segment: 'MAINBOARD', frozen: false, anchor: { ...exchange, fromSecondSite: true } })).toBe(true);
    expect(anchorBlockShown({ segment: 'MAINBOARD', frozen: false, anchor: null })).toBe(false);
    expect(anchorBlockShown({ segment: 'SME', frozen: true, anchor: exchange })).toBe(false);
  });

  it('is what the IPO page renders by, and the UPI cut-off rule is not held to staging', () => {
    const page = readFileSync('app/ipos/[slug]/page.tsx', 'utf8');
    expect(page).toContain('anchorBlockShown({ segment: ipo.segment');
    expect(page).not.toMatch(/derivedFieldsOn\(\)\s*\?\s*computedUpiCutoff/);
  });
});

describe('anchorBlockShown with a withheld amount', () => {
  it('keeps the SME block: the round is proven, only its amount is blank', () => {
    const anchor = { bidDate: '2026-12-09', totalSharesOffered: 1000, totalAmountRaised: null, amountWithheld: true };
    expect(anchorBlockShown({ segment: 'SME', frozen: false, anchor })).toBe(true);
  });
});
