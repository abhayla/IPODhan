/**
 * AffiliateSection Component
 *
 * "Apply for this IPO" section for IPO detail pages.
 * Features:
 * - Displays all active broker buttons
 * - Tracks clicks with IPO context
 * - Mobile-responsive layout
 * - Clear call-to-action
 *
 * @component
 */

'use client';

import { useReaderStatus } from '@/components/listing/ipo-status';
import { BrokerButton } from './BrokerButton';
import { affiliateConfig } from '@/lib/config/affiliate-links';

interface AffiliateSectionProps {
  ipoId: string;
  companyName?: string; // Optional for future use
  /** UPCOMING reads "Get ready": a reader cannot apply before bidding opens. */
  status?: string;
  openDate?: string | null;
  /** IST calendar day (YYYY-MM-DD) from the server render; an open date behind it is not worded as "opens". */
  todayIst?: string;
  /** With the IPO's own cut-off, removes the block from an open or cached page once bidding ends. */
  closeDate?: string | null;
  upiCutoffTime?: string | null;
}

export function AffiliateSection({ ipoId, status, openDate, todayIst, closeDate, upiCutoffTime }: AffiliateSectionProps) {
  const readerNow = useReaderStatus(status ?? '', closeDate, upiCutoffTime);
  if (status === 'OPEN' && readerNow === 'CLOSED') return null;
  const upcoming = status === 'UPCOMING';
  const opens = openDate
    ? new Date(openDate).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })
    : null;
  const openPast = !!openDate && !!todayIst && openDate.slice(0, 10) < todayIst;
  const bidding = !opens ? 'dates are not announced yet' : openPast ? `date: ${opens}` : `opens on ${opens}`;
  return (
    <div className="ds-card">
      <div className="space-y-4">
        {/* Header */}
        <div>
          <h2 className="ds-card-title">{upcoming ? 'Get ready for this IPO' : 'Apply for this IPO'}</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {upcoming
              ? `Bidding ${bidding}. Open a demat account with Zerodha${openPast ? '' : ' before then'}, or use your own broker's app.`
              : "Apply through your own broker's app, or open a demat account with Zerodha."}
          </p>
        </div>

        {/* Broker Buttons */}
        <div className="flex flex-col gap-3 sm:flex-row">
          {affiliateConfig.brokers.filter((b) => b.id === 'zerodha').map((broker) => (
            <BrokerButton
              key={broker.id}
              broker={broker}
              source="ipo_detail"
              ipoId={ipoId}
              size="lg"
              className="sm:max-w-[220px] flex-1"
            />
          ))}
        </div>

        {/* Disclaimer + Zerodha AP disclosure (verbatim, beside the link) */}
        <p className="text-xs text-muted-foreground">
          {affiliateConfig.disclaimer.shortText}
        </p>
      </div>
    </div>
  );
}
