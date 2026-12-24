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
  const draft = { tableName: 'financial_data', rowKey: '', fieldName: 'netWorth', value: '70.69', docType: 'DRHP' };
  it('shows a draft number the checked fill confirms (OD-306)', () => {
    expect(gateFinancialData(ipo, { netWorth: '70.69' }, evidence({ receipts: [draft], checkedFills: [fill('70.69')] }))).toEqual({ netWorth: '70.69' });
  });
  it('blanks it when a final document printed another number for the cell', () => {
    const receipts = [draft, { ...draft, value: '71.90', docType: 'RHP' }];
    expect(gateFinancialData(ipo, { netWorth: '70.69' }, evidence({ receipts, checkedFills: [fill('70.69')] }))).toEqual({ netWorth: null });
  });
  it('blanks a draft number nothing confirms', () => {
    expect(gateFinancialData(ipo, { netWorth: '70.69' }, evidence({ receipts: [draft] }))).toEqual({ netWorth: null });
  });
  it('still blanks an unmarked value', () => {
    expect(gateFinancialData(ipo, { netWorth: '70.69' }, evidence())).toEqual({ netWorth: null });
  });
});
