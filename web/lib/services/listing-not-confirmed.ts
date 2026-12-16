/**
 * OD-234 part 3: whether the detail page labels a stored LISTED row "Listing not confirmed".
 * Builds the facts the status ladder's own loader uses (status-updater-service.ts dbListingEvidenceLoader), so the page
 * and the ladder agree: the listing price is listing_performance.listing_price when positive, else the price stored on
 * the IPO row (listing_price_historical). The decision is the shared `listingNotConfirmed`.
 */
import { listingNotConfirmed } from '@ipodhan/shared/utils/ipo-status-ladder';

export interface ListingNotConfirmedInput {
  ipo: {
    status: string | null;
    openDate: string | Date | null;
    closeDate: string | Date | null;
    listingDate: string | Date | null;
    listingPriceHistorical?: string | number | null;
  };
  listingPerformancePrice: string | number | null | undefined;
  /** The ipos.listingDate field_sources row: its source and its witnesses. */
  dateRow: { source?: string | null; witnesses?: unknown } | null;
  /** IST market day, YYYY-MM-DD. */
  today: string;
}

const day = (d: string | Date | null): string | null => (d ? String(d instanceof Date ? d.toISOString() : d).slice(0, 10) : null);

export function computeListingNotConfirmed(i: ListingNotConfirmedInput): boolean {
  const performance = Number(i.listingPerformancePrice) > 0 ? (i.listingPerformancePrice ?? null) : null;
  return listingNotConfirmed({
    status: i.ipo.status,
    today: i.today,
    closeDate: day(i.ipo.closeDate),
    openDate: day(i.ipo.openDate),
    listingDate: day(i.ipo.listingDate),
    listingDateSource: i.dateRow?.source ?? null,
    listingDateWitnesses: i.dateRow?.witnesses ?? null,
    listingPrice: performance ?? i.ipo.listingPriceHistorical ?? null,
  });
}
