import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { collectFreshOfsFromReport } from '../../src/scrapers/chittorgarh-report82-fields.js';
import { extractTextFromAnchor } from '../../src/scrapers/chittorgarh-scraper.js';
import { decideSplitAgainstIssueSize } from '../../src/services/fresh-ofs-issue-size-guard.js';
import { runFreshOfsFillJob, type FreshOfsJobDeps } from '../../src/services/chittorgarh-fresh-ofs-fill.js';

// Real rows captured from the live report on 2026-12-12 (see the fixture's `why`).
const fixture = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../../docs/design/probes/fixtures/chittorgarh/report-82-fresh-ofs.json', import.meta.url)), 'utf8')
) as { reportTableData: Array<Record<string, unknown>> };

const read = () => collectFreshOfsFromReport(fixture.reportTableData, extractTextFromAnchor);
const byName = (n: string) => read().rows.find((r) => r.companyName.includes(n));

describe('collectFreshOfsFromReport (real report-82 rows)', () => {
  it('reads Lalbaba: Rs 680 cr fresh + Rs 287 cr OFS, in rupees', () => {
    const r = byName('Lalbaba')!;
    expect(r.freshIssue).toBe('6800000000');
    expect(r.ofsIssue).toBe('2870000000');
  });
  it('a blank leg is zero when the other leg explains the issue amount (pure OFS)', () => {
    const r = byName('Encube')!;
    expect(r.freshIssue).toBe('0');
    expect(Number(r.ofsIssue)).toBeGreaterThan(0);
  });
  it('withholds a split that does not reconcile with the issue amount (Hotel Polo Towers: amount 0.00)', () => {
    expect(byName('Hotel Polo')).toBeUndefined();
    expect(read().refused.map((x) => x.companyName)).toContain('Hotel Polo Towers IPO');
  });
  it('a fresh-only SME row carries the reserved part the report leaves out of its legs (Dasra: 72.75, not 69.08)', () => {
    expect(byName('Dasra')).toMatchObject({ freshIssue: '727500000', ofsIssue: '0', reservedPartAdded: true });
  });
  it('a row with no split at all yields nothing and is not a refusal', () => {
    expect(byName('Ujin')).toBeUndefined();
    expect(read().refused.map((x) => x.companyName)).not.toContain('Ujin Pharma IPO');
  });
  it('a malformed leg is refused, never read as zero', () => {
    const rows = [{ Company: 'X IPO', 'Fresh Capital (Rs.cr.)': '10', 'Offer for sale (Rs.cr.)': 'n/a', 'Issue Amount (Rs.cr.)': '10' }];
    const r = collectFreshOfsFromReport(rows, (h) => h);
    expect(r.rows).toEqual([]);
    expect(r.refused[0].reason).toMatch(/unparseable/);
  });
  it('rejects junk and negatives instead of guessing', () => {
    const bad = [{ Company: 'X IPO', 'Fresh Capital (Rs.cr.)': 'n/a', 'Offer for sale (Rs.cr.)': '-5', 'Issue Amount (Rs.cr.)': '10' }];
    expect(collectFreshOfsFromReport(bad, (h) => h).rows).toEqual([]);
  });
});

// OD-237: the fill checks the split against the stored issue size, so a candidate carries an exchange-owned one.
const NSE_SIZE = (n: number) => ({ issueSize: String(n), issueSizeSource: 'NSE', openCriticalIssueSizeConflict: false });

