'use client';

/**
 * Footer block on every page: Zerodha account-opening button plus the full
 * verbatim AP disclosure (NSE Code of Advertisement §4.1, §4.2).
 */

import { BrokerButton } from './BrokerButton';
import { ZerodhaApDisclosure } from '@/components/compliance/ZerodhaApDisclosure';
import { getBrokerById } from '@/lib/config/affiliate-links';

export function ZerodhaFooterCta() {
  const broker = getBrokerById('zerodha');
  if (!broker) return <ZerodhaApDisclosure />;

  return (
    <section id="zerodha-disclosure" aria-label="Open a demat account" data-testid="zerodha-footer-cta" className="space-y-3">
      <div className="flex justify-center">
        <BrokerButton broker={broker} source="homepage" className="min-h-11 w-full sm:w-auto" />
      </div>
      <ZerodhaApDisclosure />
    </section>
  );
}
