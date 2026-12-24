/**
 * E-fill-anchor / D94: what the Chittorgarh page may write into `anchor_investors`. The exchange's anchor
 * report wins: a row this fill did not write is never touched, and the report's own write replaces the
 * whole row when it is read.
 */
import type { CgAnchor } from '../scrapers/chittorgarh-detail-anchor.js';

const RUPEES_PER_CRORE = 10_000_000;
/** The page rounds the amount to two decimals of a crore. */
const ROUNDING_RUPEES = 50_000;
/** Anchors bid on the working day before the issue opens; this spans a long holiday run. */
const MAX_DAYS_BEFORE_OPEN = 10;

export interface StoredAnchorRow {
  bidDate: string;
  totalSharesOffered: number;
  totalAmountRaised: string;
  anchorInvestorsCount: number | null;
  investorList: unknown[] | null;
}

export interface AnchorContext {
  stored: StoredAnchorRow | null;
  /** The fingerprint of the row this fill wrote last. */
  lastWritten: string | undefined;
  priceMin: number | string | null;
  priceMax: number | string | null;
  openDate: string | null;
}

export type AnchorFill = Pick<StoredAnchorRow, 'bidDate' | 'totalSharesOffered' | 'totalAmountRaised'>;

export const anchorFingerprint = (r: AnchorFill): string =>
  `${r.bidDate}|${r.totalSharesOffered}|${Number(r.totalAmountRaised).toFixed(2)}`;

/** Anchors pay one price inside the band, so the amount must be the shares times a whole rupee in it. */
function priceFits(a: CgAnchor, min: number, max: number): boolean {
  const amount = a.amountCrore * RUPEES_PER_CRORE;
  const price = Math.round(amount / a.shares);
  return price >= min && price <= max && Math.abs(a.shares * price - amount) <= ROUNDING_RUPEES + 1;
}

export function planAnchorFill(page: CgAnchor | null, ctx: AnchorContext): { write: AnchorFill | null; refused?: string } {
  if (!page) return { write: null };
  const { stored } = ctx;
  if (stored && (stored.anchorInvestorsCount !== null || stored.investorList !== null || anchorFingerprint(stored) !== ctx.lastWritten)) {
    return { write: null };
  }
  const min = Number(ctx.priceMin ?? 0);
  const max = Number(ctx.priceMax ?? 0);
  if (!(min > 0 && max >= min) || !priceFits(page, min, max)) {
    return { write: null, refused: `anchor: shares times price does not give the amount (${page.shares} shares, ${page.amountCrore} Cr, band ${min}-${max})` };
  }
  const days = ctx.openDate ? (Date.parse(ctx.openDate) - Date.parse(page.bidDate)) / 86_400_000 : NaN;
  if (!(days > 0 && days <= MAX_DAYS_BEFORE_OPEN)) {
    return { write: null, refused: `anchor: bid date ${page.bidDate} does not fit an issue opening ${ctx.openDate ?? 'on an unknown date'}` };
  }
  const write = { bidDate: page.bidDate, totalSharesOffered: page.shares, totalAmountRaised: page.amountCrore.toFixed(2) };
  return { write: stored && anchorFingerprint(stored) === anchorFingerprint(write) ? null : write };
}
