import { describe, it, expect, vi } from 'vitest';
import {
  decideHoldingCheck,
  holdingCheckStepResult,
  makePromoterHoldingCheckDeps,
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

describe('promoter holding check (OD-308)', () => {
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

  const pageNaming = (name: string) => `<script>"company_name":"${name}","address_1":"1 Road"</script>`;
  const cycle = async (fetchHtml: HoldingCheckDeps['fetchHtml'], slugs = ['a'], over: Partial<HoldingCheckDeps> = {}) => {
    const write = vi.fn<HoldingCheckDeps['write']>(async () => {});
    const summary = await runPromoterHoldingCheck({
      loadCandidates: async () => slugs.map((s) => candidate(held('50'), held(null), s)),
      triedRecently: async () => false,
      markTried: async () => {},
      listedUrl: async () => null,
      fetchHtml,
      write,
      now: () => 't',
      logger: { info: () => {}, warn: () => {} },
      ...over,
    });
    return { summary, write };
  };

  it('counts no try when every read throws, and fails the step', async () => {
    const { summary, write } = await cycle(async () => { throw new Error('503'); }, ['a', 'b', 'c']);
    expect(write).not.toHaveBeenCalled();
    expect(holdingCheckStepResult(summary)).toMatchObject({ success: false });
  });

  it.each(['<html>Just a moment...</html>', '', '<script>"address_1":"1 Road"</script>'])(
    'reads a 200 answer with no issuer name (%j) as a failed read, not a missing page',
    async (html) => {
      const { summary, write } = await cycle(async () => html);
      expect(write).not.toHaveBeenCalled();
      expect([summary.pending, summary.noPage, summary.failed.length]).toEqual([0, 0, 1]);
      expect(holdingCheckStepResult(summary).errors?.join(' ')).toContain('no issuer name');
    }
  );

  it('still counts a try for a page that reads and names another company', async () => {
    const { summary, write } = await cycle(async () => pageNaming('Another Limited'));
    expect([summary.pending, summary.failed.length, write.mock.calls.length]).toEqual([1, 0, 1]);
    expect(holdingCheckStepResult(summary)).toEqual({ success: true });
  });

  it('counts no try for one failed read in a cycle where the other reads answer', async () => {
    let calls = 0;
    const { summary, write } = await cycle(
      async () => { if (calls++ === 0) throw new Error('503'); return pageNaming('Another Limited'); },
      ['a', 'b', 'c', 'd']
    );
    expect([summary.failed.length, write.mock.calls.length]).toEqual([1, 3]);
    expect(holdingCheckStepResult(summary).success).toBe(false);
  });

  it('asks the list when the stored link does not read', async () => {
    const listed = 'https://www.chittorgarh.com/ipo/x/2/';
    const { summary } = await cycle(
      async (url) => (url === listed ? pageNaming('X Limited') : '<html></html>'),
      ['a'],
      { listedUrl: async () => listed }
    );
    expect([summary.pending, summary.failed.length]).toEqual([1, 0]);
  });

  it('reads a first list page with no rows as a failed read', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ reportTableData: [] }))));
    try {
      const deps = makePromoterHoldingCheckDeps({ db: {} as never, redis: {} as never, fetchHtml: async () => '', logger: { info: () => {}, warn: () => {} } });
      await expect(deps.listedUrl(candidate(held('50'), held(null)))).rejects.toThrow('no rows');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
