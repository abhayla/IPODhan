import { describe, expect, it } from 'vitest';
import { gateFinancialData, type FigureEvidence } from './final-figures';

// D94: once the RHP is out a figure with no document record is blank, unless the checked Chittorgarh fill wrote it.
const ipo = { status: 'OPEN', listingDate: null, closeDate: '2026-12-22' };
const evidence = (over: Partial<FigureEvidence> = {}): FigureEvidence => ({
  documentTypes: ['DRHP', 'RHP'],
  receipts: [],
  adminHeld: new Set(),
  ...over,
});
const fill = (value: string) => ({ tableName: 'financial_data', rowKey: '', fieldName: 'netWorth', value });

describe('final-figure gate with a checked Chittorgarh fill', () => {
  it('shows a marked value', () => {
    expect(gateFinancialData(ipo, { netWorth: '70.69' }, evidence({ checkedFills: [fill('70.69')] }))).toEqual({ netWorth: '70.69' });
  });
  it('blanks the column once it no longer holds the marked number', () => {
    expect(gateFinancialData(ipo, { netWorth: '71.00' }, evidence({ checkedFills: [fill('70.69')] }))).toEqual({ netWorth: null });
  });
  it('blanks a marked value that only the draft printed (superseded figure)', () => {
    const receipts = [{ tableName: 'financial_data', rowKey: '', fieldName: 'netWorth', value: '70.69', docType: 'DRHP' }];
    expect(gateFinancialData(ipo, { netWorth: '70.69' }, evidence({ receipts, checkedFills: [fill('70.69')] }))).toEqual({ netWorth: null });
  });
  it('still blanks an unmarked value', () => {
    expect(gateFinancialData(ipo, { netWorth: '70.69' }, evidence())).toEqual({ netWorth: null });
  });
});
