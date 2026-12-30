import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import type { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { eq, inArray } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { createUtcPool } from '../../../scripts/lib/pg-utc.mjs';
import { resolveTestPoolTarget } from '../helpers/db-safety-guard';
import { asArray, type BSEDetailRow } from '../../src/scrapers/bse-api-scraper';
import { runLiveDates } from '../../src/scheduler/live-dates-status';
import { buildLiveDatesDeps, runBseCircularStep } from '../../src/scheduler/live-dates-wiring';
import { computeIpoIdentitySlug } from '../../src/services/data-persister';
import { createConsolidationService } from '../../src/services/consolidation-factory';
import { FieldSourcesRepository, getRedisClient } from '@ipodhan/shared';
import { DataConflictsRepository } from '@ipodhan/shared/repositories';

/**
 * W1-09 (requirement 1.9) on Postgres: the live dates step with its production collaborators. BSE's recorded answers
 * change a stored OPEN IPO that has left the board to POSTPONED / WITHDRAWN; an admin-held status is kept.
 */
// Production writes a source row for every saved value; the flag is read at import, so it is set first.
vi.hoisted(() => { Object.assign(process.env, { ENABLE_SOURCE_TRACKING: 'true', ENABLE_DATA_CONSOLIDATION: 'true', CONSOLIDATION_PERCENTAGE: '100' }); });
const DATABASE_URL = process.env.DATABASE_URL;
const UTAZZO = 'Utazzo Services Limited';

const CASES = [
  { ipoNo: 7794, open: '2026-06-23', name: 'Dhanwel Hybrid Seeds Limited', symbol: 'DHANWEL', status: 'POSTPONED' },
  { ipoNo: 7698, open: '2026-04-22', name: 'Leapfrog Engineering Services Limited', symbol: 'LESL', status: 'POSTPONED' },
  { ipoNo: 7799, open: '2026-06-29', name: 'Twinkle Papers Limited', symbol: 'TWINKLE', status: 'WITHDRAWN' },
] as const;

const recorded = (n: number): BSEDetailRow =>
  asArray<BSEDetailRow>(
    JSON.parse(readFileSync(new URL(`../fixtures/bse/bse-detail-${n}-recorded-2026-12-29.json`, import.meta.url), 'utf8')),
  )[0];

let pool: Pool | null = null;
let db: ReturnType<typeof drizzle> | null = null;

async function cleanup() {
  const rows = await db!.select({ id: schema.ipos.id }).from(schema.ipos).where(inArray(schema.ipos.companyName, [...CASES.map((c) => c.name), UTAZZO]));
  const ids = rows.map((r) => r.id);
  if (ids.length === 0) return;
  for (const t of [schema.ipoSourceKeys, schema.fieldSources, schema.dataConflicts, schema.fieldProtectionMetadata]) {
    await db!.delete(t).where(inArray(t.ipoId, ids));
  }
  await db!.delete(schema.ipos).where(inArray(schema.ipos.id, ids));
}

async function seedOpen(c: (typeof CASES)[number]): Promise<string> {
  const [row] = await db!.insert(schema.ipos).values({
    companyName: c.name, slug: computeIpoIdentitySlug({ companyName: c.name } as never), symbol: c.symbol,
    status: 'OPEN', offeringType: 'IPO', segment: 'SME', listingExchanges: ['BSE'], openDate: c.open, closeDate: '2026-07-02', bseIpoNo: c.ipoNo,
  } as never).returning();
  await db!.insert(schema.ipoSourceKeys).values({
    ipoId: row.id, source: 'BSE', keyType: 'BSE_IPO_NO', keyValue: String(c.ipoNo), state: 'ACTIVE',
    bindingValue: String(c.ipoNo), boundVia: 'CREATE', boundBy: 'test',
  } as never);
  return row.id;
}

/** 11:00 IST on the day the issues were to open; the BSE board no longer lists them. */
const run = (nseList: unknown[] = []) => {
  vi.stubGlobal('fetch', vi.fn(async (u: string) => {
    const no = /GetMkt_ISSUE_BBS_IPO\/w\?IPO_NO=(\d+)/.exec(String(u))?.[1];
    return new Response(JSON.stringify(no ? { IPONO_0: [recorded(Number(no))] } : {}), { status: 200 });
  }));
  return runLiveDates({ ...buildLiveDatesDeps(), fetchNseList: async () => nseList as never, fetchBseList: async () => [] }, new Date('2026-06-23T05:30:00Z'));
};

const stored = async (id: string) => (await db!.select().from(schema.ipos).where(eq(schema.ipos.id, id)))[0];

beforeAll(async () => {
  if (!DATABASE_URL) return;
  pool = createUtcPool({ ...resolveTestPoolTarget(), max: 4 }) as Pool;
  db = drizzle(pool, { schema });
});
beforeEach(async () => { if (db) await cleanup(); });
afterEach(() => { vi.unstubAllGlobals(); });
afterAll(async () => { if (db) await cleanup(); await pool?.end(); });

describe.skipIf(!DATABASE_URL)('exchange pull notice in the live dates step (W1-09)', () => {
  it.each(CASES)('$ipoNo: a stored OPEN IPO becomes $status, dates unchanged, BSE recorded as the source', async (c) => {
    const id = await seedOpen(c);
    const out = await run();
    expect(out.failures.join(" | ")).toBe("");
    expect(out.onNoList).toContain(c.name);
    const row = await stored(id);
    expect(row.status).toBe(c.status);
    expect([row.openDate, row.closeDate, row.companyName]).toEqual([c.open, '2026-07-02', c.name]);
    const prov = await db!.select().from(schema.fieldSources).where(eq(schema.fieldSources.ipoId, id));
    expect(prov.filter((p) => p.fieldName === 'status').map((p) => p.source)).toEqual(['BSE']);
  });

  // The normal opening-day path: a dual-listed mainboard row whose OPEN came from the NSE list, which ranks above BSE.
  const nseRow = (c: (typeof CASES)[number], suffix = '') => ({
    companyName: c.name + suffix, status: 'OPEN', openDate: c.open, closeDate: '2026-07-02', symbol: c.symbol,
    segment: 'MAINBOARD', listingExchange: 'NSE', offeringType: 'IPO', sourceKeys: [],
  });
  async function seedNseOpen(c: (typeof CASES)[number]): Promise<string> {
    const id = await seedOpen(c);
    await db!.update(schema.ipos).set({ segment: 'MAINBOARD', listingExchanges: ['NSE', 'BSE'] }).where(eq(schema.ipos.id, id));
    await db!.insert(schema.fieldSources).values({ ipoId: id, tableName: 'ipos', fieldName: 'status', source: 'NSE' } as never);
    return id;
  }
  const statusSource = async (id: string) =>
    (await db!.select().from(schema.fieldSources).where(eq(schema.fieldSources.ipoId, id))).filter((p) => p.fieldName === 'status').map((p) => p.source);

  it.each([CASES[0], CASES[2]])('$ipoNo: BSE states $status, the NSE list still shows it: $status, and stays so', async (c) => {
    const id = await seedNseOpen(c);
    expect((await run([nseRow(c)])).failures.join(' | ')).toBe('');
    expect((await stored(id)).status).toBe(c.status);
    expect(await statusSource(id)).toEqual(['BSE']);
    // A later ordinary job consolidating the NSE list's OPEN keeps the stated status.
    const consolidation = createConsolidationService({
      fieldSourcesRepository: new FieldSourcesRepository(db as never, getRedisClient()),
      dataConflictsRepository: new DataConflictsRepository(db as never, getRedisClient()),
    } as never);
    const later = await consolidation.consolidateIPOData({
      ipoId: id, tableName: 'ipos', source: 'NSE', confidence: 100, offeringType: 'IPO',
      incomingData: { status: 'OPEN' }, existingData: await stored(id),
    } as never);
    expect(later.fieldResults.find((r) => r.fieldName === 'status')?.finalValue).toBe(c.status);
  });

  it('an admin-held status is kept', async () => {
    const id = await seedOpen(CASES[0]);
    await db!.insert(schema.fieldProtectionMetadata).values({
      ipoId: id, tableName: 'ipos', fieldName: 'status', isProtected: true, manuallyEditedBy: 'admin',
    } as never);
    await run();
    expect((await stored(id)).status).toBe('OPEN');
  });
});

describe.skipIf(!DATABASE_URL)('a postponement BSE states only in a circular', () => {
  const circular = (name: string) => readFileSync(new URL(`../fixtures/bse-circulars/${name}`, import.meta.url));
  const url = 'https://www.bseindia.com/downloads/UploadDocs/Notices/20261224-47/20261224-47.pdf';
  const feed = `<rss><channel><item><title>Postponement of the SME IPO of Utazzo Services Pvt. Ltd</title><link>${url}</link></item></channel></rss>`;

  async function seed(over: Record<string, unknown>): Promise<string> {
    const [row] = await db!.insert(schema.ipos).values({
      companyName: UTAZZO, slug: computeIpoIdentitySlug({ companyName: UTAZZO } as never), offeringType: 'IPO',
      segment: 'SME', listingExchanges: ['BSE'], openDate: '2026-12-28', closeDate: '2026-12-30', ...over,
    } as never).returning();
    return row.id;
  }
  const wake = () => {
    vi.stubGlobal('fetch', vi.fn(async (u: string) => new Response(String(u) === url ? circular('20261224-47.pdf') : feed, { status: 200 })));
    return runBseCircularStep(new Date('2026-12-24T12:00:00Z'));
  };

  it.each([
    ['an UPCOMING BSE SME IPO', { status: 'UPCOMING' }, null],
    ['an OPEN mainboard IPO whose status came from the NSE list', { status: 'OPEN', segment: 'MAINBOARD', listingExchanges: ['NSE', 'BSE'] }, 'NSE'],
  ])('%s is left as it is and the admin is alerted (alert only)', async (_, over, heldBy) => {
    const id = await seed(over);
    if (heldBy) await db!.insert(schema.fieldSources).values({ ipoId: id, tableName: 'ipos', fieldName: 'status', source: heldBy } as never);
    const out = await wake();
    expect(out.errors).toEqual([]);
    expect(out.written).toEqual([]);
    const row = await stored(id);
    expect([row.status, row.openDate, row.closeDate]).toEqual([over.status, '2026-12-28', '2026-12-30']);
  });

  it('an admin-held status is kept', async () => {
    const id = await seedOpen(CASES[0]);
    await db!.insert(schema.fieldProtectionMetadata).values({
      ipoId: id, tableName: 'ipos', fieldName: 'status', isProtected: true, manuallyEditedBy: 'admin',
    } as never);
    await run();
    expect((await stored(id)).status).toBe('OPEN');
  });
});

describe.skipIf(!DATABASE_URL)('a postponement BSE states only in a circular', () => {
  const circular = (name: string) => readFileSync(new URL(`../fixtures/bse-circulars/${name}`, import.meta.url));
  const url = 'https://www.bseindia.com/downloads/UploadDocs/Notices/20261224-47/20261224-47.pdf';
  const feed = `<rss><channel><item><title>Postponement of the SME IPO of Utazzo Services Pvt. Ltd</title><link>${url}</link></item></channel></rss>`;

  async function seed(over: Record<string, unknown>): Promise<string> {
    const [row] = await db!.insert(schema.ipos).values({
      companyName: UTAZZO, slug: computeIpoIdentitySlug({ companyName: UTAZZO } as never), offeringType: 'IPO',
      segment: 'SME', listingExchanges: ['BSE'], openDate: '2026-12-28', closeDate: '2026-12-30', ...over,
    } as never).returning();
    return row.id;
  }
  const wake = () => {
    vi.stubGlobal('fetch', vi.fn(async (u: string) => new Response(String(u) === url ? circular('20261224-47.pdf') : feed, { status: 200 })));
    return runBseCircularStep(new Date('2026-12-24T12:00:00Z'));
  };

  it.each([
    ['an UPCOMING BSE SME IPO', { status: 'UPCOMING' }, null],
    ['an OPEN mainboard IPO whose status came from the NSE list', { status: 'OPEN', segment: 'MAINBOARD', listingExchanges: ['NSE', 'BSE'] }, 'NSE'],
  ])('%s becomes POSTPONED, dates unchanged', async (_, over, heldBy) => {
    const id = await seed(over);
    if (heldBy) await db!.insert(schema.fieldSources).values({ ipoId: id, tableName: 'ipos', fieldName: 'status', source: heldBy } as never);
    const out = await wake();
    expect(out.errors).toEqual([]);
    expect(out.written).toEqual([UTAZZO]);
    const row = await stored(id);
    expect([row.status, row.openDate, row.closeDate]).toEqual(['POSTPONED', '2026-12-28', '2026-12-30']);
    const prov = await db!.select().from(schema.fieldSources).where(eq(schema.fieldSources.ipoId, id));
    expect(prov.filter((p) => p.fieldName === 'status').map((p) => p.source)).toEqual(['BSE']);
  });

  it('an admin-held status is kept', async () => {
    const id = await seed({ status: 'UPCOMING' });
    await db!.insert(schema.fieldProtectionMetadata).values({
      ipoId: id, tableName: 'ipos', fieldName: 'status', isProtected: true, manuallyEditedBy: 'admin',
    } as never);
    await wake();
    expect((await stored(id)).status).toBe('UPCOMING');
  });
});
