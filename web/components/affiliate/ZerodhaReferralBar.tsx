'use client';

/**
 * Slim Zerodha account-opening bar (Authorised Person link) shown under the
 * header on the home page, both IPO hubs and every IPO page. The verbatim AP
 * disclosure lives in the site footer on every page (owner decision, 14 Dec);
 * the footer also carries an account-opening button. No return, price or
 * "free" claims.
 */

import { BrokerButton } from './BrokerButton';
import { getBrokerById, type AffiliateClickSource } from '@/lib/config/affiliate-links';

interface ZerodhaReferralBarProps {
  source: AffiliateClickSource;
  ipoId?: string;
}

export function ZerodhaReferralBar({ source, ipoId }: ZerodhaReferralBarProps) {
  const broker = getBrokerById('zerodha');
  if (!broker) return null;

  return (
    <aside aria-label="Open a demat account" className="border-b bg-muted/30" data-testid="zerodha-referral-bar">
      <div className="container mx-auto space-y-2 px-4 py-3">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm text-foreground">
            Planning to apply for an IPO? You need a demat account.
          </p>
          <BrokerButton
            broker={broker}
            source={source}
            ipoId={ipoId}
            className="min-h-11 w-full sm:w-auto"
          />
        </div>
      </div>
    </aside>
  );
}
