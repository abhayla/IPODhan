/**
 * An NSE price band advert that arrives only as RATIOS_<SYM>.zip is read by the between-slot drain,
 * not left for the 00:00, 08:00 or 14:00 cycle.
 *
 * Class: every upcoming, open or awaiting-listing IPO with no PRICE_BAND_AD document whose NSE ratios
 * row was never read. Seen on prod 25 Dec 2026: shriram-food-industry and conceptia-technologies.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('@ipodhan/shared', () => ({ db: { execute: vi.fn() } }));
vi.mock('../../../src/services/step-ledger-recorders.js', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return { ...actual, writeSteps: vi.fn(async (_i: string, w: unknown[]) => w.length), recordLiveStep: vi.fn(async () => 1) };
});

import { drainCurrentRereads, type CurrentRereadDrainDeps } from '../../../src/services/current-reread-drain.js';
import {
  orderForRereads,
  rereadVisits,
  selectUnreadAdvertCandidates,
  type RereadCandidate,
  type UnreadAdvertRow,
} from '../../../src/services/document-cycle.js';
import {
  processPendingFilings,
  EXTRACTOR_VERSION,
  ANCHOR_DOC_TYPE,
  type AutoPersistDeps,
  type CandidateDocument,
} from '../../../src/services/filing-auto-persist.js';
import { withRatiosAdverts } from '../../../src/services/nse-ratios-advert.js';
import { documentPath } from '../../../src/services/document-store.js';

// 10:30 IST on 26 Dec 2026: no data slot is due.
const NOW = new Date('2026-12-26T05:00:00Z');
const URL = 'https://nsearchives.nseindia.com/content/ipo/RATIOS_AJPACK.zip';

const candidate = (id: string, flags: Partial<RereadCandidate> = {}): RereadCandidate => ({
  id, companyName: id, slug: id, segment: 'SME', purgeDueAt: null, ...flags,
});
const upcoming = (id: string) => candidate(id, { upcomingOrOpen: true, upcoming: true });
const open = (id: string) => candidate(id, { upcomingOrOpen: true });

function harness(rereads: RereadCandidate[], adverts: RereadCandidate[], spawnsPerReread = 1) {
  const read: string[] = [];
  const ledger = new Set<string>();
  const deps: CurrentRereadDrainDeps = {
    loadCandidates: async () => ({ candidates: rereads, skippedNoFile: 0, skippedNoFileIds: [], unknownFile: 0, unknownFileCauses: [] }),
    loadAdverts: async () => adverts,
    visits: (current) => {
      const byId = new Map(current.map((c) => [c.id, c]));
      return rereadVisits(orderForRereads(current, byId), byId);
    },
    acquireLock: async () => async () => {},
    buildPersistDeps: () => ({}) as never,
    readLedger: { load: async () => [...ledger], add: async (ids) => { ids.forEach((i) => ledger.add(i)); } },
    persist: async (ipo, persistDeps) => {
      const budget = persistDeps.spawnBudget!;
      const doc = `${ipo.id}-${budget.phase}`;
      if (persistDeps.attemptedDocumentIds!.has(doc)) return { spawned: 0 } as never;
      persistDeps.attemptedDocumentIds!.add(doc);
      read.push(`${ipo.id}:${budget.phase}`);
      const spawned = budget.phase === 'ratios-advert' ? 1 : spawnsPerReread;
      budget.remaining -= spawned;
      return { spawned, persisted: spawned, failed: 0 } as never;
    },
    now: () => NOW.getTime(),
  };
  return { deps, read };
}

describe('the drain reads a never-read NSE ratios advert', () => {
  it('reads it when nothing else is pending, and only once', async () => {
    const h = harness([], [upcoming('shriram')]);
    const first = await drainCurrentRereads(h.deps);
    const second = await drainCurrentRereads(h.deps);
    expect(h.read).toEqual(['shriram:ratios-advert']);
    expect(first).toMatchObject({ outcome: 'read', spawned: 1 });
    expect(second.spawned).toBe(0);
  });

  it('goes after every re-read of an IPO open for bidding, ahead of just listed ones', async () => {
    const h = harness([open('open-a'), candidate('listed', { justClosed: true })], [upcoming('advert')]);
    await drainCurrentRereads(h.deps);
    expect(h.read).toEqual(['open-a:rereads', 'advert:ratios-advert', 'listed:rereads']);
  });

  it('takes no slot when open IPOs fill the wake', async () => {
    const h = harness([open('a'), open('b'), open('c')], [upcoming('advert')], 2);
    await drainCurrentRereads(h.deps);
    expect(h.read).toEqual(['a:rereads', 'b:rereads', 'c:rereads']);
  });

  it('reads the advert of an open IPO before that of an upcoming one', async () => {
    const h = harness([], [upcoming('later'), open('bidding')]);
    await drainCurrentRereads(h.deps);
    expect(h.read).toEqual(['bidding:ratios-advert', 'later:ratios-advert']);
  });
});

describe('a failing advert query', () => {
  const failing = async (): Promise<RereadCandidate[]> => {
    throw new Error('Failed query', { cause: Object.assign(new Error('column d.extracted_at does not exist'), { code: '42703' }) });
  };

  it('does not stop the document re-reads, and names its cause', async () => {
    const h = harness([open('open-a')], []);
    h.deps.loadAdverts = failing;
    const out = await drainCurrentRereads(h.deps);
    expect(h.read).toEqual(['open-a:rereads']);
    expect(out).toMatchObject({ outcome: 'read', advertError: 'Failed query (42703: column d.extracted_at does not exist)' });
  });

  it('is still reported when there is nothing to re-read', async () => {
    const h = harness([], []);
    h.deps.loadAdverts = failing;
    const out = await drainCurrentRereads(h.deps);
    expect(out).toMatchObject({ outcome: 'nothing_pending', advertError: expect.stringContaining('42703') });
  });
});

const SHA = 'a'.repeat(64);
const doc = (id: string, type: string, over: Partial<CandidateDocument> = {}): CandidateDocument => ({
  id, type, sha256: SHA, extractionStatus: 'PENDING', extractedAt: null, retryCount: 0, updatedAt: null, ...over,
});
const advertDocs = (status: string, extractedAt: Date | null = null) =>
  withRatiosAdverts([
    { ...doc('ratios', 'RATIOS_BASIS_ISSUE_PRICE', { extractionStatus: status, extractedAt }), url: URL },
    { ...doc('drhp', 'DRHP'), url: null },
    { ...doc('rhp', 'RHP', { extractionStatus: 'COMPLETED', extractedAt: NOW }), url: null },
    { ...doc('anchor', ANCHOR_DOC_TYPE), url: null },
  ]) as CandidateDocument[];

async function readPhase(docs: CandidateDocument[]) {
  const paths: string[] = [];
  const deps: AutoPersistDeps = {
    loadDocuments: async () => docs,
    loadStates: async () => [],
    runExtractor: ({ pdfPath, docType }) => {
      paths.push(`${docType} ${pdfPath}`);
      return { ok: false as const, error: 'extractor exited 1: parse error' };
    },
    persistFiling: vi.fn() as never,
    persisterDeps: { protectionFilter: vi.fn() } as never,
    setDocumentExtractionState: async () => undefined,
    setFetchStateExtracted: async () => undefined,
    invalidateCaches: async () => undefined,
    fileExists: () => true,
    storeDir: '/s',
    version: EXTRACTOR_VERSION,
    skipAnchorPass: true,
    spawnBudget: { remaining: 6, phase: 'ratios-advert', finalsOnly: true },
  };
  await processPendingFilings({ id: 'ipo', companyName: 'A J Pack', slug: 'aj-pack', segment: 'MAINBOARD' }, deps);
  return paths;
}

describe('the ratios-advert phase', () => {
  it('reads only the advert, from the file stored under its row type', async () => {
    expect(await readPhase(advertDocs('NOT_EXTRACTABLE'))).toEqual([
      `PRICE_BAND_AD ${documentPath('ipo', 'RATIOS_BASIS_ISSUE_PRICE', SHA, '/s')}`,
    ]);
  });

  // W-45: only one call holding both checks that the advert and the RHP agree before either is saved.
  it.each(['PENDING', 'IN_PROGRESS'])('leaves the advert to the cycle while the RHP is unread (%s)', async (status) => {
    const docs = advertDocs('NOT_EXTRACTABLE').map((d) =>
      d.id === 'rhp' ? { ...d, extractionStatus: status, extractedAt: null } : d
    );
    expect(await readPhase(docs)).toEqual([]);
  });

  it.each([
    ['COMPLETED', NOW],
    ['FAILED', null],
    ['MANUAL_REVIEW', null],
  ])('reads nothing once the advert is %s', async (status, extractedAt) => {
    expect(await readPhase(advertDocs(status, extractedAt))).toEqual([]);
  });
});

const row = (id: string, over: Partial<UnreadAdvertRow> = {}): UnreadAdvertRow => ({
  id, companyName: id, slug: id, segment: 'SME', status: 'UPCOMING', openDate: '2026-12-28', closeDate: '2026-12-30',
  listingDate: null, url: URL, sha256: SHA, ...over,
});

describe('which IPOs have an advert waiting', () => {
  const pick = (rows: UnreadAdvertRow[], stored = true) =>
    selectUnreadAdvertCandidates(rows, { now: NOW, storeDir: '/s', hasStoredFile: (_i, type) => stored && type === 'RATIOS_BASIS_ISSUE_PRICE' });

  it('takes upcoming, open and awaiting-listing IPOs', () => {
    const out = pick([
      row('upcoming'),
      row('open', { status: 'OPEN', openDate: '2026-12-24', closeDate: '2026-12-28' }),
      row('awaiting', { status: 'CLOSED', openDate: '2026-12-21', closeDate: '2026-12-23', listingDate: '2026-12-29' }),
    ]);
    expect(out.map((c) => [c.id, c.upcomingOrOpen, c.upcoming, c.awaitingListing])).toEqual([
      ['upcoming', true, true, false],
      ['open', true, false, false],
      ['awaiting', false, false, true],
    ]);
  });

  it('leaves listed, withdrawn and long closed IPOs to the cycle', () => {
    expect(pick([
      row('listed', { status: 'LISTED', closeDate: '2026-12-18', listingDate: '2026-12-23' }),
      row('withdrawn', { status: 'WITHDRAWN' }),
      row('stale', { status: 'CLOSED', closeDate: '2026-08-01' }),
    ])).toEqual([]);
  });

  it('needs the NSE archive file, stored', () => {
    expect(pick([row('site', { url: 'https://krishna.build/assets/docs/basis-of-issue-price.pdf' })])).toEqual([]);
    expect(pick([row('nofile')], false)).toEqual([]);
  });

  it('names an IPO once when it has two ratios rows', () => {
    expect(pick([row('twice'), row('twice')])).toHaveLength(1);
  });
});
