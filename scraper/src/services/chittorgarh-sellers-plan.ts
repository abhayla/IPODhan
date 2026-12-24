/**
 * E-fill-selling-shareholders / D94: whether the page's sellers may be stored. One pure decision for the live
 * cycle and any first fill (OD-187). A blank list is filled, our own list follows the page (and is removed
 * when the page no longer supports it), any other list stays; and the sellers must add up to the offer for sale we show, else the block stays blank.
 */
import type { CgSeller, CgSellers } from '../scrapers/chittorgarh-detail-sellers.js';

export interface StoredSellerRow {
  id: string;
  name: string;
  sharesOffered: number | null;
  amountInr: string | null;
}

export interface StoredSellers {
  rows: StoredSellerRow[];
  /** The offer for sale the page shows, in rupees (`ipo_details.ofs_issue`). */
  ofsIssueInr: number | null;
  /** The offer for sale in shares, where stored. */
  ofsShares: number | null;
}

export const sellerFingerprint = (rows: readonly { id: string }[]): string => rows.map((r) => r.id).sort().join(',');

/** A few shares of rounding between a cover page and a table. */
const SHARE_SLACK = 10;
const RUPEE_SLACK = 0.005;

function mismatch(sellers: readonly CgSeller[], stored: StoredSellers): string | null {
  const shares = sellers.every((s) => s.sharesOffered !== null) ? sellers.reduce((n, s) => n + s.sharesOffered!, 0) : null;
  const rupees = sellers.every((s) => s.amountInr !== null) ? sellers.reduce((n, s) => n + s.amountInr!, 0) : null;
  const checks: boolean[] = [];
  // The rupee figure is the offer for sale the page shows; without it there is nothing to hold the list against.
  if (rupees === null || !stored.ofsIssueInr) return 'selling shareholders: our offer for sale is not known, the total cannot be checked';
  const rupeesAgree = Math.abs(rupees - stored.ofsIssueInr) <= stored.ofsIssueInr * RUPEE_SLACK;
  const sharesAgree = shares === null || !stored.ofsShares || Math.abs(shares - stored.ofsShares) <= SHARE_SLACK;
  return rupeesAgree && sharesAgree ? null : 'selling shareholders: they do not add up to our offer for sale';
}

const rowText = (name: string, shares: number | null, rupees: number | null): string => `${name}|${shares}|${rupees}`;

export function planSellersFill(
  page: CgSellers,
  stored: StoredSellers,
  lastWritten: string | undefined
): { rows: CgSeller[] | null; refused: string | null } {
  const mine = stored.rows.length > 0 && sellerFingerprint(stored.rows) === lastWritten;
  if (stored.rows.length > 0 && !mine) return { rows: null, refused: null };
  // An empty list takes the fill's own rows back: the page stopped printing them, or they no longer add up.
  const takeBack = mine ? [] : null;
  if (page.sellers.length === 0) return { rows: takeBack, refused: null };
  // D103: a row with no amount (Travelstack) means the list cannot be shown as full, so none of it is stored.
  const refused = page.sellers.some((s) => !(Number(s.amountInr) > 0))
    ? 'selling shareholders: a row has no amount'
    : mismatch(page.sellers, stored);
  if (refused) return { rows: takeBack, refused };
  // D103: a holder's share count is a share count. It proves the list adds up and is not stored.
  const rows = page.sellers.map((s) => ({ ...s, sharesOffered: null }));
  const have = stored.rows.map((r) => rowText(r.name, r.sharesOffered, r.amountInr === null ? null : Number(r.amountInr))).sort();
  const next = rows.map((s) => rowText(s.name, s.sharesOffered, s.amountInr)).sort();
  return { rows: have.join(';') === next.join(';') ? null : rows, refused: null };
}
