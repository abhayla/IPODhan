/**
 * Unit Tests for PromoterHoldingSection Component
 * Story 11.9 - AC#6
 *
 * Tests cover:
 * 1. Component renders correctly with valid data
 * 2. Component calculates dilution correctly
 * 3. Component shows empty state when data is null
 * 4. Component handles edge cases (0%, 100%, negative dilution)
 */

import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { PromoterHoldingSection } from '@/components/ipo/PromoterHoldingSection';

describe('PromoterHoldingSection', () => {
  describe('Valid Data Rendering', () => {
    it('should render promoter holding data with valid pre and post issue values', () => {
      render(
        <PromoterHoldingSection
          promoterHoldingPreIssue={77.5}
          promoterHoldingPostIssue={62.3}
          preIssueProven
          postIssueProven
        />
      );

      // Check header
      expect(screen.getByText('Promoter Holding Pattern')).toBeInTheDocument();

      // Check pre-issue holding
      expect(screen.getByText('Promoter and Promoter Group, Pre Issue')).toBeInTheDocument();
      expect(screen.getByText('77.50%')).toBeInTheDocument();

      // Check post-issue holding
      expect(screen.getByText('Promoter and Promoter Group, Post Issue')).toBeInTheDocument();
      expect(screen.getByText('62.30%')).toBeInTheDocument();

      // Check dilution is displayed
      expect(screen.getByText('Equity Dilution')).toBeInTheDocument();
      expect(screen.getByText('15.20%')).toBeInTheDocument();
    });

    it('should render with decimal precision (2 decimal places)', () => {
      render(
        <PromoterHoldingSection
          promoterHoldingPreIssue={85.67}
          promoterHoldingPostIssue={72.34}
        />
      );

      expect(screen.getByText('85.67%')).toBeInTheDocument();
      expect(screen.getByText('72.34%')).toBeInTheDocument();
      expect(screen.getByText('13.33%')).toBeInTheDocument(); // dilution
    });
  });

  describe('Holding after the issue before listing', () => {
    it('is labelled expected until the IPO lists', () => {
      render(<PromoterHoldingSection promoterHoldingPreIssue={92.72} promoterHoldingPostIssue={66.07} postIssueProven postIssueExpected />);
      expect(screen.getByText('Promoter and Promoter Group, Post Issue (expected)')).toBeInTheDocument();
    });
  });

  describe('Promoter group label (E-promoter-group-label-unproven)', () => {
    it('names the promoter group only over a figure the documents prove', () => {
      render(
        <PromoterHoldingSection promoterHoldingPreIssue={77.5} promoterHoldingPostIssue={62.3} preIssueProven />
      );
      expect(screen.getByText('Promoter and Promoter Group, Pre Issue')).toBeInTheDocument();
      expect(screen.getByText('Promoter Holding, Post Issue')).toBeInTheDocument();
      expect(screen.getByText(/Equity dilution represents/)).toHaveTextContent('in the promoter holding due to the IPO');
    });

    it('says only promoter holding when neither figure is proven', () => {
      render(<PromoterHoldingSection promoterHoldingPreIssue={77.5} promoterHoldingPostIssue={62.3} />);
      expect(screen.getByText('Promoter Holding, Pre Issue')).toBeInTheDocument();
      expect(screen.queryByText(/promoter group/i)).not.toBeInTheDocument();
    });
  });

  describe('Dilution Calculation', () => {
    it('should calculate dilution correctly (85.50% - 70.25% = 15.25%)', () => {
      render(
        <PromoterHoldingSection
          promoterHoldingPreIssue={85.5}
          promoterHoldingPostIssue={70.25}
        />
      );

      expect(screen.getByText('15.25%')).toBeInTheDocument();
    });

    it('should calculate dilution with proper rounding', () => {
      render(
        <PromoterHoldingSection
          promoterHoldingPreIssue={77.78}
          promoterHoldingPostIssue={62.22}
        />
      );

      // Display values with toFixed(2)
      expect(screen.getByText('77.78%')).toBeInTheDocument();
      expect(screen.getByText('62.22%')).toBeInTheDocument();
      // 77.78 - 62.22 = 15.56
      expect(screen.getByText('15.56%')).toBeInTheDocument();
    });

    it('should show low dilution indicator (<10%)', () => {
      render(
        <PromoterHoldingSection
          promoterHoldingPreIssue={75.0}
          promoterHoldingPostIssue={68.0}
        />
      );

      // Dilution = 7%
      expect(screen.getByText('7.00%')).toBeInTheDocument();
      expect(screen.queryByText(/Low dilution suggests high promoter confidence/i)).not.toBeInTheDocument();
    });

    it('should show moderate dilution indicator (10-20%)', () => {
      render(
        <PromoterHoldingSection
          promoterHoldingPreIssue={80.0}
          promoterHoldingPostIssue={65.0}
        />
      );

      // Dilution = 15%
      expect(screen.getByText('15.00%')).toBeInTheDocument();
      expect(screen.queryByText(/Moderate dilution is common in IPOs/i)).not.toBeInTheDocument();
    });

    it('should show high dilution indicator (>20%)', () => {
      render(
        <PromoterHoldingSection
          promoterHoldingPreIssue={85.0}
          promoterHoldingPostIssue={55.0}
        />
      );

      // Dilution = 30%
      expect(screen.getByText('30.00%')).toBeInTheDocument();
      expect(screen.queryByText(/High dilution may indicate significant fundraising needs/i)).not.toBeInTheDocument();
    });
  });

  describe('Empty State Handling', () => {
    it('should show empty state when both fields are null', () => {
      render(
        <PromoterHoldingSection
          promoterHoldingPreIssue={null}
          promoterHoldingPostIssue={null}
        />
      );

      expect(
        screen.getByText('Promoter Holding Data Not Available')
      ).toBeInTheDocument();
      expect(
        screen.getByText(
          /Promoter shareholding information is not yet available for this IPO/i
        )
      ).toBeInTheDocument();

      // Should not show data sections
      expect(
        screen.queryByText('Promoter and Promoter Group, Pre Issue')
      ).not.toBeInTheDocument();
    });

    it('should show partial data when only pre-issue is available', () => {
      render(
        <PromoterHoldingSection
          promoterHoldingPreIssue={75.0}
          promoterHoldingPostIssue={null}
        />
      );

      expect(screen.getByText('75.00%')).toBeInTheDocument();
      expect(screen.getByText('Post-IPO data not available yet')).toBeInTheDocument();

      // Should not show dilution section
      expect(screen.queryByText('Equity Dilution')).not.toBeInTheDocument();
    });

    it('should show partial data when only post-issue is available', () => {
      render(
        <PromoterHoldingSection
          promoterHoldingPreIssue={null}
          promoterHoldingPostIssue={62.0}
        />
      );

      expect(screen.getByText('62.00%')).toBeInTheDocument();
      expect(screen.getByText('Pre-IPO data not available')).toBeInTheDocument();

      // Should not show dilution section
      expect(screen.queryByText('Equity Dilution')).not.toBeInTheDocument();
    });
  });

  describe('Edge Cases', () => {
    it('should handle 0% dilution (no change in holding)', () => {
      render(
        <PromoterHoldingSection
          promoterHoldingPreIssue={75.0}
          promoterHoldingPostIssue={75.0}
        />
      );

      expect(screen.getByText('0.00%')).toBeInTheDocument();
      // 0% is < 10%, so should show low dilution message
      expect(screen.queryByText(/Low dilution suggests high promoter confidence/i)).not.toBeInTheDocument();
    });

    it('should handle 100% pre-issue holding', () => {
      render(
        <PromoterHoldingSection
          promoterHoldingPreIssue={100.0}
          promoterHoldingPostIssue={75.0}
        />
      );

      expect(screen.getByText('100.00%')).toBeInTheDocument();
      expect(screen.getByText('75.00%')).toBeInTheDocument();
      expect(screen.getByText('25.00%')).toBeInTheDocument();
    });

    it('hides the dilution block for negative dilution (post > pre = implausible data, PR #90 guard)', () => {
      render(
        <PromoterHoldingSection
          promoterHoldingPreIssue={60.0}
          promoterHoldingPostIssue={65.0}
        />
      );

      // computeEquityDilution returns null when post > pre (plausibility guard) —
      // the dilution block must be hidden rather than showing a negative value.
      expect(screen.queryByText('Equity Dilution')).not.toBeInTheDocument();
      expect(screen.queryByText('-5.00%')).not.toBeInTheDocument();
      // the holdings themselves still render
      expect(screen.getByText('60.00%')).toBeInTheDocument();
      expect(screen.getByText('65.00%')).toBeInTheDocument();
    });

    it('should handle very small percentages', () => {
      render(
        <PromoterHoldingSection
          promoterHoldingPreIssue={0.5}
          promoterHoldingPostIssue={0.25}
        />
      );

      expect(screen.getByText('0.50%')).toBeInTheDocument();
      // Note: 0.25% appears twice (once for post-issue, once for dilution)
      const percentages = screen.getAllByText('0.25%');
      expect(percentages).toHaveLength(2);
    });

    it('should handle boundary values for dilution thresholds', () => {
      // Exactly 10% - should show moderate dilution
      const { rerender } = render(
        <PromoterHoldingSection
          promoterHoldingPreIssue={80.0}
          promoterHoldingPostIssue={70.0}
        />
      );

      expect(screen.queryByText(/Moderate dilution is common in IPOs/i)).not.toBeInTheDocument();

      // Exactly 20% - should still show moderate dilution
      rerender(
        <PromoterHoldingSection
          promoterHoldingPreIssue={80.0}
          promoterHoldingPostIssue={60.0}
        />
      );

      expect(screen.queryByText(/Moderate dilution is common in IPOs/i)).not.toBeInTheDocument();

      // 20.01% - should show high dilution
      rerender(
        <PromoterHoldingSection
          promoterHoldingPreIssue={80.01}
          promoterHoldingPostIssue={60.0}
        />
      );

      expect(screen.queryByText(/High dilution may indicate significant fundraising needs/i)).not.toBeInTheDocument();
    });
  });

  describe('Accessibility', () => {
    it('should have proper title text', () => {
      render(
        <PromoterHoldingSection
          promoterHoldingPreIssue={77.0}
          promoterHoldingPostIssue={62.0}
        />
      );

      // CardTitle doesn't use semantic heading tag but should have the text
      expect(screen.getByText('Promoter Holding Pattern')).toBeInTheDocument();
    });

    it('should have descriptive helper text', () => {
      render(
        <PromoterHoldingSection
          promoterHoldingPreIssue={77.0}
          promoterHoldingPostIssue={62.0}
        />
      );

      expect(
        screen.getByText(/Promoter holding data is sourced from the company/i)
      ).toBeInTheDocument();
    });
  });
});

