/**
 * /affiliates promotes Zerodha only and is never an empty dead end.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';

const getActiveBrokers = vi.fn();
vi.mock('@/lib/services/broker-affiliate-service', () => ({ getActiveBrokers: () => getActiveBrokers() }));

import AffiliatesPage from '@/app/affiliates/page';

const row = (brokerName: string, affiliateUrl: string) => ({ brokerName, affiliateUrl, brokerLogo: null, displayText: null });

describe('/affiliates', () => {
  beforeEach(() => getActiveBrokers.mockReset());

  it('falls back to the configured Zerodha link when the table is empty', async () => {
    getActiveBrokers.mockResolvedValue([]);
    render(await AffiliatesPage());
    const cards = screen.getAllByTestId('broker-card');
    expect(cards).toHaveLength(1);
    expect(cards[0].textContent).toContain('Zerodha');
    expect(screen.getByRole('link', { name: /Open Zerodha account/ })).toHaveAttribute('href', expect.stringContaining('signup.zerodha.com'));
    // the AP disclosure lives in the site footer (owner, 14 Dec), not on the card
    expect(screen.queryByTestId('zerodha-ap-disclosure')).toBeNull();
    expect(document.body.textContent).not.toContain('Broker details are being updated');
  });

  it('never shows a non-Zerodha broker row', async () => {
    getActiveBrokers.mockResolvedValue([
      row('Angel One', 'https://example.test/angel'),
      row('Zerodha', 'https://example.test/zerodha'),
    ]);
    render(await AffiliatesPage());
    expect(screen.getAllByTestId('broker-card')).toHaveLength(1);
    expect(screen.queryByText(/Angel One/)).toBeNull();
    expect(screen.getByRole('link', { name: /Open Zerodha account/ })).toHaveAttribute('href', 'https://example.test/zerodha');
  });
});