function makeDeps(over: Partial<FreshOfsJobDeps> = {}) {
  // Pad to the row floor with rows that carry no split, so the short-read guard passes.
  const pad = Array.from({ length: 60 }, (_, i) => ({ Company: `Pad ${i} IPO`, 'Issue Amount (Rs.cr.)': '1' }));
  const fill = vi.fn(async () => ({ fresh: true, ofs: true }));
  const track = vi.fn(async () => {});
  const refresh = vi.fn(async () => ({ wrote: false as const, reason: 'held' }));
  const record = vi.fn(async () => {});
  const deps: FreshOfsJobDeps = {
    fetchReport: async () => [...fixture.reportTableData, ...pad],
    loadCandidates: async () => [
      // Stored names differ from the report's ("... IPO"); the page id in the verifier URL is the identity.
      { id: 'lal', slug: 'lalbaba', companyName: 'Lalbaba Engineering Ltd.', openDate: null, verifierUrl: 'https://www.chittorgarh.com/ipo/lalbaba-engineering-ipo/2660/', ...NSE_SIZE(9670000000) },
      { id: 'enc', slug: 'encube', companyName: 'Encube Ethicals Ltd.', openDate: null, verifierUrl: 'https://www.chittorgarh.com/ipo/encube-ethicals-ipo/3211/', ...NSE_SIZE(28300000000) },
    ],
    loadUnsafeLinks: async () => ({ slugs: new Set<string>(), counts: { LINK_OK: 0, LINK_RENAMED: 0, LINK_NAME_MISMATCH: 0, LINK_PAGE_SHARED: 0, NAME_UNCHECKABLE: 0, PAGE_NOT_IN_LIST: 0, LINK_NAMESAKE_WINDOW: 0 }, sizeMismatch: false }),
    ensureDetailsRow: async () => false,
    isWriteAllowed: async () => true,
    blankOwnPair: async () => 'BLANKED',
    fillFreshOfsIfNull: fill,
    refreshFreshOfsFromOwnReport: refresh,
    recordOwnSplitChange: record,
    trackFieldUpdate: track,
    logger: { info: () => {}, warn: () => {} },
    ...over,
  };
  return { deps, fill, track, refresh, record };
}

describe('runFreshOfsFillJob', () => {
  it('fills matched IPOs, writes both legs together and records provenance for each field', async () => {
    const { deps, fill, track } = makeDeps();
    const s = await runFreshOfsFillJob(deps);
    expect(s.filled).toBe(2);
    expect(fill).toHaveBeenCalledWith('lal', { freshIssue: '6800000000', ofsIssue: '2870000000' });
    expect(track).toHaveBeenCalledTimes(4);
    expect(track.mock.calls[0][0]).toMatchObject({ fieldName: 'freshIssue', source: 'CHITTORGARH' });
  });
  it('records provenance only for the leg actually written (the other leg keeps its own source)', async () => {
    const { deps, track } = makeDeps({ fillFreshOfsIfNull: async () => ({ fresh: false, ofs: true }) });
    await runFreshOfsFillJob(deps);
    expect(track.mock.calls.map((c) => (c[0] as { fieldName: string }).fieldName)).toEqual(['ofsIssue', 'ofsIssue']);
  });
  it('does not touch a row that already holds a value (guarded writer says no)', async () => {
    const { deps, track } = makeDeps({ fillFreshOfsIfNull: async () => ({ fresh: false, ofs: false }) });
    const s = await runFreshOfsFillJob(deps);
    expect(s.filled).toBe(0);
    expect(s.alreadySet).toBe(2);
    expect(track).not.toHaveBeenCalled();
  });
  it('does not even run the admin probe for an IPO that already holds a split (no repeat notifications)', async () => {
    const probe = vi.fn(async () => true);
    const { deps, fill } = makeDeps({
      isWriteAllowed: probe,
      loadCandidates: async () => [{ id: 'lal', companyName: 'Lalbaba Engineering Ltd.', openDate: null, hasSplit: true, verifierUrl: 'https://www.chittorgarh.com/ipo/lalbaba-engineering-ipo/2660/', ...NSE_SIZE(9670000000) }],
    });
    const s = await runFreshOfsFillJob(deps);
    expect(s.alreadySet).toBe(1);
    expect(probe).not.toHaveBeenCalled();
    expect(fill).not.toHaveBeenCalled();
  });
  it('refuses an admin-locked or admin-held IPO and never calls the writer', async () => {
    const { deps, fill } = makeDeps({ isWriteAllowed: async () => false });
    const s = await runFreshOfsFillJob(deps);
    expect(s.blockedByAdmin).toBe(2);
    expect(fill).not.toHaveBeenCalled();
  });
  it('refuses a different issue of the same company (open dates disagree)', async () => {
    const { deps, fill } = makeDeps({
      loadCandidates: async () => [{ id: 'lal', companyName: 'Lalbaba Engineering Ltd.', openDate: '2020-01-01', verifierUrl: 'https://www.chittorgarh.com/ipo/lalbaba-engineering-ipo/2660/' }],
    });
    const s = await runFreshOfsFillJob(deps);
    expect(s.dateMismatch).toBe(1);
    expect(fill).not.toHaveBeenCalled();
  });
  it('falls back to the folded name (IPO suffix dropped) when a stored row has no page id', async () => {
    const { deps, fill } = makeDeps({ loadCandidates: async () => [{ id: 'lal', companyName: 'Lalbaba Engineering Ltd.', openDate: null }] });
    const s = await runFreshOfsFillJob(deps);
    // B10: a name match with a blank stored open date is refused and counted; a page-id match needs no date.
    expect(s.filled).toBe(0);
    expect(s.dateUnknown).toBe(1);
    expect(fill).not.toHaveBeenCalled();
  });
  it('never reaches a stored row with a DIFFERENT page id by name (a refile)', async () => {
    const { deps, fill } = makeDeps({
      loadCandidates: async () => [{ id: 'old', companyName: 'Lalbaba Engineering IPO', openDate: null, verifierUrl: 'https://www.chittorgarh.com/ipo/lalbaba-engineering-ipo/1111/' }],
    });
    const s = await runFreshOfsFillJob(deps);
    expect(s.filled).toBe(0);
    expect(fill).not.toHaveBeenCalled();
  });
  it('treats a short report as a broken call, not a quiet day', async () => {
    const { deps, fill } = makeDeps({ fetchReport: async () => fixture.reportTableData });
    const s = await runFreshOfsFillJob(deps);
    expect(s.abortedReason).toMatch(/below the floor/);
    expect(fill).not.toHaveBeenCalled();
  });
  it('counts a throwing write as failed and keeps going', async () => {
    const { deps } = makeDeps({ fillFreshOfsIfNull: async () => { throw new Error('boom'); } });
    expect((await runFreshOfsFillJob(deps)).failed).toBe(2);
  });
});

