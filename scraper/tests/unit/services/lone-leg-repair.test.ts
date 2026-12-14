import { describe, it, expect } from 'vitest';
import { offendingLegs } from '../../../src/services/lone-leg-repair.js';

describe('A16 repair: which legs break the rule (same predicate as the live gate)', () => {
  it('adroit shape: lone OFS larger than the issue', () => {
    expect(offendingLegs({ issueSize: 1_507_100_000, freshIssue: null, ofsIssue: 1_520_900_000 })).toEqual(['ofsIssue']);
  });
  it('a leg within the 0.5% tolerance is kept', () => {
    expect(offendingLegs({ issueSize: 1_000_000, freshIssue: 1_004_000, ofsIssue: null })).toEqual([]);
  });
  it('both legs checked on their own, even when the other is stored', () => {
    expect(offendingLegs({ issueSize: 100, freshIssue: 60, ofsIssue: 150 })).toEqual(['ofsIssue']);
    expect(offendingLegs({ issueSize: 100, freshIssue: 150, ofsIssue: 150 })).toEqual(['freshIssue', 'ofsIssue']);
  });
  it('no issue size means no base: nothing offends', () => {
    expect(offendingLegs({ issueSize: 0, freshIssue: 5, ofsIssue: 5 })).toEqual([]);
  });
});