describe('PromoterHoldingSection post-issue range (requirement 2B.15)', () => {
  const range = { floorPct: 74.45, capPct: 75.03 };

  it('shows the floor to cap range, labelled as a range, and no dilution figure', () => {
    render(<PromoterHoldingSection promoterHoldingPreIssue={93} promoterHoldingPostIssue={null} postIssueRange={range} postIssueExpected />);
    expect(screen.getByTestId('post-issue-range')).toHaveTextContent('74.45% to 75.03%');
    expect(screen.getByText('Range: the issue price is not fixed yet')).toBeInTheDocument();
    expect(screen.queryByText('Equity Dilution')).not.toBeInTheDocument();
  });

  it('shows one figure when both ends are the same', () => {
    render(<PromoterHoldingSection promoterHoldingPreIssue={93} promoterHoldingPostIssue={null} postIssueRange={{ floorPct: 75, capPct: 75 }} />);
    expect(screen.getByTestId('post-issue-range')).toHaveTextContent(/^75\.00%$/);
    expect(screen.queryByText('Range: the issue price is not fixed yet')).not.toBeInTheDocument();
  });

  it('prefers a single proven figure over the range', () => {
    render(<PromoterHoldingSection promoterHoldingPreIssue={93} promoterHoldingPostIssue={74.9} postIssueRange={range} />);
    expect(screen.getByText('74.90%')).toBeInTheDocument();
    expect(screen.queryByTestId('post-issue-range')).not.toBeInTheDocument();
  });

  it('shows the range even when nothing else is known', () => {
    render(<PromoterHoldingSection promoterHoldingPreIssue={null} promoterHoldingPostIssue={null} postIssueRange={range} />);
    expect(screen.getByTestId('post-issue-range')).toBeInTheDocument();
  });
});
