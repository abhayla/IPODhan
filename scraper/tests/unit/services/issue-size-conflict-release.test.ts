// implements: OD-298 (amends OD-237, OD-261). Figures: Anjali Labtech on production, 24 Dec 2026: page issue
// size 1,100 cr, report-82 split 925 + 175 cr, an open CRITICAL conflict against BSE's 770 cr (shares offered x
// floor price, anchor portion left out).
import { describe, it, expect } from 'vitest';
import { decideSplitAgainstIssueSize, type SplitGuardInput } from '../../../src/services/fresh-ofs-issue-size-guard.js';

const CONFLICT = { source1: 'CHITTORGARH', value1: '11000000000.00', source2: 'BSE', value2: '7699999744' };
const NSE_STATES = { source: 'NSE' as const, value: '10999998976' };

const anjali = (over: Partial<SplitGuardInput> = {}): SplitGuardInput => ({
  issueSize: '11000000000.00', issueSizeSource: 'CHITTORGARH', fresh: '9250000000', ofs: '1750000000',
  openCriticalIssueSizeConflict: true, openIssueSizeConflicts: [CONFLICT], statedIssueTotals: [NSE_STATES],
  // A pre-open exchange reading already verifies the size, so each case below turns on the conflict alone.
  issueSizeWitnesses: [{ source: 'BSE', value: '10999998976', outcome: 'SUPPLIED' }], ...over,
});

describe('OD-298: a BSE shares-x-floor conflict stops blocking only when every condition holds', () => {
  it('releases Anjali Labtech: NSE states 1,100 cr, 925 + 175 adds to it, BSE is lower', () => {
    expect(decideSplitAgainstIssueSize(anjali())).toBe('WRITE');
  });

  it('releases when the final document states the total instead of NSE', () => {
    expect(decideSplitAgainstIssueSize(anjali({ statedIssueTotals: [{ source: 'FINAL_DOCUMENT', value: '11000000000' }] }))).toBe('WRITE');
  });

  it('keeps blocking when neither NSE nor the final document states the other total', () => {
    expect(decideSplitAgainstIssueSize(anjali({ statedIssueTotals: [] }))).toBe('ISSUE_SIZE_CONFLICT');
    expect(decideSplitAgainstIssueSize(anjali({ statedIssueTotals: [{ source: 'NSE', value: '7699999744' }] }))).toBe('ISSUE_SIZE_CONFLICT');
  });

  it('keeps blocking when fresh plus offer for sale does not add up to that total', () => {
    expect(decideSplitAgainstIssueSize(anjali({ ofs: '3000000000' }))).toBe('ISSUE_SIZE_CONFLICT');
  });

  it("keeps blocking when BSE's figure is the higher one", () => {
    expect(decideSplitAgainstIssueSize(anjali({ openIssueSizeConflicts: [{ ...CONFLICT, value2: '12500000000' }] })))
      .toBe('ISSUE_SIZE_CONFLICT');
  });

  it('keeps blocking a conflict that has no BSE side, whatever else is stated', () => {
    expect(decideSplitAgainstIssueSize(anjali({ openIssueSizeConflicts: [{ ...CONFLICT, source2: 'NSE' }] })))
      .toBe('ISSUE_SIZE_CONFLICT');
  });

  it('keeps blocking while any one open conflict fails the conditions', () => {
    const other = { source1: 'CHITTORGARH', value1: '11000000000.00', source2: 'NSE', value2: '7027688926' };
    expect(decideSplitAgainstIssueSize(anjali({ openIssueSizeConflicts: [CONFLICT, other] }))).toBe('ISSUE_SIZE_CONFLICT');
  });

  it('keeps blocking when the open conflict rows are not known', () => {
    expect(decideSplitAgainstIssueSize(anjali({ openIssueSizeConflicts: null }))).toBe('ISSUE_SIZE_CONFLICT');
    expect(decideSplitAgainstIssueSize(anjali({ openIssueSizeConflicts: [] }))).toBe('ISSUE_SIZE_CONFLICT');
  });

  it('still requires the split to fit the issue size the page shows', () => {
    expect(decideSplitAgainstIssueSize(anjali({ issueSize: '7700000000', issueSizeSource: 'BSE' })))
      .toBe('SPLIT_OUTSIDE_ISSUE_SIZE_BAND');
  });
});
