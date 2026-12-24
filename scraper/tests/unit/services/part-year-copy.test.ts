import { describe, expect, it } from 'vitest';
import { isPartYearCopy } from '../../../src/services/part-year-copy.js';

const table = {
  consolidated: true,
  periods: [
    { end: '2025-09-30', values: { netWorth: 444.96, totalAssets: 900 } },
    { end: '2025-03-31', values: { netWorth: 380.1, totalAssets: 900 } },
  ],
};

describe('isPartYearCopy (OD-309)', () => {
  it('is true only for a number printed for a part year and not for the latest 31 March', () => {
    expect(isPartYearCopy(table, 'netWorth', '444.96')).toBe(true);
    expect(isPartYearCopy(table, 'netWorth', '380.10')).toBe(false);
    expect(isPartYearCopy(table, 'totalAssets', '900.00')).toBe(false);
    expect(isPartYearCopy(table, 'netWorth', '1.00')).toBe(false);
    expect(isPartYearCopy(table, 'netWorth', null)).toBe(false);
    expect(isPartYearCopy({ absent: true }, 'netWorth', '444.96')).toBe(false);
  });
});
