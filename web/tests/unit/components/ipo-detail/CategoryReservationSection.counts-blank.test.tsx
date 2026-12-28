import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { CategoryReservationSection } from '@/components/ipo-detail/CategoryReservationSection';

const empty = { qibSharesOffered: null, niiSharesOffered: null, retailSharesOffered: null };
const pct = { qib: 50, nii: 15, retail: 35 };

describe('CategoryReservationSection: why the share counts are blank', () => {
  it('states the proven reason when the offer document prints no counts', () => {
    render(<CategoryReservationSection reservationData={empty} allocationPct={pct} countsBlankInFiling />);
    expect(screen.getByText(/offer document leaves the share counts for institutional and non-institutional investors blank/i)).toBeTruthy();
    expect(screen.queryByText(/not available yet/i)).toBeNull();
  });

  it('keeps the plain note when nothing proves why', () => {
    render(<CategoryReservationSection reservationData={empty} allocationPct={pct} />);
    expect(screen.getByText(/not available yet/i)).toBeTruthy();
    expect(screen.queryByText(/share counts for institutional/i)).toBeNull();
  });
});

describe('CategoryReservationSection: maximum allottees and the anchor sentence', () => {
  it('gives the same reason for the maximum allottees', () => {
    render(<CategoryReservationSection reservationData={empty} allocationPct={pct} countsBlankInFiling />);
    expect(screen.getByText(/maximum allottees are worked out from those counts/i)).toBeTruthy();
  });

  it('drops the anchor sentence when the offer has no anchor portion', () => {
    render(<CategoryReservationSection reservationData={empty} allocationPct={pct} noAnchorPortion />);
    expect(screen.getByText(/this offer has no anchor investor portion/i)).toBeTruthy();
    expect(screen.queryByText(/includes anchor investor allocation/i)).toBeNull();
  });
});

describe('CategoryReservationSection: fixed-price anchor sentence (OD-356)', () => {
  it('says there is no anchor round only when the anchor block is not applicable', () => {
    render(<CategoryReservationSection reservationData={empty} allocationPct={pct} fixedPrice anchorNotApplicable />);
    expect(screen.getByText(/fixed-price offer has no anchor investor round/i)).toBeTruthy();
  });

  it('says nothing about anchors on a fixed price whose type is not established', () => {
    render(<CategoryReservationSection reservationData={empty} allocationPct={pct} fixedPrice />);
    expect(screen.queryByText(/anchor investor/i)).toBeNull();
  });
});
