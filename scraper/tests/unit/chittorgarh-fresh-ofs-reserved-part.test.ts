import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { collectFreshOfsFromReport } from '../../src/scrapers/chittorgarh-report82-fields.js';
import { extractTextFromAnchor } from '../../src/scrapers/chittorgarh-scraper.js';
import { runFreshOfsFillJob, type FreshOfsJobDeps, type FreshOfsJobOptions } from '../../src/services/chittorgarh-fresh-ofs-fill.js';

// Real SME rows captured 2026-12-23: the report's fresh + OFS leaves out the market maker (reserved) part.
const fixture = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../../docs/design/probes/fixtures/chittorgarh/report-82-sme-reservation.json', import.meta.url)), 'utf8')
) as { reportTableData: Array<Record<string, unknown>> };
const pad = Array.from({ length: 60 }, (_, i) => ({ Company: `Pad ${i} IPO`, 'Issue Amount (Rs.cr.)': '1' }));

type Candidate = Awaited<ReturnType<FreshOfsJobDeps['loadCandidates']>>[number];
const row = (id: string, page: string, size: string, over: Partial<Candidate> = {}): Candidate => ({
  id, slug: id, companyName: id, openDate: null, verifierUrl: `https://www.chittorgarh.com/ipo/${page}/`,
  issueSize: size, issueSizeSource: 'BSE', openCriticalIssueSizeConflict: false, status: 'CLOSED', ...over,
});
const sobo = (over: Partial<Candidate> = {}) => row('sobo', 'sobo-films-holdings-ipo/2717', '278000000', over);
const meta = (over: Partial<Candidate> = {}) => row('meta', 'meta-tech-ventures-ipo/3209', '161800000', over);
const stored = (fresh: string, ofs: string) => ({ hasSplit: true, ownFill: true, storedFresh: fresh, storedOfs: ofs });

async function run(candidates: Candidate[], options?: FreshOfsJobOptions, readIssuePage?: (url: string) => Promise<string>) {
  const fill = vi.fn(async () => ({ fresh: true, ofs: true }));
  const refresh = vi.fn(async (_id: string, old: { fresh: string; ofs: string }) => ({ wrote: true as const, old }));
  const blank = vi.fn(async () => 'BLANKED' as const);
  const summary = await runFreshOfsFillJob({
    fetchReport: async () => [...fixture.reportTableData, ...pad],
    loadCandidates: async () => candidates,
    loadUnsafeLinks: async () => ({ slugs: new Set<string>(), counts: { LINK_OK: 0, LINK_RENAMED: 0, LINK_NAME_MISMATCH: 0, LINK_PAGE_SHARED: 0, NAME_UNCHECKABLE: 0, PAGE_NOT_IN_LIST: 0, LINK_NAMESAKE_WINDOW: 0 }, sizeMismatch: false }),
    readIssuePage,
    ensureDetailsRow: async () => false,
    isWriteAllowed: async () => true,
    blankOwnPair: blank,
    fillFreshOfsIfNull: fill,
    refreshFreshOfsFromOwnReport: refresh,
    recordOwnSplitChange: async () => {},
    trackFieldUpdate: async () => {},
    logger: { info: () => {}, warn: () => {} },
  }, options);
  return { summary, fill, refresh, blank };
}

