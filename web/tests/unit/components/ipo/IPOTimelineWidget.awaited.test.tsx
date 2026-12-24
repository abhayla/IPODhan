import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { IPOTimelineWidget } from '@/components/ipo/IPOTimelineWidget';

const ipo = (status: string) => ({ openDate: null, closeDate: null, allotmentDate: null, listingDate: null, status }) as never;

describe('IPOTimelineWidget date awaited', () => {
  it('shows Not confirmed yet for an upcoming IPO with no dates', () => {
    const { container } = render(<IPOTimelineWidget ipo={ipo('UPCOMING')} ipoDetails={null} />);
    expect(container.textContent).toContain('Not confirmed yet');
  });
  it.each(['LISTED', 'WITHDRAWN', 'DELISTED'])('never shows it for %s', (status) => {
    const { container } = render(<IPOTimelineWidget ipo={ipo(status)} ipoDetails={null} />);
    expect(container.textContent).not.toContain('Not confirmed yet');
  });
});
