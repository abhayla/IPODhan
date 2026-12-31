/**
 * Unit tests for SubscriptionDashboard header framing (T-302 / P3-15)
 *
 * "Real-time tracking for {companyName}" is only honest while bidding is
 * ongoing — a LISTED IPO's dashboard kept that present-tense framing days
 * after the IPO had already listed (round-5 review finding P3-15).
 */

import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { SubscriptionDashboard } from '@/components/ipo/charts/SubscriptionDashboard';
import type { SubscriptionDataRaw } from '@/lib/utils/chart-data';
import { pageSubscriptionFinality } from '@/lib/ipo-detail/page-subscription-finality';
import type { SubscriptionFinality } from '@ipodhan/shared/utils/subscription-finality';

/** The page converts the stored verdict before the browser gets it; the tests go through the same door. */
function Dash({ finality, ...props }: Omit<React.ComponentProps<typeof SubscriptionDashboard>, 'finality'> & { finality?: SubscriptionFinality }) {
  return <SubscriptionDashboard {...props} finality={finality && pageSubscriptionFinality(finality, props.closeDate)} />;
}

vi.mock('@/components/ipo/charts/base/AreaChartBase', () => ({
  AreaChartBase: () => <div data-testid="area-chart-stub" />,
}));

const subscriptions: SubscriptionDataRaw[] = [
  {
    id: 'sub-1',
    timestamp: '2025-08-12',
    totalSubscription: 108,
    subscriptionQIB: 50,
    subscriptionNII: 40,
    subscriptionRetail: 18,
  },
];

describe('SubscriptionDashboard — status-aware header (P3-15)', () => {
  it('shows "Real-time tracking" while the IPO is OPEN', () => {
    render(
      <Dash
        subscriptions={subscriptions}
        latestSubscription={subscriptions[0]}
        companyName="Test Co Ltd"
        closeDate={new Date('2025-08-14')}
        status="OPEN"
      />
    );

    expect(screen.getByText(/Real-time tracking for Test Co Ltd/)).toBeInTheDocument();
  });

  it('shows "Final subscription data" — never "Real-time" — for a LISTED IPO', () => {
    render(
      <Dash
        subscriptions={subscriptions}
        latestSubscription={{ ...subscriptions[0], timestamp: '2025-08-14T13:05:00.000Z' }}
        companyName="Test Co Ltd"
        closeDate={new Date('2025-08-14')}
        status="LISTED"
        finality={{ state: 'confirmed' }}
      />
    );

    expect(screen.getByText(/Final subscription data for Test Co Ltd/)).toBeInTheDocument();
    expect(screen.queryByText(/Real-time tracking/)).not.toBeInTheDocument();
  });
});

