// implements: OD-301 (amends OD-298). Figures: production data_conflicts, anchor books and price bands, 24 Dec 2026.
// Every "releases" case fails on its own without the rule it names; every "blocks" case guards against it.
import { describe, it, expect } from 'vitest';
import {
  decideSplitAgainstIssueSize, type OpenIssueSizeConflict, type SplitGuardInput,
} from '../../../src/services/fresh-ofs-issue-size-guard.js';

const verdict = (size: string, fresh: string, ofs: string, c: OpenIssueSizeConflict, over: Partial<SplitGuardInput> = {}) =>
  decideSplitAgainstIssueSize({
    issueSize: size, issueSizeSource: 'CHITTORGARH', fresh, ofs,
    openCriticalIssueSizeConflict: true, openIssueSizeConflicts: [c], statedIssueTotals: [], ...over,
  });

// Elevate Campuses: fixed rupee fresh issue. Anchors Rs 945 cr + NSE's 33,673,468 public shares x Rs 343.
const ELEVATE: OpenIssueSizeConflict = {
  source1: 'CHITTORGARH', value1: '21000000000.00', source2: 'NSE', value2: '11549999524',
  floor: 343, cap: 362, anchorShares: 26104972, anchorAmount: '9450000000',
};
// Carlsberg India: fixed share count. (60,493,222 public + 25,925,665 anchor shares) x Rs 425.
const CARLSBERG: OpenIssueSizeConflict = {
  source1: 'CHITTORGARH', value1: '36728000000.00', source2: 'BSE', value2: '24439261688',
  floor: 404, cap: 425, anchorShares: 25925665, anchorAmount: '11018407625',
};
// Annu Projects: NSE's share count (1,76,83,000) was recorded as a rupee size. x Rs 99 = Rs 175.06 cr.
const ANNU: OpenIssueSizeConflict = {
  source1: 'NSE', value1: '"17683000.00"', source2: 'CHITTORGARH', value2: '1750600000', floor: 94, cap: 99,
};

describe('OD-301 rule A: anchor rupees plus the exchange public book at the floor price', () => {
  it('releases Elevate Campuses (945 + 1,155 = 2,100 cr)', () => {
    expect(verdict('21000000000', '21000000000', '0', ELEVATE)).toBe('WRITE');
  });
});

describe('OD-301 rule B: public plus anchor shares at the cap price', () => {
  it('releases Carlsberg India (86,418,887 shares x Rs 425 = 3,672.8 cr)', () => {
    expect(verdict('36728000000', '0', '36728000000', CARLSBERG)).toBe('WRITE');
  });
});

describe('OD-301 rule C: the exchange states the whole issue as a share count', () => {
  it('releases Annu Projects, whose reading is stored with quotes', () => {
    expect(verdict('1750000000', '1750600000', '0', ANNU, { issueSizeSource: 'NSE' })).toBe('WRITE');
  });

  it('releases a pre-open rupee reading that is the same shares at the floor price', () => {
    const c = { source1: 'CHITTORGARH', value1: '990000000', source2: 'NSE', value2: '940000000', floor: 94, cap: 99 };
    expect(verdict('990000000', '990000000', '0', c)).toBe('WRITE');
  });
});

describe('OD-301: anything the arithmetic does not close stays blocked', () => {
  // A stored exchange reading already verifies the size, so each case turns on the conflict alone.
  const witnessed = (size: string) => ({ issueSizeWitnesses: [{ source: 'NSE', value: size, outcome: 'SUPPLIED' }] });
  const blocked = (size: string, c: OpenIssueSizeConflict) =>
    expect(verdict(size, size, '0', c, witnessed(size))).toBe('ISSUE_SIZE_CONFLICT');

  it('blocks when no exchange anchor book is stored', () => {
    blocked('21000000000', { ...ELEVATE, anchorShares: null, anchorAmount: null });
  });

  it('blocks Hotel Polo Towers, whose anchor plus public book is 409.85 cr against 418 cr', () => {
    blocked('4180000000', {
      source1: 'CHITTORGARH', value1: '4180000000.00', source2: 'BSE', value2: '2844506640',
      floor: 255, cap: 268, anchorShares: 4679102, anchorAmount: '1253999336',
    });
  });

  it('blocks a conflict between two websites or two documents', () => {
    blocked('21000000000', { ...ELEVATE, source2: 'DRHP' });
  });

  it('blocks when the exchange figure is the higher one', () => {
    blocked('21000000000', { ...ELEVATE, value2: '22000000000' });
  });

  it('blocks when the total that closes is not the one the page shows', () => {
    expect(verdict('20000000000', '20000000000', '0', ELEVATE, witnessed('20000000000'))).toBe('ISSUE_SIZE_CONFLICT');
  });

  it('blocks an anchor book whose price per share is outside the band', () => {
    blocked('21000000000', { ...ELEVATE, anchorShares: 2610497 });
  });

  it('blocks without a price band', () => {
    blocked('21000000000', { ...ELEVATE, floor: null, cap: null });
  });

  it('blocks while any one open conflict fails', () => {
    expect(verdict('21000000000', '21000000000', '0', ELEVATE, {
      ...witnessed('21000000000'), openIssueSizeConflicts: [ELEVATE, { source1: 'CHITTORGARH', value1: '21000000000', source2: 'BSE', value2: '5000000000', floor: 343, cap: 362 }],
    })).toBe('ISSUE_SIZE_CONFLICT');
  });
});
