/**
 * Requirement 1.30: one day after closing, an SME IPO is put in the 09:00 digest when a category figure
 * is blank without a reason or NII still counts the market maker. Each once; nothing is changed.
 */
import { describe, it, expect, vi } from 'vitest';
import { runSmeCategoryCheck, type SmeCategoryCheckDeps, type SmeCheckIpo } from '../../../src/services/sme-category-check.js';
import { transformSmeBidDetails } from '../../../src/scrapers/nse-subscription-parser.js';
import { readFileSync } from 'node:fs';
import { buildAdminDigest, type RecordedAdminEvent } from '../../../src/services/admin-alerts.js';

vi.mock('@ipodhan/shared', () => ({ db: {}, getRedisClient: () => ({}), createFieldProtectionService: () => ({}) }));

const NOW = new Date('2026-12-30T04:00:00Z'); // 09:30 IST

const ipo = (over: Partial<SmeCheckIpo> = {}): SmeCheckIpo => ({
  ipoId: 'i1',
  slug: 'neptune',
  companyName: 'Neptune',
  status: 'CLOSED',
  closeDate: '2026-12-29',
  issueType: 'BOOK_BUILDING',
  marketMakerShares: 100,
  qibReserved: null,
  niiReserved: null,
  employeeReserved: null,
  ...over,
});

/** A right BSE SME reading: the categories add up to the issue less the market maker. */
const right = (over: Record<string, unknown> = {}) => ({
  id: 's1',
  scope: 'BSE_ONLY',
  timestamp: new Date('2026-12-29T11:30:00Z'),
  sharesOffered: 2000,
  qibSharesOffered: 600,
  qibSubscription: '1.50',
  niiSharesOffered: 400,
  niiSharesBid: 1200,
  niiSubscription: '3.00',
  retailSharesOffered: 900,
  retailSubscription: '2.00',
  employeeSharesOffered: null,
  employeeSubscription: null,
  bNIISubscription: null,
  sNIISubscription: null,
  ...over,
});

/** NII offered 500 includes the 100 of the market maker: the categories add up to the whole issue. */
const withMaker = () => right({ niiSharesOffered: 500, niiSharesBid: 1300, niiSubscription: '2.60' });

function harness(ipos: SmeCheckIpo[], reading: unknown, over: Partial<SmeCategoryCheckDeps> = {}) {
  const events: RecordedAdminEvent[] = [];
  const states = new Map<string, string>();
  const deps: SmeCategoryCheckDeps = {
    loadClosed: vi.fn(async () => ipos),
    shownReading: async () => reading as never,
    niiFromChittorgarh: async () => false,
    isLocked: async () => false,
    isHeld: async () => false,
    lastState: async (k) => states.get(k) ?? null,
    saveState: async (k, v) => void states.set(k, v),
    record: async (e) => void events.push(e),
    ...over,
  };
  return { deps, events };
}

const found = (events: RecordedAdminEvent[]) => events.map((e) => `${e.type}:${e.field}`);

