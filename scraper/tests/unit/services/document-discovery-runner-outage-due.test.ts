/**
 * E1688 (OD-56): drive the REAL DocumentDiscoveryRunner. A LISTED IPO whose only visit hits an outage on
 * every source (all_sources_failed -> BLOCKED_ALL) must not be locked out: attempted_at_stage stays
 * unstamped for the first two visits (one per data-job slot), the third visit stamps it.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import { join } from 'node:path';
import {
  DocumentDiscoveryRunner,
  toStateRow,
  type DiscoveryIpo,
  type HttpFetcher,
  type HttpResponse,
} from '../../../src/services/document-discovery-runner.js';
import { InMemoryDocumentFetchStateStore } from '../../../src/services/in-memory-document-fetch-state-store.js';
import { listedRowDue, nextBseUnansweredMarker } from '../../../src/services/document-state-machine.js';
import { NetworkCounter } from '../../../src/utils/network-counter.js';

const FIXTURES = join(__dirname, '../../fixtures/documents');
const fixture = (n: string) => readFileSync(join(FIXTURES, n), 'utf8');
const json = (body: string, url = 'https://x/api'): HttpResponse => ({
  status: 200,
  contentType: 'application/json',
  body: Buffer.from(body),
  url,
});
const fail = (status: number, url = 'https://x/fail'): HttpResponse => ({
  status,
  contentType: null,
  body: Buffer.alloc(0),
  url,
});

const CLEAN_EXCHANGES: Record<string, HttpResponse> = {
  IPO_HomePageDetail: json(fixture('bse-ipo-homepage.json')),
  GetMkt_ISSUE_BBS_IPO: json(fixture('bse-skyways-core.json')),
  'ipo-detail': json(fixture('nse-skyways.json')),
  'smid=10': fail(503),
};

// IST data-job slots 00:00, 08:00, 14:00.
const SLOT0 = new Date('2026-12-15T18:30:00Z');
const SLOT1 = new Date('2026-12-16T02:30:00Z');
const SLOT2 = new Date('2026-12-16T08:30:00Z');

let storeDir: string;
beforeEach(async () => {
  storeDir = await fsp.mkdtemp(join(os.tmpdir(), 'e1688-'));
});
afterEach(async () => {
  await fsp.rm(storeDir, { recursive: true, force: true });
});

function build(exchanges: Record<string, HttpResponse> = CLEAN_EXCHANGES) {
  let clock = SLOT0;
  const fetcher: HttpFetcher = async (url) => {
    for (const [needle, response] of Object.entries(exchanges)) {
      if (url.includes(needle)) return response;
    }
    return { status: 404, contentType: 'text/html', body: Buffer.from('x'), url };
  };
  const store = new InMemoryDocumentFetchStateStore();
  const runner = new DocumentDiscoveryRunner({
    fetcher,
    store,
    documents: { async upsertDocument() { return { id: 'doc-1' }; } } as never,
    counter: new NetworkCounter(),
    now: () => clock,
    storeDir,
    sleep: async () => undefined,
    extractCoverText: async () => ({ usable: true, text: 'Acme Industries Limited prospectus' }),
  });
  return { runner, store, setNow: (d: Date) => (clock = d) };
}

const ipo = (stage: DiscoveryIpo['stage']): DiscoveryIpo => ({
  id: 'ipo-e1688',
  companyName: 'Acme Industries Limited',
  symbol: 'ACME',
  segment: 'MAINBOARD',
  stage,
  bseIpoNo: 7903,
});

describe('E1688 an all_sources_failed visit does not lock a LISTED row out', () => {
  it('stays unstamped and due on visits 1 and 2, stamps LISTED on visit 3', async () => {
    const { runner, store, setNow } = build();
    const visit = async (at: Date) => {
      setNow(at);
      return runner.runIpo(ipo('LISTED'), await store.listForIpo('ipo-e1688'));
    };
    const blockedRows = async () => (await store.listForIpo('ipo-e1688')).filter((r) => r.state === 'BLOCKED_ALL');

    const first = await visit(SLOT0);
    expect(first.blocked.length).toBeGreaterThan(0); // the scenario really happened
    const r1 = await blockedRows();
    expect(r1.length).toBeGreaterThan(0);
    for (const r of r1) {
      expect(r.attemptedAtStage ?? null).toBeNull();
      expect(listedRowDue(r, null)).toBe(true);
    }

    await visit(SLOT1);
    for (const r of await blockedRows()) {
      expect(r.attemptedAtStage ?? null).toBeNull();
      expect(listedRowDue(r, null)).toBe(true);
    }

    await visit(SLOT2);
    const r3 = await blockedRows();
    expect(r3.length).toBeGreaterThan(0);
    for (const r of r3) {
      expect(r.attemptedAtStage).toBe('LISTED');
      expect(listedRowDue(r, null)).toBe(false);
    }
  }, 60_000);

  it('a row blocked at an earlier stage (older outage clock) still gets its own LISTED retries', async () => {
    const { runner, store, setNow } = build();
    const visit = async (stage: DiscoveryIpo['stage'], at: Date) => {
      setNow(at);
      return runner.runIpo(ipo(stage), await store.listForIpo('ipo-e1688'));
    };
    await visit('UPCOMING', SLOT0); // DRHP -> BLOCKED_ALL, outage clock starts at SLOT0
    await visit('UPCOMING', SLOT1);
    await visit('UPCOMING', SLOT2); // third UPCOMING visit stamps UPCOMING, not LISTED
    const drhp = async () => (await store.listForIpo('ipo-e1688')).find((r) => r.docType === 'DRHP')!;
    expect((await drhp()).attemptedAtStage).toBe('UPCOMING');

    // Listed three slots later: the old blocked_since_at is days old, yet LISTED visit 1 must not stamp.
    await visit('LISTED', new Date('2026-12-17T08:30:00Z'));
    const row = await drhp();
    expect(row.attemptedAtStage).toBe('UPCOMING');
    expect(listedRowDue(row, null)).toBe(true);
  }, 60_000);
});

/** OD-313: the reopened visit (the number arrived after a `not_on_board` visit) must survive a BSE failure. */
describe('OD-313 a failing BSE call does not use up the reopened visit', () => {
  const NOT_ON_BOARD = [{ source: 'BSE', http: 200, ms: 0, outcome: 'not_on_board' }];
  const sme: DiscoveryIpo = { ...ipo('LISTED'), segment: 'SME', listingExchanges: ['BSE'] };

  async function reopened(exchanges: Record<string, HttpResponse>) {
    const { runner, store, setNow } = build(exchanges);
    await store.ensureRow('ipo-e1688', 'RHP');
    const [seed] = await store.listForIpo('ipo-e1688');
    await store.update(seed.id, {
      state: 'BLOCKED_ALL', attemptedAtStage: 'LISTED', lastAttemptAt: new Date('2026-12-14T19:01:08Z'), lastAttempt: NOT_ON_BOARD,
    } as never);
    const rhp = async () => (await store.listForIpo('ipo-e1688')).find((r) => r.docType === 'RHP')!;
    const visit = async (at: Date) => {
      setNow(at);
      await runner.runIpo(sme, (await store.listForIpo('ipo-e1688')).map(toStateRow));
      return toStateRow(await rhp());
    };
    return { visit };
  }

  it('stays due after visits 1 and 2 with BSE down, and stops after visit 3', async () => {
    const { visit } = await reopened({ GetMkt_ISSUE_BBS_IPO: fail(503), IPO_HomePageDetail: fail(503) });
    expect(listedRowDue(await visit(SLOT0), null, true)).toBe(true);
    expect(listedRowDue(await visit(SLOT1), null, true)).toBe(true);
    expect(listedRowDue(await visit(SLOT2), null, true)).toBe(false);
  }, 60_000);

  it('stays due when BSE answers with the link but the file download fails, up to the OD-226 limit', async () => {
    const { visit } = await reopened({
      '.pdf': fail(503), '.zip': fail(503), GetMkt_ISSUE_BBS_IPO: json(fixture('bse-skyways-core.json')), 'ipo-detail': fail(503),
    });
    const first = await visit(SLOT0);
    expect(first.state).toBe('BLOCKED_ALL'); // the scenario really happened
    expect(listedRowDue(first, null, true)).toBe(true);
    expect(first.lastChainBseUnanswered).toBe(true); // what CANDIDATE_IPOS_SQL reads outside the window
    expect(listedRowDue(await visit(SLOT1), null, true)).toBe(true);
    expect(listedRowDue(await visit(SLOT2), null, true)).toBe(false);
  }, 60_000);

  it('keeps nothing once BSE has answered and the visit concluded', () => {
    const answered = [{ source: 'BSE', outcome: 'ok' }];
    for (const outcome of ['found', 'no_link'] as const) {
      expect(nextBseUnansweredMarker(NOT_ON_BOARD, answered, true, outcome)).toBeNull();
    }
    expect(nextBseUnansweredMarker(NOT_ON_BOARD, answered, true, 'chain_incomplete')).toBe('bse_unanswered: 1');
  });
});
