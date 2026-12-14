import { describe, it, expect, vi } from 'vitest';
import {
  runIssueTypeFillJob,
  REPORT82_MIN_ROWS,
} from '../../../src/services/chittorgarh-issue-type-job.js';

const row = (company: string, method: string, open = '2026-09-18T00:00:00.000Z') => ({
  Company: `<a href="https://www.chittorgarh.com/ipo/x/1/">${company}</a>`,
  'Pricing Method': method,
  '~Issue_Open_Date': open,
});

/** A report big enough to clear the floor, padded with rows that map cleanly. */
const fullReport = (...head: Array<Record<string, unknown>>) => [
  ...head,
  ...Array.from({ length: REPORT82_MIN_ROWS }, (_, i) => row(`Filler Number ${i} Ltd`, 'Bookbuilding')),
];

function deps(over: Record<string, unknown> = {}) {
  return {
    fetchReport: vi.fn(async () => fullReport(row('Axiom Gas Ltd', 'Bookbuilding'))),
    loadCandidates: vi.fn(async () => [{ id: 'axiom', companyName: 'Axiom Gas Limited', openDate: '2026-09-18' }]),
    loadUnsafeLinks: vi.fn(async () => ({ slugs: new Set<string>(), counts: { LINK_OK: 0, LINK_RENAMED: 0, LINK_NAME_MISMATCH: 0, LINK_PAGE_SHARED: 0, NAME_UNCHECKABLE: 0, PAGE_NOT_IN_LIST: 0, LINK_NAMESAKE_WINDOW: 0 }, sizeMismatch: false })),
    isWriteAllowed: vi.fn(async () => true),
    ensureDetailsRow: vi.fn(async () => true),
    fillIssueTypeIfNull: vi.fn(async () => true),
    trackFieldUpdate: vi.fn(async () => {}),
    logger: { info: vi.fn(), warn: vi.fn() },
    ...over,
  } as never;
}