describe('report-82 fresh/OFS with a reserved (market maker) part', () => {
  const read = () => collectFreshOfsFromReport(fixture.reportTableData, extractTextFromAnchor);

  it('a fresh-only SME issue reads the full fresh issue, reserved part included (Sobo 27.80, not 26.39)', () => {
    expect(read().rows.find((r) => r.companyName.startsWith('Sobo'))).toMatchObject({ freshIssue: '278000000', ofsIssue: '0' });
    expect(read().rows.find((r) => r.companyName.startsWith('Conceptia'))).toMatchObject({ freshIssue: '210700000', ofsIssue: '0' });
  });

  it('with both a fresh issue and an offer for sale the reserved part cannot be assigned: no figure (Meta Tech)', () => {
    expect(read().rows.map((r) => r.companyName).filter((n) => /Meta Tech|Maharaja/.test(n))).toEqual([]);
    expect(read().unprovable.map((r) => r.companyName)).toEqual(['Meta Tech Ventures IPO', 'Maharaja Polyfab IPO']);
  });

  it('fills the full figure only when it matches the stored issue size', async () => {
    const ok = await run([sobo()]);
    expect(ok.fill).toHaveBeenCalledWith('sobo', { freshIssue: '278000000', ofsIssue: '0' });
    const off = await run([sobo({ issueSize: '263900000' })]); // the net figure as issue size: 5% short of the full one
    expect(off.fill).not.toHaveBeenCalled();
  });

  it('writes nothing for Meta Tech, and blanks the net pair the fill wrote earlier', async () => {
    const empty = await run([meta()]);
    expect(empty.fill).not.toHaveBeenCalled();
    const had = await run([meta(stored('121400000.00', '32300000.00'))]);
    expect(had.blank).toHaveBeenCalledWith(expect.objectContaining({ ipoId: 'meta', verdict: 'NET_OF_RESERVED_PART' }));
    expect(had.refresh).not.toHaveBeenCalled();
  });

  it('keeps a net pair when the issue page answers without its record (a challenge page is not a disproof)', async () => {
    const read = vi.fn(async () => '<html><body>Checking your browser</body></html>');
    const r = await run([meta(stored('121400000.00', '32300000.00'))], undefined, read);
    expect(read).toHaveBeenCalled();
    expect(r.blank).not.toHaveBeenCalled();
    expect(r.refresh).not.toHaveBeenCalled();
    expect(r.summary.failed).toBe(1);
  });

  it('blanks a net pair when the page record was read but contradicts itself', async () => {
    const page = '{"ttl_issue_size_in_shares":1000,"issue_price_upper":"100","ttl_issue_size_in_amt":"999999999"}';
    const r = await run([meta(stored('121400000.00', '32300000.00'))], undefined, async () => page);
    expect(r.blank).toHaveBeenCalled();
    expect(r.summary.failed).toBe(0);
  });

  it('replaces the net fresh issue the fill wrote earlier with the full one, before listing', async () => {
    const r = await run([sobo(stored('263900000.00', '0.00'))]);
    expect(r.refresh).toHaveBeenCalledWith('sobo', { fresh: '263900000.00', ofs: '0.00' }, { freshIssue: '278000000', ofsIssue: '0' });
    expect(r.blank).not.toHaveBeenCalled();
  });

  it('leaves a LISTED row to the repair run, which corrects it', async () => {
    const listed = [sobo({ status: 'LISTED', ...stored('263900000.00', '0.00') }), meta({ status: 'LISTED', ...stored('121400000.00', '32300000.00') })];
    const live = await run(listed);
    expect(live.refresh).not.toHaveBeenCalled();
    expect(live.blank).not.toHaveBeenCalled();
    expect(live.summary.netKeptListedIds).toEqual(['sobo', 'meta']);
    // OD-366: the repair writes only what the issue page proves to Rs 0.01 crore; here the page says so for Sobo.
    const page = '{"ttl_issue_size_in_shares":1000000,"ttl_issue_size_fresh_in_shares":1000000,"ttl_issue_size_ofs_in_shares":0,"shares_offered_market_maker":50720,"issue_price_upper":"278","ttl_issue_size_in_amt":"278000000"}';
    const repair = await run(listed, { repairNetPairs: true }, async (url) => (url.includes('sobo') ? page : '{"ttl_issue_size_in_shares":1,"issue_price_upper":"1","ttl_issue_size_in_amt":"9"}'));
    expect(repair.refresh).toHaveBeenCalledWith('sobo', expect.anything(), { freshIssue: '278000000', ofsIssue: '0' }, { anyStatus: true });
    expect(repair.blank).not.toHaveBeenCalled();
    expect(repair.summary.netRefusedIds).toEqual(['meta']);
  });

  // OD-261 still applies to a LISTED pair that is both short of the total and outside the issue size's band.
  it('still blanks a LISTED pair that contradicts the issue size instead of holding it for the repair', async () => {
    const r = await run([sobo({ status: 'LISTED', ...stored('150000000.00', '0.00') })]);
    expect(r.blank).toHaveBeenCalledWith(expect.objectContaining({ ipoId: 'sobo', verdict: 'SPLIT_OUTSIDE_ISSUE_SIZE_BAND' }));
    expect(r.summary.netKeptListedIds).toEqual([]);
  });

  it('the repair run touches nothing but net pairs: no blank row is filled', async () => {
    const r = await run([sobo()], { repairNetPairs: true });
    expect(r.fill).not.toHaveBeenCalled();
  });

  it("never touches a pair the fill did not write (a document's figures stay)", async () => {
    const r = await run([meta({ ...stored('129500000.00', '32300000.00'), ownFill: false }), sobo({ ...stored('263900000.00', '0.00'), ownFill: false })]);
    expect(r.refresh).not.toHaveBeenCalled();
    expect(r.blank).not.toHaveBeenCalled();
  });
});
