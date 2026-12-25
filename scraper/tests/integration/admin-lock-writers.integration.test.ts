/**
 * E-filingdate-lock-overwrite / E-shareaction-lock-overwrite: the document and share-action writers
 * leave a value an admin locked. Run against a disposable database (docs/ops/prod-ops-recipes.md §7).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { eq, sql } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { DocumentRepository, ListingPerformanceRepository } from '@ipodhan/shared/repositories';


const DATABASE_URL = process.env.DATABASE_URL;
const IPO = '00000000-0000-4000-8000-0000000010c1';
const DOC = '00000000-0000-4000-8000-0000000010c2';
const noRedis = { get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async () => 0, keys: async () => [] } as never;

let pool: Pool | null = null;
let db: ReturnType<typeof drizzle<typeof schema>>;

const doc = async () => (await db.select().from(schema.documents).where(eq(schema.documents.id, DOC)))[0];
const listing = async () => (await db.select().from(schema.listingPerformance).where(eq(schema.listingPerformance.ipoId, IPO)))[0];
const lock = (tableName: string, fieldName: string) =>
  db.insert(schema.fieldProtectionMetadata).values({ ipoId: IPO, tableName, fieldName, isProtected: true } as never);

async function cleanup() {
  for (const t of [schema.fieldProtectionMetadata, schema.listingPerformance, schema.documents]) {
    await db.delete(t).where(eq(t.ipoId, IPO));
  }
  await db.delete(schema.ipos).where(eq(schema.ipos.id, IPO));
}

beforeAll(async () => {
  if (!DATABASE_URL) return;
  pool = new Pool({ connectionString: DATABASE_URL, max: 2, options: '-c timezone=UTC' });
  db = drizzle(pool, { schema });
  await cleanup();
  await db.execute(sql`INSERT INTO ipos (id, company_name, slug, category, status, open_date, close_date)
    VALUES (${IPO}::uuid, 'Lock Writers Test Ltd', 'lock-writers-test', 'SME', 'LISTED', '2026-08-26', '2026-08-28')`);
  await db.insert(schema.documents).values({ id: DOC, ipoId: IPO, type: 'RHP', title: 'RHP', url: 'https://example.invalid/lock-writers.pdf', filingDate: '2026-08-01' } as never);
  await db.insert(schema.listingPerformance).values({ ipoId: IPO, shareActionNote: 'admin note' } as never);
});

afterAll(async () => {
  if (!pool) return;
  await cleanup();
  await pool.end();
});

describe.skipIf(!DATABASE_URL)('admin-locked values survive the document and share-action writers', () => {
  it('filing date, by id and by RHP type', async () => {
    const repo = new DocumentRepository(db as never, noRedis);
    expect(await repo.setFilingDateById(IPO, DOC, 'RHP', '2026-08-02')).toBe(1);
    await lock(`documents:${DOC}`, 'filingDate');
    expect(await repo.setFilingDateById(IPO, DOC, 'RHP', '2026-08-09')).toBe(0);
    expect(await repo.setFilingDateForRhp(IPO, '2026-08-09')).toBe(0);
    expect((await doc()).filingDate).toBe('2026-08-02');
  });

  it('a locked active flag survives a rediscovery; an unlocked field still updates', async () => {
    const repo = new DocumentRepository(db as never, noRedis);
    await db.update(schema.documents).set({ isActive: false }).where(eq(schema.documents.id, DOC));
    await lock(`documents:${DOC}`, 'isActive');
    await repo.upsertDocument({ ipoId: IPO, type: 'RHP', title: 'RHP', url: 'https://example.invalid/lock-writers.pdf', partNumber: 3 } as never);
    expect(await doc()).toMatchObject({ isActive: false, partNumber: 3 });
  });

  it('a lock on either half of the share action keeps both halves', async () => {
    await lock('listing_performance', 'shareActionNote');
    const repo = new ListingPerformanceRepository(db as never, noRedis);
    expect(await repo.isShareActionHeld(IPO)).toBe(true);
    expect(await repo.writeShareAction(IPO, { exDate: '2026-09-15', note: 'bonus 1:1' })).toBe(false);
    expect(await listing()).toMatchObject({ shareActionNote: 'admin note', shareActionExDate: null });
  });

  it('a hidden IPO keeps its filing date', async () => {
    await db.execute(sql`UPDATE ipos SET hidden_at = now() WHERE id = ${IPO}::uuid`);
    const repo = new DocumentRepository(db as never, noRedis);
    expect(await repo.setFilingDateForRhp(IPO, '2026-08-09')).toBe(0);
    expect((await doc()).filingDate).toBe('2026-08-02');
  });
});