describe('the issue-type fill job', () => {
  it('fills end to end: report name -> folded match -> row created -> value written', async () => {
    const d = deps();
    const r = await runIssueTypeFillJob(d);
    expect(r.reportRows).toBe(REPORT82_MIN_ROWS + 1);
    expect(r.matched).toBe(1);
    expect(r.rowsCreated).toBe(1);
    expect(r.filled).toBe(1);
    expect(r.abortedReason).toBeUndefined();
    expect((d as never as { fillIssueTypeIfNull: { mock: { calls: unknown[][] } } })
      .fillIssueTypeIfNull.mock.calls[0]).toEqual(['axiom', 'BOOK_BUILDING']);
  });

  it('matches a report name that carries Chittorgarh\'s trailing " IPO" label (12 Dec 2026: 331 of 351 rows, matched 1 of 350)', async () => {
    const d = deps({
      fetchReport: vi.fn(async () => fullReport(row('Axiom Gas IPO', 'Bookbuilding'))),
    });
    const r = await runIssueTypeFillJob(d);
    expect(r.matched).toBe(1);
    expect(r.filled).toBe(1);
    expect((d as never as { fillIssueTypeIfNull: { mock: { calls: unknown[][] } } })
      .fillIssueTypeIfNull.mock.calls[0]).toEqual(['axiom', 'BOOK_BUILDING']);
  });

  it('REFUSES a zero-row report instead of reporting a quiet no-op', async () => {
    // The endpoint answers HTTP 200 with an empty list when the request is
    // malformed - measured: any page size but 10 does exactly that. Treating
    // "no rows" as "nothing to do" would make a permanently broken job look
    // healthy forever. Report 82 lists a whole financial year and is never
    // legitimately empty.
    const d = deps({ fetchReport: vi.fn(async () => []) });
    const r = await runIssueTypeFillJob(d);
    expect(r.abortedReason).toMatch(/below the floor/);
    expect(r.filled).toBe(0);
    expect(r.rowsCreated).toBe(0);
    expect((d as never as { ensureDetailsRow: { mock: { calls: unknown[] } } })
      .ensureDetailsRow.mock.calls.length).toBe(0);
    expect((d as never as { logger: { warn: { mock: { calls: unknown[] } } } })
      .logger.warn.mock.calls.length).toBe(1);
  });


  it('REFUSES a SHORT read, not just an empty one - a zero-row guard cannot see 10 of 231', () => {
    expect(REPORT82_MIN_ROWS).toBeGreaterThan(10);
  });

  it('refuses a page-sized read below the floor', async () => {
    // chittorgarh-rights-debt-adapter.ts hits this SAME report id and paginates
    // on length === 10. If it is right and this path is wrong, fetchReport82
    // returns 10 rows, the old `length === 0` guard passes, and the job fills 10
    // of 231 while reporting success forever.
    const d = deps({ fetchReport: vi.fn(async () => Array.from({ length: 10 }, (_, i) => row(`X ${i} Ltd`, 'Bookbuilding'))) });
    const r = await runIssueTypeFillJob(d);
    expect(r.abortedReason).toMatch(/below the floor/);
    expect(r.filled).toBe(0);
    expect((d as never as { isWriteAllowed: { mock: { calls: unknown[] } } }).isWriteAllowed.mock.calls.length).toBe(0);
  });

  it('an already-filled row still enters the index, so a name that folds onto it is AMBIGUOUS', async () => {
    // The index must hold every stored IPO, not only the fillable ones. If the
    // already-filled twin were left out, a colliding name would look like a
    // clean single match and the value would land on the wrong company.
    const d = deps({
      fetchReport: vi.fn(async () => fullReport(row('Indo MIM Ltd.', 'Bookbuilding'))),
      loadCandidates: vi.fn(async () => [
        { id: 'a', companyName: 'Indo-MIM Limited', openDate: null },
        { id: 'b', companyName: 'INDO MIM LTD', openDate: null },
      ]),
    });
    const r = await runIssueTypeFillJob(d);
    expect(r.matched).toBe(0);
    // The Indo MIM row plus the filler rows, none of which have a candidate.
    expect(r.unmatched).toBe(REPORT82_MIN_ROWS + 1);
    expect(r.filled).toBe(0);
  });

  it('a row whose Pricing Method it cannot read is dropped, never defaulted', async () => {
    const d = deps({
      fetchReport: vi.fn(async () => fullReport(row('Axiom Gas Ltd', 'Book Building'))),
      loadCandidates: vi.fn(async () => [{ id: 'axiom', companyName: 'Axiom Gas Limited', openDate: '2026-09-18' }]),
    });
    const r = await runIssueTypeFillJob(d);
    // The filler rows map; the 'Book Building' row (a space) does NOT.
    expect(r.candidates).toBe(REPORT82_MIN_ROWS);
    expect(r.matched).toBe(0);
    expect(r.filled).toBe(0);
  });

  // B10: a Chittorgarh page id proves identity when the report's open date is blank.
  const idRow = (company: string, id: string, open: string) => ({
    Company: `<a href="https://www.chittorgarh.com/ipo/x-ipo/${id}/">${company}</a>`,
    'Pricing Method': 'Bookbuilding',
    '~Issue_Open_Date': open,
  });
  const cand = (id: string, verifierUrl: string | null) =>
    ({ id, companyName: 'Axiom Gas Limited', openDate: '2026-09-18', verifierUrl });

  it('B10: a blank report date still fills when exactly one stored row carries the report row\'s page id', async () => {
    const d = deps({
      fetchReport: vi.fn(async () => fullReport(idRow('Axiom Gas Ltd', '3190', ''))),
      loadCandidates: vi.fn(async () => [cand('axiom', 'https://www.chittorgarh.com/ipo/axiom-gas-ipo/3190/')]),
    });
    const r = await runIssueTypeFillJob(d);
    expect(r.filled).toBe(1);
    expect(r.dateUnknown).toBe(0);
  });

  it('B10: two stored rows sharing a page id give no page-id match, so the blank date refuses', async () => {
    const d = deps({
      fetchReport: vi.fn(async () => fullReport(idRow('Axiom Gas Ltd', '3190', ''))),
      loadCandidates: vi.fn(async () => [
        cand('a', 'https://www.chittorgarh.com/ipo/axiom-gas-ipo/3190/'),
        { ...cand('b', 'https://www.chittorgarh.com/ipo/axiom-gas-ipo/3190/'), companyName: 'Other Name Ltd' },
      ]),
    });
    const r = await runIssueTypeFillJob(d);
    expect(r.filled).toBe(0);
    expect(r.dateUnknown).toBe(1);
  });

  it('B10: a stored row with no Chittorgarh page link gives no page-id match', async () => {
    const d = deps({
      fetchReport: vi.fn(async () => fullReport(idRow('Axiom Gas Ltd', '3190', ''))),
      loadCandidates: vi.fn(async () => [cand('axiom', null)]),
    });
    const r = await runIssueTypeFillJob(d);
    expect(r.filled).toBe(0);
    expect(r.dateUnknown).toBe(1);
  });
});

describe('E1675: the job skips a candidate whose stored link failed the check, after resolution', () => {
  it('writes nothing for the unsafe slug, keeps it in the name index, reports no unsafe write', async () => {
    const d = deps({
      loadCandidates: vi.fn(async () => [{ id: 'axiom', slug: 'axiom-gas', companyName: 'Axiom Gas Limited', openDate: '2026-09-18' }]),
      loadUnsafeLinks: vi.fn(async () => ({ slugs: new Set(['axiom-gas']), counts: {}, sizeMismatch: false })),
    });
    const r = await runIssueTypeFillJob(d);
    expect(r.skippedUnsafeLink).toBe(1);
    expect(r.filled).toBe(0);
    expect(r.unsafeLinkWrites).toEqual([]);
    expect((d as never as { fillIssueTypeIfNull: { mock: { calls: unknown[] } } }).fillIssueTypeIfNull.mock.calls.length).toBe(0);
  });
  it('a set that cannot be built stops the job: nothing is written', async () => {
    const d = deps({ loadUnsafeLinks: vi.fn(async () => { throw new Error('db down'); }) });
    await expect(runIssueTypeFillJob(d)).rejects.toThrow('db down');
    expect((d as never as { fillIssueTypeIfNull: { mock: { calls: unknown[] } } }).fillIssueTypeIfNull.mock.calls.length).toBe(0);
  });
});
