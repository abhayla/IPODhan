/**
 * E-fill-anchor: the anchor block of an IPO's Chittorgarh page. Only the bid date, shares and amount are
 * read. Its lock-in dates run a day off on many IPOs and are computed from the allotment date instead.
 */
import { readChittorgarhAnchorBidDate } from './chittorgarh-detail-financials.js';

export interface CgAnchor {
  bidDate: string;
  shares: number;
  amountCrore: number;
}

export function readChittorgarhAnchor(html: string): CgAnchor | null {
  const date = readChittorgarhAnchorBidDate(html);
  if (!('value' in date)) return null;
  // One table: the two figures are taken only from the rows that follow its own "Bid Date" row.
  const m = html.match(
    /<tr><td>Bid Date<\/td>[\s\S]{0,400}?title="Shares Offered"[\s\S]{0,200}?<td class="text-end">([\d,]+)<\/td><\/tr><tr><td>Anchor Portion \([^)]*Cr\.\)<\/td><td class="text-end">([\d,.]+)<\/td>/i
  );
  if (!m) return null;
  const shares = Number(m[1].replace(/,/g, ''));
  const amountCrore = Number(m[2].replace(/,/g, ''));
  if (!Number.isInteger(shares) || shares <= 0 || !Number.isFinite(amountCrore) || amountCrore <= 0) return null;
  return { bidDate: String(date.value), shares, amountCrore };
}
