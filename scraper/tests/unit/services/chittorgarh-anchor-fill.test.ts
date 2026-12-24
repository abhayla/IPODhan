/**
 * E-fill-anchor / D94: the anchor round from the IPO's Chittorgarh page, only where no exchange report gave
 * one. The page prints no investor count and its lock-in dates run a day off, so neither is taken.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { readChittorgarhAnchor } from '../../../src/scrapers/chittorgarh-detail-anchor.js';
import { planAnchorFill, anchorFingerprint, type AnchorContext } from '../../../src/services/chittorgarh-anchor-plan.js';

const section = (name: string) =>
  readFileSync(join(__dirname, `../../fixtures/chittorgarh/chittorgarh-${name}-anchor-section.html`), 'utf8');

const carlsberg = { bidDate: '2026-12-16', shares: 25925665, amountCrore: 1101.84 };
const ctx: AnchorContext = { stored: null, lastWritten: undefined, priceMin: 404, priceMax: 425, openDate: '2026-12-17' };

describe('readChittorgarhAnchor (real page sections)', () => {
  it('reads bid date, shares and amount, and nothing about lock-in', () => {
    expect(readChittorgarhAnchor(section('carlsberg'))).toEqual(carlsberg);
    expect(readChittorgarhAnchor(section('svatantra'))).toEqual({ bidDate: '2026-12-15', shares: 57351817, amountCrore: 630.87 });
  });

  it('reads nothing from a page with no anchor round', () => {
    expect(readChittorgarhAnchor('<div>Anchor Investors are institutions.</div>')).toBeNull();
    expect(readChittorgarhAnchor('')).toBeNull();
  });
});

describe('planAnchorFill', () => {
  it('writes a blank anchor round, with no count, list or lock-in date', () => {
    expect(planAnchorFill(carlsberg, ctx)).toEqual({
      write: { bidDate: '2026-12-16', totalSharesOffered: 25925665, totalAmountRaised: '1101.84' },
    });
  });

  it('refuses an amount that is not shares times a price in the band', () => {
    const r = planAnchorFill({ ...carlsberg, amountCrore: 110.18 }, ctx);
    expect(r.write).toBeNull();
    expect(r.refused).toMatch(/shares times price/);
  });

  it('refuses when the band is unknown, or the bid date is not before the issue opens', () => {
    expect(planAnchorFill(carlsberg, { ...ctx, priceMin: null, priceMax: null }).write).toBeNull();
    expect(planAnchorFill(carlsberg, { ...ctx, openDate: '2026-12-16' }).write).toBeNull();
    expect(planAnchorFill(carlsberg, { ...ctx, openDate: '2027-01-20' }).write).toBeNull();
  });

  it("never touches the exchange report's row", () => {
    const report = { bidDate: '2026-12-16', totalSharesOffered: 25925665, totalAmountRaised: '1101.00', anchorInvestorsCount: 98, investorList: [{}] };
    expect(planAnchorFill(carlsberg, { ...ctx, stored: report })).toEqual({ write: null });
  });

  it('follows the page only while the stored row is still what this fill wrote', () => {
    const mine = { bidDate: '2026-12-16', totalSharesOffered: 25000000, totalAmountRaised: '1062.50', anchorInvestorsCount: null, investorList: null };
    const lastWritten = anchorFingerprint(mine);
    expect(planAnchorFill(carlsberg, { ...ctx, stored: mine, lastWritten }).write?.totalSharesOffered).toBe(25925665);
    expect(planAnchorFill(carlsberg, { ...ctx, stored: mine, lastWritten: 'other' }).write).toBeNull();
    const same = { ...mine, totalSharesOffered: 25925665, totalAmountRaised: '1101.84' };
    expect(planAnchorFill(carlsberg, { ...ctx, stored: same, lastWritten: anchorFingerprint(same) })).toEqual({ write: null });
  });
});
