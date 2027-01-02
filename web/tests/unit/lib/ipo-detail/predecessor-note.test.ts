import { describe, it, expect } from 'vitest';
import { predecessorNote } from '@/lib/ipo-detail/predecessor-note';

/** The Nexa Defence RHP's statement, as the reader returns it. */
const NEXA = { predecessorYears: [2024, 2025], combinedYears: [2026], predecessor: 'proprietorship', page: 135 };

describe('predecessorNote', () => {
  it('names the predecessor years and the combined year', () => {
    expect(predecessorNote(NEXA, [2024, 2025, 2026, 2027])).toBe(
      "FY2024 and FY2025 profit and loss figures are of an earlier proprietorship that the company took over. FY2026 profit and loss figures combine that business with the company, so they are not the company's alone. The same goes for EPS, P/E and other figures worked out from them. This is as the offer document states."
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
});
