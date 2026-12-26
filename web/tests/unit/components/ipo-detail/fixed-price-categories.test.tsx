import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { CategoryReservationSection } from '@/components/ipo-detail/CategoryReservationSection';
import { SubscriptionCategoryTable } from '@/components/ipo/charts/SubscriptionDashboard/SubscriptionCategoryTable';
import type { SubscriptionDataRaw } from '@/lib/utils/chart-data';

// Maharaja Polyfab's stored figures (prospectus split and BSE reading of 24 Dec 2026).
const reservation = { qibSharesOffered: null, niiSharesOffered: 2547200, retailSharesOffered: 2560000, retailMaxAllottees: null, employeeSharesOffered: null, anchorSharesOffered: null };
const snapshot = { timestamp: '2026-12-24T13:27:24.000Z', qibSubscription: null, niiSubscription: '0.80', retailSubscription: '1.83', totalSubscription: '1.28', sharesOffered: 5651200, totalSharesBid: 7260800, niiSharesOffered: 2547200, retailSharesOffered: 2560000, niiSharesBid: 2038400, retailSharesBid: 4678400 } as unknown as SubscriptionDataRaw;
const cells = (el: HTMLElement) => Array.from(el.querySelectorAll('tbody tr')).map((r) => r.textContent ?? '');

describe('fixed-price category tables', () => {
  it('reservation shows individual and other investors, with the same share counts', () => {
    const { container } = render(<CategoryReservationSection reservationData={reservation} fixedPrice category="sme_individual" />);
    expect(container.textContent).not.toMatch(/NII|Non-Institutional|non-institutional/);
    expect(cells(container)[0]).toContain('Other Investors');
    expect(cells(container)[0]).toContain('25,47,200');
    expect(cells(container)[1]).toContain('25,60,000');
  });

  it('a book-built reservation keeps the NII row', () => {
    const { container } = render(<CategoryReservationSection reservationData={reservation} />);
    expect(cells(container)[0]).toContain('Non-Institutional Investors (NII)');
  });

  it('subscription shows Other investors with the exchange figures unchanged', () => {
    const { container } = render(<SubscriptionCategoryTable snapshots={[snapshot]} bothExchanges={false} isSme individualLabel="Individual" fixedPrice />);
    expect(container.textContent).not.toMatch(/NII|QIB/);
    expect(cells(container)).toContain('Other investors0.80x25,47,20020,38,400');
  });

  it('subscription keeps QIB and NII as printed when a QIB figure is printed', () => {
    const withQib = { ...snapshot, qibSharesBid: 1785600 } as SubscriptionDataRaw;
    const { container } = render(<SubscriptionCategoryTable snapshots={[withQib]} bothExchanges={false} fixedPrice />);
    const labels = cells(container).join('|');
    expect(labels).toContain('NII');
    expect(labels).not.toContain('ex anchor');
  });

  it('a book-built subscription table is unchanged', () => {
    const { container } = render(<SubscriptionCategoryTable snapshots={[snapshot]} bothExchanges={false} />);
    expect(cells(container)).toContain('NII0.80x25,47,20020,38,400');
  });

  it('an older reading with a QIB figure keeps the NII name in the newest one', () => {
    const older = { ...snapshot, timestamp: '2026-12-23T13:00:00.000Z', qibSharesBid: 1785600 } as SubscriptionDataRaw;
    const { container } = render(<SubscriptionCategoryTable snapshots={[older, snapshot]} bothExchanges={false} fixedPrice />);
    expect(cells(container)).toContain('NII0.80x25,47,20020,38,400');
  });
});