describe('page identity', () => {
  it('carries the Chittorgarh page id from the row link', () => {
    expect(byName('Lalbaba')!.pageId).toBe('2660');
  });
});

describe('E1675: fresh/OFS fill skips a row whose stored link failed the check', () => {
  it('writes only the safe row and reports no unsafe write', async () => {
    const { deps, fill } = makeDeps({
      loadUnsafeLinks: async () => ({ slugs: new Set(['lalbaba']), counts: {} as never, sizeMismatch: false }),
    });
    const r = await runFreshOfsFillJob(deps);
    expect(r.skippedUnsafeLink).toBe(1);
    expect(r.unsafeLinkWrites).toEqual([]);
    expect(fill).toHaveBeenCalledTimes(1);
    expect(r.writtenIds).toEqual(['enc']);
  });
  it('a set that cannot be built stops the job before any write', async () => {
    const { deps, fill } = makeDeps({ loadUnsafeLinks: async () => { throw new Error('db down'); } });
    await expect(runFreshOfsFillJob(deps)).rejects.toThrow('db down');
    expect(fill).not.toHaveBeenCalled();
  });
});

describe('runFreshOfsFillJob refresh branch (OD-180)', () => {
  const stored = (over: Record<string, unknown>) => ({
    id: 'lal', slug: 'lalbaba', companyName: 'Lalbaba Engineering Ltd.', openDate: null,
    verifierUrl: 'https://www.chittorgarh.com/ipo/lalbaba-engineering-ipo/2660/',
    hasSplit: true, status: 'UPCOMING', storedFresh: '6800000000', storedOfs: '3000000000', ownFill: true, ...NSE_SIZE(9670000000), ...over,
  });
  const run = (c: Record<string, unknown>, over: Partial<FreshOfsJobDeps> = {}) => {
    const m = makeDeps({ loadCandidates: async () => [stored(c) as never], ...over });
    return { ...m, p: runFreshOfsFillJob(m.deps) };
  };
  it('replaces the pair, tracks only the changed leg with its previous value, never probes admin', async () => {
    const probe = vi.fn(async () => true);
    const r = run({}, { isWriteAllowed: probe, refreshFreshOfsFromOwnReport: vi.fn(async () => ({ wrote: true as const, old: { fresh: '6800000000', ofs: '3000000000' } })) });
    const s = await r.p;
    expect(s.refreshedIds).toEqual(['lal']);
    expect(probe).not.toHaveBeenCalled();
    expect(r.track).toHaveBeenCalledTimes(1);
    expect(r.track.mock.calls[0][0]).toMatchObject({ fieldName: 'ofsIssue', previousValue: '3000000000', incomingValue: '2870000000', previousSource: 'CHITTORGARH' });
  });
  it('two runs over a held row (writer refuses) file no notification and write nothing', async () => {
    const probe = vi.fn(async () => true);
    const r = run({}, { isWriteAllowed: probe });
    await r.p; await runFreshOfsFillJob(r.deps);
    expect(probe).not.toHaveBeenCalled();
    expect(r.track).not.toHaveBeenCalled();
    expect((await runFreshOfsFillJob(r.deps)).refreshNotWritten).toEqual([{ id: 'lal', reason: 'held' }]);
  });
  it('LISTED: kept, one OD-75 record per differing leg, nothing written', async () => {
    const r = run({ status: 'LISTED' });
    const s = await r.p;
    expect(s.keptListedIds).toEqual(['lal']);
    expect(r.refresh).not.toHaveBeenCalled();
    expect(r.record).toHaveBeenCalledTimes(1);
    expect(r.record).toHaveBeenCalledWith('lal', 'ofsIssue', '3000000000', '2870000000');
  });
  it('a pair not written by the fill is left alone', async () => {
    const r = run({ ownFill: false });
    await r.p;
    expect(r.refresh).not.toHaveBeenCalled();
    expect(r.record).not.toHaveBeenCalled();
  });
});

