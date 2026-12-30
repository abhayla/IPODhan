/** Requirement 9.3: the detail page summary chip, its Apply block and the timeline on the close day. */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { IpoSummaryPanel } from '@/components/ipo-detail/IpoSummaryPanel';
import { getCurrentMilestone } from '@/components/ipo/timeline-milestone';

const panel = () => (
  <IpoSummaryPanel statusLabel="Open now" cells={[]} links={[]} applyIpoId="x" closeDate="2026-12-15" />
);

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('IpoSummaryPanel on the close day', () => {
  it('16:59 IST: Open now, with the Apply button', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-15T11:29:00Z'));
    render(panel());
    expect(screen.getByText('Open now')).toBeTruthy();
    expect(screen.queryByTestId('ipo-summary-apply')).not.toBeNull();
  });

  it.each(['2026-12-15T11:30:00Z', '2026-12-15T11:31:00Z'])('a page cached before the cut-off, read at %s: Closed, no Apply button', (iso) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(iso));
    render(panel());
    expect(screen.getByText('Closed')).toBeTruthy();
    expect(screen.queryByText('Open now')).toBeNull();
    expect(screen.queryByTestId('ipo-summary-apply')).toBeNull();
  });
});

describe('timeline step for a row served as CLOSED, before the browser clock is read', () => {
  it('is Bidding Close on the close day, not Bidding Open', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-15T11:31:00Z'));
    expect(getCurrentMilestone({ status: 'CLOSED', openDate: '2026-12-13', closeDate: '2026-12-15' }, null)).toBe(3);
  });
});
