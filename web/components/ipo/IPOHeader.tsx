'use client';

import { useCutoffNow } from '@/components/listing/ipo-status';
import { biddingEnded } from '@ipodhan/shared/utils/bidding-cutoff';

import { IPO, IPOStatus, IpoDetails } from '@/lib/db/types';
import { nextDateLabel } from '@/lib/utils/ipo-next-date';

interface IPOHeaderProps {
  ipo: IPO & {
    /** Only the cut-off crosses into this client component; the rest of the details row stays on the server. */
    ipoDetails?: Pick<IpoDetails, 'upiCutoffTime'> | null;
  };
  /** OD-234: a stored LISTED row with fresh NSE and BSE "not listed" answers shows this label in place of the Listed chip. */
  listingNotConfirmed?: boolean;
}

// Light tonal chips matching the listing-table status system (ipo-status.tsx) —
// no saturated fills / purple, one calm palette across the product (R22 #3).
const getStatusConfig = (status: IPOStatus) => {
  switch (status) {
    case 'UPCOMING':
      return { color: 'bg-primary/10 text-primary', label: 'Upcoming' };
    case 'OPEN':
      return { color: 'bg-green-50 text-green-700', label: 'Open Now' };
    case 'CLOSED':
      return { color: 'bg-gray-100 text-gray-600', label: 'Closed' };
    case 'LISTED':
      return { color: 'bg-emerald-50 text-emerald-700', label: 'Listed' };
    case 'WITHDRAWN':
      return { color: 'bg-red-50 text-red-700', label: 'Withdrawn' };
    case 'POSTPONED':
      return { color: 'bg-amber-50 text-amber-800', label: 'Postponed' };
    case 'DELISTED':
      return { color: 'bg-red-50 text-red-700', label: 'Delisted' };
    default:
      return { color: 'bg-gray-100 text-gray-600', label: status };
  }
};

const getOfferingTypeConfig = (offeringType: string | null) => {
  switch (offeringType) {
    case 'IPO':
      return {
        color: 'bg-green-50 text-green-700 border-green-300',
        label: 'IPO',
        showWarning: false
      };
    case 'TENDER':
      return {
        color: 'bg-orange-50 text-orange-700 border-orange-300',
        label: 'Open Offer',
        showWarning: true
      };
    case 'RIGHTS':
      return {
        color: 'bg-purple-50 text-purple-700 border-purple-300',
        label: 'Rights Issue',
        showWarning: true
      };
    case 'OFS':
      return {
        color: 'bg-amber-50 text-amber-700 border-amber-300',
        label: 'OFS',
        showWarning: true
      };
    case 'FPO':
      return {
        color: 'bg-cyan-50 text-cyan-700 border-cyan-300',
        label: 'FPO',
        showWarning: false
      };
    default:
      return {
        color: 'bg-gray-50 text-gray-700 border-gray-300',
        label: offeringType || '',
        showWarning: false
      };
  }
};

/**
 * IPOHeader component displays the hero section with company information
 * Includes company name, logo (or placeholder), status badge, and rating
 */
export function IPOHeader({ ipo, listingNotConfirmed = false }: IPOHeaderProps) {
  // OD-220: a stored OPEN reads Closed once the bidding cut-off of the close day has passed (the stored status stays
  // OPEN to day end). `now` is null until hydrated so server and first client render agree.
  const cutoffNow = useCutoffNow();
  const biddingOver =
    ipo.status === 'OPEN' && !!ipo.closeDate && cutoffNow != null &&
    biddingEnded(String(ipo.closeDate), cutoffNow, ipo.ipoDetails?.upiCutoffTime);
  const statusConfig = listingNotConfirmed ? { color: 'bg-amber-50 text-amber-800', label: 'Listing not confirmed' } : getStatusConfig(biddingOver ? 'CLOSED' : ipo.status);
  const offeringTypeConfig = getOfferingTypeConfig(ipo.offeringType);
  // An exchange is known before its symbol is, so either one alone still shows.
  const exchangeChip = [ipo.listingExchanges?.join(' + '), ipo.symbol].filter(Boolean).join(' · ');
  const heroDate = biddingOver
    ? nextDateLabel({ status: 'CLOSED', openDate: null, closeDate: null, allotmentDate: ipo.allotmentDate ?? null, listingDate: null })
    : nextDateLabel({
        status: ipo.status,
        openDate: ipo.openDate ?? null,
        closeDate: ipo.closeDate ?? null,
        allotmentDate: ipo.allotmentDate ?? null,
        listingDate: ipo.listingDate ?? null,
      });

  return (
    <div className="w-full border-b bg-card py-[18px] md:py-6 lg:py-7">
      <div className="container mx-auto px-4">
        <div className="grid grid-cols-1 gap-6">

          {/* Company Info */}
          <div className="space-y-2">
            <h1 className="text-[26px] font-bold leading-[1.15] md:text-[32px] lg:text-4xl [text-wrap:balance]">
              {ipo.companyName}
            </h1>

            {/* One chip row: status, exchange and symbol, segment, offering type, sector */}
            <div className="flex flex-wrap items-center gap-1.5">
              <span className={`ds-chip border-transparent font-bold whitespace-nowrap ${statusConfig.color}`}>
                {statusConfig.label}
                {!listingNotConfirmed && heroDate ? ` · ${heroDate}` : ''}
              </span>
              {exchangeChip && <span className="ds-chip">{exchangeChip}</span>}
              {ipo.segment && <span className="ds-chip">{ipo.segment}</span>}
              {offeringTypeConfig.label && (
                <span
                  className={`ds-chip ${offeringTypeConfig.color} ${offeringTypeConfig.showWarning ? 'ring-2 ring-offset-2 ring-current' : ''}`}
                  title={offeringTypeConfig.showWarning ? 'This is not a traditional IPO' : undefined}
                >
                  {offeringTypeConfig.showWarning && <span className="mr-1">⚠️</span>}
                  {offeringTypeConfig.label}
                </span>
              )}
              {ipo.sector && <span className="ds-chip">{ipo.sector}</span>}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