describe('OD-237: the split is checked against the stored issue size (Kanohar, prod 16 Dec 2026)', () => {
  const lal = (over: Record<string, unknown>) => ({ id: 'lal', slug: 'lalbaba', companyName: 'Lalbaba Engineering Ltd.', openDate: null,
    verifierUrl: 'https://www.chittorgarh.com/ipo/lalbaba-engineering-ipo/2660/', ...over });
  it('Kanohar as stored: Chittorgarh-owned issue size 10,557,400,000 + open CRITICAL conflict against NSE 7,027,688,926 -> blank', () => {
    const kanohar = { issueSize: '10557400000.00', issueSizeSource: 'CHITTORGARH', openCriticalIssueSizeConflict: true, fresh: '3000000000', ofs: '7557400000' };
    expect(decideSplitAgainstIssueSize(kanohar)).toBe('ISSUE_SIZE_NOT_VERIFIED');
    expect(decideSplitAgainstIssueSize({ ...kanohar, issueSizeSource: 'NSE' })).toBe('ISSUE_SIZE_CONFLICT');
    expect(decideSplitAgainstIssueSize({ ...kanohar, issueSizeSource: 'NSE', openCriticalIssueSizeConflict: false })).toBe('WRITE');
    expect(decideSplitAgainstIssueSize({ ...kanohar, issueSizeSource: 'NSE', openCriticalIssueSizeConflict: false, issueSize: '7027688926' })).toBe('SPLIT_OUTSIDE_ISSUE_SIZE_BAND');
  });
  it('OD-237 widening (ruling 17 Dec): a Chittorgarh-owned size is verified only by an INDEPENDENT stored reading', () => {
    const c = { issueSize: '9670000000', issueSizeSource: 'CHITTORGARH', openCriticalIssueSizeConflict: false, fresh: '6800000000', ofs: '2870000000' };
    const nse = (value: unknown, extra = {}) => [{ source: 'NSE', value, outcome: 'SUPPLIED', ...extra }];
    expect(decideSplitAgainstIssueSize(c)).toBe('ISSUE_SIZE_NOT_VERIFIED'); // equal to the split, still self-agreement
    expect(decideSplitAgainstIssueSize({ ...c, issueSizeWitnesses: [] })).toBe('ISSUE_SIZE_NOT_VERIFIED');
    expect(decideSplitAgainstIssueSize({ ...c, issueSizeWitnesses: nse('9500000000') })).toBe('WRITE');
    expect(decideSplitAgainstIssueSize({ ...c, issueSize: '359300000', fresh: '341300000', ofs: '0', issueSizeWitnesses: [{ source: 'BSE', value: 359300000 }] })).toBe('WRITE'); // SME 0.95 vs a BSE reading
    expect(decideSplitAgainstIssueSize({ ...c, issueSizeWitnesses: [{ credited: 'DOCUMENT_VALUE_STORED', source: 'DRHP', value: null }] })).toBe('ISSUE_SIZE_NOT_VERIFIED'); // a credit has no value and can predate a later value change
    expect(decideSplitAgainstIssueSize({ ...c, issueSizeWitnesses: nse('9500000000', { source: 'DOC' }) })).toBe('WRITE'); // a document's own reading
    expect(decideSplitAgainstIssueSize({ ...c, issueSizeWitnesses: nse('7027688926') })).toBe('SPLIT_OUTSIDE_ISSUE_SIZE_BAND'); // Kanohar shape: exchange disagrees
    expect(decideSplitAgainstIssueSize({ ...c, issueSizeWitnesses: nse('9670000000', { outcome: 'CHECK_FAILED' }) })).toBe('ISSUE_SIZE_NOT_VERIFIED');
    expect(decideSplitAgainstIssueSize({ ...c, issueSizeWitnesses: [{ source: 'CHITTORGARH', value: '9670000000' }, { source: 'ADMIN', value: '9670000000' }] })).toBe('ISSUE_SIZE_NOT_VERIFIED');
    expect(decideSplitAgainstIssueSize({ ...c, openCriticalIssueSizeConflict: true, issueSizeWitnesses: nse('9670000000') })).toBe('ISSUE_SIZE_CONFLICT');
  });
  it('real shapes: an SME split is 0.95 of its gross size, a mainboard split 1.00; 0.7 and 1.2 are outside the band', () => {
    const base = { issueSizeSource: 'BSE', openCriticalIssueSizeConflict: false };
    expect(decideSplitAgainstIssueSize({ ...base, issueSize: '359300000', fresh: '341300000', ofs: '0' })).toBe('WRITE'); // acme-universal-safezone9, 0.95
    expect(decideSplitAgainstIssueSize({ ...base, issueSize: '605500000', fresh: '514600000', ofs: '0' })).toBe('WRITE'); // tipco, 0.85
    expect(decideSplitAgainstIssueSize({ ...base, issueSize: '1000', fresh: '700', ofs: '0' })).toBe('SPLIT_OUTSIDE_ISSUE_SIZE_BAND');
    expect(decideSplitAgainstIssueSize({ ...base, issueSize: '1000', fresh: '1200', ofs: '0' })).toBe('SPLIT_OUTSIDE_ISSUE_SIZE_BAND');
  });
  it('states: no issue size, no provenance row, ADMIN and document owners, a blank leg', () => {
    const ok = { issueSize: '9670000000', issueSizeSource: 'BSE', openCriticalIssueSizeConflict: false, fresh: '6800000000', ofs: '2870000000' };
    expect(decideSplitAgainstIssueSize(ok)).toBe('WRITE');
    expect(decideSplitAgainstIssueSize({ ...ok, issueSize: null })).toBe('NO_ISSUE_SIZE');
    expect(decideSplitAgainstIssueSize({ ...ok, issueSizeSource: null })).toBe('ISSUE_SIZE_NOT_VERIFIED');
    expect(decideSplitAgainstIssueSize({ ...ok, issueSizeSource: 'DRHP' })).toBe('WRITE');
    expect(decideSplitAgainstIssueSize({ ...ok, issueSizeSource: 'ADMIN' })).toBe('WRITE');
    expect(decideSplitAgainstIssueSize({ ...ok, ofs: null })).toBe('SPLIT_OUTSIDE_ISSUE_SIZE_BAND');
  });
  it.each([
    ['Chittorgarh-owned issue size', { issueSize: '9670000000', issueSizeSource: 'CHITTORGARH', openCriticalIssueSizeConflict: false }, 'ISSUE_SIZE_NOT_VERIFIED'],
    ['open CRITICAL conflict', { issueSize: '9670000000', issueSizeSource: 'NSE', openCriticalIssueSizeConflict: true }, 'ISSUE_SIZE_CONFLICT'],
    ['no stored issue size', { issueSize: null, issueSizeSource: null, openCriticalIssueSizeConflict: false }, 'NO_ISSUE_SIZE'],
  ])('the job writes nothing and counts the withheld split: %s', async (_n, size, verdict) => {
    const { deps, fill, track } = makeDeps({ loadCandidates: async () => [lal(size) as never] });
    const s = await runFreshOfsFillJob(deps);
    expect(s.filled).toBe(0);
    expect(fill).not.toHaveBeenCalled();
    expect(track).not.toHaveBeenCalled();
    expect(s.withheldByIssueSize).toEqual({ [verdict]: 1 });
  });
});

