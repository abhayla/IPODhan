/**
 * Listing not confirmed notice (OD-234, row E-listed-no-exchange-evidence).
 *
 * A stored LISTED row that rests on the 30-day rule alone, while both the NSE and the BSE security lists answered
 * "not listed" within the last 7 days, is shown as LISTED with this notice: the reader is told the exchange lists do not
 * carry the issue yet, not that the IPO failed (the lists hold only active securities, so a suspended or renamed
 * issue reads the same). The decision is `exchangeNotListed` in packages/shared (the same function the status ladder
 * uses); this component only renders it. The day is the IST market day, read on the server.
 */
import { Info } from 'lucide-react';
import { exchangeNotListed } from '@ipodhan/shared/utils/ipo-status-ladder';

interface ListingNotConfirmedNoticeProps {
  status: string;
  /** field_sources.witnesses of the ipos.listingDate row. */
  witnesses: unknown;
  /** IST market day, YYYY-MM-DD. */
  today: string;
}

export function showListingNotConfirmed(status: string | null | undefined, witnesses: unknown, today: string): boolean {
  return (status || '').toUpperCase() === 'LISTED' && exchangeNotListed(witnesses, today);
}

export function ListingNotConfirmedNotice({ status, witnesses, today }: ListingNotConfirmedNoticeProps) {
  if (!showListingNotConfirmed(status, witnesses, today)) return null;
  return (
    <div
      role="status"
      data-testid="listing-not-confirmed"
      aria-label="Listing not confirmed notice"
      className="flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
    >
      <Info className="h-4 w-4 mt-0.5 shrink-0" aria-hidden="true" />
      <p>
        <span className="font-semibold">Listing not confirmed.</span> The NSE and BSE lists of listed companies do not show this
        issue yet, so its listing date and trading figures are not confirmed. We will update this page when an exchange does.
      </p>
    </div>
  );
}
