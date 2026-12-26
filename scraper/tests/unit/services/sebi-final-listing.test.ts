/**
 * OD-351: SEBI's final-prospectus list reopens a current listed IPO's missing prospectus.
 * The fixture is SEBI's real list, 25 Dec 2026; the nine names are IPOs production held no prospectus for.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const dbExecuteMock = vi.fn();
vi.mock('@ipodhan/shared', () => ({
  db: { execute: (...args: unknown[]) => dbExecuteMock(...args), insert: vi.fn() },
  getRedisClient: () => ({}),
  DocumentRepository: vi.fn(),
  DocumentFetchStateRepository: vi.fn(),
  IPORepository: vi.fn(),
  IpoPipelineStepsRepository: vi.fn(),
  IpoFieldPlanRepository: vi.fn(),
}));

import { parseSebiListing } from '../../../src/services/sebi-source.js';
import { iposNamedBySebiFinalList, matchSebiFinals } from '../../../src/services/sebi-final-listing.js';
import { planIpoCycle, type StateRow } from '../../../src/services/document-state-machine.js';
import { CANDIDATE_IPOS_SQL, loadCandidateIpos } from '../../../src/services/document-cycle.js';

const PAGE = fs.readFileSync(
  path.join(__dirname, '../../fixtures/documents/sebi-prospectus-listing-2026-12-25.html'),
  'utf8'
);
const ROWS = parseSebiListing(PAGE);

const NINE = [
  'APPL Containers Limited',
  'Social Worth Technologies Limited',
  'Integris Medtech Limited',
  'TMC Transformers (India) Limited',
  'Encube Ethicals Limited',
  'Monomark Engineering (India) Limited',
  'Foodlink F&B Holdings India Limited',
  'Mahanadi Coalfields Limited',
  'Crystal Crop Protection Limited',
];
const ipo = (companyName: string) => ({ id: companyName, companyName });

describe('OD-351 matchSebiFinals on the real SEBI list', () => {
  it('names all nine', () => {
    expect(matchSebiFinals(ROWS, NINE.map(ipo)).named.sort()).toEqual([...NINE].sort());
  });

  it('never names a company that is only close', () => {
    const near = [
      'Integris Medtech Solutions Limited',
      'Integris Medtek Limited',
      'Encube Ethical Limited',
      'Crystal Crop Science Limited',
      'Social Worth Technology Limited',
      'Mahanadi Coalfield Limited',
    ];
    const match = matchSebiFinals(ROWS, near.map(ipo));
    expect(match.named).toEqual([]);
    expect(match.unclear.map((u) => u.id)).toContain('Encube Ethical Limited');
  });

  it('names neither of two IPOs that share one company key', () => {
    const match = matchSebiFinals(ROWS, [ipo('Integris Medtech Limited'), { id: 'twin', companyName: 'Integris Medtech Ltd' }]);
    expect(match.named).toEqual([]);
    expect(match.unclear).toHaveLength(2);
  });
});

function deps(page: { status: number; body: string }, now = new Date('2026-12-25T03:00:00Z')) {
  const memo = new Map<string, string>();
  return {
    redis: {
      get: vi.fn(async (k: string) => memo.get(k) ?? null),
      set: vi.fn(async (k: string, v: string) => void memo.set(k, v)),
    },
    fetchPage: vi.fn(async () => page),
    logger: { info: vi.fn(), warn: vi.fn() },
    now,
  };
}
const INTEGRIS = [ipo('Integris Medtech Limited')];

describe('OD-351 one SEBI list read per data slot', () => {
  it('reads once, answers later wakes of the slot from the memo, and reads again next slot', async () => {
    const d = deps({ status: 200, body: PAGE });
    expect([...(await iposNamedBySebiFinalList(INTEGRIS, d))]).toEqual(['Integris Medtech Limited']);
    expect([...(await iposNamedBySebiFinalList(INTEGRIS, d))]).toEqual(['Integris Medtech Limited']);
    expect(d.fetchPage).toHaveBeenCalledTimes(1);
    await iposNamedBySebiFinalList(INTEGRIS, { ...d, now: new Date('2026-12-26T03:00:00Z') });
    expect(d.fetchPage).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['a failed request', { status: 503, body: '' }],
    ['a page that is not the list', { status: 200, body: '<html>maintenance</html>' }],
  ])('%s names nothing, is logged and is not repeated in the slot', async (_name, page) => {
    const d = deps(page);
    expect((await iposNamedBySebiFinalList(INTEGRIS, d)).size).toBe(0);
    expect((await iposNamedBySebiFinalList(INTEGRIS, d)).size).toBe(0);
    expect(d.fetchPage).toHaveBeenCalledTimes(1);
    expect(d.logger.warn).toHaveBeenCalled();
  });

  it('drops an IPO that no longer lacks a prospectus from the remembered answer', async () => {
    const d = deps({ status: 200, body: PAGE });
    await iposNamedBySebiFinalList(INTEGRIS, d);
    expect((await iposNamedBySebiFinalList([ipo('Held Limited')], d)).size).toBe(0);
  });

  it('asks SEBI nothing when no IPO lacks a prospectus', async () => {
    const d = deps({ status: 200, body: PAGE });
    await iposNamedBySebiFinalList([], d);
    expect(d.fetchPage).not.toHaveBeenCalled();
  });
});

// 25 Dec 2026 14:30 IST; the row was asked on 11 Dec, the day Integris listed.
const NOW = new Date('2026-12-25T09:00:00Z');
function asked(docType: StateRow['docType'], overrides: Partial<StateRow> = {}): StateRow {
  return {
    docType,
    state: 'BLOCKED_ALL',
    attempts: 5,
    nextRetryAt: null,
    blockedSinceAt: null,
    filingDate: null,
    extractorVersion: null,
    lastAttemptAt: new Date('2026-12-11T05:00:00Z'),
    attemptedAtStage: 'LISTED',
    ...overrides,
  };
}

describe('OD-351 the named IPO is asked again', () => {
  const rows = [asked('PROSPECTUS'), asked('BASIS_OF_ALLOTMENT_AD')];

  it('without the list, a row asked at LISTED stays closed', () => {
    expect(planIpoCycle({ stage: 'LISTED', rows, options: { now: NOW } }).due).not.toContain('PROSPECTUS');
  });

  it('named: the prospectus is due, and no other held row is', () => {
    const { due } = planIpoCycle({ stage: 'LISTED', rows, options: { now: NOW, sebiListsFinal: true } });
    expect(due).toContain('PROSPECTUS');
    expect(due).not.toContain('BASIS_OF_ALLOTMENT_AD');
  });

  it('named but already asked this data slot: not asked again', () => {
    const tried = [asked('PROSPECTUS', { nextRetryAt: new Date('2026-12-25T18:30:00Z') })];
    expect(planIpoCycle({ stage: 'LISTED', rows: tried, options: { now: NOW, sebiListsFinal: true } }).due).not.toContain(
      'PROSPECTUS'
    );
  });
});

describe('OD-351 candidacy', () => {
  beforeEach(() => dbExecuteMock.mockReset());

  const listedRow = (id: string, companyName: string, extra: object = {}) => ({
    id,
    company_name: companyName,
    status: 'LISTED',
    listing_date: new Date(Date.now() - 20 * 86_400_000),
    offering_type: 'IPO',
    never_settled: false,
    ...extra,
  });
  const repos = {
    store: { listForIpo: vi.fn().mockResolvedValue([]) },
    documents: { findByIPO: vi.fn().mockResolvedValue([]) },
  };

  it('admits a named IPO listed past the 10-day window, and asks only about those lacking a prospectus', async () => {
    dbExecuteMock.mockResolvedValue({
      rows: [listedRow('a', 'Integris Medtech Limited', { lacks_final: true }), listedRow('b', 'Held Limited', { lacks_final: false })],
    });
    const sebiNamed = vi.fn(async () => new Set(['a']));
    const { candidates } = await loadCandidateIpos({ ...repos, sebiNamed });
    expect(sebiNamed).toHaveBeenCalledWith([{ id: 'a', companyName: 'Integris Medtech Limited' }]);
    expect(candidates.map((c) => c.id)).toEqual(['a']);
    expect(candidates[0].precomputedPlan?.due).toContain('PROSPECTUS');
  });

  it('asks about listed IPOs of the last 30 days that hold no official prospectus', () => {
    expect(CANDIDATE_IPOS_SQL).toMatch(/i\.listing_date >= CURRENT_DATE - 30[\s\S]+dp\.type::text = 'PROSPECTUS'[\s\S]+AS lacks_final/);
  });
});