// OD-261, real capture: Anjali Labtech, production 22 Dec 2026 (stored pair and size: provenance-readings run
// 51147151295; report-82 cells read the same day). 925 + 300 = 1,225 cr was on a page whose issue size is 1,100 cr.
describe('OD-261: an own pair that contradicts the issue size never stays', () => {
  const anjaliRow = { Company: '<a href="/ipo/anjali-labtech-ipo/2786/">Anjali Labtech IPO</a>', 'Issue Amount (Rs.cr.)': '1100.00',
    'Fresh Capital (Rs.cr.)': '925.00', 'Offer for sale (Rs.cr.)': '175.00', '~Issue_Open_Date': '2026-12-18T00:00:00.000Z' };
  const pad = Array.from({ length: 60 }, (_, i) => ({ Company: `Pad ${i} IPO`, 'Issue Amount (Rs.cr.)': '1' }));
  const anjali = (over: Record<string, unknown>) => ({ id: 'anj', slug: 'anjali-labtech', companyName: 'Anjali Labtech', openDate: '2026-12-18',
    verifierUrl: 'https://www.chittorgarh.com/ipo/anjali-labtech-ipo/2786/', status: 'CLOSED', hasSplit: true, ownFill: true,
    storedFresh: '9250000000', storedOfs: '3000000000', issueSize: '11000000000', issueSizeSource: 'CHITTORGARH',
    issueSizeWitnesses: [{ source: 'NSE', value: '10999998976' }], openCriticalIssueSizeConflict: true, ...over });
  const run = async (over: Record<string, unknown>) => {
    const blankOwnPair = vi.fn(async () => 'BLANKED' as const);
    const m = makeDeps({ fetchReport: async () => [anjaliRow, ...pad], loadCandidates: async () => [anjali(over) as never], blankOwnPair } as never);
    const s = await runFreshOfsFillJob(m.deps);
    return { ...m, s, blankOwnPair };
  };
  it('blanks it while the new pair cannot be verified (open CRITICAL conflict)', async () => {
    const { s, blankOwnPair, refresh } = await run({});
    expect(blankOwnPair).toHaveBeenCalledWith(expect.objectContaining({ ipoId: 'anj', fresh: '9250000000', ofs: '3000000000' }));
    expect(refresh).not.toHaveBeenCalled();
    expect(s.blankedContradictingIds).toEqual(['anj']);
  });
  // W7 follow-on: an exchange-stored size is shares offered x floor price, so it is only ever too small. A pair
  // above it proves nothing and stays; a pair below it still contradicts it.
  it.each(['NSE', 'BSE'])('does not blank a pair for being larger than a %s-stored size', async (source) => {
    const { blankOwnPair } = await run({ issueSize: '7700000000', issueSizeSource: source, issueSizeWitnesses: [] });
    expect(blankOwnPair).not.toHaveBeenCalled();
  });
  it('still blanks a pair smaller than the exchange figure', async () => {
    const { blankOwnPair } = await run({ issueSize: '20000000000', issueSizeSource: 'BSE', issueSizeWitnesses: [] });
    expect(blankOwnPair).toHaveBeenCalled();
  });
  it('replaces it instead of blanking once the new pair is verified', async () => {
    const { blankOwnPair, refresh } = await run({ openCriticalIssueSizeConflict: false });
    expect(refresh).toHaveBeenCalledWith('anj', { fresh: '9250000000', ofs: '3000000000' }, { freshIssue: '9250000000', ofsIssue: '1750000000' });
    expect(blankOwnPair).not.toHaveBeenCalled();
  });
  it('leaves a pair that reconciles with the issue size alone', async () => {
    const { blankOwnPair } = await run({ storedOfs: '1750000000' });
    expect(blankOwnPair).not.toHaveBeenCalled();
  });
});

