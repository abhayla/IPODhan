/**
 * Requirement 1.30: one day after closing, an SME IPO is put in the 09:00 digest when a category figure
 * is blank without a reason or NII still counts the market maker. Each once; nothing is changed.
 */
import { describe, it, expect, vi } from 'vitest';
import { runSmeCategoryCheck, type SmeCategoryCheckDeps, type SmeCheckIpo } from '../../../src/services/sme-category-check.js';
import { transformSmeBidDetails } from '../../../src/scrapers/nse-subscription-parser.js';
import { readFileSync } from 'node:fs';
import { ADMIN_EVENT_LABELS, DIGEST_MAX_CHARS, runAdminDigest, type AdminEventType, type QueueCountRow } from '../../../src/services/admin-alerts.js';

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
  const states = new Map<string, string>();
  const deps: SmeCategoryCheckDeps = {
    loadClosed: vi.fn(async () => ipos),
    shownReading: async () => reading as never,
    niiFromChittorgarh: async () => false,
    isLocked: async () => false,
    isHeld: async () => false,
    lastState: async (k) => states.get(k) ?? null,
    saveState: async (k, v) => void states.set(k, v),
    ...over,
  };
  return { deps, states, events: [] as string[] };
}

/** The 09:00 digest of `day`, with the real check behind its SME part. */
async function digest(deps: SmeCategoryCheckDeps, counts: QueueCountRow[] = [], day = 30, accepted = true) {
  let body = '';
  await runAdminDigest({
    now: new Date(Date.UTC(2026, 11, day, 4, 0)),
    env: 'test',
    isClaimed: async () => false,
    claim: async () => {},
    send: async (_severity, _title, opts) => {
      body = opts.body ?? '';
      return accepted ? { sent: true } : { sent: false, reason: 'Notifier returned HTTP 503' };
    },
    loadQueueCounts: async () => counts,
    loadEvents: async () => [],
    loadSmePart: (now) => runSmeCategoryCheck(deps, now),
  });
  return body;
}

/** `type:column` for every finding named on a digest line. */
const found = (line: string): string[] =>
  Object.entries(ADMIN_EVENT_LABELS as Record<AdminEventType, string>).flatMap(([type, label]) =>
    line.split(label + ' (').slice(1).map((rest) => ({ type, column: rest.slice(0, rest.indexOf(')')), at: line.length - rest.length }))
  )
    .sort((a, b) => a.at - b.at)
    .map((f) => `${f.type}:${f.column}`);

/** One check whose findings were all in an accepted message. */
async function run(h: { deps: SmeCategoryCheckDeps; events: string[] }, now = NOW) {
  const part = await runSmeCategoryCheck(h.deps, now);
  for (const entry of part?.entries ?? []) {
    h.events.push(...found(entry.line));
    await entry.accepted();
  }
  return part;
}

const queue = (n: number, status: string, prefix: string): QueueCountRow[] =>
  Array.from({ length: n }, (_, i) => ({
    ipoId: `${prefix}${i}`,
    slug: `${prefix}-${i}`,
    companyName: `${prefix} company ${i}`,
    status,
    nearest: '2026-12-31',
    disagreements: 0,
    missing: 1,
  }));

const planted = (n: number, status = 'CLOSED'): SmeCheckIpo[] =>
  Array.from({ length: n }, (_, i) => ipo({ ipoId: `p${i}`, slug: `planted-${i}`, companyName: `Planted ${i}`, status }));

