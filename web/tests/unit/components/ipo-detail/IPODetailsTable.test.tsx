import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import '@testing-library/jest-dom';
import { IPODetailsTable } from '@/components/ipo-detail/IPODetailsTable';

const base = {
  issueSize: 700000000, issueType: 'BOOK_BUILDING', faceValue: 10,
  freshIssueSize: 700000000, offerForSaleSize: null,
};

describe('IPODetailsTable repeats nothing from the ribbon or timetable', () => {
  it('shows the issue facts', () => {
    const { container } = render(<IPODetailsTable {...base} />);
    expect(container.textContent).toContain('Issue Size');
    expect(container.textContent).toContain('Fresh Issue');
    expect(container.textContent).toContain('Face Value');
  });
  it('has no price band, lot, date or minimum-investment rows', () => {
    const { container } = render(<IPODetailsTable {...base} />);
    for (const label of ['Price Band', 'Lot Size', 'Open Date', 'Close Date', 'Listing Date', 'Basis of Allotment', 'Minimum investment']) {
      expect(container.textContent).not.toContain(label);
    }
  });
});
