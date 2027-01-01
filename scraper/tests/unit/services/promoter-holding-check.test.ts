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
import { isHoldingRefuted } from '@ipodhan/shared/utils/promoter-holding-check';
import { noteJobRemark } from '../../../src/services/job-run-record.js';

vi.mock('../../../src/services/job-run-record.js', () => ({ noteJobRemark: vi.fn() }));

const held = (value: string | null, lineage: unknown = {}, source = 'DRHP'): StoredHolding => ({ value, source, lineage });
const candidate = (pre: StoredHolding, post: StoredHolding, slug = 'x'): HoldingCandidate => ({
  ipoId: slug, slug, companyName: 'X Limited', verifierUrl: 'https://www.chittorgarh.com/ipo/x/1/', openDate: '2026-12-01', closeDate: '2026-12-03', status: 'CLOSED',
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
    expect(verdicts(c, page(83.5, 66.81))).toEqual(['PreIssue:DIFFERS', 'PostIssue:DIFFERS']);
  });

  it('gives a missing page three tries before blanking', () => {
    const tried = (tries: number) => held('50', { holdingCheck: { verdict: 'PENDING', value: '50', tries } });
    expect(verdicts(candidate(held('50'), held(null)), null)).toEqual(['PreIssue:PENDING']);
    expect(verdicts(candidate(tried(1), held(null)), null)).toEqual(['PreIssue:PENDING']);
    expect(verdicts(candidate(tried(2), held(null)), null)).toEqual(['PreIssue:NO_PAGE']);
    expect(verdicts(candidate(tried(2), held(null)), page())).toEqual(['PreIssue:NO_PAGE']);
  });

  it('asks nothing about an admin or already judged value, and asks again about a new one', () => {
    expect(pendingHoldingColumns(candidate(held('50', { basis: 'PROMOTER_AND_GROUP' }, 'ADMIN'), held('40', {}, 'ADMIN')))).toEqual([]);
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
      pageIsOwn: async () => true,
      write,
      writeRefusal: async () => {},
      now: () => 't',
      logger: { info: () => {}, warn: () => {} },
      ...over,
    });
    return { summary, write };
  };

  it('2A.5: a page the judge refuses gives no figure, though it names the company', async () => {
    const url = 'https://www.chittorgarh.com/ipo/x/1/';
    const asked: unknown[] = [];
    const { write } = await cycle(async () => pageNaming('X Limited') + table(50), ['a'], {
      pageIsOwn: async (...a) => { asked.push(a[1]); return false; },
      listedUrl: async () => url,
    });
    expect(asked).toEqual([url, url]);
    expect(write.mock.calls.flatMap(([, m]) => m.map((x) => x.mark.compared))).not.toContain(50);
  });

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

  const table = (pre: number) =>
    `<table><tr><td>Category</td><td>Pre IPO</td><td>Post IPO</td></tr><tr><td>Promoter &amp; Promoter Group</td><td>${pre}%</td><td>40%</td></tr></table>`;
  const KNOWN_URL = 'https://www.chittorgarh.com/ipo/x/9/';
  const known = candidate(held('50', { holdingCheck: { verdict: 'AGREES', value: '50', tries: 1, compared: 50 } }), held(null), 'known');
  /** A cycle with one already compared IPO the site can be tested against. */
  const withKnown = (other: string | Error, knownHtml = pageNaming('X Limited') + table(50), knownListed: string | null = KNOWN_URL, pending = held('50')) => {
    return cycle(
      async (url) => {
        if (url === KNOWN_URL) return knownHtml;
        if (other instanceof Error) throw other;
        return other;
      },
      ['a'],
      {
        loadCandidates: async () => [candidate(pending, held(null), 'a'), { ...known, companyName: 'X Limited', slug: 'known', verifierUrl: null }],
        listedUrl: async (c) => (c.slug === 'known' ? knownListed : null),
      }
    );
  };

  it.each([
    ['names another company', pageNaming('Another Limited')],
    ['names the issuer and has no holding table', pageNaming('X Limited')],
  ])('counts a try for a page that %s when a known page still reads', async (_n, html) => {
    const { summary, write } = await withKnown(html);
    expect([summary.pending, summary.failed.length, write.mock.calls.length]).toEqual([1, 0, 1]);
  });

  it.each([
    ['has no holding figure either', pageNaming('X Limited'), KNOWN_URL],
    ['is no longer found in the list', pageNaming('X Limited') + table(50), null],
  ])('counts no try when the known page %s, so a layout change blanks nothing', async (_n, knownHtml, listed) => {
    const due = held('50', { holdingCheck: { verdict: 'PENDING', value: '50', tries: 2 } });
    const { summary, write } = await withKnown(pageNaming('X Limited'), knownHtml, listed, due);
    expect(write).not.toHaveBeenCalled();
    expect([summary.noPage, summary.pending]).toEqual([0, 0]);
    expect(holdingCheckStepResult(summary).errors?.join(' ')).toContain('not counted');
  });

  it('counts no try for a missing figure when nothing has ever been compared', async () => {
    const { summary, write } = await cycle(async () => pageNaming('X Limited'));
    expect(write).not.toHaveBeenCalled();
    expect(holdingCheckStepResult(summary).success).toBe(false);
  });

  it('takes a figure read in the same cycle as the proof', async () => {
    const good = 'https://www.chittorgarh.com/ipo/x/1/';
    const bare = 'https://www.chittorgarh.com/ipo/x/3/';
    const { summary } = await cycle(
      async (url) => pageNaming('X Limited') + (url === good ? table(50) : ''),
      ['a'],
      {
        loadCandidates: async () => [{ ...candidate(held('50'), held(null), 'bare'), verifierUrl: bare }, candidate(held('50'), held(null), 'good')],
        listedUrl: async (c) => (c.slug === 'good' ? good : bare),
      }
    );
    expect([summary.agrees, summary.pending, summary.failed.length]).toEqual([1, 1, 0]);
  });

  it.each([404, 410])('treats a stored link answering %i as no page, not a failed read', async (status) => {
    const { summary, write } = await withKnown(new Error(`Chittorgarh detail https://www.chittorgarh.com/ipo/x/1/ HTTP ${status}`));
    expect([summary.pending, summary.failed.length, write.mock.calls.length]).toEqual([1, 0, 1]);
    expect(holdingCheckStepResult(summary)).toEqual({ success: true });
  });

  it('reads list rows with no company or link as a failed read', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ reportTableData: [{ Issuer: 'X Limited', '~id': 1 }] }))));
    try {
      const deps = makePromoterHoldingCheckDeps({ db: {} as never, redis: {} as never, fetchHtml: async () => '', logger: { info: () => {}, warn: () => {} } });
      await expect(deps.listedUrl(candidate(held('50'), held(null)))).rejects.toThrow('no usable rows');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('counts no try for one failed read in a cycle where the other reads answer', async () => {
    let calls = 0;
    const { summary, write } = await cycle(
      async () => { if (calls++ === 0) throw new Error('503'); return pageNaming('X Limited') + table(50); },
      ['a', 'b', 'c', 'd']
    );
    expect([summary.failed.length, write.mock.calls.length]).toEqual([1, 3]);
    expect(holdingCheckStepResult(summary).success).toBe(false);
  });

  it('asks the list when the stored link does not read', async () => {
    const listed = 'https://www.chittorgarh.com/ipo/x/2/';
    const { summary } = await cycle(
      async (url) => (url === listed ? pageNaming('X Limited') + table(50) : '<html></html>'),
      ['a'],
      { listedUrl: async () => listed }
    );
    expect([summary.agrees, summary.failed.length]).toEqual([1, 0]);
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

  /** 2A.5: a compared page still reads, so a page truly not found would be counted in every one of these cycles. */
  const refusedCycle = async (pending: StoredHolding, over: Partial<HoldingCheckDeps> = {}) => {
    const writeRefusal = vi.fn<HoldingCheckDeps['writeRefusal']>(async () => {});
    const markTried = vi.fn(async () => {});
    const { summary, write } = await cycle(async () => pageNaming('X Limited') + table(50), ['a'], {
      loadCandidates: async () => [candidate(pending, held(null), 'a'), { ...known, companyName: 'X Limited', slug: 'known', verifierUrl: null }],
      listedUrl: async (c) => (c.slug === 'known' ? KNOWN_URL : null),
      pageIsOwn: async (_id, url) => url === KNOWN_URL,
      writeRefusal,
      markTried,
      ...over,
    });
    return { summary, write, writeRefusal, markTried };
  };
  const OWN_URL = 'https://www.chittorgarh.com/ipo/x/1/';
  const triedTwice = held('50', { holdingCheck: { verdict: 'PENDING', value: '50', tries: 2, compared: null } });

  it.each([
    [1, held('50')],
    [2, held('50', { holdingRefusal: { value: '50', url: OWN_URL, at: 's', times: 1 } })],
    [3, held('50', { holdingRefusal: { value: '50', url: OWN_URL, at: 's', times: 2 } })],
    [4, held('50', { holdingRefusal: { value: '50', url: OWN_URL, at: 's', times: 3 } })],
  ])('2A.5: refusal %i records the refusal, counts no try and leaves the holding state alone', async (times, pending) => {
    const { summary, write, writeRefusal, markTried } = await refusedCycle(pending);
    expect(write).not.toHaveBeenCalled();
    expect(writeRefusal.mock.calls.map(([c, r]) => [c.slug, r])).toEqual([
      ['a', [{ column: 'promoterHoldingPreIssue', refusal: { value: '50', url: OWN_URL, at: 't', times } }]],
      ['a', [{ column: 'promoterHoldingPreIssue', refusal: { value: '50', url: OWN_URL, at: 't', times, alarmed: true } }]],
    ]);
    expect(markTried).toHaveBeenCalledWith('a');
    expect([summary.refused, summary.noPage, summary.pending]).toEqual([['a'], 0, 0]);
  });

  /** 2A.5: a run that could compare nothing must not end green. `refuse` = slugs whose page the judge does not pass. */
  const judged = (slugs: string[], refuse: string[], over: Partial<HoldingCheckDeps> = {}) =>
    cycle(async () => pageNaming('X Limited') + table(50), slugs, {
      pageIsOwn: async (ipoId) => !refuse.includes(ipoId),
      ...over,
    });

  it('2A.5: every asked page refused fails the step and names the IPOs not compared', async () => {
    const { summary } = await judged(['a', 'b', 'c'], ['a', 'b', 'c']);
    expect(holdingCheckStepResult(summary)).toEqual({
      success: false,
      errors: ['every page refused, not compared (3): a, b, c'],
    });
  });

  /** Runs `cycles` in a row over IPOs whose stored lineage carries over, as the database does. */
  const inRow = async (slugs: string[], refuse: (cycle: number) => string[], cycles: number) => {
    const rows = slugs.map((s) => candidate(held('50'), held(null), s));
    const keep = (c: HoldingCandidate, column: 'promoterHoldingPreIssue' | 'promoterHoldingPostIssue', patch: object) => {
      c.columns[column] = { ...c.columns[column], lineage: { ...(c.columns[column].lineage as object), ...patch } };
    };
    const results = [];
    for (let n = 0; n < cycles; n++) {
      vi.mocked(noteJobRemark).mockClear();
      const { summary } = await judged(slugs, refuse(n), {
        loadCandidates: async () => rows,
        write: async (c, marks) => marks.forEach((m) => keep(c, m.column, { holdingCheck: m.mark })),
        writeRefusal: async (c, refusals) => refusals.forEach((r) => keep(c, r.column, { holdingRefusal: r.refusal })),
      });
      results.push({ ...holdingCheckStepResult(summary), checked: summary.checked, remark: vi.mocked(noteJobRemark).mock.calls[0]?.[0] });
    }
    return results;
  };

  it('2A.5: one always refused IPO among agreeing ones fails the step once, then stays on the job record', async () => {
    const [first, second, third] = await inRow(['a', 'b', 'c'], () => ['b'], 3);
    expect([first.success, first.checked]).toEqual([true, 3]);
    expect([second.success, second.checked]).toEqual([false, 1]);
    expect([third.success, third.checked, third.remark]).toEqual([true, 1, 'every page refused, not compared (1): b']);
  });

  it('2A.5: an IPO refused for the first time raises the alarm again beside an already named one', async () => {
    const [first, second, third] = await inRow(['a', 'b'], () => ['a', 'b'], 3);
    expect([first.success, second.success, third.success]).toEqual([false, true, true]);
    const rows = [
      candidate(held('50', { holdingRefusal: { value: '50', url: 'u', at: 's', times: 4, alarmed: true } }), held(null), 'a'),
      candidate(held('50'), held(null), 'new'),
    ];
    const { summary } = await judged(['a', 'new'], ['a', 'new'], { loadCandidates: async () => rows });
    expect(holdingCheckStepResult(summary).errors).toEqual(['every page refused, not compared (2): a, new']);
  });

  it('2A.5: a failed read beside a refusal also names the IPO not compared', async () => {
    const { summary } = await judged(['a', 'b'], ['a'], {
      loadCandidates: async () => [candidate(held('50'), held(null), 'a'), { ...candidate(held('50'), held(null), 'b'), verifierUrl: 'https://www.chittorgarh.com/ipo/x/2/' }],
      fetchHtml: async (url) => {
        if (url.endsWith('/2/')) throw new Error('503');
        return pageNaming('X Limited') + table(50);
      },
    });
    expect(holdingCheckStepResult(summary).errors).toContain('refused, not compared (1): a');
  });

  it('2A.5: one refused page among many stays green and is recorded', async () => {
    const { summary } = await judged(['a', 'b', 'c'], ['b']);
    expect([summary.refused, summary.agrees]).toEqual([['b'], 2]);
    expect(holdingCheckStepResult(summary)).toEqual({ success: true });
  });

  it('2A.5: a run that asks nothing stays green', async () => {
    const { summary } = await judged(['a'], ['a'], { triedRecently: async () => true });
    expect(summary.checked).toBe(0);
    expect(holdingCheckStepResult(summary)).toEqual({ success: true });
  });

  it('2A.5: every page not found is not a refusal', async () => {
    const { summary } = await judged(['a', 'b'], [], {
      fetchHtml: async () => { throw new Error('Chittorgarh detail https://www.chittorgarh.com/ipo/x/1/ HTTP 404'); },
    });
    const errors = holdingCheckStepResult(summary).errors?.join(' ') ?? '';
    expect(errors).not.toContain('refused');
    expect(errors).toContain('not counted');
  });

  it('2A.5: two real not-found answers then a refusal never reach NO_PAGE', async () => {
    const { write, writeRefusal } = await refusedCycle(triedTwice);
    expect([write.mock.calls.length, writeRefusal.mock.calls.length]).toEqual([0, 2]);
  });

  it('2A.5: a proven holding with a refused page counts no try either', async () => {
    const { write, writeRefusal } = await refusedCycle(held('50', { basis: 'PROMOTER_AND_GROUP' }));
    expect([write.mock.calls.length, writeRefusal.mock.calls.length]).toEqual([0, 2]);
  });

  it('2A.5: a page truly not found after refusals counts on from the earlier not-found answers only', async () => {
    const pending = held('50', {
      holdingCheck: { verdict: 'PENDING', value: '50', tries: 2, compared: null },
      holdingRefusal: { value: '50', url: OWN_URL, at: 's', times: 5 },
    });
    const { write, writeRefusal } = await refusedCycle(pending, { fetchHtml: async (url) => (url === KNOWN_URL ? pageNaming('X Limited') + table(50) : pageNaming('Another Limited')) });
    expect(write.mock.calls[0][1][0].mark).toMatchObject({ verdict: 'NO_PAGE', tries: 3 });
    expect(writeRefusal).not.toHaveBeenCalled();
  });

  it('2A.5: a list page that passes is compared though the stored link was refused', async () => {
    const listed = 'https://www.chittorgarh.com/ipo/x/2/';
    const { summary, writeRefusal } = await refusedCycle(held('50'), {
      listedUrl: async (c) => (c.slug === 'known' ? KNOWN_URL : listed),
      pageIsOwn: async (_id, url) => url !== OWN_URL,
    });
    expect([summary.agrees, writeRefusal.mock.calls.length]).toEqual([1, 0]);
  });

  it('2A.5: a refusal beside a failed list read is a failed read, as before', async () => {
    const { summary, write, writeRefusal } = await refusedCycle(held('50'), {
      listedUrl: async () => { throw new Error('list 503'); },
    });
    expect([write.mock.calls.length, writeRefusal.mock.calls.length, summary.failed.length]).toEqual([0, 0, 1]);
  });

  const PROVEN = { basis: 'PROMOTER_AND_GROUP' };
  const bothColumns = (pre: number, post: number) =>
    `<table><tr><td>Category</td><td>Pre IPO</td><td>Post IPO</td></tr><tr><td>Promoter &amp; Promoter Group</td><td>${pre}%</td><td>${post}%</td></tr></table>`;
  const onlyPost = `<table><tr><td>Category</td><td>Pre IPO</td><td>Post IPO</td></tr><tr><td>Promoter &amp; Promoter Group</td><td>-</td><td>40%</td></tr></table>`;
  /** The IPO's own link answers `own`; the already compared IPO's listed page answers `knownHtml`. */
  const against = async (pending: StoredHolding, own: string, knownHtml: string) => {
    const { summary, write } = await cycle(
      async (url) => pageNaming('X Limited') + (url === KNOWN_URL ? knownHtml : own),
      ['a'],
      {
        loadCandidates: async () => [candidate(pending, held(null), 'a'), { ...known, companyName: 'X Limited', slug: 'known', verifierUrl: null }],
        listedUrl: async (c) => (c.slug === 'known' ? KNOWN_URL : null),
      }
    );
    const marks = write.mock.calls.flatMap(([, m]) => m.map((x) => `${x.column.slice(15)}:${x.mark.verdict}`));
    return { summary, marks, errors: holdingCheckStepResult(summary).errors?.join(' ') ?? '', result: holdingCheckStepResult(summary) };
  };

  it('keeps a holding the filing proves (Integris 84.04 beside 83.5) and raises an alarm', async () => {
    const { marks, result, summary } = await against(held('84.04', PROVEN), table(83.5), table(50));
    expect(marks).toEqual(['PreIssue:DIFFERS']);
    expect(isHoldingRefuted({ ...PROVEN, holdingCheck: { verdict: 'DIFFERS', value: '84.04' } }, '84.04')).toBe(false);
    expect(summary.alarms.join(' ')).toContain('a: PreIssue ours 84.04, second site 83.5');
    expect(result).toEqual({ success: true });
  });

  it('judges a proven and an unproven column each on its own figure', () => {
    const c = candidate(held('84.04', PROVEN), held('66.81'));
    expect(verdicts(c, page(83.5, 66.81))).toEqual(['PreIssue:DIFFERS', 'PostIssue:AGREES']);
  });

  it('compares unproven holdings before proven ones when the budget is short', async () => {
    const asked: string[] = [];
    await cycle(async () => pageNaming('X Limited') + table(50), ['p', 'u'], {
      loadCandidates: async () => [candidate(held('50', PROVEN), held(null), 'p'), candidate(held('50'), held(null), 'u')],
      write: async (c) => { asked.push(c.slug); },
    });
    expect(asked).toEqual(['u', 'p']);
  });

  it('blanks a differing unproven holding while a compared page still reads the figure it gave', async () => {
    const { marks, errors } = await against(held('28.79'), table(83.5), table(50));
    expect(marks).toEqual(['PreIssue:DIFFERS']);
    expect(errors).toBe('');
  });

  it('blanks nothing on a difference when the compared page now gives another figure', async () => {
    const { marks, errors } = await against(held('72'), table(40), bothColumns(45, 30));
    expect(marks).toEqual([]);
    expect(errors).toContain('not counted');
  });

  it('takes no proof from a page that gives only the other column', async () => {
    const due = held('50', { holdingCheck: { verdict: 'PENDING', value: '50', tries: 2 } });
    const { marks, errors } = await against(due, onlyPost, onlyPost);
    expect(marks).toEqual([]);
    expect(errors).toContain('not counted');
  });

  it('takes a same-cycle agreement as proof for a difference in the same column', async () => {
    const { summary } = await cycle(
      async (url) => pageNaming('X Limited') + bothColumns(url.endsWith('/2/') ? 50 : 80, 40),
      ['a'],
      {
        loadCandidates: async () => [
          candidate(held('28.79'), held(null), 'differs'),
          { ...candidate(held('50'), held(null), 'agrees'), verifierUrl: 'https://www.chittorgarh.com/ipo/x/2/' },
        ],
      }
    );
    expect([summary.agrees, summary.differs, summary.failed.length]).toEqual([1, 1, 0]);
  });

  it('records a try, with no failure, for a proven holding the second site does not give', async () => {
    const { summary, write } = await cycle(async () => pageNaming('X Limited'), ['a'], {
      loadCandidates: async () => [candidate(held('50', PROVEN), held(null), 'a')],
    });
    expect([summary.pending, summary.failed.length, write.mock.calls.length]).toEqual([1, 0, 1]);
    expect(holdingCheckStepResult(summary)).toEqual({ success: true });
  });

  it('takes no proof from a page that prints the same holding before and after', async () => {
    const { marks, errors } = await against(held('72'), bothColumns(40, 40), bothColumns(50, 50));
    expect(marks).toEqual([]);
    expect(errors).toContain('not counted');
  });

  it.each([
    ['blanks nothing when the compared page changed only its after-issue figure', 33, []],
    ['blanks a differing after-issue holding while the compared page still reads its own figure', 40, ['PostIssue:DIFFERS']],
  ])('%s', async (_n, knownPost, expected) => {
    const seen = held('40', { holdingCheck: { verdict: 'AGREES', value: '40', tries: 1, compared: 40 } });
    const { write } = await cycle(
      async (url) => pageNaming('X Limited') + (url === KNOWN_URL ? bothColumns(50, knownPost) : bothColumns(84, 66)),
      ['a'],
      {
        loadCandidates: async () => [
          candidate(held(null), held('55'), 'a'),
          { ...candidate(held('50', { holdingCheck: { verdict: 'AGREES', value: '50', tries: 1, compared: 50 } }), seen, 'known'), verifierUrl: null },
        ],
        listedUrl: async (c) => (c.slug === 'known' ? KNOWN_URL : null),
      }
    );
    expect(write.mock.calls.flatMap(([, m]) => m.map((x) => `${x.column.slice(15)}:${x.mark.verdict}`))).toEqual(expected);
  });
});

describe('the 30 Dec 2026 00:15 IST error list of the live data run (1.14)', () => {
  // Copied from the production wake log, 29 Dec 18:45:54 UTC: the whole list behind that run's "failed".
  const alarms = [
    'fujiyama-power-systems: PreIssue ours 98.49, second site 99.67; ours kept, our filing proves it',
    'tenneco-clean-air-india: PreIssue ours 100.00, second site 97.25; ours kept, our filing proves it',
  ];
  const result = (failed: string[], seen: string[]) => {
    vi.mocked(noteJobRemark).mockClear();
    return holdingCheckStepResult({ checked: 2, failed, alarms: seen });
  };

  it('leaves the run ok and still reports both differences on the run record', () => {
    expect(result([], alarms)).toEqual({ success: true });
    expect(noteJobRemark).toHaveBeenCalledTimes(1);
    expect(noteJobRemark).toHaveBeenCalledWith(`promoter holding check kept our value: ${alarms.join('; ')}`);
  });

  it('marks the run failed when the same list also holds one real error', () => {
    const error = 'a: chittorgarh page answered with no issuer name';
    const r = result([error], alarms);
    expect(r.success).toBe(false);
    expect(r.errors).toEqual(['promoter holding check: problems in a cycle of 2 reads', error, ...alarms]);
  });

  it('reports nothing when there is no difference', () => {
    expect(result([], [])).toEqual({ success: true });
    expect(noteJobRemark).not.toHaveBeenCalled();
  });

  it('throws when the step itself crashes, which the cycle records as a failed step', async () => {
    const crash = new Error('connection terminated');
    const run = runPromoterHoldingCheck({ loadCandidates: async () => { throw crash; } } as unknown as HoldingCheckDeps);
    await expect(run).rejects.toBe(crash);
  });
});
