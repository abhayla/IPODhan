import { describe, it, expect } from 'vitest';
import { offendingLegs, belowTotalLeg, classOf, report82Verdict } from '../../../src/services/lone-leg-repair.js';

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

const unmarkedFiling = { updatedBy: 'FILING_PERSISTER', source: 'DRHP', unmarked: true };
// Glass Wall shape: fresh 260 cr stored alone, issue 427.89 cr, written by the filing persister with no OCR mark.
const glassWall = { issueSize: 4_278_900_000, freshIssue: 2_600_000_000, ofsIssue: null, freshProvenance: unmarkedFiling, ofsProvenance: null };

describe('A11b repair: lone leg below the whole issue, unmarked filing write', () => {
  it('Glass Wall shape is a below_total candidate on the fresh leg', () => {
    expect(belowTotalLeg(glassWall)).toBe('freshIssue');
    expect(classOf(glassWall)).toBe('below_total');
  });
  it('a TEXT-marked lone leg below the total is not a candidate', () => {
    expect(belowTotalLeg({ ...glassWall, freshProvenance: { ...unmarkedFiling, unmarked: false } })).toBeNull();
  });
  it('a MIXED-marked lone leg is not a candidate either (the mark exists, so unmarked is false)', () => {
    expect(classOf({ ...glassWall, freshProvenance: { updatedBy: 'FILING_PERSISTER', source: 'DRHP', unmarked: false } })).toBeNull();
  });
  it('a leg written by another writer, or an NSE/BSE/ADMIN source, is not a candidate', () => {
    expect(belowTotalLeg({ ...glassWall, freshProvenance: { ...unmarkedFiling, updatedBy: 'CHITTORGARH_FRESH_OFS_FILL' } })).toBeNull();
    for (const source of ['NSE', 'BSE', 'ADMIN']) expect(belowTotalLeg({ ...glassWall, freshProvenance: { ...unmarkedFiling, source } })).toBeNull();
  });
  it('no provenance row means nothing proves who wrote it: not a candidate', () => {
    expect(belowTotalLeg({ ...glassWall, freshProvenance: null })).toBeNull();
  });
  it('both legs stored (a pair) or both empty is not a lone leg', () => {
    expect(belowTotalLeg({ ...glassWall, ofsIssue: 1_678_900_000 })).toBeNull();
    expect(belowTotalLeg({ ...glassWall, freshIssue: null })).toBeNull();
  });
  it('a leg within 0.5% below the issue is the whole issue, not a candidate', () => {
    expect(belowTotalLeg({ ...glassWall, freshIssue: 4_270_000_000 })).toBeNull();
  });
  it('an OFS lone leg is found on the OFS leg; no issue size has no base', () => {
    expect(belowTotalLeg({ issueSize: 1000, freshIssue: null, ofsIssue: 400, freshProvenance: null, ofsProvenance: unmarkedFiling })).toBe('ofsIssue');
    expect(belowTotalLeg({ ...glassWall, issueSize: 0 })).toBeNull();
  });
  it('a leg above the total stays in the above_total class', () => {
    expect(classOf({ issueSize: 100, freshIssue: 150, ofsIssue: null, freshProvenance: unmarkedFiling, ofsProvenance: null })).toBe('above_total');
  });
});

describe('A11b dry run: what report 82 says about the stored lone leg', () => {
  const report = [{ pageId: '2594', freshIssue: '600000000', ofsIssue: '3678900000' }];
  it('disagrees when the page lists another split (Glass Wall 260 vs 60)', () => {
    expect(report82Verdict({ pageId: '2594', freshIssue: 2_600_000_000, ofsIssue: null }, 'freshIssue', report)).toBe('disagrees');
  });
  it('agrees when the stored leg matches the listed leg within 0.5% of the report total', () => {
    expect(report82Verdict({ pageId: '2594', freshIssue: 600_000_000, ofsIssue: null }, 'freshIssue', report)).toBe('agrees');
  });
  it('not listed when the page id is absent or unknown', () => {
    expect(report82Verdict({ pageId: null, freshIssue: 1, ofsIssue: null }, 'freshIssue', report)).toBe('not_listed');
    expect(report82Verdict({ pageId: '999', freshIssue: 1, ofsIssue: null }, 'freshIssue', report)).toBe('not_listed');
  });
});
