import { describe, expect, it } from 'vitest';
import { printedOrBackupPe, type PagePeInputs } from './valuation';

const input = (over: Partial<PagePeInputs> = {}): PagePeInputs => ({
  computedPe: null,
  priceCap: 180,
  statements: [],
  printed: [],
  backup: { pe: '17.65', fiscalYear: 2026, priceCap: '180.00' },
  todayIst: '2026-12-24',
  ...over,
});
const advert = { pricingEvent: 'PRICE_BAND_AD', priceCap: '180.00', peAtCap: '17.65' };
const year = (over: object = {}) => ({ fiscalYear: 2026, basis: 'RESTATED', epsDiluted: null, pat: '7.91', ...over });

describe('printedOrBackupPe (OD-331)', () => {
  it('shows nothing where a P/E was calculated', () => {
    expect(printedOrBackupPe(input({ computedPe: 12.5, printed: [advert] }))).toBeNull();
  });

  it('prefers the printed figure to the backup', () => {
    expect(printedOrBackupPe(input({ printed: [{ ...advert, peAtCap: '17.60' }] }))).toEqual({ peRatio: 17.6, source: 'PRICE_BAND_AD' });
  });

  it('takes the offer document over the advert, and nothing where they differ', () => {
    const doc = { pricingEvent: 'PROSPECTUS', priceCap: '180', peAtCap: '17.65' };
    expect(printedOrBackupPe(input({ printed: [advert, doc] }))?.source).toBe('PROSPECTUS');
    expect(printedOrBackupPe(input({ printed: [{ ...advert, peAtCap: '12' }, doc] }))).toBeNull();
  });

  it.each(['176.5', '1.77'])('shows nothing where the printed %s is far from the backup', (peAtCap) => {
    expect(printedOrBackupPe(input({ printed: [{ ...advert, peAtCap }] }))).toBeNull();
  });

  it('takes a prospectus row only with its price', () => {
    const doc = { pricingEvent: 'PROSPECTUS', priceCap: null, peAtCap: '20' };
    expect(printedOrBackupPe(input({ printed: [doc] }))).toBeNull();
  });

  // Chittorgarh divides the year's profit by today's share count; the filing prints another figure.
  it.each([
    ['Vishwas, printed 11.39', 90, '11.90'],
    ['Foodlink, printed 34.85', 191, '34.29'],
  ])('never shows the Chittorgarh figure (%s)', (_name, priceCap, pe) => {
    expect(printedOrBackupPe(input({ priceCap, backup: { pe, fiscalYear: 2026, priceCap } }))).toBeNull();
  });

  it.each([
    ['proven at another price', { pe: 100, fiscalYear: 2026, priceCap: '171' }],
    ['for an older year', { pe: 100, fiscalYear: 2025, priceCap: '180' }],
  ])('ignores a stored Chittorgarh figure %s', (_name, backup) => {
    const printed = input({ printed: [advert], backup, statements: [year()] });
    expect(printedOrBackupPe(printed)?.peRatio).toBe(17.65);
  });

  it('skips a figure printed at another price', () => {
    expect(printedOrBackupPe(input({ printed: [{ ...advert, priceCap: '171' }] }))).toBeNull();
  });

  it.each([
    ['a loss', { statements: [year({ pat: '-2' })] }],
    ['a loss per share', { statements: [year({ epsBasic: '-1.2' })] }],
    ['a diluted EPS that the calculation refused', { statements: [year({ epsDiluted: '10.2' })] }],
    ['a document that says P/E is not ascertainable', { printed: [{ pricingEvent: 'PROSPECTUS', peNotAscertainableReason: 'loss' }] }],
    ['no price', { priceCap: null }],
  ])('shows nothing for %s', (_name, over) => {
    const { printed = [], ...rest } = over as Partial<PagePeInputs>;
    expect(printedOrBackupPe(input({ printed: [advert, ...printed], ...rest }))).toBeNull();
  });
});
