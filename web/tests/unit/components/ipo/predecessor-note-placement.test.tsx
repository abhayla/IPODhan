import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { ValuationSection } from '@/components/ipo/ValuationSection';

const NOTE = "FY2026 figures combine an earlier proprietorship with the company, so they are not the company's alone.";
const valuation = {
  pricingEvent: 'PRICE_BAND_AD', priceFloor: '119', priceCap: '125', sharesAtFloor: null, sharesAtCap: null,
  mcapAtFloor: null, mcapAtCap: null, peAtFloor: '10.20', peAtCap: '10.71', peNotAscertainableReason: null,
  ronwWeighted3y: null, faceValueMultipleFloor: null, faceValueMultipleCap: null,
};

describe('predecessor note beside the P/E', () => {
  it('is shown when the block prints a P/E and the filing made the statement', () => {
    render(<ValuationSection valuation={valuation} faceValue={10} entityNote={NOTE} />);
    expect(screen.getByTestId('predecessor-note')).toHaveTextContent(NOTE);
  });

  it('is absent with no statement, and when the block prints no P/E', () => {
    render(<ValuationSection valuation={valuation} faceValue={10} />);
    render(<ValuationSection valuation={{ ...valuation, peAtFloor: null, peAtCap: null }} faceValue={10} entityNote={NOTE} />);
    expect(screen.queryByTestId('predecessor-note')).toBeNull();
  });
});
