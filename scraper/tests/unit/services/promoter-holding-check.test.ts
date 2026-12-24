import { describe, it, expect, vi } from 'vitest';
import {
  decideHoldingCheck,
  pendingHoldingColumns,
  runPromoterHoldingCheck,
  type HoldingCandidate,
  type HoldingCheckDeps,
  type StoredHolding,
} from '../../../src/services/promoter-holding-check.js';

const held = (value: string | null, lineage: unknown = {}, source = 'DRHP'): StoredHolding => ({ value, source, lineage });
const candidate = (pre: StoredHolding, post: StoredHolding, slug = 'x'): HoldingCandidate => ({
  ipoId: slug, slug, companyName: 'X Limited', verifierUrl: 'https://www.chittorgarh.com/ipo/x/1/', openDate: '2026-12-01',
  columns: { promoterHoldingPreIssue: pre, promoterHoldingPostIssue: post },
});
const page = (pre?: number, post?: number) => ({
  url: 'u', figures: { ...(pre === undefined ? {} : { promoterHoldingPreIssue: pre }), ...(post === undefined ? {} : { promoterHoldingPostIssue: post }) },
});
const verdicts = (c: HoldingCandidate, p: ReturnType<typeof page> | null) =>
  decideHoldingCheck(c, p, 't').map((m) => `${m.column.slice(15)}:${m.mark.verdict}`);

describe('promoter holding check (OD-299)', () => {
  it('keeps a figure within 0.5 points, and the holding before the issue decides both', () => {
    expect(verdicts(candidate(held('72.40'), held('53.10')), page(72.9, 40))).toEqual(['PreIssue:AGREES', 'PostIssue:AGREES']);
    expect(verdicts(candidate(held('28.79'), held('16.94')), page(83.5, 66.81))).toEqual(['PreIssue:DIFFERS', 'PostIssue:DIFFERS']);
  });

  it('compares a holding after the issue on its own once the one before is proven', () => {
    const c = candidate(held('84.04', { basis: 'PROMOTER_AND_GROUP' }), held('16.94'));
    expect(verdicts(c, page(83.5, 66.81))).toEqual(['PostIssue:DIFFERS']);
  });

  it('gives a missing page three tries before blanking', () => {
    const tried = (tries: number) => held('50', { holdingCheck: { verdict: 'PENDING', value: '50', tries } });
    expect(verdicts(candidate(held('50'), held(null)), null)).toEqual(['PreIssue:PENDING']);
    expect(verdicts(candidate(tried(1), held(null)), null)).toEqual(['PreIssue:PENDING']);
    expect(verdicts(candidate(tried(2), held(null)), null)).toEqual(['PreIssue:NO_PAGE']);
    expect(verdicts(candidate(tried(2), held(null)), page())).toEqual(['PreIssue:NO_PAGE']);
  });

  it('asks nothing about a proven, admin or already judged value, and asks again about a new one', () => {
    expect(pendingHoldingColumns(candidate(held('50', { basis: 'PROMOTER_AND_GROUP' }), held('40', {}, 'ADMIN')))).toEqual([]);
    const judged = held('50', { holdingCheck: { verdict: 'AGREES', value: '50', tries: 1 } });
    expect(pendingHoldingColumns(candidate(judged, held(null)))).toEqual([]);
    expect(pendingHoldingColumns(candidate({ ...judged, value: '60' }, held(null)))).toEqual(['promoterHoldingPreIssue']);
  });

  it('counts no try in a cycle where the source is down', async () => {
    const write = vi.fn(async () => {});
    const deps: HoldingCheckDeps = {
      loadCandidates: async () => ['a', 'b', 'c'].map((s) => candidate(held('50'), held(null), s)),
      triedRecently: async () => false,
      markTried: async () => {},
      listedUrl: async () => null,
      fetchHtml: async () => { throw new Error('503'); },
      write,
      now: () => 't',
      logger: { info: () => {}, warn: () => {} },
    };
    const summary = await runPromoterHoldingCheck(deps);
    expect(summary.systemicFailure).toBe(true);
    expect(write).not.toHaveBeenCalled();
  });

  it('counts a try for a missing page, however many, even while other reads fail', async () => {
    const run = async (slugs: string[], down: number) => {
      let calls = 0;
      const write = vi.fn(async () => {});
      const summary = await runPromoterHoldingCheck({
        loadCandidates: async () => slugs.map((s) => candidate(held('50'), held(null), s)),
        triedRecently: async () => false,
        markTried: async () => {},
        listedUrl: async () => null,
        fetchHtml: async () => { if (calls++ < down) throw new Error('503'); return '<html></html>'; },
        write,
        now: () => 't',
        logger: { info: () => {}, warn: () => {} },
      });
      return { summary, writes: write.mock.calls.length };
    };
    const allAnswer = await run(['a', 'b', 'c', 'd'], 0);
    expect([allAnswer.summary.systemicFailure, allAnswer.writes]).toEqual([false, 4]);
    const halfDown = await run(['a', 'b', 'c', 'd', 'e', 'f'], 3);
    expect([halfDown.summary.systemicFailure, halfDown.writes]).toEqual([true, 3]);
  });
});
