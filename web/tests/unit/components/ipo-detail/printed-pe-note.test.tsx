import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { KPIHighlightSection } from '@/components/ipo-detail/KPIHighlightSection';
import { ValuationSection } from '@/components/ipo/ValuationSection';
import { peSourceNote } from '@/lib/ipo-detail/pe-note';
import { withReadTimeValuation } from '@/lib/services/read-time-valuation';

// OD-331: a P/E we did not calculate always says where it comes from.
const backup = { peRatio: 17.65, source: 'CHITTORGARH', fiscalYear: 2026 } as const;

describe('printed and backup P/E (OD-331)', () => {
  it('names the source: advert, RHP until a prospectus is filed, or Chittorgarh with its basis', () => {
    expect(peSourceNote({ peRatio: 1, source: 'PRICE_BAND_AD' }, [])).toBe('Printed in the price band advert.');
    expect(peSourceNote({ peRatio: 1, source: 'PROSPECTUS' }, [{ type: 'RHP' }])).toBe('Printed in the RHP.');
    expect(peSourceNote({ peRatio: 1, source: 'PROSPECTUS' }, [{ type: 'PROSPECTUS' }])).toBe('Printed in the prospectus.');
    expect(peSourceNote(backup, [])).toBe('Backup source: Chittorgarh, last full-year profit over shares before the issue (FY2026).');
  });

  it('prints the note under the P/E tile', () => {
    render(
      <KPIHighlightSection
        financialData={{ peRatio: 17.65, peNote: peSourceNote(backup, []), periodYears: { peRatio: 2026 } }}
        ipoData={{ priceRangeMax: 180 }}
      />
    );
    expect(screen.getByText('Price-to-Earnings (P/E), FY2026')).toBeInTheDocument();
    expect(screen.getByText(/Chittorgarh, last full-year profit over shares before the issue/)).toBeInTheDocument();
  });

  it('shows it in the valuation table at the cap with its note, never over a calculated one', () => {
    const valuation = {
      pricingEvent: 'PRICE_BAND_AD', priceFloor: '171', priceCap: '180', sharesAtFloor: null, sharesAtCap: null,
      mcapAtFloor: null, mcapAtCap: null, peAtFloor: null, peAtCap: null, peNotAscertainableReason: null,
      ronwWeighted3y: null, faceValueMultipleFloor: null, faceValueMultipleCap: null,
    };
    const printedPe = { value: 17.65, note: 'Printed in the price band advert.' };
    const { rerender } = render(<ValuationSection valuation={valuation} faceValue={10} printedPe={printedPe} />);
    expect(screen.getByText('17.65x†')).toBeInTheDocument();
    expect(screen.getByText('† P/E at the cap. Printed in the price band advert.')).toBeInTheDocument();
    rerender(<ValuationSection valuation={{ ...valuation, peAtCap: '12' }} faceValue={10} printedPe={printedPe} />);
    expect(screen.queryByText(/†/)).not.toBeInTheDocument();
  });

  it('never serves the backup column bare', () => {
    const served = withReadTimeValuation({ eps: '1', backupPe: '17.65', backupPeYear: 2026, backupPeCap: '180.00' }, { marketCapCr: null, peRatio: null });
    expect(served).not.toHaveProperty('backupPe');
    expect(served).not.toHaveProperty('backupPeYear');
    expect(served).not.toHaveProperty('backupPeCap');
  });
});
