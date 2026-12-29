// implements: requirement 1.16 "An IPO with all its values is recorded as completed" (E-closed-job-filled-stay-open)
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import * as schema from '../../../packages/shared/src/db/schema';
import { cleanupTestDb, getTestDb } from '../test-utils/db';

/**
 * The REAL closed-IPO job against ipodhan_test: its real candidate queries and its real held-row pass.
 * Only the walk is stubbed, as a night on which nothing is walked. The row shapes are those of the
 * production reading of 29 Dec 2026 (provenance-readings 52444674200, maharaja-polyfab).
 */
const DATABASE_URL = process.env.DATABASE_URL;

const IPO_ID = '00000000-0000-4000-8000-000000116001';
const DOC_ID = '00000000-0000-4000-8000-000000116002';
const NOW = new Date('2026-12-29T17:00:00Z'); // 22:30 IST
const AT = '2026-12-26 15:07:46';

describe.skipIf(!DATABASE_URL)('closed-IPO job closes rows that hold a value', () => {
  let db: Awaited<ReturnType<typeof getTestDb>>;

  const clean = async () => {
    for (const table of ['closed_ipo_resourcing', 'ipo_field_plan', 'field_sources', 'ipo_valuation', 'documents']) {
      await db.execute(sql`DELETE FROM ${sql.raw(table)} WHERE ipo_id = ${IPO_ID}::uuid`);
    }
    await db.delete(schema.ipos).where(eq(schema.ipos.id, IPO_ID));
  };

  const planRow = (table: string, field: string, state: string, reason: string, cause: string, ranks: string[]) =>
    db.execute(sql`
      INSERT INTO ipo_field_plan (ipo_id, table_name, field_name, state, reason_code, cause, rank1_source, rank2_source, manifest_version)
      VALUES (${IPO_ID}::uuid, ${table}, ${field}, ${state}::field_plan_state, ${reason}, ${cause}, ${ranks[0]}, ${ranks[1] ?? null}, 1)`);

  const source = (table: string, field: string, rowKey: string, documentId: string | null) =>
    db.execute(sql`
      INSERT INTO field_sources (ipo_id, table_name, field_name, row_key, source, data_lineage, updated_at)
      VALUES (${IPO_ID}::uuid, ${table}, ${field}, ${rowKey}, 'DRHP', ${documentId ? JSON.stringify({ documentId }) : null}::jsonb, ${AT})`);

  const rows = async () => {
    const r = await db.execute(sql`
      SELECT field_name, state::text AS state, chosen_source, chosen_document_id::text AS doc, cause, next_due_at, chosen_confirmed_at
        FROM ipo_field_plan WHERE ipo_id = ${IPO_ID}::uuid ORDER BY field_name`);
    return Object.fromEntries((r.rows as Array<Record<string, unknown>>).map((x) => [x.field_name, x]));
  };

  const outcome = async () =>
    (await db.select().from(schema.closedIpoResourcing).where(eq(schema.closedIpoResourcing.ipoId, IPO_ID)))[0]?.outcome;

  const runJob = async () => {
    const { runClosedIpoJob } = await import('../../src/scheduler/closed-ipo-job.js');
    return runClosedIpoJob({
      db: db as never,
      isCycleLockHeld: async () => false,
      resourceIpo: async () => ({ outcome: 'PARTIAL', causeClass: 'FIELDS_PENDING', fieldsWritten: 0, fieldsLeftEmpty: 1 }),
      resourcedAtVersion: 'v1',
      snapshotFieldSources: async () => ({ path: 'snap.json', rows: 0 }),
      now: NOW,
      cap: 0,
    });
  };

  beforeAll(async () => {
    db = await getTestDb();
    await clean();
    await db.execute(sql`
      INSERT INTO ipos (id, company_name, slug, category, segment, listing_exchanges, status, open_date, close_date)
      VALUES (${IPO_ID}::uuid, 'Held Row Fixture Ltd.', 'e-closed-job-held-row-fixture', 'SME', 'SME', '["BSE"]'::jsonb,
              'CLOSED', '2026-12-22', '2026-12-24')`);
    await db.execute(sql`
      INSERT INTO documents (id, ipo_id, type, title, url, extraction_status)
      VALUES (${DOC_ID}::uuid, ${IPO_ID}::uuid, 'PROSPECTUS', 'Prospectus', 'fixture://held', 'COMPLETED')`);
    await db.execute(sql`
      INSERT INTO ipo_valuation (ipo_id, pricing_event, fresh_shares_at_cap) VALUES (${IPO_ID}::uuid, 'PROSPECTUS', 4531200)`);
    // The column record of a row table has no document id; the whole-row record of the same write does.
    await source('ipo_valuation', 'freshSharesAtCap', 'PROSPECTUS', null);
    await source('ipo_valuation', 'PROSPECTUS', '', DOC_ID);
    await source('ipos', 'companyName', '', DOC_ID);
    await planRow('ipo_valuation', 'fresh_shares_at_cap', 'CHECK_FAILED', 'COVERAGE_GAP',
      '[gap-key:a|b] rank1:DOC:CHECK_FAILED:no document provenance for freshSharesAtCap on PRICE_BAND_AD [gap:NO_DOCUMENT_PROVENANCE]', ['DOC']);
    await planRow('ipos', 'company_name', 'CHECK_FAILED', 'LOST_TO_HIGHER_PRIORITY', 'consolidator kept DRHP value "x" over BSE "X"', ['BSE', 'DOC']);
    await planRow('ipo_valuation', 'price_cap', 'CHECK_FAILED', 'COVERAGE_GAP', '[gap-key:a|b] rank1:DOC:CHECK_FAILED:no documentType [gap:NO_DOCUMENT_TYPE]', ['DOC']);
    await db.insert(schema.closedIpoResourcing).values({
      ipoId: IPO_ID, firstAttemptAt: NOW, lastAttemptAt: NOW, outcome: 'PARTIAL', causeClass: 'FIELDS_PENDING', resourcedAtVersion: 'v1',
    });
  });

  afterAll(async () => {
    if (!db) return;
    await clean();
    await cleanupTestDb();
  });

  it('closes the rows whose value is stored, keeps the empty one open, and the IPO stays PARTIAL', async () => {
    await runJob();
    const after = await rows();
    expect(after.fresh_shares_at_cap).toMatchObject({
      state: 'SUPPLIED', chosen_source: 'DOC', doc: DOC_ID, cause: 'STORED_BY_WRITER:DOC', next_due_at: null, chosen_confirmed_at: null,
    });
    expect(after.company_name).toMatchObject({ state: 'SUPPLIED', chosen_source: 'DOC' });
    expect(after.price_cap).toMatchObject({ state: 'CHECK_FAILED' });
    expect(await outcome()).toBe('PARTIAL');
  });

  it('records the IPO as completed once its last value is there', async () => {
    await db.execute(sql`UPDATE ipo_valuation SET price_cap = 84 WHERE ipo_id = ${IPO_ID}::uuid`);
    await source('ipo_valuation', 'priceCap', 'PROSPECTUS', null);
    await runJob();
    expect((await rows()).price_cap).toMatchObject({ state: 'SUPPLIED' });
    expect(await outcome()).toBe('DONE');
  });

  it('reports a planted wrongly closed field, not a rightly closed one, and changes nothing (requirement 1.16)', async () => {
    // Planted: closed from rank 2 although the witnesses of the value show rank 1 timed out.
    await db.execute(sql`
      UPDATE ipo_field_plan SET rank1_source = 'NSE', rank2_source = 'DOC', chosen_source = 'DOC', cause = NULL, answers = NULL
       WHERE ipo_id = ${IPO_ID}::uuid AND field_name = 'price_cap'`);
    await db.execute(sql`
      UPDATE field_sources SET witnesses = ${JSON.stringify([{ source: 'NSE', outcome: 'FAILED', value: null, cause: 'rank1:NSE:THROWN:ETIMEDOUT' }])}::jsonb
       WHERE ipo_id = ${IPO_ID}::uuid AND table_name = 'ipo_valuation' AND field_name = 'priceCap'`);
    await planRow('ipos', 'isin', 'SUPPLIED', 'x', 'x', ['DOC']);
    const before = await rows();
    const report = (await runJob()).wrongCloses!;
    // The report's order follows the database collation, which differs between machines: sort here too.
    const mine = report.rows
      .filter((r) => r.slug === 'e-closed-job-held-row-fixture')
      .sort((a, b) => a.field.localeCompare(b.field));
    expect(mine).toEqual([
      { slug: 'e-closed-job-held-row-fixture', field: 'ipo_valuation.price_cap', reason: 'BETTER_SOURCE_DID_NOT_ANSWER' },
      { slug: 'e-closed-job-held-row-fixture', field: 'ipos.isin', reason: 'VALUE_EMPTY' },
    ].sort((a, b) => a.field.localeCompare(b.field)));
    expect(report.unreadable).toBe(0);
    expect(await rows()).toEqual(before);
  });

  it('takes an IPO again at the next run while a row waits for a source that did not answer', async () => {
    const { selectClosedIpoCandidates } = await import('../../src/scheduler/closed-ipo-job.js');
    const picked = async () =>
      (await selectClosedIpoCandidates(db as never, 'v1', 100, false, {}, '2026-12-22')).some((c) => c.id === IPO_ID);
    await db.execute(sql`UPDATE ipo_field_plan SET state = 'SUPPLIED', cause = NULL WHERE ipo_id = ${IPO_ID}::uuid`);
    await db.execute(sql`UPDATE closed_ipo_resourcing SET outcome = 'PARTIAL', cause_class = 'FIELDS_PENDING', status_at_attempt = 'CLOSED' WHERE ipo_id = ${IPO_ID}::uuid`);
    expect(await picked()).toBe(false);
    await db.execute(sql`
      UPDATE ipo_field_plan SET state = 'CHECK_FAILED', attempts = 1, cause = 'rank1:NSE:THROWN:ETIMEDOUT; [no-answer]'
       WHERE ipo_id = ${IPO_ID}::uuid AND field_name = 'price_cap'`);
    expect(await picked()).toBe(true);
    await db.execute(sql`UPDATE ipo_field_plan SET attempts = 5 WHERE ipo_id = ${IPO_ID}::uuid AND field_name = 'price_cap'`);
    expect(await picked()).toBe(false);
  });
});
