/**
 * E-status-updater-prov: against the real tables, a status flip by updateIPOStatuses writes ipos and refreshes the
 * (ipos, '', status) field_sources row in one transaction on the database clock, leaves source alone, and never
 * touches an ADMIN row. Run: npx vitest run --config vitest.integration.config.ts tests/integration/status-updater-provenance.integration.test.ts
 */
import { describe, test, expect, beforeAll, afterAll } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { getDb } from '@/lib/db';
import { updateIPOStatuses } from '@/lib/services/status-updater-service';
import * as schema from '@ipodhan/shared/db/schema';

const tag = `sup${Date.now()}`;
const ids: string[] = [];

async function seed(db: Awaited<ReturnType<typeof getDb>>, name: string, source: 'NSE' | 'ADMIN' | null) {
  const [ipo] = await db
    .insert(schema.ipos)
    .values({
      companyName: `Status Prov ${name} ${tag}`,
      slug: `status-prov-${name}-${tag}`,
      status: 'OPEN',
      segment: 'MAINBOARD',
      offeringType: 'IPO',
      openDate: '2026-12-01',
      closeDate: '2026-12-03',
    } as never)
    .returning({ id: schema.ipos.id });
  ids.push(ipo.id);
  if (source) {
    await db.execute(sql`
      INSERT INTO field_sources (ipo_id, table_name, row_key, field_name, source, confidence, updated_at)
      VALUES (${ipo.id}, 'ipos', '', 'status', ${source}::scraper_source, 100, now() - interval '3 days')`);
  }
  return ipo.id;
}
const statusRow = async (db: Awaited<ReturnType<typeof getDb>>, id: string) =>
  (
    await db.execute(sql`SELECT source::text AS source, previous_value, previous_source::text AS previous_source,
        updated_by, data_lineage, (updated_at > now() - interval '1 minute') AS fresh
      FROM field_sources WHERE ipo_id = ${id} AND table_name = 'ipos' AND row_key = '' AND field_name = 'status'`)
  ).rows[0] as Record<string, unknown> | undefined;

describe('status updater refreshes status provenance on a flip', () => {
  let db: Awaited<ReturnType<typeof getDb>>;
  beforeAll(async () => { db = await getDb(); });
  afterAll(async () => {
    for (const id of ids) {
      await db.execute(sql`DELETE FROM field_sources WHERE ipo_id = ${id}`);
      await db.execute(sql`DELETE FROM ipos WHERE id = ${id}`);
    }
  });

  test('flip writes both tables, keeps source, stamps the database clock, ADMIN row untouched, absent row counted', async () => {
    const nse = await seed(db, 'nse', 'NSE');
    await db.execute(sql`
      INSERT INTO field_sources (ipo_id, table_name, row_key, field_name, source, confidence, updated_at)
      VALUES (${nse}, 'ipos', '', 'closeDate', 'NSE'::scraper_source, 100, now() - interval '1 hour')`);
    const admin = await seed(db, 'admin', 'ADMIN');
    const none = await seed(db, 'none', null);
    const result = await updateIPOStatuses({ now: new Date('2026-12-16T05:00:00+05:30'), loadListingEvidence: async () => false });
    expect(result.failedFlips).toBe(0);

    const [flipped] = await db.select({ status: schema.ipos.status }).from(schema.ipos).where(eq(schema.ipos.id, nse));
    expect(flipped.status).toBe('CLOSED');
    const row = await statusRow(db, nse);
    expect(row?.source).toBe('NSE');
    expect(row?.previous_value).toBe('OPEN');
    expect(row?.previous_source).toBe('NSE');
    expect(row?.updated_by).toBe('SYSTEM_STATUS_UPDATER');
    expect(row?.fresh).toBe(true); // one clock: the database's own now()
    const after = (await db.execute(sql`
      SELECT (s.updated_at > d.updated_at) AS later FROM field_sources s, field_sources d
       WHERE s.ipo_id = ${nse} AND s.field_name = 'status' AND d.ipo_id = ${nse} AND d.field_name = 'closeDate'`)).rows[0] as { later: boolean };
    expect(after.later).toBe(true); // the refreshed status row sorts after a date row the database stamped earlier (F-210)
    expect(JSON.stringify(row?.data_lineage)).toContain('lastFlip');

    const [adm] = await db.select({ status: schema.ipos.status }).from(schema.ipos).where(eq(schema.ipos.id, admin));
    expect(adm.status).toBe('CLOSED'); // the flip itself proceeds as before
    const admRow = await statusRow(db, admin);
    expect(admRow?.source).toBe('ADMIN');
    expect(admRow?.updated_by).not.toBe('SYSTEM_STATUS_UPDATER');
    expect(admRow?.fresh).toBe(false);

    expect(await statusRow(db, none)).toBeUndefined(); // nothing created, no source guessed
    expect(result.statusProvenanceMissing).toBeGreaterThanOrEqual(2);
    expect(result.statusProvenanceRefreshed).toBeGreaterThanOrEqual(1);
  });

  test('a failing provenance statement rolls the ipos write back (one transaction)', async () => {
    const id = await seed(db, 'rollback', 'NSE');
    await db.execute(sql`ALTER TABLE field_sources ADD CONSTRAINT status_prov_fail_${sql.raw(tag)} CHECK (updated_by <> 'SYSTEM_STATUS_UPDATER') NOT VALID`);
    try {
      const result = await updateIPOStatuses({ now: new Date('2026-12-16T05:00:00+05:30'), loadListingEvidence: async () => false });
      expect(result.failedFlips).toBeGreaterThanOrEqual(1);
      const [r] = await db.select({ status: schema.ipos.status }).from(schema.ipos).where(eq(schema.ipos.id, id));
      expect(r.status).toBe('OPEN'); // rolled back with the failed provenance write
    } finally {
      await db.execute(sql`ALTER TABLE field_sources DROP CONSTRAINT status_prov_fail_${sql.raw(tag)}`);
    }
  });
});
