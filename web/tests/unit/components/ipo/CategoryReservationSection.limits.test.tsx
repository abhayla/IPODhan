/**
 * E-resv-limits-not-split: the printed limits (50/15/35) are not the split on offer. With share counts the
 * page shows the real split only; without them it names them as limits. Counts are staging's, 24 Dec 2026.
 */
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { CategoryReservationSection } from '@/components/ipo-detail/CategoryReservationSection';

const LIMITS = { qib: 50, nii: 15, retail: 35 };
const CASES = [
  ['Dasra Healthcare', 37800, 943200, 2580000, '1.06%'],
  ['Neptune Holidays', 44800, 1059200, 3136000, '1.06%'],
  ['Paptech Corp', 379200, 1706400, 1706400, '10.00%'],
  ['Aditya Creative', 986400, 1185600, 2760000, '20.00%'],
] as const;

describe.each(CASES)('%s reservation', (_name, qib, nii, retail, qibShare) => {
  it('shows the split from the share counts and no limits table', () => {
    render(
      <CategoryReservationSection
        reservationData={{ qibSharesOffered: qib, niiSharesOffered: nii, retailSharesOffered: retail }}
        allocationPct={LIMITS}
      />
    );
    expect(screen.getAllByText(qibShare).length).toBeGreaterThan(0);
    expect(screen.queryByText('Reservation limits')).not.toBeInTheDocument();
    expect(screen.queryByText('Up to 50.00%')).not.toBeInTheDocument();
  });

  it('names the printed figures as limits when the counts are not there', () => {
    render(<CategoryReservationSection reservationData={null} allocationPct={LIMITS} />);
    expect(screen.getByText('Reservation limits')).toBeInTheDocument();
    expect(screen.getByText(/not the number of shares reserved/)).toBeInTheDocument();
    expect(screen.getByText('Up to 50.00%')).toBeInTheDocument();
  });
});
