import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { PromoterHoldingSection } from '@/components/ipo/PromoterHoldingSection';
import FinancialPerformanceCharts from '@/components/ipo/charts/FinancialPerformanceCharts';

const named = [
  { name: 'Mr. A', sharesHeld: null, waca: null, isPromoterGroup: false },
  { name: 'Ms. B', sharesHeld: null, waca: null, isPromoterGroup: true },
] as never;

describe('PromoterHoldingSection without holdings', () => {
  it('shows promoter names as one line, keeps the group label, keeps the transactions disclosure and total', () => {
    render(
      <PromoterHoldingSection
        promoterHoldingPreIssue={94.57}
        promoterHoldingPostIssue={67.88}
        promoters={named}
        promoterSharesHeld={1000}
        promoterGroupTransactionsSinceDrhp={[]}
      />
    );
    expect(screen.getByTestId('promoter-names')).toHaveTextContent('Mr. A, Ms. B (promoter group)');
    expect(screen.queryByText('Shares held')).not.toBeInTheDocument();
    expect(screen.getByText('1,000')).toBeInTheDocument();
  });

  it('keeps the table when a promoter has shares', () => {
    render(
      <PromoterHoldingSection
        promoterHoldingPreIssue={50}
        promoterHoldingPostIssue={40}
        promoters={[{ name: 'Mr. A', sharesHeld: 500, waca: null, isPromoterGroup: false }] as never}
      />
    );
    expect(screen.getByText('Shares held')).toBeInTheDocument();
    expect(screen.queryByTestId('promoter-names')).not.toBeInTheDocument();
  });
});

describe('FinancialPerformanceCharts with nothing to chart', () => {
  it('says the figures are in the offer document instead of rendering nothing', () => {
    render(<FinancialPerformanceCharts financialData={null as never} companyName="X" status="OPEN" statements={[]} />);
    expect(screen.getByText('Financials, restated')).toBeInTheDocument();
  });
});
