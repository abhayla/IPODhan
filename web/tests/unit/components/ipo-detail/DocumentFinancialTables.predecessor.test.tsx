import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { DocumentFinancialTables } from '@/components/ipo-detail/DocumentFinancialTables';

/** Nexa FY2025 as stored: total assets are the company's own, in lakh. */
const rows = [
  { fiscalYear: 2025, periodEnd: '2025-03-31', basis: 'RESTATED', unit: 'LAKH', totalAssets: '38', reserves: '-2.2' },
] as never;
const NEXA = { predecessorYears: [2024, 2025], combinedYears: [2026], predecessor: 'proprietorship', page: 135 };

describe('Ratios and balance sheet, whose figures', () => {
  it('says the table cannot tell which business a predecessor-year figure belongs to', () => {
    render(<DocumentFinancialTables rows={rows} entityBasis={NEXA} />);
    expect(screen.getByTestId('document-financial-tables')).toContainElement(screen.getByTestId('predecessor-note'));
    expect(screen.getByTestId('predecessor-note')).toHaveTextContent('FY2025 is a year of an earlier proprietorship');
  });

  it('says nothing for an IPO whose filing made no statement', () => {
    render(<DocumentFinancialTables rows={rows} />);
    expect(screen.queryByTestId('predecessor-note')).toBeNull();
  });
});
