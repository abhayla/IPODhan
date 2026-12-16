import { describe, it, expect, vi } from 'vitest';
import { checkMergeEligibility, TYPO_TWIN_MAX_DATE_GAP_DAYS } from '@ipodhan/shared/utils/duplicate-ipo-merge';
import { typoTwinFieldHold } from '../../../src/services/typo-twin-hold.js';
import { applyTwinPairs } from '../../../src/services/identity-twin-apply.js';

// The real Global Ocean pair (staging 16 Dec 2026): Chittorgarh row vs exchange row.
const globalOcean = {
  keepOpenDate: '2025-12-16',
  dropOpenDate: '2025-12-17',
  keepCloseDate: '2025-12-18',
  dropCloseDate: '2025-12-19',
  keepCompanyName: 'Global Ocean Logistics Inda Ltd',
  dropCompanyName: 'Global Ocean Logistics India',
  keepIssueSize: 288_500_000,
  dropIssueSize: 304_100_000,
  forceDifferentName: false,
  identifiers: [],
};

describe('checkMergeEligibility typoTwin (OD-233)', () => {
  it('refuses the real pair today and allows it for a typo twin (date gap, name fold, issue size left to the caller)', () => {
    expect(checkMergeEligibility(globalOcean).eligible).toBe(false);
    expect(checkMergeEligibility({ ...globalOcean, typoTwin: true })).toEqual({ eligible: true });
  });
  it('still refuses a typo twin whose open date is more than the cap apart (2025-12-25)', () => {
    const r = checkMergeEligibility({ ...globalOcean, typoTwin: true, dropOpenDate: '2025-12-25', dropCloseDate: '2025-12-18' });
    expect(r.eligible).toBe(false);
    expect(TYPO_TWIN_MAX_DATE_GAP_DAYS).toBe(1);
  });
  it('R1851-B1: a two-day open gap or a two-day close gap is refused, a one-day gap is allowed', () => {
    const t = { ...globalOcean, typoTwin: true };
    expect(checkMergeEligibility({ ...t, keepOpenDate: '2025-12-15' }).eligible).toBe(false);
    expect(checkMergeEligibility({ ...t, dropCloseDate: '2025-12-20' }).eligible).toBe(false);
    expect(checkMergeEligibility({ ...t, dropOpenDate: '2025-12-17', dropCloseDate: '2025-12-19' }).eligible).toBe(true);
  });
  it('still refuses a close date beyond the cap (2025-12-30), a listing date that differs, a differing offering type and a differing identifier', () => {
    const t = { ...globalOcean, typoTwin: true };
    expect(checkMergeEligibility({ ...t, dropCloseDate: '2025-12-30' }).eligible).toBe(false);
    expect(checkMergeEligibility({ ...t, keepListingDate: '2025-12-24', dropListingDate: '2025-12-26' }).eligible).toBe(false);
    expect(checkMergeEligibility({ ...t, keepOfferingType: 'IPO', dropOfferingType: 'FPO' }).eligible).toBe(false);
    expect(checkMergeEligibility({ ...t, identifiers: [{ column: 'cin', keepValue: 'L1', dropValue: 'L2' }] }).eligible).toBe(false);
  });
  it('without the flag nothing changes: a one-day open gap is still refused (OD-69)', () => {
    expect(checkMergeEligibility({ ...globalOcean, dropCloseDate: '2025-12-18' }).eligible).toBe(false);
  });
});

describe('typoTwinFieldHold', () => {
  const keep = { issueSize: 288_500_000, priceRangeMin: 74, priceRangeMax: 74 };
  const drop = { issueSize: 304_100_000, priceRangeMin: 74, priceRangeMax: 78 };
  it('lets the pair merge when every disagreeing field has a recorded source on the survivor', () => {
    expect(typoTwinFieldHold(keep, drop, new Set(['issueSize', 'priceRangeMax']))).toBeNull();
  });
  it('holds, naming the fields, when a disagreeing field has no recorded source', () => {
    expect(typoTwinFieldHold(keep, drop, new Set(['issueSize']))).toMatch(/priceRangeMax/);
    expect(typoTwinFieldHold(keep, drop, new Set())).toMatch(/issueSize, priceRangeMax/);
  });
  it('holds when the sources were not read or a row is missing (fail closed)', () => {
    expect(typoTwinFieldHold(keep, drop, null)).not.toBeNull();
    expect(typoTwinFieldHold(keep, undefined, new Set())).not.toBeNull();
  });
  it('agreeing or blank fields never hold', () => {
    expect(typoTwinFieldHold({ issueSize: 100, priceRangeMax: null }, { issueSize: 100.5, priceRangeMax: 90 }, new Set())).toBeNull();
  });
});

describe('applyTwinPairs with the typo-twin options', () => {
  const pair = { keepId: 'k', keepSlug: 'keep', dropId: 'd', dropSlug: 'drop', key: 'typo:a~b', verdict: 'MERGE' as const, reason: 'r' };
  it('passes typoTwin to both calls, and a holdCheck string writes nothing', async () => {
    const calls: Record<string, unknown>[] = [];
    const notify = vi.fn();
    const repo = { mergeDuplicateInto: async (_k: string, _d: string, o: Record<string, unknown>) => (calls.push(o), { toDelete: [] }) };
    const held = await applyTwinPairs([pair], { repo, notify, mergedBy: 'x', allowProd: true, mergeOpts: { typoTwin: true }, holdCheck: async () => 'priceRangeMax disagrees' });
    expect(held[0].result).toBe('HELD_CHILD_DATA');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ apply: false, typoTwin: true });
    expect(notify).toHaveBeenCalledTimes(1);
    const calls2: Record<string, unknown>[] = [];
    const ok = await applyTwinPairs([pair], {
      repo: { mergeDuplicateInto: async (_k, _d, o) => (calls2.push(o), { toDelete: [] }) },
      notify,
      mergedBy: 'x',
      allowProd: true,
      mergeOpts: { typoTwin: true },
      holdCheck: async () => null,
    });
    expect(ok[0].result).toBe('MERGED');
    expect(calls2[1]).toMatchObject({ apply: true, typoTwin: true });
  });
  it('a throwing holdCheck holds the pair (fail closed)', async () => {
    const out = await applyTwinPairs([pair], {
      repo: { mergeDuplicateInto: async () => ({ toDelete: [] }) },
      notify: vi.fn(),
      mergedBy: 'x',
      allowProd: true,
      holdCheck: async () => {
        throw new Error('db down');
      },
    });
    expect(out[0].result).toBe('HELD_CHILD_DATA');
    expect(out[0].detail).toMatch(/db down/);
  });
});
