// implements: E-j-sector-populated (plan reconcile on resourced closed IPOs, OD-81 event 4)
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { inArray, sql } from 'drizzle-orm';
import * as schema from '../../../packages/shared/src/db/schema';

/**
 * Proven on ipodhan_test against the REAL selection query and the REAL reconcile SQL (the planter is a
 * stand-in that inserts a `sector` row exactly as the generator's upsert would for a field the manifest
 * gained after the IPO was planted). The class: a DONE LISTED IPO with a plan but no sector row.
 */
const DATABASE_URL = process.env.DATABASE_URL;
const WITH_GAP = '00000000-0000-4000-8000-000000236101';
const COMPLETE = '00000000-0000-4000-8000-000000236102';
const ALL = [WITH_GAP, COMPLETE];
const VERSION = 'plan-reconcile-test-version';

describe.skipIf(!DATABASE_URL)('closed-IPO plan reconcile (E-j-sector-populated)', () => {
  let db: Awaited<ReturnType<typeof getTestDb>>;
  let job: typeof import('../../src/scheduler/closed-ipo-job.js');
  let rec: typeof import('../../src/scheduler/closed-ipo-plan-reconcile.js');

  async function clean() {
    await db.delete(schema.closedIpoResourcing).where(inArray(schema.closedIpoResourcing.ipoId, ALL));
    await db.delete(schema.ipoFieldPlan).where(inArray(schema.ipoFieldPlan.ipoId, ALL));
    await db.delete(schema.ipos).where(inArray(schema.ipos.id, ALL));
  }
  async function seed(id: string) {
    await db.execute(sql`
      INSERT INTO ipos (id, company_name, slug, category, segment, listing_exchanges, status, open_date, close_date, offering_type)
      VALUES (${id}::uuid, ${'Reconcile fixture ' + id.slice(-3)}, ${'plan-reconcile-' + id.slice(-3)}, 'MAINBOARD',
              'MAINBOARD', '["NSE","BSE"]'::jsonb, 'LISTED', '2025-01-01', '2025-03-10', 'IPO'::offering_type)`);
    await db.execute(sql`
      INSERT INTO closed_ipo_resourcing (ipo_id, first_attempt_at, last_attempt_at, attempts, outcome, fields_written, fields_left_empty, resourced_at_version, status_at_attempt)
      VALUES (${id}::uuid, now() - interval '2 days', now() - interval '2 days', 1, 'DONE'::closed_ipo_resourcing_outcome, 1, 0, ${VERSION}, 'LISTED')`);
    await db.execute(sql`
      INSERT INTO ipo_field_plan (ipo_id, table_name, row_key, field_name, state, manifest_version)
      VALUES (${id}::uuid, 'ipos', '', 'lot_size', 'SUPPLIED', 1)`);
  }
  const insertSector = async (id: string) => {
    await db.execute(sql`
      INSERT INTO ipo_field_plan (ipo_id, table_name, row_key, field_name, state, manifest_version)
      VALUES (${id}::uuid, 'ipos', '', 'sector', 'PENDING', 2)`);
    return { rowsGenerated: 2, inserted: 1, updated: 0 };
  };
  const pick = async (id: string) =>
    (await job.selectClosedIpoCandidates(db as never, VERSION, 100000, false)).find((c) => c.id === id);

  beforeAll(async () => {
    if (!DATABASE_URL) return;
    db = await getTestDb();
    job = await import('../../src/scheduler/closed-ipo-job.js');
    rec = await import('../../src/scheduler/closed-ipo-plan-reconcile.js');
  });
  beforeEach(async () => {
    if (!DATABASE_URL) return;
    await clean();
    await seed(WITH_GAP);
    await seed(COMPLETE);
  });
  afterAll(async () => {
    if (!DATABASE_URL) return;
    await clean();
    await cleanupTestDb();
  });

  it('stamps only the rows the pass inserted, makes that IPO due once, and leaves an unchanged IPO alone', async () => {
    expect(await pick(WITH_GAP)).toBeUndefined();
    const res = await rec.reconcileClosedIpoPlans({
      db: db as never,
      plantPlan: async (id) => (id === WITH_GAP ? insertSector(id) : { rowsGenerated: 1, inserted: 0, updated: 0 }),
    });
    expect(res).toMatchObject({ ipos: 1, inserted: 1, failed: 0 });

    const rows = (await db.execute(sql`
      SELECT ipo_id::text AS ipo_id, field_name, next_due_at FROM ipo_field_plan WHERE ipo_id IN ('00000000-0000-4000-8000-000000236101'::uuid, '00000000-0000-4000-8000-000000236102'::uuid)`)).rows as {
      ipo_id: string; field_name: string; next_due_at: Date | null;
    }[];
    expect(rows.find((r) => r.ipo_id === WITH_GAP && r.field_name === 'sector')!.next_due_at).not.toBeNull();
    expect(rows.find((r) => r.ipo_id === WITH_GAP && r.field_name === 'lot_size')!.next_due_at).toBeNull();
    expect(rows.filter((r) => r.ipo_id === COMPLETE).every((r) => r.next_due_at === null)).toBe(true);

    expect((await pick(WITH_GAP))?.answersOnly).toBe(false);
    expect(await pick(COMPLETE)).toBeUndefined();

    // The nightly job attempts the IPO: its record is later than the stamp, so it is not picked again.
    await db.execute(sql`UPDATE closed_ipo_resourcing SET last_attempt_at = now() WHERE ipo_id = ${WITH_GAP}::uuid`);
    expect(await pick(WITH_GAP)).toBeUndefined();
  });

  it('a second pass inserts nothing and stamps nothing', async () => {
    await rec.reconcileClosedIpoPlans({ db: db as never, plantPlan: async (id) => (id === WITH_GAP ? insertSector(id) : { rowsGenerated: 1, inserted: 0, updated: 0 }) });
    await db.execute(sql`UPDATE closed_ipo_resourcing SET last_attempt_at = now() WHERE ipo_id = ${WITH_GAP}::uuid`);
    const res = await rec.reconcileClosedIpoPlans({ db: db as never, plantPlan: async () => ({ rowsGenerated: 2, inserted: 0, updated: 0 }) });
    expect(res).toMatchObject({ ipos: 0, inserted: 0, failed: 0 });
    expect(await pick(WITH_GAP)).toBeUndefined();
  });
});
