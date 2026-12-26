import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runFreshOfsFillJob, type FreshOfsJobDeps } from '../../src/services/chittorgarh-fresh-ofs-fill.js';

// The record keys of two real detail pages, captured 2026-12-26, and the report-82 rows for the same issues.
const read = (name: string) => JSON.parse(readFileSync(fileURLToPath(new URL(`../../../docs/design/probes/fixtures/chittorgarh/${name}`, import.meta.url)), 'utf8'));
const pages = read('detail-reservation-record.json') as Record<'sobo' | 'meta', { url: string; record: Record<string, unknown> }>;
const report = read('report-82-sme-reservation.json') as { reportTableData: Array<Record<string, unknown>> };
const pad = Array.from({ length: 60 }, (_, i) => ({ Company: `Pad ${i} IPO`, 'Issue Amount (Rs.cr.)': '1' }));
const html = (record: Record<string, unknown>) => `<script>${JSON.stringify(record)}</script>`;

type Candidate = Awaited<ReturnType<FreshOfsJobDeps['loadCandidates']>>[number];
const row = (id: string, page: string, size: string, fresh: string, ofs: string, over: Partial<Candidate> = {}): Candidate => ({
  id, slug: id, companyName: id, openDate: null, verifierUrl: `https://www.chittorgarh.com/ipo/${page}/`,
  issueSize: size, issueSizeSource: 'CHITTORGARH', openCriticalIssueSizeConflict: false, status: 'LISTED',
  hasSplit: true, ownFill: true, storedFresh: fresh, storedOfs: ofs, ...over,
});
const sobo = (over: Partial<Candidate> = {}) => row('sobo', 'sobo-films-holdings-ipo/2717', '278000000', '263900000.00', '0.00', over);
const meta = (over: Partial<Candidate> = {}) => row('meta', 'meta-tech-ventures-ipo/3209', '161800000', '121400000.00', '32300000.00', over);

async function run(candidates: Candidate[], readIssuePage?: FreshOfsJobDeps['readIssuePage']) {
  const refresh = vi.fn(async (_id: string, old: { fresh: string; ofs: string }) => ({ wrote: true as const, old }));
  const blank = vi.fn(async () => 'BLANKED' as const);
  const track = vi.fn(async () => {});
  const summary = await runFreshOfsFillJob({
    fetchReport: async () => [...report.reportTableData, ...pad],
    loadCandidates: async () => candidates,
    loadUnsafeLinks: async () => ({ slugs: new Set<string>(), counts: { LINK_OK: 0, LINK_RENAMED: 0, LINK_NAME_MISMATCH: 0, LINK_PAGE_SHARED: 0, NAME_UNCHECKABLE: 0, PAGE_NOT_IN_LIST: 0, LINK_NAMESAKE_WINDOW: 0 }, sizeMismatch: false }),
    ensureDetailsRow: async () => false,
    isWriteAllowed: async () => true,
    blankOwnPair: blank,
    fillFreshOfsIfNull: vi.fn(async () => ({ fresh: true, ofs: true })),
    refreshFreshOfsFromOwnReport: refresh,
    recordOwnSplitChange: async () => {},
    trackFieldUpdate: track,
    readIssuePage,
    logger: { info: () => {}, warn: () => {} },
  }, { repairNetPairs: true });
  return { summary, refresh, blank, track };
}

describe('net fresh/OFS pair proven by the issue page record (market maker part)', () => {
  it('writes the whole fresh issue instead of blanking it, and records the page as the source', async () => {
    const r = await run([sobo()], async () => html(pages.sobo.record));
    expect(r.blank).not.toHaveBeenCalled();
    expect(r.refresh).toHaveBeenCalledWith('sobo', { fresh: '263900000.00', ofs: '0.00' }, { freshIssue: '277992000', ofsIssue: '0' }, { anyStatus: true });
    expect(r.track).toHaveBeenCalledWith(expect.objectContaining({
      fieldName: 'freshIssue', source: 'CHITTORGARH',
      dataLineage: expect.objectContaining({ method: 'CHITTORGARH_DETAIL_RESERVED_PART', marketMakerShares: pages.sobo.record.shares_offered_market_maker }),
    }));
  });

  it('assigns the reserved part when the issue also has an offer for sale (Meta Tech: the page states both legs)', async () => {
    const r = await run([meta()], async () => html(pages.meta.record));
    expect(r.blank).not.toHaveBeenCalled();
    expect(r.refresh).toHaveBeenCalledWith('meta', expect.anything(), { freshIssue: '129483200', ofsIssue: '32278400' }, { anyStatus: true });
  });

  it.each([
    ['the page gives no market maker shares', { shares_offered_market_maker: 0 }, {}],
    ['the legs do not add up to the issue', { ttl_issue_size_fresh_in_shares: 1 }, {}],
    ['the page total is not the stored issue size', {}, { issueSize: '300000000' }],
    ['the stored leg is not the page leg less the market maker', {}, { storedFresh: '200000000.00' }],
    ['the issue size has an open conflict', {}, { openCriticalIssueSizeConflict: true }],
    ['fresh plus offer for sale is more than Rs 0.01 crore off the issue size', {}, { issueSize: '279000000' }],
    ['the gap is more than Rs 0.01 crore off shares times price', {}, { storedFresh: '263700000.00' }],
  ])('refuses the row, lists it and does not blank it when %s', async (_why, record, candidate) => {
    const r = await run([sobo(candidate)], async () => html({ ...pages.sobo.record, ...record }));
    expect(r.refresh).not.toHaveBeenCalled();
    expect(r.blank).not.toHaveBeenCalled();
    expect(r.summary.netRefusedIds).toEqual(['sobo']);
  });

  it('leaves the stored pair alone when the page cannot be read (never blank without looking)', async () => {
    const r = await run([sobo()], async () => { throw new Error('HTTP 503'); });
    expect(r.refresh).not.toHaveBeenCalled();
    expect(r.blank).not.toHaveBeenCalled();
    expect(r.summary.failed).toBe(1);
  });
});
