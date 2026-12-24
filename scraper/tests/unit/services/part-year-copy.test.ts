import { describe, expect, it } from 'vitest';
import { isPartYearCopy, partYearBlanks } from '../../../src/services/part-year-copy.js';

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

describe('D107: on a page that may not write, only a proven part-year copy is blanked', () => {
  const table = {
    restated: true, consolidated: true,
    periods: [
      { end: '2021-09-30', values: { netWorth: 12, totalAssets: 30, totalBorrowing: 4, reserves: 7 } },
      { end: '2021-03-31', values: { netWorth: 10, totalAssets: 30, totalBorrowing: 3, reserves: 5 } },
      { end: '2020-03-31', values: { netWorth: 8, totalAssets: 25, totalBorrowing: 4, reserves: 4 } },
    ],
  };
  const stored = { financialData: { netWorth: '12.00', totalAssets: '30.00', totalBorrowing: '4.00', reservesAndSurplus: '7.00' }, provenance: new Map(), receipts: [], adminHeld: new Set<string>() };

  it('blanks a part-year figure that no full year prints, and keeps the old value for putting back', () => {
    // totalAssets equals the latest full year; totalBorrowing equals an earlier full year.
    expect(partYearBlanks(table as never, stored as never)).toEqual([
      { column: 'netWorth', previous: '12.00' },
      { column: 'reservesAndSurplus', previous: '7.00' },
    ]);
  });

  it('leaves a figure a source, a document or an admin stands behind', () => {
    const held = {
      ...stored,
      provenance: new Map([['financial_data||netWorth', { source: 'DRHP', marked: false }]]),
      receipts: [{ tableName: 'financial_data', rowKey: '', fieldName: 'reservesAndSurplus', value: '7.00', docType: 'RHP' }],
    };
    expect(partYearBlanks(table as never, held as never)).toEqual([]);
    expect(partYearBlanks(table as never, { ...stored, adminHeld: new Set(['financial_data.*']) } as never)).toEqual([]);
    expect(partYearBlanks({ refused: 'two tables' } as never, stored as never)).toEqual([]);
  });
});
