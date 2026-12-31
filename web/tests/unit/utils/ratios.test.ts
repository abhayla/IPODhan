import { describe, expect, it } from 'vitest';
import {
  debtToEquity,
  netAssetValuePerShare,
  returnOnEquity,
  type RatioRow,
} from '@ipodhan/shared/utils/ratios';

const TODAY = '2026-12-31';

// Orkla India FY2025 as stored from its prospectus: printed NAV 135.30, 13,69,89,230 shares. It prints no
// borrowings total in the row, so that figure is made up for the test.
const orkla: RatioRow = {
  fiscalYear: 2025,
  periodEnd: '2025-03-31',
  unit: 'MILLION',
  pat: '2556.90',
  netWorth: '18534.70',
  epsBasic: '18.70',
  totalBorrowing: '926.73',
};
const SHARES = 136989230;

describe('own ratios (E-ratio-calculate-own, requirement 7.5)', () => {
  it('works out each ratio from one full-year row', () => {
    expect(returnOnEquity(orkla, TODAY)).toEqual({ value: 13.8, source: 'calculated' });
    expect(debtToEquity(orkla, TODAY)).toEqual({ value: 0.05, source: 'calculated' });
    expect(netAssetValuePerShare(orkla, SHARES, TODAY)).toEqual({ value: 135.3, source: 'calculated' });
  });

  it('never replaces a printed figure, even on a row we could not calculate from', () => {
    const printed = { fiscalYear: 2027, periodEnd: '2026-09-30', nav: '181.50', roe: '0', debtToEquity: '0.20' };
    expect(netAssetValuePerShare(printed, null, TODAY)).toEqual({ value: 181.5, source: 'printed' });
    expect(returnOnEquity(printed, TODAY)).toEqual({ value: 0, source: 'printed' });
    expect(debtToEquity(printed, TODAY)).toEqual({ value: 0.2, source: 'printed' });
  });

  it.each([
    ['part_year', { periodEnd: '2022-09-30' }],
    ['part_year', { periodEnd: null, fiscalYear: 2027 }],
    ['unit_unknown', { unit: null }],
    ['missing_net_worth', { netWorth: null }],
    ['net_worth_not_positive', { netWorth: '-4.00' }],
  ])('leaves all three blank: %s', (reason, change) => {
    const row = { ...orkla, ...change } as RatioRow;
    for (const got of [returnOnEquity(row, TODAY), debtToEquity(row, TODAY), netAssetValuePerShare(row, SHARES, TODAY)]) {
      expect(got).toEqual({ value: null, reason });
    }
  });

  it('shows a loss as a negative return and no borrowings as zero', () => {
    expect(returnOnEquity({ ...orkla, pat: '-1853.47' }, TODAY)).toEqual({ value: -10, source: 'calculated' });
    expect(debtToEquity({ ...orkla, totalBorrowing: '0' }, TODAY)).toEqual({ value: 0, source: 'calculated' });
    expect(debtToEquity({ ...orkla, totalBorrowing: '-1' }, TODAY)).toEqual({ value: null, reason: 'negative_borrowings' });
    expect(debtToEquity({ ...orkla, totalBorrowing: null }, TODAY)).toEqual({ value: null, reason: 'missing_borrowings' });
    expect(returnOnEquity({ ...orkla, pat: null }, TODAY)).toEqual({ value: null, reason: 'missing_pat' });
  });

  it('refuses a share count the year cannot vouch for', () => {
    // Orkla FY2023: 12.9 crore shares then, 13.7 now. Dividing by today's count gives 163.35 against a printed 181.50.
    const fy2023 = { ...orkla, fiscalYear: 2023, periodEnd: '2023-03-31', pat: '3391.30', netWorth: '22376.90', epsBasic: '26.20' };
    expect(netAssetValuePerShare(fy2023, SHARES, TODAY)).toEqual({ value: null, reason: 'share_count_not_matched' });
    // Shares issued after the year end: the count now is a fifth above the year's weighted average.
    expect(netAssetValuePerShare(orkla, SHARES * 1.2, TODAY)).toEqual({ value: null, reason: 'share_count_not_matched' });
    expect(netAssetValuePerShare({ ...orkla, epsBasic: null }, SHARES, TODAY)).toEqual({ value: null, reason: 'share_count_not_verified' });
    expect(netAssetValuePerShare(orkla, null, TODAY)).toEqual({ value: null, reason: 'missing_share_count' });
  });
});
