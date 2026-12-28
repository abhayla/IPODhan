import { describe, it, expect } from 'vitest';
import { formatCategoryDetails } from '@/lib/ipo-detail/investor-categories';

/** The list NSE's IPO reply prints on live pages (25 Dec 2026). */
const MAINBOARD = ['FI', 'IC', 'MF', 'FII', 'OTH', 'CO', 'IND', 'NOH', 'EMP', 'SHA'];

describe('formatCategoryDetails: exchange codes become plain names', () => {
  it('names every code seen on a live page, in the printed order', () => {
    expect(formatCategoryDetails({ codes: MAINBOARD, original: MAINBOARD.join(', ') })).toBe(
      'Banks and financial institutions, Insurance companies, Mutual funds, Foreign institutional investors, ' +
        'Other qualified institutional buyers, Companies, Individuals, Other non-institutional investors, ' +
        'Eligible employees, Eligible shareholders'
    );
  });

  it('reads the list conjunction and quotes a stored reply can carry', () => {
    expect(formatCategoryDetails({ codes: ['"IND', 'and NOH"'] })).toBe('Individuals, Other non-institutional investors');
    expect(formatCategoryDetails({ original: 'IND and NOH' })).toBe('Individuals, Other non-institutional investors');
  });

  it('leaves out a code with no published meaning, never printing it raw', () => {
    expect(formatCategoryDetails({ codes: ['MF', 'ZZZ', 'constructor'] })).toBe('Mutual funds');
    expect(formatCategoryDetails({ codes: ['ZZZ'] })).toBeNull();
  });

  it('hides an unknown shape', () => {
    expect(formatCategoryDetails({ foo: 1 })).toBeNull();
    expect(formatCategoryDetails(null)).toBeNull();
  });
});
