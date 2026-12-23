import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { ValuationSection } from '@/components/ipo/ValuationSection';
import { shownValuation } from '@/lib/services/read-time-valuation';

describe('ValuationSection', () => {
  // W-88: the offer's three share legs (fresh / OFS / total) each have their
  // own ipo_valuation column, so the table shows all three and the
  // "not stored yet" footnote is gone.
  describe('Valuation table share legs (W-88)', () => {
    const valuation = {
      pricingEvent: 'PRICE_BAND_AD',
      priceFloor: '140',
      priceCap: '147',
      sharesAtFloor: '14880952',
      sharesAtCap: '14124293',
      freshSharesAtFloor: '14880952',
      freshSharesAtCap: '14124293',
      ofsShares: '11848340',
      totalSharesAtFloor: '26729292',
      totalSharesAtCap: '25972633',
      mcapAtFloor: null,
      mcapAtCap: null,
      peAtFloor: null,
      peAtCap: null,
      peNotAscertainableReason: null,
      ronwWeighted3y: null,
      faceValueMultipleFloor: null,
      faceValueMultipleCap: null,
    };

    it('shows the fresh, offer-for-sale and total share legs with their values', () => {
      render(<ValuationSection valuation={valuation} faceValue={10} />);

      expect(screen.getByText('Fresh issue shares')).toBeInTheDocument();
      expect(screen.getByText('Offer for sale shares')).toBeInTheDocument();
      expect(screen.getByText('Total offer shares')).toBeInTheDocument();
      // Substance, not shape: the printed figures themselves.
      expect(screen.getByText('1,48,80,952')).toBeInTheDocument();
      expect(screen.getByText('1,41,24,293')).toBeInTheDocument();
      expect(screen.getAllByText('1,18,48,340')).toHaveLength(2);
      expect(screen.getByText('2,67,29,292')).toBeInTheDocument();
      expect(screen.getByText('2,59,72,633')).toBeInTheDocument();
    });

    it('no longer footnotes that the total offer share count is unstored', () => {
      render(<ValuationSection valuation={valuation} faceValue={10} />);

      expect(screen.queryByText(/will be shown once stored/)).not.toBeInTheDocument();
    });

    it('falls back to shares_at_floor/at_cap for rows written before migration 0048', () => {
      const legacy = {
        ...valuation,
        freshSharesAtFloor: null,
        freshSharesAtCap: null,
        ofsShares: null,
        totalSharesAtFloor: null,
        totalSharesAtCap: null,
      };
      render(<ValuationSection valuation={legacy} faceValue={10} />);

      expect(screen.getByText('Fresh issue shares')).toBeInTheDocument();
      expect(screen.getByText('1,48,80,952')).toBeInTheDocument();
      expect(screen.queryByText('Offer for sale shares')).not.toBeInTheDocument();
      expect(screen.queryByText('Total offer shares')).not.toBeInTheDocument();
    });
  });

  it('shows no peer average P/E, even when one is handed to it', () => {
    // Sagar Defence: an average of 4 of 6 parsed peers read 156.36x; the advert prints 109.75.
    const props = {
      valuation: { pricingEvent: 'PRICE_BAND_AD', priceFloor: '93', priceCap: '98', ronwWeighted3y: '16.29' },
      faceValue: 2,
      peerAveragePe: 156.36,
    } as unknown as Parameters<typeof ValuationSection>[0];
    render(<ValuationSection {...props} />);

    expect(screen.getByText('16.29%')).toBeInTheDocument();
    expect(screen.queryByText('Peer average P/E')).not.toBeInTheDocument();
    expect(screen.queryByText('156.36x')).not.toBeInTheDocument();
  });

  describe('the year behind the computed P/E (E-valuation-pe-year-missing)', () => {
    const valuation = {
      pricingEvent: 'PRICE_BAND_AD',
      priceFloor: '93',
      priceCap: '98',
      peAtFloor: '20.1',
      peAtCap: '21.18',
    } as unknown as Parameters<typeof ValuationSection>[0]['valuation'];

    it('names the financial year on the P/E row', () => {
      render(<ValuationSection valuation={valuation} faceValue={2} peFiscalYear={2026} />);
      expect(screen.getByText('P/E ratio, FY2026')).toBeInTheDocument();
    });

    it('keeps the plain label when no year is known', () => {
      render(<ValuationSection valuation={valuation} faceValue={2} />);
      expect(screen.getByText('P/E ratio')).toBeInTheDocument();
    });
  });

  describe('which figures are the issuer’s and which are ours', () => {
    const printed = {
      pricingEvent: 'PRICE_BAND_AD',
      priceFloor: '93',
      priceCap: '98',
      mcapAtFloor: '4650000000',
      mcapAtCap: '4900000000',
      peAtFloor: '19.5',
      peAtCap: '20.55',
    } as unknown as NonNullable<Parameters<typeof ValuationSection>[0]['valuation']>;
    const cells = (label: RegExp) =>
      Array.from(screen.getByText(label).closest('tr')!.querySelectorAll('td')).map((td) => td.textContent);

    it('marks the calculated cap figures, leaves the printed floor ones, and says what each comes from', () => {
      const shown = shownValuation(printed, { marketCapCr: 490, peRatio: 20.55, peFiscalYear: 2026 }, 98, null);
      const { container } = render(<ValuationSection valuation={shown} faceValue={2} peFiscalYear={2026} />);

      expect(cells(/^Market capitalisation/)).toEqual(['Market capitalisation', '₹465 Cr', '₹490 Cr*']);
      expect(cells(/^P\/E ratio/)).toEqual(['P/E ratio, FY2026', '19.5x', '20.55x*']);
      expect(cells(/^Price per share/)).toEqual(['Price per share', '93', '98']);
      expect(container.textContent).toContain('As published by the issuer in the price band advertisement, except figures marked *');
      expect(container.textContent).toContain('* Calculated by us, at ₹98, the top of the price band.');
      expect(container.textContent).toContain('Market cap: shares after the issue × ₹98.');
      expect(container.textContent).toContain('P/E: ₹98 ÷ diluted earnings per share for FY2026.');
    });

    it('drops a printed floor market cap below the issue size', () => {
      const shown = shownValuation(printed, { marketCapCr: 490, peRatio: null }, 98, '4700000000.00');

      expect(shown.mcapAtFloor).toBeNull();
      expect(shown.mcapAtCap).toBe('4900000000');
    });

    it('explains only the figure that is calculated', () => {
      const shown = shownValuation(printed, { marketCapCr: 490, peRatio: null }, 98, null);
      const { container } = render(<ValuationSection valuation={shown} faceValue={2} />);

      expect(container.textContent).toContain('Market cap: shares after the issue × ₹98.');
      expect(container.textContent).not.toContain('P/E:');
    });

    it('adds no mark or note when nothing shown is calculated', () => {
      const shown = shownValuation(printed, { marketCapCr: null, peRatio: null }, 98, null);
      const { container } = render(<ValuationSection valuation={shown} faceValue={2} />);

      expect(container.textContent).toContain('As published by the issuer in the price band advertisement · face value ₹2');
      expect(container.textContent).not.toContain('*');
      expect(container.textContent).not.toContain('Calculated by us');
    });
  });
});
