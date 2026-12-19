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

import { BrokerButton } from './BrokerButton';
import { affiliateConfig } from '@/lib/config/affiliate-links';

interface AffiliateSectionProps {
  ipoId: string;
  companyName?: string; // Optional for future use
  /** UPCOMING reads "Get ready": a reader cannot apply before bidding opens. */
  status?: string;
  openDate?: string | null;
}

export function AffiliateSection({ ipoId, status, openDate }: AffiliateSectionProps) {
  const upcoming = status === 'UPCOMING';
  const opens = openDate
    ? new Date(openDate).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })
    : null;
  return (
    <div className="rounded-lg border bg-card p-6 shadow-sm">
      <div className="space-y-4">
        {/* Header */}
        <div>
          <h2 className="text-xl font-semibold">{upcoming ? 'Get ready for this IPO' : 'Apply for this IPO'}</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {upcoming
              ? `Bidding ${opens ? `opens on ${opens}` : 'dates are not announced yet'}. Open a demat account with Zerodha before then, or use your own broker's app.`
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
