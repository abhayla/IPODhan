import { describe, it, expect } from 'vitest';
import { hideUnprovenPeriodFigures, provenYear } from './kpi-period';

// Innovision (E-kpi-part-year-return): the stored 19.55 is the 30 Sep 2025 half year; FY2025 printed 35.45.
const innovision = { roe: '19.55', ronw: '19.55', preIpoEps: '15.36', postIpoEps: '16.80', eps: '16.80', peRatio: '30.89', netWorth: '102.33' };

describe('hideUnprovenPeriodFigures', () => {
  it('blanks every period figure with no proven fiscal year, and keeps point-in-time figures', () => {
    const out = hideUnprovenPeriodFigures(innovision)!;
    expect(out).toMatchObject({ roe: null, ronw: null, preIpoEps: null, postIpoEps: null, eps: null, peRatio: null, netWorth: '102.33' });
  });

  it('hides debt to equity with no proven year, and shows it once stamped or printed by a full-year statement (OD-304)', () => {
    expect(hideUnprovenPeriodFigures({ debtToEquity: '0.18' })!.debtToEquity).toBeNull();
    expect(hideUnprovenPeriodFigures({ debtToEquity: '0.55', kpiPeriods: { debtToEquity: { fy: 2025, v: 0.55 } } })!.debtToEquity).toBe('0.55');
    expect(hideUnprovenPeriodFigures({ debtToEquity: '0.55' }, [{ fiscalYear: 2025, periodEnd: '2025-03-31', debtToEquity: '0.55' }])!.debtToEquity).toBe('0.55');
  });

  it('shows a figure whose stamp matches the stored value, naming the year', () => {
    const out = hideUnprovenPeriodFigures({ ...innovision, roe: '35.45', kpiPeriods: { roe: { fy: 2025, v: 35.45 } } })!;
    expect(out.roe).toBe('35.45');
    expect(out.periodYears).toEqual({ roe: 2025 });
    expect(out).not.toHaveProperty('kpiPeriods');
  });

  it('hides a value that changed after it was stamped', () => {
    expect(hideUnprovenPeriodFigures({ roe: '19.55', kpiPeriods: { roe: { fy: 2025, v: 35.45 } } })!.roe).toBeNull();
  });

  it('shows an admin-saved value as final (OD-102), naming no year, and only that exact value', () => {
    const kpiPeriods = { roe: { fy: null, v: 36.1 } };
    const out = hideUnprovenPeriodFigures({ roe: '36.10', kpiPeriods })!;
    expect(out.roe).toBe('36.10');
    expect(out.periodYears).toEqual({});
    expect(hideUnprovenPeriodFigures({ roe: '19.55', kpiPeriods })!.roe).toBeNull();
  });

  it('accepts a figure the document statement rows print for the latest full year only', () => {
    const rows = [
      { fiscalYear: 2024, ronw: '20.00' },
      { fiscalYear: 2025, ronw: '30.40' },
      { fiscalYear: 2026, periodEnd: '2025-12-31', ronw: '19.50' },
    ];
    expect(provenYear('ronw', 30.4, null, rows)).toBe(2025);
    expect(provenYear('ronw', 20, null, rows)).toBeNull();
    expect(provenYear('ronw', 19.5, null, rows)).toBeNull();
    // The document's own ROE column (document tables switch) proves itself the same way.
    expect(provenYear('roe', 35.45, null, [{ fiscalYear: 2025, roe: '35.45' }])).toBe(2025);
  });
});

describe('figures whose year is named but never blanked', () => {
  it('keeps an unstamped value and names no year for it', () => {
    const out = hideUnprovenPeriodFigures({ currentRatio: '1.23', inventoryTurnover: '0.67', netWorth: '21.06' });
    expect(out).toMatchObject({ currentRatio: '1.23', inventoryTurnover: '0.67', netWorth: '21.06', periodYears: {} });
  });

  it('names the year of a stamp that matches, and drops it once the value changes', () => {
    const kpiPeriods = { currentRatio: { fy: 2026, v: 1.45 }, netWorth: { fy: 2026, v: 20 } };
    const out = hideUnprovenPeriodFigures({ currentRatio: '1.45', netWorth: '21.06', kpiPeriods });
    expect(out).toMatchObject({ currentRatio: '1.45', netWorth: '21.06' });
    expect(out?.periodYears).toEqual({ currentRatio: 2026 });
  });
});