describe('runSmeCategoryCheck', () => {
  it('asks only for IPOs closed one to seven days ago', async () => {
    const h = harness([], null);
    await runSmeCategoryCheck(h.deps, NOW);
    expect(h.deps.loadClosed).toHaveBeenCalledWith('2026-12-23', '2026-12-29');
  });

  it('does nothing before 09:00 IST', async () => {
    const h = harness([ipo()], withMaker());
    await runSmeCategoryCheck(h.deps, new Date('2026-12-30T03:00:00Z'));
    expect(h.events).toEqual([]);
  });

  it('stays silent on a right figure', async () => {
    const h = harness([ipo()], right());
    await runSmeCategoryCheck(h.deps, NOW);
    expect(h.events).toEqual([]);
  });

  it('reports a blank category and a market maker inside NII, each once', async () => {
    const h = harness([ipo()], { ...withMaker(), retailSubscription: null });
    await runSmeCategoryCheck(h.deps, NOW);
    await runSmeCategoryCheck(h.deps, NOW);
    expect(found(h.events)).toEqual([
      'sme-nii-market-maker:subscriptions.niiSubscription',
      'sme-category-blank:subscriptions.retailSubscription',
    ]);
  });

  it('reports the market maker inside an NSE SME NII, against the reserved NII shares', async () => {
    const h = harness([ipo({ niiReserved: 400 })], { ...withMaker(), scope: 'NSE_ONLY', bNIISubscription: '1.00', sNIISubscription: '1.00' });
    await runSmeCategoryCheck(h.deps, NOW);
    expect(found(h.events)).toEqual(['sme-nii-market-maker:subscriptions.niiSubscription']);
  });

  it('reports a category with no share counts as blank (NSE SME answer)', async () => {
    const h = harness([ipo()], right({ scope: 'NSE_ONLY', qibSharesOffered: null, qibSubscription: null, bNIISubscription: '1.00', sNIISubscription: '1.00' }));
    await runSmeCategoryCheck(h.deps, NOW);
    expect(found(h.events)).toEqual(['sme-category-blank:subscriptions.qibSubscription']);
  });

  it('reports an IPO with no reading at all once', async () => {
    const h = harness([ipo()], null);
    await runSmeCategoryCheck(h.deps, NOW);
    await runSmeCategoryCheck(h.deps, NOW);
    expect(found(h.events)).toEqual(['sme-category-blank:subscriptions.totalSubscription']);
  });

  it('a category the issue does not have is a blank with a reason', async () => {
    const noQib = right({ qibSharesOffered: null, qibSubscription: null, sharesOffered: 1400 });
    for (const over of [{ issueType: 'FIXED_PRICE' }, { qibReserved: 0 }]) {
      const h = harness([ipo(over)], noQib);
      await runSmeCategoryCheck(h.deps, NOW);
      expect(found(h.events)).toEqual([]);
    }
  });

  it('expects the employee figure only when shares are reserved for employees', async () => {
    const h = harness([ipo({ employeeReserved: 50 })], right());
    await runSmeCategoryCheck(h.deps, NOW);
    expect(found(h.events)).toEqual(['sme-category-blank:subscriptions.employeeSubscription']);
  });

  it('a hold on one category does not hide an NII that still counts the market maker', async () => {
    const h = harness([ipo()], right({ ...withMaker(), qibSubscription: null }), {
      isHeld: async (_id, column) => column === 'qibSubscription',
    });
    await runSmeCategoryCheck(h.deps, NOW);
    expect(found(h.events)).toEqual(['sme-nii-market-maker:subscriptions.niiSubscription']);
  });

  it('reports blank bNII and sNII on a saved NSE SME answer, which states their bids but no multiple', async () => {
    const saved = JSON.parse(readFileSync(new URL('../../fixtures/nse/ipo-detail-GREENASIA.live-2026-10-03.json', import.meta.url), 'utf8'));
    const read = transformSmeBidDetails(saved, 'GREENASIA', 'Green Asia')!;
    expect(Number(read.sNiiSharesBid)).toBeGreaterThan(0);
    const h = harness([ipo({ marketMakerShares: null })], { ...read, id: 's1', scope: 'NSE_ONLY', timestamp: NOW });
    await runSmeCategoryCheck(h.deps, NOW);
    expect(found(h.events)).toEqual(expect.arrayContaining([
      'sme-category-blank:subscriptions.bNIISubscription',
      'sme-category-blank:subscriptions.sNIISubscription',
    ]));
  });

  it('a fixed price NSE SME issue has no bNII or sNII to report', async () => {
    const h = harness([ipo({ issueType: 'FIXED_PRICE' })], right({ scope: 'NSE_ONLY', qibSharesOffered: 0, qibSubscription: null }));
    await runSmeCategoryCheck(h.deps, NOW);
    expect(h.events).toEqual([]);
  });

  it('says why when it could not finish, for the digest', async () => {
    const down = harness([], null, { loadClosed: async () => { throw new Error('db down'); } });
    expect(await runSmeCategoryCheck(down.deps, NOW)).toContain('db down');
    const one = harness([ipo()], null, { shownReading: async () => { throw new Error('read failed'); } });
    expect(await runSmeCategoryCheck(one.deps, NOW)).toContain('neptune: read failed');
    expect(await runSmeCategoryCheck(harness([ipo()], right()).deps, NOW)).toBeNull();
  });

  it('leaves an IPO an admin holds alone', async () => {
    const h = harness([ipo()], null, { isLocked: async () => true });
    await runSmeCategoryCheck(h.deps, NOW);
    expect(h.events).toEqual([]);
  });

  it('does not judge an NII Chittorgarh filled, which already leaves the market maker out', async () => {
    const h = harness([ipo()], withMaker(), { niiFromChittorgarh: async () => true });
    await runSmeCategoryCheck(h.deps, NOW);
    expect(h.events).toEqual([]);
  });

  it('never throws, goes on with the next IPO, and retries a report that was not recorded', async () => {
    const events: RecordedAdminEvent[] = [];
    let down = true;
    const h = harness([ipo(), ipo({ ipoId: 'i2', slug: 'apar' })], withMaker(), {
      record: async (e) => {
        if (down && e.slug === 'neptune') throw new Error('redis down');
        events.push(e);
      },
    });
    await expect(runSmeCategoryCheck(h.deps, NOW)).resolves.toContain('redis down');
    down = false;
    await runSmeCategoryCheck(h.deps, NOW);
    expect(events.map((e) => e.slug)).toEqual(['apar', 'neptune']);
    const broken = harness([], null, { loadClosed: async () => { throw new Error('db down'); } });
    await expect(runSmeCategoryCheck(broken.deps, NOW)).resolves.toContain('db down');
  });

  it('lists a BSE SME NII the write rules left blank in its own group, apart from blanks and wrong figures', async () => {
    const h = harness([ipo()], right({ niiSubscription: null, niiSharesOffered: null, niiSharesBid: null }));
    await runSmeCategoryCheck(h.deps, NOW);
    expect(found(h.events)).toEqual(['sme-category-not-proven:subscriptions.niiSubscription']);
    const { body } = buildAdminDigest([], h.events, { env: 'staging', day: '2026-12-30' });
    expect(body).toContain('Category blank on purpose, not proven (subscriptions.niiSubscription)');
  });

  it('reports a category again only when its state changes', async () => {
    let reading: Record<string, unknown> = right({ retailSubscription: null });
    const h = harness([ipo()], null, { shownReading: async () => reading as never });
    const later = (day: number) => new Date(NOW.getTime() + day * 86_400_000);
    await runSmeCategoryCheck(h.deps, NOW);
    await runSmeCategoryCheck(h.deps, later(1));
    reading = right();
    await runSmeCategoryCheck(h.deps, later(2));
    reading = right({ retailSubscription: null });
    await runSmeCategoryCheck(h.deps, later(3));
    reading = withMaker();
    await runSmeCategoryCheck(h.deps, later(4));
    expect(found(h.events)).toEqual([
      'sme-category-blank:subscriptions.retailSubscription',
      'sme-category-blank:subscriptions.retailSubscription',
      'sme-nii-market-maker:subscriptions.niiSubscription',
    ]);
  });

  it('shows both findings in the digest in plain words', async () => {
    const h = harness([ipo()], { ...withMaker(), retailSubscription: null });
    await runSmeCategoryCheck(h.deps, NOW);
    const { body } = buildAdminDigest([], h.events, { env: 'staging', day: '2026-12-30' });
    expect(body).toContain('Category subscription blank with no reason (subscriptions.retailSubscription)');
    expect(body).toContain("NII still counts the market maker's shares (subscriptions.niiSubscription)");
  });
});
