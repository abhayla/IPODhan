import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { SubscriptionCategoryTable } from '@/components/ipo/charts/SubscriptionDashboard/SubscriptionCategoryTable';

// The stored shape of the BSE capture for Sagar (IPO 8165, as at 22 Dec 2026 17:00 IST):
// numeric columns come back as strings, share counts as numbers.
const sagar = {
  id: 's1',
  timestamp: '2026-12-22T11:30:00.000Z',
  scope: 'BSE_ONLY',
  qibSubscription: '0.00', qibSharesOffered: 112598278, qibSharesBid: 0,
  niiSubscription: '0.03', niiSharesOffered: 54955643, niiSharesBid: 1855431,
  bNIISubscription: '0.02', bNiiSharesOffered: 36637096, bNiiSharesBid: 766071,
  sNIISubscription: '0.06', sNiiSharesOffered: 18318547, sNiiSharesBid: 1089360,
  retailSubscription: '0.17', retailSharesOffered: 36637095, retailSharesBid: 6197877,
  employeeSubscription: '0.80', employeeSharesOffered: 267857, employeeSharesBid: 213435,
  totalSubscription: '0.04', sharesOffered: 204458873, totalSharesBid: 8266743,
};

const cells = (label: string) =>
  within(screen.getByRole('row', { name: new RegExp(`^${label}\\b`) }))
    .getAllByRole('cell')
    .map((c) => c.textContent);

describe('SubscriptionCategoryTable', () => {
  it('shows times, offered and bid for every category, with a real 0.00x', () => {
    render(<SubscriptionCategoryTable snapshots={[sagar]} bothExchanges={false} />);
    expect(cells('QIB')).toEqual(['QIB (ex anchor)', '0.00x', '11,25,98,278', '0']);
    expect(cells('NII')).toEqual(['NII', '0.03x', '5,49,55,643', '18,55,431']);
    expect(cells('bNII')).toEqual(['bNII', '0.02x', '3,66,37,096', '7,66,071']);
    expect(cells('sNII')).toEqual(['sNII', '0.06x', '1,83,18,547', '10,89,360']);
    expect(cells('Retail')).toEqual(['Retail', '0.17x', '3,66,37,095', '61,97,877']);
    expect(cells('Employee')).toEqual(['Employee', '0.80x', '2,67,857', '2,13,435']);
    expect(cells('Total')).toEqual(['Total', '0.04x', '20,44,58,873', '82,66,743']);
    // The page prints the newest reading's time under the card, so the table does not repeat it.
    expect(screen.queryByText(/as at/)).not.toBeInTheDocument();
    expect(screen.queryByText(/BSE bids only/)).not.toBeInTheDocument();
  });

  it('hides a category with no figures, and an old zero-filled 0.00 with no share counts', () => {
    render(
      <SubscriptionCategoryTable
        bothExchanges={false}
        snapshots={[{ id: 'o', timestamp: sagar.timestamp, qibSubscription: '0.00', niiSubscription: '1.50', totalSubscription: '1.20' }]}
      />
    );
    expect(screen.queryByRole('row', { name: /^QIB/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('row', { name: /^bNII/ })).not.toBeInTheDocument();
    expect(cells('NII')).toEqual(['NII', '1.50x', '–', '–']);
  });

  it('keeps the last reading that had categories, with its own time', () => {
    const totalOnly = { id: 'n', timestamp: '2026-12-22T12:30:00.000Z', totalSubscription: '0.05' };
    render(<SubscriptionCategoryTable snapshots={[totalOnly, sagar]} bothExchanges={false} />);
    expect(cells('Total')[1]).toBe('0.04x');
    expect(screen.getByText(/as at 5:00 PM/)).toBeInTheDocument();
  });

  it('says when a two-exchange issue shows one book', () => {
    render(<SubscriptionCategoryTable snapshots={[sagar]} bothExchanges={true} />);
    expect(screen.getByText(/BSE bids only/)).toBeInTheDocument();
  });

  it('shows the market maker of an SME issue as its own row, never inside NII', () => {
    // Neptune Holidays (BSE SME), 23 Dec 2026: the total's 46,08,000 includes 3,68,000 market maker shares.
    const neptune = {
      id: 'p', timestamp: sagar.timestamp, scope: 'BSE_ONLY', niiSubscription: '1.62', niiSharesOffered: 1059200,
      niiSharesBid: 1715200, qibSubscription: '2.46', qibSharesOffered: 44800, qibSharesBid: 110400,
      retailSubscription: '0.09', retailSharesOffered: 3136000, retailSharesBid: 284800,
      totalSubscription: '0.54', sharesOffered: 4608000, totalSharesBid: 2478400,
    };
    render(<SubscriptionCategoryTable snapshots={[neptune]} bothExchanges={false} isSme />);
    expect(cells('Market maker')).toEqual(['Market maker (reserved)', '–', '3,68,000', '–']);
    expect(cells('NII')[2]).toBe('10,59,200');
  });

  it('adds no market maker row when the reading still counts it inside NII', () => {
    const gross = { ...sagar, sharesOffered: 204456000, niiSharesOffered: 54955643, employeeSharesOffered: 267857,
      qibSharesOffered: 112598278, retailSharesOffered: 36634222 };
    render(<SubscriptionCategoryTable snapshots={[gross]} bothExchanges={false} isSme />);
    expect(screen.queryByRole('row', { name: /^Market maker/ })).not.toBeInTheDocument();
  });

  it('renders nothing when no snapshot has a category', () => {
    const { container } = render(
      <SubscriptionCategoryTable snapshots={[{ id: 't', timestamp: sagar.timestamp, totalSubscription: '1.00' }]} bothExchanges={false} />
    );
    expect(container).toBeEmptyDOMElement();
  });
});
