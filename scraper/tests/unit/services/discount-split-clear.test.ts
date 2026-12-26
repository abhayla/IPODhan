import { describe, it, expect } from 'vitest';
import { sharesTimesPriceUnproven, workedOutLegs } from '../../../src/services/discount-split-clear';

describe('sharesTimesPriceUnproven', () => {
  it.each([
    [null, false, false],
    [null, true, true],
    [0, true, false],
    [5, false, true],
  ])('discount %s with employee portion %s: %s', (discount, portion, unproven) => {
    expect(sharesTimesPriceUnproven(discount, portion)).toBe(unproven);
  });
});

describe('workedOutLegs (Shriram numbers, cap 57)', () => {
  const counts = { freshIssue: [21200000], ofsIssue: [5200000] };

  it('names both legs stored as shares x price', () => {
    expect(workedOutLegs({ freshIssue: 1208400000, ofsIssue: 296400000 }, counts, 57)).toEqual(['freshIssue', 'ofsIssue']);
  });

  it('keeps printed amounts', () => {
    expect(workedOutLegs({ freshIssue: 1207900000, ofsIssue: null }, counts, 57)).toEqual([]);
  });

  it('takes the zero partner of a worked-out leg with it', () => {
    expect(workedOutLegs({ freshIssue: 1208400000, ofsIssue: 0 }, counts, 57)).toEqual(['freshIssue', 'ofsIssue']);
  });

  it('keeps a printed fresh amount beside a worked-out offer for sale', () => {
    expect(workedOutLegs({ freshIssue: 1207900000, ofsIssue: 296400000 }, counts, 57)).toEqual(['ofsIssue']);
  });
});
