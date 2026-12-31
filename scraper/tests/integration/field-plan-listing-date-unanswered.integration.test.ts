// Requirement 9.4: the exchange listing date is asked until it answers. The attempts cap retired a
// listing_date row after five failed reads, so an exchange outage left a website-only date for ever.
// Drives the REAL claim SQL. To run:
//   npx vitest run -c vitest.integration.config.ts tests/integration/field-plan-listing-date-unanswered.integration.test.ts
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { drizzle } from 'drizzle-orm/node-postgres';
import { sql, inArray } from 'drizzle-orm';
import * as schema from '../../../packages/shared/src/db/schema';
import { IpoFieldPlanRepository, FIELD_PLAN_RECLAIM_MAX_ATTEMPTS } from '../../../packages/shared/src/repositories/ipo-field-plan-repository';
import { NO_ANSWER_MARKER } from '../../src/services/field-plan-unsettled.js';
import { resolveTestPoolTarget } from '../helpers/db-safety-guard';
import { createUtcPool } from '../../../scripts/lib/pg-utc.mjs';

const DATABASE_URL = process.env.DATABASE_URL;
// 2027-01-12 12:00 IST.
const NOW = new Date('2027-01-12T06:30:00Z');
const LAST_SLOT = new Date('2027-01-10T06:30:00Z');

const RECENT = '00000000-0000-4000-8000-000000000941';
const OLD = '00000000-0000-4000-8000-000000000942';
const OPEN = '00000000-0000-4000-8000-000000000943';
const HELD = '00000000-0000-4000-8000-000000000944';
const EIGHTH = '00000000-0000-4000-8000-000000000945';
const IDS = [RECENT, OLD, OPEN, HELD, EIGHTH];

describe.skipIf(!DATABASE_URL)('9.4: an unanswered listing date is asked past the attempts cap', () => {
  let pool: ReturnType<typeof createUtcPool>;
  let db: ReturnType<typeof drizzle>;
  let repo: IpoFieldPlanRepository;

  const cleanup = async () => {
    await db.delete(schema.ipoFieldPlan).where(inArray(schema.ipoFieldPlan.ipoId, IDS));
    await db.delete(schema.fieldProtectionMetadata).where(inArray(schema.fieldProtectionMetadata.ipoId, IDS));
    await db.delete(schema.ipos).where(inArray(schema.ipos.id, IDS));
  };

  beforeAll(async () => {
    pool = createUtcPool({ ...resolveTestPoolTarget(), max: 4 });
    const current = (await pool.query('select current_database()')).rows[0].current_database;
    if (current !== 'ipodhan_test') throw new Error(`Refusing to run: connected to '${current}', not 'ipodhan_test'.`);
    db = drizzle(pool, { schema });
    repo = new IpoFieldPlanRepository(db as never, {} as never);
    await cleanup();
    for (const [id, slug, status, close] of [
      [RECENT, 'w94-recent', 'CLOSED', '2027-01-05'],
      [OLD, 'w94-old', 'CLOSED', '2026-12-20'],
      [OPEN, 'w94-open', 'OPEN', '2027-01-13'],
      [HELD, 'w94-held', 'LISTED', '2027-01-07'],
      [EIGHTH, 'w94-eighth-day', 'LISTED', '2027-01-04'],
    ]) {
      await db.execute(sql`INSERT INTO ipos (id, company_name, slug, category, status, open_date, close_date)
        VALUES (${id}::uuid, ${slug}, ${slug}, 'MAINBOARD', ${status}, '2026-12-14', ${close})`);
    }
    await db.execute(sql`INSERT INTO field_protection_metadata (ipo_id, table_name, field_name, is_protected)
      VALUES (${HELD}::uuid, 'ipos', 'listingDate', true)`);
  }, 60000);

  afterAll(async () => {
    await cleanup();
    await pool.end();
  }, 60000);

  beforeEach(async () => {
    await db.delete(schema.ipoFieldPlan).where(inArray(schema.ipoFieldPlan.ipoId, IDS));
  });

  async function seed(ipoId: string, over: Record<string, unknown> = {}): Promise<string> {
    const [row] = await db.insert(schema.ipoFieldPlan).values({
      ipoId,
      tableName: 'ipos',
      rowKey: '',
      fieldName: 'listing_date',
      rank1Source: 'NSE',
      state: 'CHECK_FAILED',
      attempts: FIELD_PLAN_RECLAIM_MAX_ATTEMPTS,
      cause: `rank1:NSE:CHECK_FAILED:fetch failed; ${NO_ANSWER_MARKER}`,
      lastAttemptAt: LAST_SLOT,
      manifestVersion: 1,
      ...over,
    } as never).returning({ id: schema.ipoFieldPlan.id });
    return row.id;
  }

  /** Every row the real claim query offers at `now`, each claimed once. */
  async function drain(ipoId: string, now = NOW): Promise<string[]> {
    const claimed: string[] = [];
    for (;;) {
      const row = await repo.claimNextDueField({ ipoId, now, excludeIds: claimed });
      if (!row) return claimed;
      claimed.push(row.id);
    }
  }

  it('offers the capped listing date of an IPO closed within 7 days, once per data-job slot', async () => {
    const id = await seed(RECENT);
    expect(await drain(RECENT)).toEqual([id]);
    await db.execute(sql`UPDATE ipo_field_plan SET claimed_at = NULL, last_attempt_at = ${NOW.toISOString()}::timestamptz WHERE id = ${id}::uuid`);
    expect(await drain(RECENT, new Date(NOW.getTime() + 60_000))).toEqual([]);
  });

  it('stops once the exchange has answered', async () => {
    await seed(RECENT, { state: 'SUPPLIED', cause: null });
    expect(await drain(RECENT)).toEqual([]);
    await db.delete(schema.ipoFieldPlan).where(inArray(schema.ipoFieldPlan.ipoId, [RECENT]));
    await seed(RECENT, { cause: 'rank1:NSE:CHECK_FAILED:refused (definitive)' });
    expect(await drain(RECENT)).toEqual([]);
  });

  it('stops when the 7 days end, and claims nothing before the close', async () => {
    await seed(OLD);
    await seed(EIGHTH);
    await seed(OPEN);
    expect(await drain(OLD)).toEqual([]);
    expect(await drain(EIGHTH)).toEqual([]);
    expect(await drain(OPEN)).toEqual([]);
  });

  it('claims no other field and no child row past the cap', async () => {
    await seed(RECENT, { fieldName: 'allotment_date' });
    await seed(RECENT, { tableName: 'listing_performance', fieldName: 'listing_date' });
    await seed(RECENT, { rowKey: 'k1' });
    expect(await drain(RECENT)).toEqual([]);
  });

  it('leaves an admin-held listing date alone', async () => {
    // LISTED, so the held-read leg (8.3, OPEN or CLOSED only) does not read it: any claim here would be this leg's.
    await seed(HELD);
    expect(await drain(HELD)).toEqual([]);
  });
});
