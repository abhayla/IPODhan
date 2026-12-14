// implements: A16 PR 2 repair (class: lone fresh/OFS leg larger than the whole issue). The REAL repair on ipodhan_test.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { sql } from 'drizzle-orm';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { findLoneLegRows, repairLoneLeg } from '../../src/services/lone-leg-repair.js';

const RUN = Boolean(process.env.DATABASE_URL || process.env.TEST_DB_NAME);
const A = '00000000-0000-4000-8000-000000016a01';
const B = '00000000-0000-4000-8000-000000016a02';

describe.skipIf(!RUN)('A16 repair of a leg larger than the whole issue (ipodhan_test)', () => {
  let db: any;
  const q = async (t: ReturnType<typeof sql>) => ((await db.execute(t)) as { rows: any[] }).rows;
  async function wipe() {
    for (const id of [A, B]) {
      for (const t of ['ipo_field_plan', 'field_extraction_failures', 'field_sources', 'field_sources_retired', 'field_protection_metadata', 'ipo_details']) {
        await db.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE ipo_id = ${id}::uuid`);
      }
      await db.execute(sql`DELETE FROM ipos WHERE id = ${id}::uuid`);
    }
  }
  beforeAll(async () => {
    db = await getTestDb();
    const cur = (await q(sql`SELECT current_database() AS d`))[0].d;
    if (cur !== 'ipodhan_test') throw new Error(`refusing ${cur}`);
  });
  afterAll(async () => {
    if (db) await wipe();
    await cleanupTestDb();
  });
  beforeEach(async () => {
    await wipe();
    await db.execute(sql`
      INSERT INTO ipos (id, company_name, slug, segment, offering_type, status, sector, issue_size, open_date)
      VALUES (${A}::uuid, 'Zzq16a Alpha Testco Limited', 'zzq16a-alpha', 'SME', 'IPO', 'LISTED', 'Technology', 1507100000, '2026-09-08'),
             (${B}::uuid, 'Zzq16a Beta Testco Limited', 'zzq16a-beta', 'SME', 'IPO', 'LISTED', 'Technology', 1000000, '2026-09-08')`);
    await db.execute(sql`INSERT INTO ipo_details (ipo_id, ofs_issue, data_source) VALUES (${A}::uuid, 1520900000, 'DRHP')`);
    await db.execute(sql`INSERT INTO ipo_details (ipo_id, fresh_issue, data_source) VALUES (${B}::uuid, 900000, 'DRHP')`);
    await db.execute(sql`
      INSERT INTO field_sources (ipo_id, table_name, row_key, field_name, source, confidence, data_lineage, updated_by)
      VALUES (${A}::uuid, 'ipo_details', '', 'ofsIssue', 'DRHP', 100, '{}'::jsonb, 'FILING_PERSISTER')`);
    await db.execute(sql`
      INSERT INTO ipo_field_plan (ipo_id, table_name, row_key, field_name, rank1_source, rank2_source, state, manifest_version, chosen_source, chosen_rank)
      VALUES (${A}::uuid, 'ipo_details', '', 'ofs_issue', 'DOC', 'CHITTORGARH', 'SUPPLIED'::field_plan_state, 2, 'DOC', 1)`);
  });

  it('finds only the row with an impossible leg', async () => {
    const found = (await findLoneLegRows(db)).filter((r) => r.slug.startsWith('zzq16a-'));
    expect(found.map((r) => r.slug)).toEqual(['zzq16a-alpha']);
  });
  it('dry run writes nothing; apply clears the leg, retires provenance, reopens the plan row, records the value', async () => {
    const row = (await findLoneLegRows(db)).find((r) => r.slug === 'zzq16a-alpha')!;
    const dry = await repairLoneLeg(db, row, { apply: false });
    expect(dry.cleared).toEqual(['ipo_details.ofsIssue']);
    expect((await q(sql`SELECT ofs_issue FROM ipo_details WHERE ipo_id = ${A}::uuid`))[0].ofs_issue).not.toBeNull();
    const done = await repairLoneLeg(db, row, { apply: true });
    expect(done.cleared).toEqual(['ipo_details.ofsIssue']);
    expect(done.reopenedPlanRows).toBe(1);
    expect((await q(sql`SELECT ofs_issue FROM ipo_details WHERE ipo_id = ${A}::uuid`))[0].ofs_issue).toBeNull();
    expect((await q(sql`SELECT 1 FROM field_sources WHERE ipo_id = ${A}::uuid AND field_name = 'ofsIssue'`)).length).toBe(0);
    expect((await q(sql`SELECT 1 FROM field_sources_retired WHERE ipo_id = ${A}::uuid AND field_name = 'ofsIssue'`)).length).toBe(1);
    expect((await q(sql`SELECT state FROM ipo_field_plan WHERE ipo_id = ${A}::uuid AND field_name = 'ofs_issue'`))[0].state).toBe('PENDING');
    expect((await findLoneLegRows(db)).filter((r) => r.slug === 'zzq16a-alpha')).toEqual([]);
  });
  it('clears a leg that has no provenance row (source enum fallback)', async () => {
    await db.execute(sql`DELETE FROM field_sources WHERE ipo_id = ${A}::uuid`);
    const row = (await findLoneLegRows(db)).find((r) => r.slug === 'zzq16a-alpha')!;
    const r = await repairLoneLeg(db, row, { apply: true });
    expect(r.cleared).toEqual(['ipo_details.ofsIssue']);
    expect((await q(sql`SELECT rank_attempted::text AS s FROM field_extraction_failures WHERE ipo_id = ${A}::uuid`))[0].s).toBe('DRHP');
  });
  it('keeps an ADMIN-sourced leg', async () => {
    await db.execute(sql`UPDATE field_sources SET source = 'ADMIN' WHERE ipo_id = ${A}::uuid AND field_name = 'ofsIssue'`);
    const row = (await findLoneLegRows(db)).find((r) => r.slug === 'zzq16a-alpha')!;
    const r = await repairLoneLeg(db, row, { apply: true });
    expect(r.held).toEqual(['ipo_details.ofsIssue']);
    expect(r.cleared).toEqual([]);
    expect((await q(sql`SELECT ofs_issue FROM ipo_details WHERE ipo_id = ${A}::uuid`))[0].ofs_issue).not.toBeNull();
  });
});
