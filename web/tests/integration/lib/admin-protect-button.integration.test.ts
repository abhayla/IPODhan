/**
 * E-protect-button-does-nothing (requirement 8.2): what the dynamic admin page sends must store a hold
 * the scraper's writers obey, and a press that stores nothing must not answer success. Real routes,
 * real admin writer, real repositories on ipodhan_test; only the session check is replaced.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import type { Pool } from 'pg';
import { NextRequest } from 'next/server';
import { drizzle } from 'drizzle-orm/node-postgres';
import { eq, inArray, sql } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { IPORepository, FinancialDataRepository } from '@ipodhan/shared/repositories';
import { createUtcPool } from '../../../../scripts/lib/pg-utc.mjs';

vi.mock('@/lib/middleware/admin-auth', () => {
  const admin = { adminName: 'protect-button-test', adminId: '00000000-0000-4000-9025-0000000000aa' };
  const wrap = (handler: any) => (req: unknown, ctx: unknown) => handler(req, admin, ctx);
  return { withAdminSessionAuth: wrap, withAdminAuth: wrap, getAdminIdentity: () => admin };
});
vi.mock('@/lib/auth/admin-auth', () => ({ requireAdminAuth: async () => null }));
vi.mock('@/lib/services/notification-service', () => ({ sendNotification: async () => undefined }));
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));

import { POST } from '@/app/api/admin/protection/fields/bulk/route';
import { GET } from '@/app/api/admin/dynamic/[table]/[id]/route';

const DATABASE_URL = process.env.DATABASE_URL;
const SEGMENTS = [
  { id: '00000000-0000-4000-9025-000000000001', segment: 'MAINBOARD', category: 'MAINBOARD', exchanges: ['NSE', 'BSE'] },
  { id: '00000000-0000-4000-9025-000000000002', segment: 'SME', category: 'SME', exchanges: ['NSE'] },
  { id: '00000000-0000-4000-9025-000000000003', segment: 'SME', category: 'SME', exchanges: ['BSE'] },
] as const;
const noRedis = { get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async () => 0, keys: async () => [], scan: async () => ['0', []] } as never;

describe.skipIf(!DATABASE_URL)('admin Protect button', () => {
  let pool: Pool;
  let db: ReturnType<typeof drizzle<typeof schema>>;

  async function cleanup() {
    const ids = SEGMENTS.map((s) => s.id);
    await db.delete(schema.auditLogs).where(inArray(schema.auditLogs.ipoId, ids));
    await db.delete(schema.fieldSources).where(inArray(schema.fieldSources.ipoId, ids));
    await db.delete(schema.fieldProtectionMetadata).where(inArray(schema.fieldProtectionMetadata.ipoId, ids));
    await db.delete(schema.ipos).where(inArray(schema.ipos.id, ids));
  }

  beforeAll(async () => {
    pool = createUtcPool({ connectionString: DATABASE_URL, max: 4 });
    const { rows } = await pool.query('select current_database() as d');
    if (rows[0].d !== 'ipodhan_test') throw new Error(`Refusing to run against ${rows[0].d}`);
    db = drizzle(pool, { schema });
  }, 60000);
  beforeEach(async () => {
    await cleanup();
    for (const [i, s] of SEGMENTS.entries()) {
      await db.execute(sql`INSERT INTO ipos (id, company_name, slug, offering_type, segment, category, status, sector, lot_size, listing_exchanges)
        VALUES (${s.id}::uuid, ${`Protect Probe ${i} Ltd`}, ${`protect-probe-${i}`}, 'IPO', ${s.segment}, ${s.category}, 'UPCOMING', 'Shown Sector', 100, ${JSON.stringify(s.exchanges)}::jsonb)`);
      await db.execute(sql`INSERT INTO financial_data (ipo_id, revenue_fy2024) VALUES (${s.id}::uuid, 5000)`);
    }
  }, 60000);
  afterAll(async () => {
    if (!db) return;
    await cleanup();
    await pool.end();
  }, 60000);

  /** What the page loads: the record, its version tokens and held fields. */
  async function load(table: string, id: string) {
    const res = await GET(new NextRequest(`http://test/api/admin/dynamic/${table}/${id}`), { params: Promise.resolve({ table, id }) });
    return res.json();
  }
  /** What a press of Protect sends. */
  async function press(ipoId: string, tableName: string, fieldNames: string[], versions?: Record<string, string>) {
    const res = await (POST as any)(
      new NextRequest('http://test/api/admin/protection/fields/bulk', {
        method: 'POST',
        body: JSON.stringify({ ipoId, tableName, fieldNames, versions, isProtected: true }),
      })
    );
    return { status: res.status, body: await res.json() };
  }
  const camel = (s: string) => s.replace(/_([a-z])/g, (_, l: string) => l.toUpperCase());
  const tokensFor = (record: any, names: string[]) => Object.fromEntries(names.map((n) => [n, record.versions[camel(n)]]));
  const financialsId = async (ipoId: string) =>
    (await db.select({ id: schema.financialData.id }).from(schema.financialData).where(eq(schema.financialData.ipoId, ipoId)))[0]!.id;
  const holds = async (ipoId: string) =>
    (await db.select().from(schema.fieldProtectionMetadata).where(eq(schema.fieldProtectionMetadata.ipoId, ipoId)))
      .map((h) => `${h.tableName}.${h.fieldName}`)
      .sort();

  it.each(SEGMENTS)('$segment $exchanges: one-word and multi-word holds are stored, shown again, and survive a scraper save', async ({ id }) => {
    const ipo = await load('ipos', id);
    const first = await press(id, 'ipos', ['sector', 'lot_size'], tokensFor(ipo, ['sector', 'lot_size']));
    expect(first.body.data?.refused).toEqual([]);
    expect(first.body.data.updatedCount).toBe(2);

    const finId = await financialsId(id);
    const fin = await load('financialData', finId);
    const second = await press(id, 'financialData', ['revenue_fy2024'], tokensFor(fin, ['revenue_fy2024']));
    expect(second.body.data?.refused).toEqual([]);

    expect(await holds(id)).toEqual(['financial_data.revenueFy2024', 'ipos.lotSize', 'ipos.sector']);
    expect((await load('ipos', id)).heldFields.sort()).toEqual(['lot_size', 'sector']);
    expect((await load('financialData', finId)).heldFields).toEqual(['revenue_fy2024']);

    await new IPORepository(db as never, noRedis).update(id, { lotSize: 999, sector: 'Scraped Sector' });
    await new FinancialDataRepository(db as never, noRedis).upsert({ ipoId: id, revenueFy2024: '7777' } as never);
    const [row] = await db.select().from(schema.ipos).where(eq(schema.ipos.id, id));
    const [money] = await db.select().from(schema.financialData).where(eq(schema.financialData.ipoId, id));
    expect([row!.lotSize, row!.sector, Number(money!.revenueFy2024)]).toEqual([100, 'Shown Sector', 5000]);
  });

  it('a stale token stores nothing and says the field changed', async () => {
    const id = SEGMENTS[0].id;
    const ipo = await load('ipos', id);
    await db.update(schema.ipos).set({ lotSize: 120 }).where(eq(schema.ipos.id, id));
    await db.execute(sql`INSERT INTO field_sources (ipo_id, table_name, row_key, field_name, source, updated_at) VALUES (${id}::uuid, 'ipos', '', 'lotSize', 'NSE', now())`);
    const out = await press(id, 'ipos', ['lot_size'], tokensFor(ipo, ['lot_size']));
    expect(out.status).toBe(409);
    expect(out.body.success).toBe(false);
    expect(out.body.error).toContain('lot_size: the field changed');
    expect(await holds(id)).toEqual([]);
  });

  it('no token, or a field showing nothing, is refused by name and never answered as success', async () => {
    const id = SEGMENTS[0].id;
    const none = await press(id, 'ipos', ['lot_size']);
    expect([none.status, none.body.success]).toEqual([400, false]);
    expect(none.body.error).toContain('lot_size');
    const ipo = await load('ipos', id);
    const empty = await press(id, 'ipos', ['isin'], tokensFor(ipo, ['isin']));
    expect([empty.status, empty.body.success]).toEqual([400, false]);
    expect(empty.body.error).toContain('shows no value to hold');
    expect(await holds(id)).toEqual([]);
  });

  it('partly refused: the stored one is held and the other is named', async () => {
    const id = SEGMENTS[0].id;
    const ipo = await load('ipos', id);
    const out = await press(id, 'ipos', ['lot_size', 'isin'], tokensFor(ipo, ['lot_size', 'isin']));
    expect(out.status).toBe(200);
    expect(out.body.data.refused.map((r: any) => r.fieldName)).toEqual(['isin']);
    expect(out.body.message).toContain('NOT protected: isin');
    expect(await holds(id)).toEqual(['ipos.lotSize']);
  });
});