// OD-261: the exchange figure is shares offered x the LOWER band, sometimes without the anchor portion (Sagar Defence
// page Rs 3,409 cr, BSE Rs 1,901 cr). It can only be too SMALL. So a split must also fit the issue size on the page:
// a split that agrees only with the small figure is not verified.
describe('OD-261: a reading alone never verifies a split that does not fit the page issue size', () => {
  const sagar = { issueSize: '34092900000', issueSizeSource: 'CHITTORGARH', openCriticalIssueSizeConflict: false,
    issueSizeWitnesses: [{ source: 'BSE', value: '19014675189' }] };
  it('a split equal to the net-of-anchor figure is refused', () => {
    expect(decideSplitAgainstIssueSize({ ...sagar, fresh: '6700000000', ofs: '12314675189' })).toBe('SPLIT_OUTSIDE_ISSUE_SIZE_BAND');
  });
  it('the correct split against the net-of-anchor figure stays blank (1.79)', () => {
    expect(decideSplitAgainstIssueSize({ ...sagar, fresh: '11997900000', ofs: '22095000000' })).toBe('SPLIT_OUTSIDE_ISSUE_SIZE_BAND');
  });
});

// OD-261: the reading is shares offered x the LOWER band; a size stated at the CAP is compared at the cap, within 0.5%.
// Real prod figures, 23 Dec 2026: Transline (band 252-265) and Krishna Buildspace (129-136).
describe('OD-261: like for like at the cap price', () => {
  const at = (value: string, floor: number, cap: number) => [{ source: 'BSE', value, floor, cap }];
  const transline = { issueSize: '4290700000', issueSizeSource: 'CHITTORGARH', openCriticalIssueSizeConflict: false,
    fresh: '0', ofs: '4290700000', issueSizeWitnesses: at('4080258000', 252, 265) };
  const krishna = { ...transline, issueSize: '1346400000', fresh: '1224000000', ofs: '122400000', issueSizeWitnesses: at('1277100000', 129, 136) };
  it('Transline and Krishna verify at the cap', () => {
    expect(decideSplitAgainstIssueSize(transline)).toBe('WRITE');
    expect(decideSplitAgainstIssueSize(krishna)).toBe('WRITE');
  });
  it('refused: off at the cap by 1% and outside the band', () => {
    expect(decideSplitAgainstIssueSize({ ...krishna, issueSize: '1359900000', ofs: '135900000' })).toBe('SPLIT_OUTSIDE_ISSUE_SIZE_BAND');
  });
  it('refused: no price band, a split that does not fit the page size, or an open CRITICAL conflict', () => {
    expect(decideSplitAgainstIssueSize({ ...krishna, issueSizeWitnesses: [{ source: 'BSE', value: '1277100000' }] })).toBe('SPLIT_OUTSIDE_ISSUE_SIZE_BAND');
    expect(decideSplitAgainstIssueSize({ ...krishna, issueSize: '1000000000' })).toBe('SPLIT_OUTSIDE_ISSUE_SIZE_BAND');
    expect(decideSplitAgainstIssueSize({ ...krishna, openCriticalIssueSizeConflict: true })).toBe('ISSUE_SIZE_CONFLICT');
  });
});
