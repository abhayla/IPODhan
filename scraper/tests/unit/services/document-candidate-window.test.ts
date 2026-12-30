/**
 * E1687 (A53 group 3): a keyed LISTED row that never settled a discovery attempt is a candidate even outside the
 * 10-day live window, behind every in-window LISTED row and under the existing listed cap.
 *
 * Real functions: isDiscoveryCandidate, orderAndCapCandidates, loadCandidateIpos (db.execute is the only fake),
 * planIpoCycle through the enrichment, and CANDIDATE_IPOS_SQL text for the never_settled predicate and the ordering key.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const dbExecuteMock = vi.fn();

vi.mock('@ipodhan/shared', () => ({
  db: { execute: (...args: unknown[]) => dbExecuteMock(...args), insert: vi.fn() },
  getRedisClient: () => ({}),
  DocumentRepository: vi.fn().mockImplementation(() => ({ findByIPO: vi.fn().mockResolvedValue([]) })),
  DocumentFetchStateRepository: vi.fn().mockImplementation(() => ({ listForIpo: vi.fn().mockResolvedValue([]) })),
  IPORepository: vi.fn().mockImplementation(() => ({})),
  IpoPipelineStepsRepository: vi.fn().mockImplementation(() => ({ findByIpo: vi.fn().mockResolvedValue([]) })),
  IpoFieldPlanRepository: vi.fn().mockImplementation(() => ({})),
}));

import { isDiscoveryCandidate, planIpoCycle } from '../../../src/services/document-state-machine.js';
import {
  CANDIDATE_IPOS_SQL,
  loadCandidateIpos,
  orderAndCapCandidates,
} from '../../../src/services/document-cycle.js';
import type { DiscoveryIpo } from '../../../src/services/document-discovery-runner.js';

const DAY = 86_400_000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY);

describe('E1687 isDiscoveryCandidate', () => {
  const base = { status: 'LISTED', listingDate: daysAgo(60), neverSettled: true, bseIpoNo: 7001, symbol: null as string | null };

  it('(a) a keyed LISTED row listed 60 days ago that never settled is a candidate', () => {
    expect(isDiscoveryCandidate(base)).toBe(true);
  });
  it('(b) a settled row outside the window is not', () => {
    expect(isDiscoveryCandidate({ ...base, neverSettled: false })).toBe(false);
  });
  it('(c) a keyless row is not (the exchange routes need a key)', () => {
    expect(isDiscoveryCandidate({ ...base, bseIpoNo: null })).toBe(false);
    expect(isDiscoveryCandidate({ ...base, bseIpoNo: null, symbol: '  ' })).toBe(false);
  });
  it('(d) an NSE symbol alone is a key', () => {
    expect(isDiscoveryCandidate({ ...base, bseIpoNo: null, symbol: 'ABC' })).toBe(true);
  });
  it('(e) a null listing date does not hide a never-settled keyed row', () => {
    expect(isDiscoveryCandidate({ ...base, listingDate: null })).toBe(true);
  });
  it('(f) the in-window rule is unchanged: an in-window LISTED row needs no key and no never_settled', () => {
    expect(isDiscoveryCandidate({ status: 'LISTED', listingDate: daysAgo(3), neverSettled: false, bseIpoNo: null, symbol: null })).toBe(true);
  });
  it('(f2) the clause is LISTED only: a WITHDRAWN or UPCOMING status never takes it', () => {
    expect(isDiscoveryCandidate({ ...base, status: 'WITHDRAWN' })).toBe(false);
    expect(isDiscoveryCandidate({ ...base, status: 'HIDDEN' })).toBe(false);
  });
  it('(j) with no state rows, a LISTED plan makes the cumulative types due (a late-discovered IPO catches up)', () => {
    const plan = planIpoCycle({ stage: 'LISTED', rows: [], issue: { isFixedPrice: false, withdrawn: false } });
    expect(plan.skipIpo).toBe(false);
    expect(plan.due.length).toBeGreaterThan(0);
  });
});

describe('E1687 CANDIDATE_IPOS_SQL', () => {
  it('(g) never_settled requires no documents row and no fetch-state row with a stage and a state other than WANTED or BLOCKED_ALL', () => {
    // E-offer-doc-official-copy: only an active row off a third-party site is a held document.
    expect(CANDIDATE_IPOS_SQL).toMatch(
      /NOT EXISTS \(SELECT 1 FROM documents dx WHERE dx\.ipo_id = i\.id\s+AND dx\.is_active IS NOT FALSE AND dx\.url !~\* '[^']+'\)/,
    );
    expect(CANDIDATE_IPOS_SQL).toMatch(/sx\.attempted_at_stage IS NOT NULL/);
    expect(CANDIDATE_IPOS_SQL).toMatch(/sx\.state::text NOT IN \('WANTED', 'BLOCKED_ALL'\)/);
    expect(CANDIDATE_IPOS_SQL).toMatch(/\) AS never_settled/);
  });
  it('(g) in-window LISTED rows sort before the backlog, ahead of the rotation key', () => {
    const windowKey = CANDIDATE_IPOS_SQL.indexOf('i.listing_date < CURRENT_DATE - 10');
    const rotationKey = CANDIDATE_IPOS_SQL.indexOf('last_activity END ASC');
    expect(windowKey).toBeGreaterThan(0);
    expect(rotationKey).toBeGreaterThan(windowKey);
  });
});

function ipo(over: Partial<DiscoveryIpo> & { id: string }): DiscoveryIpo {
  return { companyName: `Company ${over.id}`, symbol: null, segment: 'MAINBOARD', stage: 'LISTED', issue: { isFixedPrice: false, withdrawn: false }, ...over };
}

describe('E1687 orderAndCapCandidates', () => {
  it('(i) in-window LISTED first, then backlog; the backlog only fills the slots left; an OPEN row is never displaced', () => {
    const open = ipo({ id: 'open', stage: 'OPEN' });
    const inWindow = ipo({ id: 'in-window', listingDate: daysAgo(2).toISOString() });
    const backlog = ['b1', 'b2', 'b3'].map((id) => ipo({ id, backlog: true, listingDate: daysAgo(90).toISOString() }));
    const { candidates, listedDeferred } = orderAndCapCandidates([...backlog, inWindow, open], 2);
    expect(candidates.map((c) => c.id)).toEqual(['open', 'in-window', 'b1']);
    expect(listedDeferred).toBe(2);
  });
  it('(i) with no in-window row due, the backlog takes the whole listed cap', () => {
    const backlog = ['b1', 'b2', 'b3'].map((id) => ipo({ id, backlog: true }));
    const { candidates } = orderAndCapCandidates(backlog, 2);
    expect(candidates.map((c) => c.id)).toEqual(['b1', 'b2']);
  });
});

function sqlRow(id: string, over: Record<string, unknown>) {
  return {
    id, company_name: `Company ${id}`, slug: id, symbol: null, segment: 'SME', status: 'LISTED', price_range_min: 100, price_range_max: 100,
    open_date: daysAgo(100), listing_date: daysAgo(90), close_date: null, cin: null, bse_ipo_no: null, company_website: null,
    verifier_url: null, lead_managers: null, listing_exchanges: ['BSE'], offering_type: 'IPO', has_rhp_on_file: false, never_settled: false,
    ...over,
  };
}

const deps = {
  store: { listForIpo: vi.fn().mockResolvedValue([]) },
  documents: { findByIPO: vi.fn().mockResolvedValue([]) },
};

describe('E1687 loadCandidateIpos (the backlog never starves in-window rows)', () => {
  beforeEach(() => {
    dbExecuteMock.mockReset();
    process.env.DOCUMENT_CYCLE_LISTED_CAP = '2';
  });

  it('D292: nothing is fetched or demoted for an IPO closed over one month ago; a postponed one stays', async () => {
    dbExecuteMock.mockResolvedValueOnce({ rows: [
      sqlRow('removed', { listing_date: daysAgo(34), close_date: daysAgo(40), traded_day: daysAgo(34) }),
      sqlRow('no-proof', { listing_date: daysAgo(2), close_date: daysAgo(40) }),
      sqlRow('recent', { listing_date: daysAgo(2), close_date: daysAgo(20) }),
      sqlRow('utazzo', { status: 'POSTPONED', listing_date: null, close_date: daysAgo(90) }),
    ] });
    const { candidates } = await loadCandidateIpos(deps as never);
    expect(candidates.map((c) => c.id).sort()).toEqual(['no-proof', 'recent', 'utazzo']);
  });

  const backlogRows = (n: number) =>
    Array.from({ length: n }, (_, i) => sqlRow(`backlog-${String(i).padStart(3, '0')}`, { never_settled: true, bse_ipo_no: 9000 + i }));

  it('(h) 200 backlog rows + 2 in-window LISTED rows: both in-window rows are enriched and kept, only backlog rows past the backlog bound are deferred, the backlog takes no slot', async () => {
    const inWindow = ['new-1', 'new-2'].map((id) => sqlRow(id, { listing_date: daysAgo(2), open_date: daysAgo(10), close_date: daysAgo(6) }));
    dbExecuteMock.mockResolvedValueOnce({ rows: [...inWindow, ...backlogRows(200)] });
    const out = await loadCandidateIpos(deps as never);
    expect(out.candidates.map((c) => c.id)).toEqual(['new-1', 'new-2']);
    // Only backlog rows past their own bound (200 - 4) are deferred unenriched; no in-window row is.
    expect(out.listedSkippedUnenriched).toBe(196);
    expect(out.candidates.every((c) => c.backlog !== true)).toBe(true);
  });

  it('(h) 1 in-window row + backlog: the in-window row is first, the backlog fills the other slot', async () => {
    const inWindow = sqlRow('new-1', { listing_date: daysAgo(2) });
    dbExecuteMock.mockResolvedValueOnce({ rows: [inWindow, ...backlogRows(200)] });
    const out = await loadCandidateIpos(deps as never);
    expect(out.candidates.map((c) => c.id)).toEqual(['new-1', 'backlog-000']);
    expect(out.candidates[1].backlog).toBe(true);
  });

  it('(h) nothing in window: the backlog takes both slots; a keyless or settled old row never enters', async () => {
    const keyless = sqlRow('keyless', { never_settled: true, bse_ipo_no: null, symbol: null });
    const settled = sqlRow('settled', { never_settled: false, bse_ipo_no: 1 });
    dbExecuteMock.mockResolvedValueOnce({ rows: [keyless, settled, ...backlogRows(5)] });
    const out = await loadCandidateIpos(deps as never);
    expect(out.candidates.map((c) => c.id)).toEqual(['backlog-000', 'backlog-001']);
  });

  it('(h) the backlog is enriched under its own bound: with 200 backlog rows only listedCap*2 incomplete rows are enriched', async () => {
    const calls: string[] = [];
    const local = {
      store: { listForIpo: vi.fn().mockImplementation(async (id: string) => { calls.push(id); return []; }) },
      documents: { findByIPO: vi.fn().mockResolvedValue([]) },
    };
    dbExecuteMock.mockResolvedValueOnce({ rows: backlogRows(200) });
    await loadCandidateIpos(local as never);
    expect(calls.length).toBe(4);
  });
});
