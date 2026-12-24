/**
 * E-upcoming-28dec-complete: a voluntary split inside the Reg 6(1) bounds (Shriram Food: QIB 1, NII 29,
 * retail 70) still says which figure is a ceiling and which are floors.
 */
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { CategoryReservationSection } from '@/components/ipo-detail/CategoryReservationSection';

describe('CategoryReservationSection allocation bounds', () => {
  it('labels a QIB portion far under 50 as a ceiling and the others as floors', () => {
    render(<CategoryReservationSection reservationData={null} allocationPct={{ qib: 1, nii: 29, retail: 70 }} />);
    expect(screen.getByText('Up to 1.00%')).toBeInTheDocument();
    expect(screen.getByText('At least 29.00%')).toBeInTheDocument();
    expect(screen.getByText('At least 70.00%')).toBeInTheDocument();
  });

  it('leaves a set outside both regulations unlabelled', () => {
    render(<CategoryReservationSection reservationData={null} allocationPct={{ qib: 60, nii: 20, retail: 20 }} />);
    expect(screen.getByText('60.00%')).toBeInTheDocument();
  });
});
