import type { SellingShareholderList } from '@/lib/repositories/selling-shareholder-repository';

/**
 * OD-333: an SME page shows sellers only when the list was read from the filing (the scraper saves one
 * only when it adds up to the offer for sale). A second site's list stays a mainboard-only fill.
 */
export function sellersShown(segment: string | null | undefined, list: SellingShareholderList): SellingShareholderList {
  return segment === 'SME' && list.fromChittorgarh ? { rows: [], fromChittorgarh: false } : list;
}
