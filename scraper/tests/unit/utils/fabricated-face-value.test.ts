import { describe, it, expect } from 'vitest';
import { decideFabricatedFaceValue } from '../../../src/utils/fabricated-face-value.js';

const base = { stored: 10, storedSource: 'CHITTORGARH', printed: 1 as number | null };

describe('decideFabricatedFaceValue', () => {
  it.each([1, 2, 5])('replaces a stored 10 with the printed %i', (printed) => {
    expect(decideFabricatedFaceValue({ ...base, printed })).toEqual({ action: 'replace', to: printed });
  });
  it('keeps a stored 10 the page also prints', () => {
    expect(decideFabricatedFaceValue({ ...base, printed: 10 }).action).toBe('keep');
  });
  it('never touches a stored value other than 10', () => {
    expect(decideFabricatedFaceValue({ ...base, stored: 2, printed: 1 }).action).toBe('keep');
    expect(decideFabricatedFaceValue({ ...base, stored: null, printed: 1 }).action).toBe('keep');
  });
  it.each(['ADMIN', 'DRHP', 'RHP', 'PROSPECTUS', 'PRICE_BAND_AD'])('keeps a 10 that %s set', (storedSource) => {
    expect(decideFabricatedFaceValue({ ...base, storedSource }).action).toBe('keep');
  });
  it.each([null, 'NSE', 'BSE', 'CHITTORGARH'])('may replace a 10 whose source is %s', (storedSource) => {
    expect(decideFabricatedFaceValue({ ...base, storedSource }).action).toBe('replace');
  });
  it('keeps when the page prints nothing', () => {
    expect(decideFabricatedFaceValue({ ...base, printed: null }).action).toBe('keep');
  });
  it('replaces the 10 with the Rs 4 Tempsens prints', () => {
    expect(decideFabricatedFaceValue({ ...base, printed: 4 })).toEqual({ action: 'replace', to: 4 });
  });
  it('clears the 10, never writes or rounds, when the page prints a value that is not a whole rupee from 1 to 10', () => {
    expect(decideFabricatedFaceValue({ ...base, printed: 100 }).action).toBe('clear');
    expect(decideFabricatedFaceValue({ ...base, printed: 2.5 }).action).toBe('clear');
  });
});
