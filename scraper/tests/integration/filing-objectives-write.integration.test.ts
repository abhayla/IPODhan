/**
 * E-objects-peers-left: the offer document's objects of the issue reach `ipos.objectives`. The filing persister
 * puts them on `upsertIPO`, whose column list left them out, so nothing was ever saved.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { drizzle } from 'drizzle-orm/node-postgres';
import { eq } from 'drizzle-orm';
import { Redis } from 'ioredis';
import * as schema from '../../../packages/shared/src/db/schema';
import { IPORepository } from '../../../packages/shared/src/repositories/ipo-repository';
import { upsertIPO } from '../../src/services/data-persister.js';
import { resolveTestPoolTarget } from '../helpers/db-safety-guard';
import { createUtcPool } from '../../../scripts/lib/pg-utc.mjs';

const ID = '7e1b0c52-0000-4000-8000-00000000b1c1';
const pool = createUtcPool({ ...resolveTestPoolTarget(), max: 4 });
const db = drizzle(pool, { schema });
const redis = new Redis(process.env.REDIS_URL || 'redis://127.0.0.1:6379');
const repo = new IPORepository(db as never, redis);
const OBJECTS = [
  { sno: 1, description: 'Funding working capital', amount: 30.5 },
  { sno: 2, description: 'General corporate purposes', amount: null },
];

const filing = (extra: Record<string, unknown>) =>
  ({ companyName: 'Objects Write Fixture Ltd', offeringType: 'IPO', segment: 'SME', status: 'OPEN', ...extra }) as never;

async function write(extra: Record<string, unknown>) {
  const [existing] = await db.select().from(schema.ipos).where(eq(schema.ipos.id, ID));
  await upsertIPO(repo, filing(extra), 'DRHP', existing as never);
  const [row] = await db.select().from(schema.ipos).where(eq(schema.ipos.id, ID));
  return row;
}

beforeEach(async () => {
  await db.delete(schema.ipos).where(eq(schema.ipos.id, ID));
  await db.insert(schema.ipos).values({
    id: ID, companyName: 'Objects Write Fixture Ltd', slug: 'objects-write-fixture-ltd', status: 'OPEN', segment: 'SME', offeringType: 'IPO',
  } as never);
});
afterAll(async () => {
  await db.delete(schema.ipos).where(eq(schema.ipos.id, ID));
  await redis.quit();
  await pool.end();
});

describe('objects of the issue from a filing', () => {
  it('saves the lines the document printed', async () => {
    expect((await write({ objectives: OBJECTS })).objectives).toEqual(OBJECTS);
  });

  it('keeps the stored lines when a later write names none', async () => {
    await write({ objectives: OBJECTS });
    expect((await write({ objectives: [] })).objectives).toEqual(OBJECTS);
    expect((await write({})).objectives).toEqual(OBJECTS);
  });
});
