import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { IndustryPeersSection } from '@/components/ipo/IndustryPeersSection';
import { MIN_PEERS, issuePriceOf, summarizeIndustryPeers, type IndustryPeer } from '@/lib/services/industry-peers-summary';

/** Figures of the approved mockup's "Recently listed in Other Textile Products" block. */
const peer = (name: string, pe: number | null, listingDay: number | null, over: Partial<IndustryPeer> = {}): IndustryPeer => ({
  id: name,
  slug: name.toLowerCase().replace(/ /g, '-'),
  companyName: name,
  issueSize: '306800000',
  issuePrice: 53,
  listingDate: '2026-06-01',
  peRatio: pe,
  listingDayGain: listingDay,
  currentGain: null,
  ...over,
});

const MOCKUP = [
  peer('Shreedhar Spinners', 13.44, 7.74, { listingDate: '2026-11-05', currentGain: 270.38 }),
  peer('Vivekanand Cotspin', 16.3, 7.84, { listingDate: '2026-10-05' }),
  peer('Ashutosh Fibre', 9.03, 59.78, { listingDate: '2026-09-05' }),
  peer('Unitec Fibres', 12.17, 2.95, { listingDate: '2026-08-05' }),
  peer('Fascinate Textiles', 10.33, -23.97, { listingDate: '2026-07-05' }),
  peer('Sixth Oldest', null, null, { listingDate: '2026-01-05' }),
];

describe('issuePriceOf', () => {
  it('takes the stored issue price, else a single price, never the top of a band', () => {
    expect(issuePriceOf(53, 50, 56)).toBe(53);
    expect(issuePriceOf(null, 53, 53)).toBe(53);
    expect(issuePriceOf(null, 50, 53)).toBeNull();
    expect(issuePriceOf(null, null, 53)).toBeNull();
    expect(issuePriceOf(null, null, null)).toBeNull();
  });
});

describe('summarizeIndustryPeers', () => {
  it('shows rows from one peer, medians from three', () => {
    expect(MIN_PEERS).toBe(3);
    // OD-352: one or two peers still show as rows, with no median.
    expect(summarizeIndustryPeers([])).toBeNull();
    expect(summarizeIndustryPeers(MOCKUP.slice(0, 1))).toMatchObject({ count: 1, peRatio: null, listingDayGain: null });
    expect(summarizeIndustryPeers(MOCKUP.slice(0, 2))).toMatchObject({ count: 2, peRatio: null, listingDayGain: null });
  });

  it('leaves a peer without a verified price or P/E out of that median only', () => {
    const s = summarizeIndustryPeers(MOCKUP)!;
    expect(s.count).toBe(6);
    expect(s.peRatio).toEqual({ median: 12.17, from: 5 });
    expect(s.listingDayGain).toEqual({ median: 7.74, from: 5 });
  });

  it('takes the middle of an even count', () => {
    expect(summarizeIndustryPeers(MOCKUP.slice(0, 4))!.peRatio).toEqual({ median: 12.81, from: 4 });
  });

  it('gives no median from fewer than 3 figures', () => {
    const rows = [peer('A', 10, null), peer('B', 20, null), peer('C', null, null)];
    const s = summarizeIndustryPeers(rows)!;
    expect(s.peRatio).toBeNull();
    expect(s.listingDayGain).toBeNull();
  });

  it('shows the five most recently listed, newest first', () => {
    const s = summarizeIndustryPeers([...MOCKUP].reverse())!;
    expect(s.shown.map((p) => p.companyName)).toEqual(MOCKUP.slice(0, 5).map((p) => p.companyName));
  });
});

describe('IndustryPeersSection', () => {
  const props = { sector: 'Other Textile Products', companyName: 'Harit', peRatio: 12.62, listed: false };

  it('renders nothing with no peer', () => {
    const { container } = render(<IndustryPeersSection {...props} peers={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows one peer as a row, counted in the singular, with no median', () => {
    const { container } = render(<IndustryPeersSection {...props} peers={MOCKUP.slice(0, 1)} />);
    expect(container.textContent).toContain('1 IPO in this industry listed in the past 12 months.');
    expect(container.textContent).not.toContain('Median');
  });

  it('states the count, the medians and this IPO beside them', () => {
    const { container } = render(<IndustryPeersSection {...props} peers={MOCKUP} />);
    expect(screen.getByRole('heading').textContent).toBe('Recently listed in Other Textile Products');
    const text = container.textContent!;
    expect(text).toContain('6 IPOs in this industry listed in the past 12 months.');
    expect(text).toContain('Median listing-day gain +7.74% (5 of 6).');
    expect(text).toContain('Median P/E at issue price 12.17x (5 of 6).');
    expect(text).toContain('Harit is priced at 12.62x earnings.');
    expect(text).toContain('Showing 5 of 6.');
    expect(screen.getByRole('link', { name: 'Shreedhar Spinners' }).getAttribute('href')).toBe('/ipos/shreedhar-spinners');
    expect(text).toContain('+270.38%');
    expect(text).toContain('−23.97%');
    expect(text).not.toContain('Sixth Oldest');
  });

  it('shows a dash, never a guess, for a missing figure', () => {
    const rows = [peer('A', null, null, { issuePrice: null, issueSize: null }), peer('B', null, null), peer('C', null, null)];
    const { container } = render(<IndustryPeersSection {...props} peRatio={null} peers={rows} />);
    const cells = Array.from(container.querySelectorAll('tbody tr')[0].querySelectorAll('td')).map((c) => c.textContent);
    expect(cells).toEqual(['A', '—', '—', '—', '—', '—']);
    expect(container.textContent).not.toContain('Median');
    expect(container.textContent).not.toContain('Harit is priced');
  });

  it('says which price the listing-day gain uses and why a current gain can be blank', () => {
    const { container } = render(
      <IndustryPeersSection sector="Textiles" companyName="Acme" peRatio={null} listed={false}
        peers={[{ id: '1', slug: 'a', companyName: 'A', issueSize: null, issuePrice: 100, listingDate: '2026-09-01', peRatio: null, listingDayGain: 5, currentGain: null }]} />
    );
    expect(container.textContent).toContain("Listing day is the gain at that day's opening price");
    expect(container.textContent).toContain('keep for 90 days after listing');
  });
});

