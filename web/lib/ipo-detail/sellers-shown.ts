import type { SellingShareholderList } from '@/lib/repositories/selling-shareholder-repository';

/** True when any current row is one a Chittorgarh fill wrote; a merge can mix such rows into another list. */
export function holdsFilledRows(rowIds: readonly string[], fillMarks: readonly string[]): boolean {
  const filled = new Set(fillMarks.flatMap((mark) => mark.split(',')));
  return rowIds.some((id) => filled.has(id));
}

/**
 * OD-333: an SME page shows sellers only when the whole list was read from the filing (the scraper saves
 * one only when it adds up to the offer for sale). A second site's rows stay a mainboard-only fill.
 */
export function sellersShown(segment: string | null | undefined, list: SellingShareholderList): SellingShareholderList {
  return segment === 'SME' && list.hasChittorgarhRows ? { rows: [], fromChittorgarh: false, hasChittorgarhRows: false } : list;
}
