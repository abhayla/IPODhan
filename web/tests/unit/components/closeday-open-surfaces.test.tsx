/** Requirement 9.3: a page cached, or a tab opened, before the cut-off must not say open after it. */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, within } from '@testing-library/react';

vi.mock('@/components/affiliate/BrokerButton', () => ({ BrokerButton: () => <button>Open account</button> }));
vi.mock('@/hooks/use-magnetic-hover', () => ({ useMagneticHover: () => ({ ref: { current: null }, style: {} }) }));

import { AffiliateSection } from '@/components/affiliate/AffiliateSection';
import { HomePulseRibbon } from '@/components/home/HomePulseRibbon';
import { IPOCard } from '@/components/ipo/IPOCard';
import { IPOCardEnhanced } from '@/components/ipo/IPOCardEnhanced';
import { MyIposStrip } from '@/components/watchlist/MyIposStrip';

const CLOSE = '2026-12-15';
const at = (iso: string) => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(iso));
};
const BEFORE = '2026-12-15T11:29:00Z'; // 16:59 IST
const AFTER = '2026-12-15T11:31:00Z'; // 17:01 IST

const ipo = {
  id: 'x', slug: 'probe', companyName: 'Probe Ltd', status: 'OPEN', offeringType: 'IPO', segment: 'MAINBOARD',
  openDate: '2026-12-13', closeDate: CLOSE, subscriptions: [], rating: null,
} as never;

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.localStorage.clear();
});

describe('the Apply block', () => {
  const section = () => <AffiliateSection ipoId="x" status="OPEN" closeDate={CLOSE} />;
  it('16:59: offered', () => {
    at(BEFORE);
    render(section());
    expect(screen.getByText('Apply for this IPO')).toBeTruthy();
  });
  it('17:01: gone', () => {
    at(AFTER);
    render(section());
    expect(screen.queryByText('Apply for this IPO')).toBeNull();
  });
  it('17:01 with a later IPO cut-off (19:00): still offered', () => {
    at(AFTER);
    render(<AffiliateSection ipoId="x" status="OPEN" closeDate={CLOSE} upiCutoffTime="7:00 PM" />);
    expect(screen.getByText('Apply for this IPO')).toBeTruthy();
  });
});

describe('the home "Open now" count', () => {
  const ribbon = () => <HomePulseRibbon cells={[{ label: 'Open now', value: 2 }]} openCloseDates={[CLOSE, '2026-12-17']} />;
  const count = () => screen.getByText('Open now').nextElementSibling?.textContent;
  it('16:59: both', () => {
    at(BEFORE);
    render(ribbon());
    expect(count()).toBe('2');
  });
  it('17:01: only the later one', () => {
    at(AFTER);
    render(ribbon());
    expect(count()).toBe('1');
  });
});

describe.each([
  ['IPOCard', IPOCard],
  ['IPOCardEnhanced', IPOCardEnhanced],
])('%s on the dashboard', (_name, Card) => {
  it('16:59: Open', () => {
    at(BEFORE);
    render(<Card ipo={ipo} />);
    expect(screen.getAllByText('Open').length).toBeGreaterThan(0);
  });
  it('17:01: Closed', () => {
    at(AFTER);
    render(<Card ipo={ipo} />);
    expect(screen.getAllByText('Closed').length).toBeGreaterThan(0);
    expect(screen.queryByText('Open')).toBeNull();
  });
});

describe('My IPOs', () => {
  it('17:01: a saved IPO reads Closed', async () => {
    at(AFTER);
    window.localStorage.setItem('ipodhan:watchlist:v1', JSON.stringify(['probe']));
    render(<MyIposStrip candidates={[{ slug: 'probe', companyName: 'Probe Ltd', status: 'OPEN', openDate: '2026-12-13', closeDate: CLOSE, listingDate: null, totalSubscription: 2 }]} />);
    const strip = await screen.findByTestId('my-ipos');
    expect(within(strip).getByText('Closed')).toBeTruthy();
    expect(within(strip).queryByText('Open now')).toBeNull();
  });
});
