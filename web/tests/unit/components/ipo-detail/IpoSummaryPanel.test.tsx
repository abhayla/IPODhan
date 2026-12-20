import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import '@testing-library/jest-dom';
import { IpoSummaryPanel } from '@/components/ipo-detail/IpoSummaryPanel';

const cells = [
  { label: 'Price band', value: '₹114 – ₹120' },
  { label: 'Lot Size', value: '1200' },
  { label: 'Min. Investment', value: '₹2,88,000' },
  { label: 'Issue Size', value: '₹70 Cr' },
  { label: 'Listing', value: '24 Dec' },
];

describe('IpoSummaryPanel', () => {
  it('shows the price, lot and minimum-investment tiles and the jump links', () => {
    const { container } = render(
      <IpoSummaryPanel statusLabel="Open now" cells={cells} links={[{ id: 'faq', label: 'FAQ' }]} />
    );
    expect(container.textContent).toContain('₹2,88,000');
    for (const c of cells.slice(0, 3)) expect(container.textContent).toContain(c.value);
    expect(container.textContent).not.toContain('₹70 Cr');
    expect(container.querySelector('a[href="#faq"]')).not.toBeNull();
  });
  it('hides a cell whose value is N/A', () => {
    const { container } = render(
      <IpoSummaryPanel statusLabel="Listed" cells={[...cells.slice(0, 2), { label: 'Min. Investment', value: 'N/A' }]} links={[]} />
    );
    expect(container.textContent).not.toContain('N/A');
  });
  it('shows the Apply button only when applyIpoId is given', () => {
    const on = render(<IpoSummaryPanel statusLabel="Open now" cells={cells} links={[]} applyIpoId="ipo-1" />);
    expect(on.container.querySelector('[data-testid="ipo-summary-apply"] button, [data-testid="ipo-summary-apply"] a')).not.toBeNull();
    const off = render(<IpoSummaryPanel statusLabel="Listed" cells={cells} links={[]} />);
    expect(off.container.querySelector('[data-testid="ipo-summary-apply"]')).toBeNull();
  });
});
