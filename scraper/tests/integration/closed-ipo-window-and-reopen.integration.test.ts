// W1-16 (D218): REAL queries on ipodhan_test. DATABASE_URL unset = "no tests", exit 0: read the COUNT.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { sql } from 'drizzle-orm';

const DATABASE_URL = process.env.DATABASE_URL;
const id = (n: number) => `00000000-0000-4000-8000-0000000f116${n}`;
const IPOS = [
  { n: 1, segment: 'MAINBOARD', exchanges: '["NSE","BSE"]' },
  { n: 2, segment: 'SME', exchanges: '["NSE"]' },
  { n: 3, segment: 'SME', exchanges: '["BSE"]' },
];
const NOW = new Date('2026-12-28T16:40:00Z'); // 22:10 IST
const SINCE = '2026-12-21';
const CAUSE = 'rank3:CHITTORGARH:WRITE_REFUSED:CHILD_ROW_NOT_CREATABLE no anchor_investors row';

describe.skipIf(!DATABASE_URL)('W1-16: the 7-day window and the reopen of fields closed for want of a row', () => {
  let db: Awaited<ReturnType<typeof getTestDb>>;
  let job: typeof import('../../src/scheduler/closed-ipo-job.js');

  async function clean() {
    for (const { n } of IPOS) {
      for (const t of ['closed_ipo_resourcing', 'ipo_field_plan', 'anchor_investors']) {
        await db.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE ipo_id = ${id(n)}::uuid`);
      }
      await db.execute(sql`DELETE FROM ipos WHERE id = ${id(n)}::uuid`);
    }
  }
  async function seed(closeDate: string) {
    for (const i of IPOS) {
      await db.execute(sql`
        INSERT INTO ipos (id, company_name, slug, segment, listing_exchanges, status, open_date, close_date, offering_type)
        VALUES (${id(i.n)}::uuid, ${`W116 Testco ${i.n}`}, ${`zzq-w116-${i.n}`}, ${i.segment}, ${i.exchanges}::jsonb,
                'CLOSED', '2026-12-10', ${closeDate}, 'IPO'::offering_type)`);
      await db.execute(sql`
        INSERT INTO ipo_field_plan (ipo_id, table_name, row_key, field_name, rank1_source, state, cause, reason_code, manifest_version, last_attempt_at)
        VALUES (${id(i.n)}::uuid, 'anchor_investors', '', 'bid_date', 'CHITTORGARH', 'EXHAUSTED'::field_plan_state, ${CAUSE}, 'COVERAGE_GAP', 2, '2026-12-27 16:40:00')`);
    }
  }
  const picked = async () =>
    (await job.selectClosedIpoCandidates(db as never, 'v-w116', 100000, false, {}, SINCE))
      .map((c) => c.id)
      .filter((c) => IPOS.some((i) => id(i.n) === c))
      .sort();
  const states = async () => {
    const r = await db.execute(sql`SELECT state::text AS state FROM ipo_field_plan WHERE ipo_id IN (${id(1)}::uuid, ${id(2)}::uuid, ${id(3)}::uuid) ORDER BY ipo_id`);
    return (r.rows as Array<{ state: string }>).map((x) => x.state);
  };

  beforeAll(async () => {
    db = await getTestDb();
    job = await import('../../src/scheduler/closed-ipo-job.js');
  }, 60000);
  afterAll(async () => { if (db) await clean(); await cleanupTestDb(); }, 60000);
  beforeEach(async () => { await clean(); });

  it('takes mainboard, NSE SME and BSE SME closed inside the window and none closed before it', async () => {
    await seed('2026-12-22');
    expect(await picked()).toEqual(IPOS.map((i) => id(i.n)));
    await clean();
    await seed('2026-12-20');
    expect(await picked()).toEqual([]);
  }, 60000);

  // Release 2 (D177, D218): the two new holding-after-issue manifest rows are planted and stamped due on
  // every resourced closed IPO by the nightly reconcile; that must not bring an older IPO back.
  it('does not pick a resourced IPO past the window for a newly planted, due manifest row', async () => {
    const plantDue = async () => {
      for (const i of IPOS) {
        await db.execute(sql`
          INSERT INTO closed_ipo_resourcing (ipo_id, first_attempt_at, last_attempt_at, attempts, outcome, fields_written, fields_left_empty, resourced_at_version, status_at_attempt)
          VALUES (${id(i.n)}::uuid, '2026-12-27T16:40:00Z', '2026-12-27T16:40:00Z', 1, 'DONE'::closed_ipo_resourcing_outcome, 1, 0, 'v-w116', 'CLOSED')`);
        await db.execute(sql`
          INSERT INTO ipo_field_plan (ipo_id, table_name, row_key, field_name, rank1_source, state, manifest_version, next_due_at)
          VALUES (${id(i.n)}::uuid, 'ipo_valuation', '', 'holding_post_pct_at_floor', 'DOC', 'PENDING'::field_plan_state, 2, '2026-12-28 16:30:00')`);
      }
    };
    await seed('2026-12-22');
    await plantDue();
    expect(await picked()).toEqual(IPOS.map((i) => id(i.n)));
    await clean();
    await seed('2026-12-20');
    await plantDue();
    expect(await picked()).toEqual([]);
  }, 60000);

  it('reopens a closed field only once its row has arrived, and the reopened IPO is picked again', async () => {
    await seed('2026-12-22');
    for (const i of IPOS) {
      await db.execute(sql`
        INSERT INTO closed_ipo_resourcing (ipo_id, first_attempt_at, last_attempt_at, attempts, outcome, fields_written, fields_left_empty, resourced_at_version, status_at_attempt)
        VALUES (${id(i.n)}::uuid, '2026-12-27T16:40:00Z', '2026-12-27T16:40:00Z', 1, 'DONE'::closed_ipo_resourcing_outcome, 1, 0, 'v-w116', 'CLOSED')`);
    }
    await job.reopenNoRowFields(db as never, SINCE, NOW);
    expect(await states()).toEqual(['EXHAUSTED', 'EXHAUSTED', 'EXHAUSTED']);
    expect(await picked()).toEqual([]);

    await db.execute(sql`
      INSERT INTO anchor_investors (ipo_id, bid_date, total_shares_offered, total_amount_raised)
      VALUES (${id(2)}::uuid, '2026-12-09', 100000, 1.00)`);
    await job.reopenNoRowFields(db as never, SINCE, NOW);
    expect(await states()).toEqual(['EXHAUSTED', 'PENDING', 'EXHAUSTED']);
    expect(await picked()).toEqual([id(2)]);
  }, 60000);

  it('leaves a field closed when the IPO is past the window', async () => {
    await seed('2026-12-20');
    await db.execute(sql`
      INSERT INTO anchor_investors (ipo_id, bid_date, total_shares_offered, total_amount_raised)
      VALUES (${id(1)}::uuid, '2026-12-09', 100000, 1.00)`);
    await job.reopenNoRowFields(db as never, SINCE, NOW);
    expect(await states()).toEqual(['EXHAUSTED', 'EXHAUSTED', 'EXHAUSTED']);
  }, 60000);
});
