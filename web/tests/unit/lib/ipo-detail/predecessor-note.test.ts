import { describe, it, expect } from 'vitest';
import { predecessorNote, predecessorBalanceNote } from '@/lib/ipo-detail/predecessor-note';

/** The Nexa Defence RHP's statement, as the reader returns it. */
const NEXA = { predecessorYears: [2024, 2025], combinedYears: [2026], predecessor: 'proprietorship', page: 135 };

describe('predecessorNote', () => {
  it('names the predecessor years and the combined year', () => {
    expect(predecessorNote(NEXA, [2024, 2025, 2026, 2027])).toBe(
      "FY2024 and FY2025 profit and loss, net worth and cash flow figures are of an earlier proprietorship that the company took over. FY2026 profit and loss figures combine that business with the company, so they are not the company's alone. The same goes for EPS, P/E and other figures worked out from them. This is as the offer document states."
    );
  });

  it('beside the P/E it speaks only of the year the P/E divides', () => {
    expect(predecessorNote(NEXA, [2026])).toBe(
      "FY2026 profit and loss figures combine an earlier proprietorship with the company, so they are not the company's alone. The same goes for EPS, P/E and other figures worked out from them. This is as the offer document states."
    );
  });

  it('says nothing for a year the filing does not name, or with no statement', () => {
    expect(predecessorNote(NEXA, [2027])).toBeNull();
    expect(predecessorNote(null, [2026])).toBeNull();
    expect(predecessorNote(undefined)).toBeNull();
  });

  // Nexa RHP p71 and p74: for FY2025 the company's own balance sheet (total assets 0.38 Cr) and the
  // proprietorship's (net worth 2.70 Cr) are both printed; the stored statement cannot say which a row is.
  it('beside the ratios and balance sheet it does not say whose a predecessor-year figure is', () => {
    expect(predecessorBalanceNote(NEXA, [2024, 2025, 2026, 2027])).toBe(
      "FY2024 and FY2025 are years of an earlier proprietorship that the company took over. A figure here for those years can be that business's or the company's own: this table does not tell them apart, so check the offer document. FY2026 ratios worked out from profit include that business, so they are not the company's alone."
    );
  });

  it('beside the ratios and balance sheet, with a combined year only, speaks only of the ratios', () => {
    expect(predecessorBalanceNote({ ...NEXA, predecessorYears: [], predecessor: 'partnership firm' }, [2025, 2026])).toBe(
      "FY2026 ratios worked out from profit include an earlier partnership firm, so they are not the company's alone."
    );
  });

  it('beside the ratios and balance sheet, says nothing with no statement or no year shown', () => {
    expect(predecessorBalanceNote(null, [2025])).toBeNull();
    expect(predecessorBalanceNote(NEXA, [2027])).toBeNull();
    expect(predecessorBalanceNote(NEXA, [])).toBeNull();
  });
});
