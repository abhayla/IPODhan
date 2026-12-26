import { describe, it, expect } from 'vitest';
import { sharesTimesPriceUnproven, legsToBlank } from '../../../src/services/discount-split-clear';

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

describe('legsToBlank', () => {
  const marked = (...legs: Array<'freshIssue' | 'ofsIssue'>) => new Set(legs);

  it('names both legs recorded as worked out', () => {
    expect(legsToBlank({ freshIssue: 1208400000, ofsIssue: 296400000 }, marked('freshIssue', 'ofsIssue'))).toEqual(['freshIssue', 'ofsIssue']);
  });

  it('keeps printed amounts, even ones equal to shares x price', () => {
    expect(legsToBlank({ freshIssue: 1208400000, ofsIssue: 296400000 }, marked())).toEqual([]);
  });

  it('takes the zero partner of a worked-out leg with it', () => {
    expect(legsToBlank({ freshIssue: 1208400000, ofsIssue: 0 }, marked('freshIssue'))).toEqual(['freshIssue', 'ofsIssue']);
  });

  it('keeps a printed fresh amount beside a worked-out offer for sale', () => {
    expect(legsToBlank({ freshIssue: 1207900000, ofsIssue: 296400000 }, marked('ofsIssue'))).toEqual(['ofsIssue']);
  });
});
