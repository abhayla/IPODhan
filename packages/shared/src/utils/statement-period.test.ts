import { describe, it, expect } from 'vitest';
import { isFullYearRow, partYearLabel, showableRows } from './statement-period';

const TODAY = '2026-12-24';

describe('statement-period', () => {
  it('names a part year by its months and end date', () => {
    expect(partYearLabel('2026-09-30')).toBe('6M Sep 2026');
    expect(partYearLabel('2026-06-30')).toBe('3M Jun 2026');
    expect(partYearLabel('2025-12-31')).toBe('9M Dec 2025');
    expect(partYearLabel('2026-01-31')).toBe('10M Jan 2026');
    expect(partYearLabel('2026-03-31')).toBeNull();
    expect(partYearLabel(null)).toBeNull();
  });

  it('takes a row with no period end as a full year only once that year has ended', () => {
    expect(isFullYearRow({ fiscalYear: 2026 }, TODAY)).toBe(true);
    expect(isFullYearRow({ fiscalYear: 2027 }, TODAY)).toBe(false);
    expect(isFullYearRow({ fiscalYear: 2027, periodEnd: '2026-09-30' }, TODAY)).toBe(false);
    expect(showableRows([{ fiscalYear: 2027 }, { fiscalYear: 2026 }], TODAY)).toEqual([{ fiscalYear: 2026 }]);
  });
});
