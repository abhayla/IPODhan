// implements: R-294, OD-245 (reader-change re-pick), E-timeline-reread-stage-gate
// The class: a LISTED IPO outside the data job's live window whose refund/credit plan rows the OLD reader settled
// EXHAUSTED. The data job's PASS 3 never walks it, so the claim's reader_changed leg is never reached unless the closed-IPO
// job re-picks the IPO. REAL selection query on ipodhan_test. DATABASE_URL unset = "no tests", exit 0: read the COUNT.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { sql } from 'drizzle-orm';

const DATABASE_URL = process.env.DATABASE_URL;
const IPO = '00000000-0000-4000-8000-0000000fd245';
const VERSION = 'reader-change-test-version';
const DAY = 86_400_000;
const iso = (agoMs: number) => new Date(Date.now() - agoMs).toISOString();
const MAP = { 'ipo_details.initiation_of_refunds_date': new Date(Date.now() - DAY).toISOString() };

describe.skipIf(!DATABASE_URL)('OD-245: a reader change makes an IPO with exhausted rows due for the closed-IPO job (ipodhan_test)', () => {
  let db: Awaited<ReturnType<typeof getTestDb>>;
  let job: typeof import('../../src/scheduler/closed-ipo-job.js');

  async function clean() {
    await db.execute(sql`DELETE FROM closed_ipo_resourcing WHERE ipo_id = ${IPO}::uuid`);
    await db.execute(sql`DELETE FROM ipo_field_plan WHERE ipo_id = ${IPO}::uuid`);
    await db.execute(sql`DELETE FROM ipos WHERE id = ${IPO}::uuid`);
  }
  /** Job last attempted `jobAgoMs` ago (DONE, same version); the plan row `rowAgoMs` ago. */
  async function seed(opts: { state?: string; field?: string; jobAgoMs: number; rowAgoMs: number }) {
    await db.execute(sql`
      INSERT INTO ipos (id, company_name, slug, segment, listing_exchanges, status, open_date, close_date, listing_date, offering_type)
      VALUES (${IPO}::uuid, 'Od245 Testco', 'zzq-od245-testco', 'MAINBOARD', '["NSE","BSE"]'::jsonb,
              'LISTED', '2025-01-01', '2025-01-05', '2025-01-10', 'IPO'::offering_type)`);
    await db.execute(sql`
      INSERT INTO closed_ipo_resourcing (ipo_id, first_attempt_at, last_attempt_at, attempts, outcome, fields_written, fields_left_empty, resourced_at_version, status_at_attempt)
      VALUES (${IPO}::uuid, ${iso(9 * DAY)}::timestamptz, ${iso(opts.jobAgoMs)}::timestamptz, 1, 'DONE'::closed_ipo_resourcing_outcome, 1, 0, ${VERSION}, 'LISTED')`);
    await db.execute(sql`
      INSERT INTO ipo_field_plan (ipo_id, table_name, row_key, field_name, rank1_source, state, manifest_version, last_attempt_at)
      VALUES (${IPO}::uuid, 'ipo_details', '', ${opts.field ?? 'initiation_of_refunds_date'}, 'CHITTORGARH', ${opts.state ?? 'EXHAUSTED'}::field_plan_state, 2, ${iso(opts.rowAgoMs)}::timestamp)`);
  }
  const picked = async (map: Record<string, string> = MAP) =>
    (await job.selectClosedIpoCandidates(db as never, VERSION, 100000, false, map)).find((c) => c.id === IPO);

  beforeAll(async () => {
    db = await getTestDb();
    job = await import('../../src/scheduler/closed-ipo-job.js');
  }, 60000);
  afterAll(async () => { if (db) await clean(); await cleanupTestDb(); }, 60000);
  beforeEach(async () => { await clean(); });

  it('picks the IPO (a walk, not answers-only) when the job and the EXHAUSTED row were last attempted before the reader change', async () => {
    await seed({ jobAgoMs: 3 * DAY, rowAgoMs: 3 * DAY });
    const row = await picked();
    expect(row).toBeDefined();
    expect(row!.answersOnly).toBe(false);
  }, 60000);

  it('does not pick it once the job attempted the IPO after the reader change (once per change)', async () => {
    await seed({ jobAgoMs: DAY / 2, rowAgoMs: 3 * DAY });
    expect(await picked()).toBeUndefined();
  }, 60000);

  it('does not pick it when the row was last attempted after the reader change', async () => {
    await seed({ jobAgoMs: 3 * DAY, rowAgoMs: DAY / 2 });
    expect(await picked()).toBeUndefined();
  }, 60000);

  it('does not pick it for a field with no recorded reader change, or a SUPPLIED row', async () => {
    await seed({ jobAgoMs: 3 * DAY, rowAgoMs: 3 * DAY, field: 'face_value' });
    expect(await picked()).toBeUndefined();
    await clean();
    await seed({ jobAgoMs: 3 * DAY, rowAgoMs: 3 * DAY, state: 'SUPPLIED' });
    expect(await picked()).toBeUndefined();
  }, 60000);

  it('reader lane: carries an IPO the capped main query leaves out, and drops it once the row is re-asked', async () => {
    await seed({ jobAgoMs: 3 * DAY, rowAgoMs: 3 * DAY });
    const lane = await import('../../src/scheduler/closed-ipo-reader-lane.js');
    const ids = async () => (await lane.selectReaderChangePicks(db as never, 100000, MAP)).map((c) => c.id);
    expect(await ids()).toContain(IPO);
    expect((await job.selectClosedIpoCandidates(db as never, VERSION, 0, false, MAP)).length).toBe(0);
    await db.execute(sql`UPDATE ipo_field_plan SET last_attempt_at = now() WHERE ipo_id = ${IPO}::uuid`);
    expect(await ids()).not.toContain(IPO);
  }, 60000);

  it('reader lane: once per change, the job attempting the IPO after the instant ends the pick even if the row was not re-asked', async () => {
    await seed({ jobAgoMs: DAY / 2, rowAgoMs: 3 * DAY });
    const lane = await import('../../src/scheduler/closed-ipo-reader-lane.js');
    const ids = (await lane.selectReaderChangePicks(db as never, 100000, MAP)).map((c) => c.id);
    expect(ids).not.toContain(IPO);
  }, 60000);

  it('lane stop: only a reopened row this walk asked and left CHECK_FAILED counts as unreachable', async () => {
    const lane = await import('../../src/scheduler/closed-ipo-reader-lane.js');
    const unreachable = () => lane.readerFieldsUnreachable(db as never, IPO, MAP);
    const set = (state: string, cause: string | null, code: string | null) =>
      db.execute(sql`UPDATE ipo_field_plan SET state = ${state}::field_plan_state, cause = ${cause}, reason_code = ${code}, last_attempt_at = (now() AT TIME ZONE 'UTC') WHERE ipo_id = ${IPO}::uuid`);
    await seed({ state: 'CHECK_FAILED', jobAgoMs: 3 * DAY, rowAgoMs: 3 * DAY });
    expect(await unreachable()).toBe(false); // not asked since the change
    await set('CHECK_FAILED', 'rank2:CHITTORGARH:CHECK_FAILED:HTTP 503', 'COVERAGE_GAP');
    expect(await unreachable()).toBe(true);
    await set('CHECK_FAILED', 'rank1:NSE:CHECK_FAILED:no mapping [gap:NO_MAPPING]', 'COVERAGE_GAP');
    expect(await unreachable()).toBe(false);
    await set('CHECK_FAILED', 'rank2:CHITTORGARH:CHECK_FAILED:FAILED_VALIDATION: two different dates printed', 'COVERAGE_GAP'); // what classifyWalkFailures writes for a rejected date
    expect(await unreachable()).toBe(false);
    await set('SUPPLIED', null, null);
    expect(await unreachable()).toBe(false);
  }, 60000);

  it('reader lane: re-picks a recently closed IPO whose row the writer refused while child consolidation was off, even after the job attempted it', async () => {
    const lane = await import('../../src/scheduler/closed-ipo-reader-lane.js');
    const ids = async (childWriterOn: boolean) => (await lane.selectReaderChangePicks(db as never, 100000, MAP, childWriterOn)).map((c) => c.id);
    const refused = '[gap-key:v1|child|cc0|s1] rank1:CHITTORGARH:WRITE_REFUSED:CHILD_TABLE_CONSOLIDATION_DISABLED [gap:WRITER_CANNOT_ACCEPT]';
    const park = (cause: string, closedDaysAgo: number) =>
      db.execute(sql`
        WITH c AS (UPDATE ipos SET close_date = CURRENT_DATE - ${closedDaysAgo}::int WHERE id = ${IPO}::uuid)
        UPDATE ipo_field_plan SET cause = ${cause} WHERE ipo_id = ${IPO}::uuid`);
    await seed({ state: 'CHECK_FAILED', jobAgoMs: DAY / 2, rowAgoMs: DAY / 2 });
    await park(refused, 10);
    expect(await ids(true)).toContain(IPO);
    expect(await ids(false)).not.toContain(IPO); // the writer would refuse again
    await park('rank1:NSE:CHECK_FAILED:HTTP 503', 10); // re-asked: the refusal is gone, so the pick ends
    expect(await ids(true)).not.toContain(IPO);
    await park(refused, 90); // older than a month: postponed by the owner
    expect(await ids(true)).not.toContain(IPO);
  }, 60000);
});
