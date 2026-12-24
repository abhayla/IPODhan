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

  it('drops a backup proven at another upper price', () => {
    expect(printedOrBackupPe(input({ priceCap: 200 }))).toBeNull();
  });

  it.each(['176.5', '1.77'])('shows nothing where the printed %s is far from the backup', (peAtCap) => {
    expect(printedOrBackupPe(input({ printed: [{ ...advert, peAtCap }] }))).toBeNull();
  });

  it('takes a prospectus row only with its price', () => {
    const doc = { pricingEvent: 'PROSPECTUS', priceCap: null, peAtCap: '20' };
    expect(printedOrBackupPe(input({ printed: [doc] }))?.source).toBe('CHITTORGARH');
  });

  it('falls back to Chittorgarh and names its year', () => {
    expect(printedOrBackupPe(input())).toEqual({ peRatio: 17.65, source: 'CHITTORGARH', fiscalYear: 2026 });
  });

  it('skips a figure printed at another price', () => {
    expect(printedOrBackupPe(input({ printed: [{ ...advert, priceCap: '171' }] }))?.source).toBe('CHITTORGARH');
  });

  it.each([
    ['a loss', { statements: [year({ pat: '-2' })] }],
    ['a loss per share', { statements: [year({ epsBasic: '-1.2' })] }],
    ['a diluted EPS that the calculation refused', { statements: [year({ epsDiluted: '10.2' })] }],
    ['a document that says P/E is not ascertainable', { printed: [{ pricingEvent: 'PROSPECTUS', peNotAscertainableReason: 'loss' }] }],
    ['a newer full year than the backup divides', { statements: [year({ fiscalYear: 2026 })], backup: { pe: 9, fiscalYear: 2025 } }],
    ['no price', { priceCap: null }],
  ])('shows nothing for %s', (_name, over) => {
    expect(printedOrBackupPe(input(over as Partial<PagePeInputs>))).toBeNull();
  });
});
