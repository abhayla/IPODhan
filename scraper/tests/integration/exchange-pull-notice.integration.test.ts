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
import { buildLiveDatesDeps } from '../../src/scheduler/live-dates-wiring';
import { computeIpoIdentitySlug } from '../../src/services/data-persister';

/**
 * W1-09 (requirement 1.9) on Postgres: the live dates step with its production collaborators. BSE's recorded answers
 * change a stored OPEN IPO that has left the board to POSTPONED / WITHDRAWN; an admin-held status is kept.
 */
// Production writes a source row for every saved value; the flag is read at import, so it is set first.
vi.hoisted(() => { process.env.ENABLE_SOURCE_TRACKING = 'true'; });
const DATABASE_URL = process.env.DATABASE_URL;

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
  const rows = await db!.select({ id: schema.ipos.id }).from(schema.ipos).where(inArray(schema.ipos.companyName, CASES.map((c) => c.name)));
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
const run = () => {
  vi.stubGlobal('fetch', vi.fn(async (u: string) => {
    const no = /GetMkt_ISSUE_BBS_IPO\/w\?IPO_NO=(\d+)/.exec(String(u))?.[1];
    return new Response(JSON.stringify(no ? { IPONO_0: [recorded(Number(no))] } : {}), { status: 200 });
  }));
  return runLiveDates({ ...buildLiveDatesDeps(), fetchNseList: async () => [], fetchBseList: async () => [] }, new Date('2026-06-23T05:30:00Z'));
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

  it('an admin-held status is kept', async () => {
    const id = await seedOpen(CASES[0]);
    await db!.insert(schema.fieldProtectionMetadata).values({
      ipoId: id, tableName: 'ipos', fieldName: 'status', isProtected: true, manuallyEditedBy: 'admin',
    } as never);
    await run();
    expect((await stored(id)).status).toBe('OPEN');
  });
});
