/**
 * Only IPO and FPO rows of NSE's lists may change stored IPO data (rights keep their own record). Table:
 * security type x how NSE was read (its page, its data service) x company (new, already a listed IPO),
 * through the real save path (NSE orchestrator run) on Postgres (ipodhan_test).
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import { sql, like } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { db } from '@ipodhan/shared';
import { getTestDb, cleanupTestDb } from '../test-utils/db.js';

const feed = vi.hoisted(() => ({ read: async (): Promise<unknown[]> => [] }));
vi.mock('../../src/scrapers/nse-scraper.js', () => ({
  scrapeNSEIPOs: async () => ({ ipos: await feed.read(), subscriptions: [], source: 'api' }),
}));

import { NSEScraperOrchestratorV2 } from '../../src/scrapers/nse-scraper-orchestrator-v2.js';
import { readNSEPageTables } from '../../src/scrapers/nse-page-rows.js';
import { fetchCurrentIssueList } from '../../src/scrapers/nse-api-client.js';

const PREFIX = 'Wonenserow';
const HEADERS = ['Company Name', 'Security Type', 'Issue Price', 'Issue Start Date', 'Issue End Date', 'Status'];

type Path = 'page' | 'data service';
const PATHS: Path[] = ['page', 'data service'];

function send(path: Path, name: string, type: string) {
  if (path === 'page') {
    feed.read = async () =>
      readNSEPageTables([{ headers: HEADERS, rows: [[name, type, 'Rs.500', '30-Dec-2026', '05-Jan-2027', 'Active']] }]).ipos;
    return;
  }
  const row = { companyName: name, series: type, issuePrice: 'Rs.500', issueStartDate: '30-Dec-2026', issueEndDate: '05-Jan-2027', status: 'Active' };
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify([row]), { status: 200, headers: { 'content-type': 'application/json' } }));
  feed.read = () => fetchCurrentIssueList();
}

const mine = () => db.select().from(schema.ipos).where(like(schema.ipos.companyName, `${PREFIX}%`));

async function seedListed(name: string, openDate: string, closeDate: string) {
  const [row] = await db.insert(schema.ipos).values({
    companyName: name, slug: name.toLowerCase().replace(/ limited$/, ' ltd').replace(/ /g, '-'), segment: 'MAINBOARD',
    offeringType: 'IPO', status: 'LISTED', openDate, closeDate, priceRangeMin: 90, priceRangeMax: 95, lotSize: 100,
    listingExchanges: ['NSE'],
  } as never).returning();
  return row;
}

const SKIPPED = [
  'Tender Offer', '  tender   offer ', 'Buyback', 'bUyBaCk', 'OFS', 'Offer For Sale', 'Delisting', '', 'Warrants',
  'IV',
];
const RIGHTS = ['RI', 'Rights', ' rights  issue '];
const OWN_RECORD: Array<[string, string]> = [['DEBT', 'NCD'], [' ncd ', 'NCD'], ['InvIT', 'INVITS'], ['REIT', 'REITS'], ['SM REIT', 'REITS']];
const ADMITTED_NEW = ['EQ', 'Equity', ' equity ', 'SME', 'sme', 'FPO'];
const WINDOWS = [
  { stored: 'closed four months before', openDate: '2026-09-01', closeDate: '2026-09-05' },
  { stored: "closed in 2024 (the tester's input)", openDate: '2024-03-01', closeDate: '2024-03-05' },
];

describe.skipIf(!process.env.DATABASE_URL)('NSE list rows that are not an IPO or FPO', () => {
  const cleanup = async () => { await db.execute(sql`DELETE FROM ipos`); };

  beforeAll(async () => {
    await getTestDb();
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-31T13:00:00+05:30') });
  });
  beforeEach(cleanup);
  afterAll(async () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    await cleanup();
    await cleanupTestDb();
  });

  // A data-service list holding only types we cannot read is a failed reading; a known other offering is a quiet day.
  const UNKNOWN = ['', 'Warrants', 'IV'];
  const quiet = (path: Path, type: string) => path === 'page' || !UNKNOWN.includes(type);

  const skipped = PATHS.flatMap((path) => SKIPPED.flatMap((type) => WINDOWS.map((w) => ({ path, type, ...w }))));
  it.each(skipped)('$path, type "$type", company $stored: unchanged, run not failed', async (c) => {
    const name = `${PREFIX} Holdings Limited`;
    const before = await seedListed(name, c.openDate, c.closeDate);
    send(c.path, name, c.type);
    const result = await new NSEScraperOrchestratorV2().run();
    expect(await mine()).toEqual([before]);
    expect([result.success, result.iposFailed]).toEqual([quiet(c.path, c.type), 0]);
  });

  const skippedNew = PATHS.flatMap((path) => SKIPPED.map((type) => ({ path, type })));
  it.each(skippedNew)('$path, type "$type", new company: nothing stored, run not failed', async (c) => {
    send(c.path, `${PREFIX} Fresh Limited`, c.type);
    const result = await new NSEScraperOrchestratorV2().run();
    expect(await mine()).toEqual([]);
    expect([result.success, result.iposFailed]).toEqual([quiet(c.path, c.type), 0]);
  });

  const rights = PATHS.flatMap((path) => RIGHTS.map((type) => ({ path, type })));
  it.each(rights)('$path, type "$type": own RIGHTS record, listed IPO unchanged', async (c) => {
    const name = `${PREFIX} Holdings Limited`;
    const before = await seedListed(name, '2026-09-01', '2026-09-05');
    send(c.path, name, c.type);
    await new NSEScraperOrchestratorV2().run();
    const rows = await mine();
    expect(rows.find((r) => r.id === before.id)).toEqual(before);
    expect(rows.filter((r) => r.id !== before.id).map((r) => r.offeringType)).toEqual(['RIGHTS']);
  });

  const own = PATHS.flatMap((path) => OWN_RECORD.flatMap(([type, stored]) => WINDOWS.map((w) => ({ path, type, offering: stored, ...w }))));
  it.each(own.filter((c) => c.offering === 'NCD'))('$path, type "$type", company $stored: own $offering record, listed IPO unchanged', async (c) => {
    const name = `${PREFIX} Holdings Limited`;
    const before = await seedListed(name, c.openDate, c.closeDate);
    send(c.path, name, c.type);
    await new NSEScraperOrchestratorV2().run();
    await new NSEScraperOrchestratorV2().run();
    const rows = await mine();
    expect(rows.find((r) => r.id === before.id)).toEqual(before);
    expect(rows.filter((r) => r.id !== before.id).map((r) => r.offeringType)).toEqual([c.offering]);
  });

  it.each(own)('$path, type "$type", already stored under its own type ($stored): updated, no second record', async (c) => {
    const name = `${PREFIX} Trust`;
    const [before] = await db.insert(schema.ipos).values({
      companyName: name, slug: name.toLowerCase().replace(/ /g, '-'), offeringType: c.offering, status: 'UPCOMING',
      openDate: '2026-12-30', listingExchanges: ['NSE'],
    } as never).returning();
    send(c.path, name, c.type);
    await new NSEScraperOrchestratorV2().run();
    const rows = await mine();
    expect(rows.map((r) => [r.id, r.offeringType, r.closeDate])).toEqual([[before.id, c.offering, '2027-01-05']]);
  });

  // A trust shares no name with an operating company's IPO: such a match means the trust is stored wrongly.
  it.each(own.filter((c) => c.offering !== 'NCD'))('$path, type "$type", the trust stored as an IPO ($stored): held for review, nothing written', async (c) => {
    const name = `${PREFIX} Trust`;
    const before = await seedListed(name, c.openDate, c.closeDate);
    await db.execute(sql`DELETE FROM audit_logs WHERE action_type = 'IDENTITY_HELD_FOR_REVIEW'`);
    send(c.path, name, c.type);
    await new NSEScraperOrchestratorV2().run();
    expect(await mine()).toEqual([before]);
    const holds = await db.execute(sql`SELECT count(*)::int AS n FROM audit_logs WHERE action_type = 'IDENTITY_HELD_FOR_REVIEW'`);
    expect((holds.rows[0] as { n: number }).n).toBeGreaterThan(0);
  });

  it.each(PATHS.flatMap((path) => [1, 2].map((n) => ({ path, n }))))('$path: an IPO row when only $n debt record(s) of the company exist makes a new IPO record', async ({ path, n }) => {
    const name = `${PREFIX} Holdings Limited`;
    const debt = [];
    for (let i = 0; i < n; i++) {
      const [row] = await db.insert(schema.ipos).values({
        companyName: name, slug: `wonenserow-holdings-ltd${i ? '-2026' : ''}`, offeringType: 'NCD', status: 'CLOSED',
        openDate: '2026-09-01', closeDate: '2026-09-05', listingExchanges: ['NSE'],
      } as never).returning();
      debt.push(row);
    }
    send(path, name, 'EQ');
    await new NSEScraperOrchestratorV2().run();
    const rows = await mine();
    for (const row of debt) expect(rows.find((r) => r.id === row.id)).toEqual(row);
    expect(rows.filter((r) => r.offeringType === 'IPO').map((r) => r.openDate)).toEqual(['2026-12-30']);
  });

  const admitted = PATHS.flatMap((path) => ADMITTED_NEW.map((type) => ({ path, type })));
  it.each(admitted)('$path, type "$type", new company: stored', async (c) => {
    send(c.path, `${PREFIX} Fresh Limited`, c.type);
    await new NSEScraperOrchestratorV2().run();
    const rows = await mine();
    expect(rows.map((r) => [r.offeringType, r.openDate])).toEqual([[c.type === 'FPO' ? 'FPO' : 'IPO', '2026-12-30']]);
  });
});
