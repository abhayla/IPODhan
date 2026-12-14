'use client';

/**
 * Slim Zerodha account-opening bar (Authorised Person link) shown under the
 * header on the home page, both IPO hubs and every IPO page. The verbatim AP
 * disclosure (compact, 11px) sits directly beside the link; the footer holds the full block (NSE Code of Advertisement §4.1,
 * §4.2; SEBI Feb 2026 circular). No return, price or "free" claims.
 */

import { BrokerButton } from './BrokerButton';
import { ZerodhaApDisclosure } from '@/components/compliance/ZerodhaApDisclosure';
import { getBrokerById } from '@/lib/config/affiliate-links';

interface ZerodhaReferralBarProps {
  source: 'ipo_detail' | 'homepage';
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
        <ZerodhaApDisclosure variant="compact" />
      </div>
    </aside>
  );
}
