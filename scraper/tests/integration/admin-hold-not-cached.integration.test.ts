/**
 * Workflow requirement 8.6 (row W8-04): the check the scraper asks before it writes must answer from the
 * hold that exists now, whoever set or cleared it. Real database and real Redis.
 *
 *   DATABASE_URL=.../ipodhan_test REDIS_URL=redis://127.0.0.1:6379/15 \
 *     npx vitest run --config vitest.integration.config.ts tests/integration/admin-hold-not-cached.integration.test.ts
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import { writeAdminFieldValue, readAdminFieldVersion } from '../../../packages/shared/src/services/admin-field-write';

const DATABASE_URL = process.env.DATABASE_URL;
const actor = { name: 'W8-04 Admin', adminId: 'w8-04-admin' };
const TYPES = [
  { type: 'mainboard', id: '00000000-0000-4000-8000-0000000a8051', segment: 'MAINBOARD', exchanges: '["NSE","BSE"]' },
  { type: 'NSE SME', id: '00000000-0000-4000-8000-0000000a8052', segment: 'SME', exchanges: '["NSE"]' },
  { type: 'BSE SME', id: '00000000-0000-4000-8000-0000000a8053', segment: 'SME', exchanges: '["BSE"]' },
] as const;

let shared: typeof import('@ipodhan/shared');
const rows = (r: any) => (r.rows ?? r) as any[];

/** What an ordinary filing may still write, asked exactly as the filing door asks. */
const writable = async (ipoId: string, redis = shared.getRedisClient()) =>
  (await shared.filterProtectedFields(ipoId, 'ipos', { priceRangeMin: 100 }, 'DRHP', shared.db, redis)).filtered;

async function adminSave(ipoId: string) {
  const v = await readAdminFieldVersion(shared.db as never, ipoId, 'ipos', 'priceRangeMin');
  const res = await writeAdminFieldValue(shared.db as never, {
    ipoId, tableName: 'ipos', fieldName: 'priceRangeMin', value: '96',
    mode: { kind: 'typed', sourceNote: 'RHP p.12 (W8-04 test)' },
    overrideReason: 'W8-04 test value', expectedVersion: v!.version, actor, entryPoint: 'w8-04-test',
  });
  expect(res.kind, JSON.stringify(res)).toBe('OK');
}

async function cleanup() {
  for (const { id } of TYPES) {
    await shared.db.execute(sql`DELETE FROM audit_logs WHERE ipo_id = ${id}::uuid`);
    await shared.db.execute(sql`DELETE FROM ipos WHERE id = ${id}::uuid`);
    const keys = await shared.getRedisClient().keys(`protection:*${id}*`);
    if (keys.length) await shared.getRedisClient().del(...keys);
  }
}

describe.skipIf(!DATABASE_URL)('an admin hold is answered as it is now (ipodhan_test)', () => {
  beforeAll(async () => {
    shared = await import('@ipodhan/shared');
    const name = rows(await shared.db.execute(sql`SELECT current_database() AS d`))[0].d;
    if (name !== 'ipodhan_test') throw new Error(`refusing to run against ${name}`);
    await cleanup();
    for (const t of TYPES) {
      await shared.db.execute(sql`
        INSERT INTO ipos (id, company_name, slug, status, segment, offering_type, listing_exchanges, price_range_min, price_range_max)
        VALUES (${t.id}::uuid, ${`Hadley ${t.id.slice(-4)} Mills Limited`}, ${`w8-04-${t.id.slice(-4)}`}, 'UPCOMING', ${t.segment}, 'IPO',
                ${t.exchanges}, 95, 99)`);
    }
  }, 60_000);
  afterAll(async () => {
    if (shared) await cleanup();
  });

  it.each(TYPES)('$type: held right after a save and after every cached key is gone, free right after a release', async ({ id }) => {
    expect(await writable(id)).toEqual({ priceRangeMin: 100 });
    await adminSave(id);
    expect(await writable(id), 'right after the admin save').toEqual({});

    const keys = await shared.getRedisClient().keys(`protection:*${id}*`);
    if (keys.length) await shared.getRedisClient().del(...keys);
    expect(await writable(id), 'after the cached keys expired').toEqual({});

    await shared.db.execute(sql`DELETE FROM field_protection_metadata WHERE ipo_id = ${id}::uuid AND field_name = 'priceRangeMin'`);
    expect(await writable(id), 'right after the hold is released').toEqual({ priceRangeMin: 100 });
  });

  it('Redis down does not lose a hold', async () => {
    const { id } = TYPES[0];
    await adminSave(id);
    const fail = async () => {
      throw new Error('redis down');
    };
    const down = { get: fail, setex: fail, del: fail, keys: fail, zadd: fail, zremrangebyrank: fail, expire: fail } as never;
    expect(await writable(id, down)).toEqual({});
  });
});