const listedIn = (body: string): string[] => [...body.matchAll(/^- (Planted \d+) \(/gm)].map((m) => m[1]!);

describe('runSmeCategoryCheck', () => {
  it('asks only for IPOs closed one to seven days ago', async () => {
    const h = harness([], null);
    await run(h);
    expect(h.deps.loadClosed).toHaveBeenCalledWith('2026-12-23', '2026-12-29');
  });

  it('does nothing before 09:00 IST', async () => {
    const h = harness([ipo()], withMaker());
    await runSmeCategoryCheck(h.deps, new Date('2026-12-30T03:00:00Z'));
    expect(h.events).toEqual([]);
  });

  it('stays silent on a right figure', async () => {
    const h = harness([ipo()], right());
    await run(h);
    expect(h.events).toEqual([]);
  });

  it('reports a blank category and a market maker inside NII, each once', async () => {
    const h = harness([ipo()], { ...withMaker(), retailSubscription: null });
    await run(h);
    await run(h);
    expect(h.events).toEqual([
      'sme-nii-market-maker:niiSubscription',
      'sme-category-blank:retailSubscription',
    ]);
  });

  it('reports the market maker inside an NSE SME NII, against the reserved NII shares', async () => {
    const h = harness([ipo({ niiReserved: 400 })], { ...withMaker(), scope: 'NSE_ONLY', bNIISubscription: '1.00', sNIISubscription: '1.00' });
    await run(h);
    expect(h.events).toEqual(['sme-nii-market-maker:niiSubscription']);
  });

  it('reports a category with no share counts as blank (NSE SME answer)', async () => {
    const h = harness([ipo()], right({ scope: 'NSE_ONLY', qibSharesOffered: null, qibSubscription: null, bNIISubscription: '1.00', sNIISubscription: '1.00' }));
    await run(h);
    expect(h.events).toEqual(['sme-category-blank:qibSubscription']);
  });

  it('reports an IPO with no reading at all once', async () => {
    const h = harness([ipo()], null);
    await run(h);
    await run(h);
    expect(h.events).toEqual(['sme-category-blank:totalSubscription']);
  });

  it('a category the issue does not have is a blank with a reason', async () => {
    const noQib = right({ qibSharesOffered: null, qibSubscription: null, sharesOffered: 1400 });
    for (const over of [{ issueType: 'FIXED_PRICE' }, { qibReserved: 0 }]) {
      const h = harness([ipo(over)], noQib);
      await run(h);
      expect(h.events).toEqual([]);
    }
  });

  it('expects the employee figure only when shares are reserved for employees', async () => {
    const h = harness([ipo({ employeeReserved: 50 })], right());
    await run(h);
    expect(h.events).toEqual(['sme-category-blank:employeeSubscription']);
  });

  it('a hold on one category does not hide an NII that still counts the market maker', async () => {
    const h = harness([ipo()], right({ ...withMaker(), qibSubscription: null }), {
      isHeld: async (_id, column) => column === 'qibSubscription',
    });
    await run(h);
    expect(h.events).toEqual(['sme-nii-market-maker:niiSubscription']);
  });

  it('reports blank bNII and sNII on a saved NSE SME answer, which states their bids but no multiple', async () => {
    const saved = JSON.parse(readFileSync(new URL('../../fixtures/nse/ipo-detail-GREENASIA.live-2026-10-03.json', import.meta.url), 'utf8'));
    const read = transformSmeBidDetails(saved, 'GREENASIA', 'Green Asia')!;
    expect(Number(read.sNiiSharesBid)).toBeGreaterThan(0);
    const h = harness([ipo({ marketMakerShares: null })], { ...read, id: 's1', scope: 'NSE_ONLY', timestamp: NOW });
    await run(h);
    expect(h.events).toEqual(expect.arrayContaining([
      'sme-category-blank:bNIISubscription',
      'sme-category-blank:sNIISubscription',
    ]));
  });

  it('a fixed price NSE SME issue has no bNII or sNII to report', async () => {
    const h = harness([ipo({ issueType: 'FIXED_PRICE' })], right({ scope: 'NSE_ONLY', qibSharesOffered: 0, qibSubscription: null }));
    await run(h);
    expect(h.events).toEqual([]);
  });

  it('says why when it could not finish, for the digest', async () => {
    const down = harness([], null, { loadClosed: async () => { throw new Error('db down'); } });
    expect((await run(down))?.failure).toContain('db down');
    const one = harness([ipo()], null, { shownReading: async () => { throw new Error('read failed'); } });
    expect((await run(one))?.failure).toContain('neptune: read failed');
    expect((await run(harness([ipo()], right())))?.failure).toBeNull();
  });

  it('keeps the line for a check that cannot finish short and free of SQL', async () => {
    const query = 'Failed query: SELECT i.id::text AS "ipoId", i.slug FROM ipos i WHERE i.segment::text = $1\nparams: SME';
    for (const cause of [{ message: `relation "ipos" does not exist ${'x'.repeat(400)}` }, undefined]) {
      const error = Object.assign(new Error(query), { cause });
      const h = harness([], null, { loadClosed: async () => { throw error; } });
      const body = await digest(h.deps);
      const line = body.split('\n').find((l) => l.includes('did not finish'))!;
      expect(line).not.toMatch(/SELECT|params/);
      expect(line.length).toBeLessThan(230);
      expect(line).toContain(cause ? 'relation "ipos" does not exist' : 'a database query failed');
    }
  });

  it('leaves an IPO an admin holds alone', async () => {
    const h = harness([ipo()], null, { isLocked: async () => true });
    await run(h);
    expect(h.events).toEqual([]);
  });

  it('does not judge an NII Chittorgarh filled, which already leaves the market maker out', async () => {
    const h = harness([ipo()], withMaker(), { niiFromChittorgarh: async () => true });
    await run(h);
    expect(h.events).toEqual([]);
  });

  it('never throws, goes on with the next IPO, and retries one it could not check', async () => {
    let down = true;
    const h = harness([ipo(), ipo({ ipoId: 'i2', slug: 'apar', companyName: 'Apar' })], withMaker(), {
      shownReading: async (id) => {
        if (down && id === 'i1') throw new Error('redis down');
        return withMaker() as never;
      },
    });
    const first = await run(h);
    expect(first?.failure).toContain('redis down');
    expect(first?.entries.map((e) => e.line.split(' (')[0])).toEqual(['- Apar']);
    down = false;
    expect((await run(h))?.entries.map((e) => e.line.split(' (')[0])).toEqual(['- Neptune']);
  });

  it('lists a BSE SME NII the write rules left blank in its own group, apart from blanks and wrong figures', async () => {
    const h = harness([ipo()], right({ niiSubscription: null, niiSharesOffered: null, niiSharesBid: null }));
    await run(h);
    expect(h.events).toEqual(['sme-category-not-proven:niiSubscription']);
  });

  it('reports a category again only when its state changes', async () => {
    let reading: Record<string, unknown> = right({ retailSubscription: null });
    const h = harness([ipo()], null, { shownReading: async () => reading as never });
    const later = (day: number) => new Date(NOW.getTime() + day * 86_400_000);
    await run(h);
    await run(h, later(1));
    reading = right();
    await run(h, later(2));
    reading = right({ retailSubscription: null });
    await run(h, later(3));
    reading = withMaker();
    await run(h, later(4));
    expect(h.events).toEqual([
      'sme-category-blank:retailSubscription',
      'sme-category-blank:retailSubscription',
      'sme-nii-market-maker:niiSubscription',
    ]);
  });

  it('shows both findings in the digest in plain words', async () => {
    const h = harness([ipo()], { ...withMaker(), retailSubscription: null });
    const body = await digest(h.deps);
    expect(body).toContain('Category subscription blank with no reason (retailSubscription)');
    expect(body).toContain("NII still counts the market maker's shares (niiSubscription)");
    expect(body).toContain('/neptune');
  });
});

describe('SME findings in the 09:00 digest (none is lost)', () => {
  const names = (n: number) => Array.from({ length: n }, (_, i) => `Planted ${i}`);

  it('lists every finding when more than 25 other IPOs need attention, once', async () => {
    const h = harness(planted(9), null);
    const others = queue(30, 'OPEN', 'open');
    const first = await digest(h.deps, others);
    expect(listedIn(first).sort()).toEqual(names(9).sort());
    expect(first).toContain('... and 5 more IPO(s)');
    expect(listedIn(await digest(h.deps, others, 31))).toEqual([]);
  });

  it('lists the finding on a listed SME IPO that ranks behind 8 open and 20 listed IPOs', async () => {
    const h = harness(planted(1, 'LISTED'), null);
    const body = await digest(h.deps, [...queue(8, 'OPEN', 'open'), ...queue(20, 'LISTED', 'listed')]);
    expect(listedIn(body)).toEqual(['Planted 0']);
  });

  it('brings a finding again the next day when the message was not accepted', async () => {
    const h = harness(planted(2), null);
    await digest(h.deps, [], 30, false);
    expect(listedIn(await digest(h.deps, [], 31)).sort()).toEqual(names(2).sort());
  });

  it('keeps the message within the channel limit and brings what was cut the next day', async () => {
    const h = harness(planted(60), null);
    const others = queue(30, 'OPEN', 'open');
    const seen: string[] = [];
    for (const day of [30, 31, 32, 33, 34, 35]) {
      const body = await digest(h.deps, others, day);
      // With SME findings on it, the whole message (title included, about 100 characters) fits.
      if (listedIn(body).length) expect(body.length).toBeLessThanOrEqual(DIGEST_MAX_CHARS - 100);
      seen.push(...listedIn(body));
    }
    expect(seen.sort()).toEqual(names(60).sort());
  });

  it('holds the longest 09:00 message under the channel limit and saves only the findings on it', async () => {
    const long = (prefix: string, i: number) => `${prefix} ${i} ${'Very Long Company Name Industries '.repeat(3)}Limited`;
    const ipos = Array.from({ length: 80 }, (_, i) =>
      ipo({ ipoId: `p${i}`, slug: `planted-${'long-slug-'.repeat(6)}${i}`, companyName: long('Planted', i), employeeReserved: 5 }));
    // Every category blank, and the check failing on one IPO, so the SME part is as long as it gets.
    const blank = right({ scope: 'NSE_ONLY', qibSubscription: null, niiSubscription: null, retailSubscription: null });
    const h = harness(ipos, blank, {
      shownReading: async (id) => {
        if (id === 'p0') throw new Error('x'.repeat(900));
        return blank as never;
      },
    });
    const others = queue(200, 'OPEN', `open-${'long-slug-'.repeat(6)}`).map((c, i) => ({ ...c, companyName: long('Open', i), disagreements: 999 }));
    let title = '';
    let body = '';
    await runAdminDigest({
      now: NOW,
      env: 'staging',
      isClaimed: async () => false,
      claim: async () => {},
      send: async (_severity, t, opts) => {
        title = t;
        body = opts.body ?? '';
        return { sent: true };
      },
      loadQueueCounts: async () => others,
      loadEvents: async () => [],
      lastSentAt: async () => new Date(NOW.getTime() - 86_400_000),
      loadJobFailureLines: async () => Array.from({ length: 8 }, (_, i) => `- Job number ${i} failed 99 times: ${'y'.repeat(180)}`),
      loadSmePart: (now) => runSmeCategoryCheck(h.deps, now),
    });
    expect(`${title}\n${body}`.length).toBeLessThanOrEqual(DIGEST_MAX_CHARS);
    const listed = body.split('\n').filter((l) => l.startsWith('- Planted '));
    expect(listed.length).toBeGreaterThan(0);
    const saved = new Set([...h.states].filter(([, v]) => v).map(([k]) => k.split(':')[1]!));
    expect(saved.size).toBe(listed.length);
    for (const id of saved) expect(listed.some((l) => l.includes(`/${ipos[Number(id.slice(1))]!.slug}`))).toBe(true);
  });
});

describe('a figure shown with the market maker note (requirement 1.31)', () => {
  const nse = { ...right(), scope: 'NSE_ONLY', niiSharesOffered: null, niiSubscription: null, bNiiSharesBid: 900, sNiiSharesBid: 300 };
  it('is not flagged; the same blank NII without the note still is', async () => {
    const marked = harness([ipo()], { ...nse, niiMayIncludeMarketMaker: true });
    await run(marked);
    expect(marked.events).not.toContain('sme-category-blank:niiSubscription');
    expect(marked.events).not.toContain('sme-category-blank:bNIISubscription');
    const bare = harness([ipo()], { ...nse, niiSharesBid: null, bNiiSharesBid: null });
    await run(bare);
    expect(bare.events).toContain('sme-category-blank:niiSubscription');
  });
});