describe('SubscriptionDashboard — figures stay visible while the trend is collapsed', () => {
  it('shows the total and QIB/NII/Retail rows with a labelled toggle, trend hidden', () => {
    const rich = [
      { ...subscriptions[0], qibSubscription: 50, niiSubscription: 40, retailSubscription: 18 },
    ] as unknown as SubscriptionDataRaw[];
    render(
      <Dash
        subscriptions={rich}
        latestSubscription={rich[0]}
        companyName="Test Co Ltd"
        closeDate={new Date('2025-08-14')}
        status="OPEN"
      />
    );

    expect(screen.getAllByText('108.00x')).toHaveLength(2); // headline and the table's Total row
    expect(screen.getByText('QIB (ex anchor)')).toBeInTheDocument();
    expect(screen.getByText('50.00x')).toBeInTheDocument();
    expect(screen.getByText('Retail')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show trend' })).toHaveTextContent('Show trend');
    expect(screen.queryByTestId('area-chart-stub')).not.toBeInTheDocument();
  });

  it('prints no "0.00x" headline when the latest snapshot has no total', () => {
    const noTotal: SubscriptionDataRaw[] = [{ id: 's', timestamp: '2025-08-12', totalSubscription: null as unknown as number }];
    render(
      <Dash subscriptions={noTotal} latestSubscription={noTotal[0]} companyName="Test Co Ltd" closeDate={null} status="OPEN" />
    );
    expect(screen.queryByText('0.00x')).not.toBeInTheDocument();
  });

  it('does not call a reading from before bidding closed final (Cloud Interiors: 2.35x against 21.14x)', () => {
    render(
      <Dash
        subscriptions={subscriptions}
        latestSubscription={{ ...subscriptions[0], timestamp: '2025-08-13T17:00:00.000Z' }}
        companyName="Test Co Ltd"
        closeDate={new Date('2025-08-14')}
        status="LISTED"
      />
    );

    expect(screen.queryByText(/Final subscription data/)).not.toBeInTheDocument();
    expect(screen.getByText(/before bidding closed/)).toHaveTextContent('13 Aug, 10:30 PM IST');
  });

  const afterCloseReading = { ...subscriptions[0], timestamp: '2025-08-14T13:05:00.000Z' };
  const listed = { subscriptions, latestSubscription: afterCloseReading, companyName: 'Test Co Ltd', closeDate: new Date('2025-08-14'), status: 'LISTED' };

  it('does not say Final for a single unconfirmed reading of a CLOSED issue', () => {
    render(<Dash {...listed} status="CLOSED" />);

    expect(screen.queryByText(/Final/)).not.toBeInTheDocument();
    expect(screen.getByText(/not yet confirmed as final/)).toHaveTextContent('14 Aug, 6:35 PM IST');
  });

  it('calls it the last reading, with date and time, once the issue is listed', () => {
    render(<Dash {...listed} />);

    expect(screen.queryByText(/Final|not yet confirmed/)).not.toBeInTheDocument();
    expect(screen.getByText(/Last reading, /)).toHaveTextContent('Last reading, 14 Aug 2025, 6:35 PM IST, for Test Co Ltd');
  });

  it('says which definition agreed when Chittorgarh confirmed an SME total', () => {
    render(<Dash {...listed} isSme finality={{ state: 'confirmed', agreedWithChittorgarh: 'SAME' }} />);

    expect(screen.getByText(/Final subscription data/)).toBeInTheDocument();
    expect(screen.getByText(/leaves out the market maker/)).toBeInTheDocument();
  });

  it("dates a second-site figure without naming the site or claiming the exchange's count", () => {
    render(<Dash {...listed} isSme finality={{ state: 'chittorgarh', asOn: '2025-08-14T13:35:00.000Z' }} />);

    expect(screen.getByText(/^Final figures/)).toHaveTextContent('14 Aug 2025, 7:05 PM IST');
    expect(screen.queryByText(/Chittorgarh/)).not.toBeInTheDocument();
    expect(screen.getByText(/leaves out the market maker/)).toBeInTheDocument();
    expect(screen.queryByText(/As the exchange counts/)).not.toBeInTheDocument();
  });

  // A figure only Chittorgarh supplied is final only from a table timed 19:00 IST on the close day or later
  // (E-final-pass-gaps-30dec; Sobo Films: table of 17:53 on the close day).
  it.each([
    ['17:53 on the close day', '2025-08-14T12:23:00.000Z'],
    ['one second before 19:00', '2025-08-14T13:29:59.000Z'],
    ['no time', null],
  ])('does not call a second-site figure final: table %s', (_n, asOn) => {
    render(<Dash {...listed} finality={{ state: 'chittorgarh', asOn }} />);

    expect(screen.queryByText(/Final/)).not.toBeInTheDocument();
    expect(screen.getByText(/Last reading, /)).toHaveTextContent('for Test Co Ltd');
    expect(screen.getByText('These totals are not from the exchange.')).toBeInTheDocument();
  });

  it.each([
    ['19:00 on the close day', { state: 'chittorgarh', asOn: '2025-08-14T13:30:00.000Z' } as const],
    ['a later day', { state: 'chittorgarh', asOn: '2025-08-15T04:00:00.000Z' } as const],
    ['an early table the exchange has since agreed with', { state: 'chittorgarh', asOn: '2025-08-14T12:23:00.000Z', exchangeAgreed: true } as const],
  ])('calls a second-site figure final: %s', (_n, finality) => {
    render(<Dash {...listed} finality={finality} />);

    expect(screen.getByText(/Final subscription data/)).toBeInTheDocument();
  });

  it('says not yet confirmed for an early second-site figure of a CLOSED issue', () => {
    render(<Dash {...listed} status="CLOSED" finality={{ state: 'chittorgarh', asOn: '2025-08-14T12:23:00.000Z' }} />);

    expect(screen.queryByText(/Final/)).not.toBeInTheDocument();
    expect(screen.getByText(/not yet confirmed as final/)).toBeInTheDocument();
  });
});

describe('SubscriptionDashboard: which shares-on-offer count the total uses (E-final-sub-base-difference)', () => {
  const MAINBOARD = /They count the shares on offer at the lowest price of the band\. Sites that use the final price can show a higher number\./;
  const SME = /Sites that leave them out can show a higher number\./;
  const reading = (scope: string | null) =>
    ({ ...subscriptions[0], timestamp: '2025-08-14T13:05:00.000Z', scope }) as unknown as SubscriptionDataRaw;
  const show = (props: Partial<Parameters<typeof SubscriptionDashboard>[0]>, scope: string | null = 'CONSOLIDATED') =>
    render(
      <Dash
        subscriptions={[reading(scope)]}
        latestSubscription={reading(scope)}
        companyName="Test Co Ltd"
        closeDate={new Date('2025-08-14')}
        status="LISTED"
        priceBand={{ min: 104, max: 110 }}
        finality={{ state: 'confirmed' }}
        {...props}
      />
    );

  it('says it for a mainboard NSE and BSE figure with two band prices', () => {
    show({});
    expect(screen.getByText(MAINBOARD)).toBeInTheDocument();
  });

  it.each([
    ['one price', { priceBand: { min: 110, max: 110 } }, 'CONSOLIDATED'],
    ['a figure that matches Chittorgarh as printed', { finality: { state: 'confirmed', agreedWithChittorgarh: 'SAME' } as const }, 'CONSOLIDATED'],
    ['no band', { priceBand: null }, 'CONSOLIDATED'],
    ['a Chittorgarh figure', { finality: { state: 'chittorgarh', asOn: null } as const }, 'CONSOLIDATED'],
    ['a reading with no exchange label', {}, null],
    ['one exchange only', {}, 'BSE_ONLY'],
  ])('does not say it for %s', (_name, props, scope) => {
    show(props, scope);
    expect(screen.queryByText(MAINBOARD)).not.toBeInTheDocument();
  });

  it('adds the SME line to the market maker line, never to a Chittorgarh figure', () => {
    const { unmount } = show({ isSme: true });
    expect(screen.getByText(SME)).toHaveTextContent("includes the market maker's reserved shares");
    expect(screen.queryByText(MAINBOARD)).not.toBeInTheDocument();
    unmount();
    show({ isSme: true, finality: { state: 'chittorgarh', asOn: null } });
    expect(screen.queryByText(SME)).not.toBeInTheDocument();
  });
});

describe('SubscriptionDashboard: categories no exchange gave (OD-319)', () => {
  const show = (publicCategories?: string[]) =>
    render(<Dash subscriptions={subscriptions} latestSubscription={subscriptions[0]} companyName="Test Co Ltd" status="LISTED" isSme publicCategories={publicCategories} />);

  it('names the figures that did not come from the exchange, without naming the site (OD-258)', () => {
    show(['QIB', 'NII', 'Retail']);
    expect(screen.getByText('QIB, NII and Retail figures are not from the exchange.')).toBeInTheDocument();
  });

  it('names one figure in the singular and says nothing when none did', () => {
    const { unmount } = show(['QIB']);
    expect(screen.getByText('The QIB figure is not from the exchange.')).toBeInTheDocument();
    unmount();
    show([]);
    expect(screen.queryByText(/not from the exchange/)).not.toBeInTheDocument();
  });
});

// Oswal Cables and Transline Technologies, closed 30 Dec 2026 (E-final-pass-gaps-30dec): the text each page gives
// once no mark is taken from Chittorgarh's 17:54 table.
describe.each([
  ['Oswal Cables', 5.89],
  ['Transline Technologies', 12.2],
])('SubscriptionDashboard: %s after closing', (companyName, total) => {
  const show = (timestamp: string, finality: { state: 'unconfirmed' } | { state: 'confirmed' }) => {
    const reading = { id: 's', timestamp, totalSubscription: total };
    render(<Dash subscriptions={[reading]} latestSubscription={reading} companyName={companyName} closeDate={new Date('2026-12-30')} status="CLOSED" finality={finality} />);
  };

  it.each([
    ['the 18:03 reading', '2026-12-30T12:33:00.000Z', '30 Dec, 6:03 PM IST'],
    ["the exchange's later answer, seen once", '2026-12-30T13:30:00.000Z', '30 Dec, 7:00 PM IST'],
  ])('%s: not yet confirmed', (_n, timestamp, time) => {
    show(timestamp, { state: 'unconfirmed' });

    expect(screen.getByText(/not yet confirmed as final/)).toHaveTextContent(`Reading of ${time}, not yet confirmed as final, for ${companyName}`);
    expect(screen.queryByText(/Final/)).not.toBeInTheDocument();
  });

  it('the later answer confirmed: final', () => {
    show('2026-12-30T13:30:00.000Z', { state: 'confirmed' });

    expect(screen.getByText(/Final subscription data/)).toHaveTextContent(`Final subscription data for ${companyName}`);
  });
});
