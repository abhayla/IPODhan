import { describe, it, expect } from 'vitest';
import { holdsFilledRows, sellersShown } from '@/lib/ipo-detail/sellers-shown';

const rows = [{ name: 'Rohit Sharma', sharesOffered: 1000 }] as never[];

describe('sellersShown (OD-333)', () => {
  it('shows a filing list on an SME page', () => {
    expect(sellersShown('SME', { rows, fromChittorgarh: false, hasChittorgarhRows: false }).rows).toHaveLength(1);
  });

  it('keeps a Chittorgarh list off an SME page', () => {
    expect(sellersShown('SME', { rows, fromChittorgarh: true, hasChittorgarhRows: true }).rows).toHaveLength(0);
  });

  it('leaves a mainboard list as it is, whatever its source', () => {
    expect(sellersShown('MAINBOARD', { rows, fromChittorgarh: true, hasChittorgarhRows: true }).rows).toHaveLength(1);
    expect(sellersShown('MAINBOARD', { rows, fromChittorgarh: false, hasChittorgarhRows: false }).rows).toHaveLength(1);
  });

  it('keeps a list with some filled rows off an SME page, as after an IPO merge', () => {
    expect(sellersShown('SME', { rows, fromChittorgarh: false, hasChittorgarhRows: true }).rows).toHaveLength(0);
  });

  it('knows a filled row by its id, and a re-read by its new ids', () => {
    expect(holdsFilledRows(['a', 'c'], ['a,b'])).toBe(true);
    expect(holdsFilledRows(['c', 'd'], ['a,b'])).toBe(false);
    expect(holdsFilledRows(['c'], [])).toBe(false);
  });
});
