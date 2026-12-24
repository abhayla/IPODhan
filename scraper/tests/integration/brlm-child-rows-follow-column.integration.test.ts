import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { sql, eq, and } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { IPORepository } from '@ipodhan/shared/repositories';
import { FieldSourcesRepository } from '@ipodhan/shared/repositories/field-sources-repository';
import { writeAdminListChange, readAdminList } from '@ipodhan/shared/services/admin-list-write';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { recordDiscoveredLeadManagers, clearIpoColumnsForRereadAnswer, type TransactionalIposWriter } from '../../src/services/data-persister';

/**
 * LMC-1959-W2: every writer of ipos.lead_managers leaves the BRLM child rows (ipo_intermediaries) naming the
 * same firms as the column, so the audit check m_brlm_children_have_column has nothing to find. Red before
 * the fix: the NSE/BSE/walk writers changed the column and left the rows alone.
 *
 *   cd scraper && npx vitest run -c vitest.integration.config.ts tests/integration/brlm-child-rows-follow-column.integration.test.ts
 */
const DATABASE_URL = process.env.DATABASE_URL;
const IPO = '00000000-0000-4000-8000-0000000b1c01';
const SLUG = 'lmc-1959-w2-proof-ipo';
const noRedis = { get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async () => 0, keys: async () => [], scan: async () => ['0', []] } as never;

let db: Awaited<ReturnType<typeof getTestDb>>;

async function brlmRows() {
  return db
    .select({ name: schema.ipoIntermediaries.name, reg: schema.ipoIntermediaries.sebiRegNo, key: schema.ipoIntermediaries.normalizedName })
    .from(schema.ipoIntermediaries)
    .where(and(eq(schema.ipoIntermediaries.ipoId, IPO), eq(schema.ipoIntermediaries.role, 'BRLM')));
}
const names = async () => (await brlmRows()).map((r) => r.name).sort();
async function column() {
  const [r] = await db.select({ lm: schema.ipos.leadManagers }).from(schema.ipos).where(eq(schema.ipos.id, IPO));
  return ((r?.lm ?? []) as string[]).slice().sort();
}
async function seedBrlm(rows: Array<{ name: string; key: string; reg?: string }>) {
  for (const r of rows) {
    await db.insert(schema.ipoIntermediaries).values({ ipoId: IPO, role: 'BRLM', name: r.name, normalizedName: r.key, sebiRegNo: r.reg ?? null });
  }
}

describe.skipIf(!DATABASE_URL)('LMC-1959-W2 BRLM child rows follow ipos.lead_managers', () => {
  beforeAll(async () => {
    db = await getTestDb();
  });
  afterAll(async () => {
    if (db) await db.execute(sql`DELETE FROM ipos WHERE id = ${IPO}::uuid`);
    await cleanupTestDb();
  });
  beforeEach(async () => {
    await db.execute(sql`DELETE FROM ipos WHERE id = ${IPO}::uuid`);
    await db.execute(sql`INSERT INTO ipos (id, company_name, slug, category, status, lead_managers)
      VALUES (${IPO}::uuid, 'LMC Proof Limited', ${SLUG}, 'MAINBOARD', 'UPCOMING', '["Axis Capital Limited","ICICI Securities Limited"]'::jsonb)`);
    await seedBrlm([
      { name: 'Axis Capital Limited', key: 'axis capital', reg: 'INM000012029' },
      { name: 'ICICI Securities Limited', key: 'icici securities' },
    ]);
  });

  it('IPORepository.update with a new list keeps a retained firm row (and its SEBI number), drops a removed firm, adds a new one', async () => {
    const repo = new IPORepository(db as never, noRedis);
    await repo.update(IPO, { leadManagers: ['Axis Capital Limited', 'Kotak Mahindra Capital Company Limited'] });
    expect(await column()).toEqual(['Axis Capital Limited', 'Kotak Mahindra Capital Company Limited']);
    expect(await names()).toEqual(['Axis Capital Limited', 'Kotak Mahindra Capital Company Limited']);
    expect((await brlmRows()).find((r) => r.name === 'Axis Capital Limited')?.reg).toBe('INM000012029');
  });

  // E-floor-row-keys-no-provenance (prod, armour-security-india-ltd): the document pass keyed the registrar
  // row, then the walk wrote lead_managers and the bare BRLM row this sync inserted had no source record.
  async function seedKeyedRegistrar() {
    await db.insert(schema.ipoIntermediaries).values({ ipoId: IPO, role: 'REGISTRAR', name: 'Skyline Financial Services', normalizedName: 'skyline financial services' });
    await new FieldSourcesRepository(db as never, noRedis).trackFieldUpdate({ ipoId: IPO, tableName: 'ipo_intermediaries', rowKey: 'REGISTRAR:skyline financial services', fieldName: 'name', source: 'DRHP' });
  }
  const stampColumn = (source: 'DRHP' | 'BSE') =>
    new FieldSourcesRepository(db as never, noRedis).trackFieldUpdate({ ipoId: IPO, tableName: 'ipos', fieldName: 'leadManagers', source });
  async function brlmSources() {
    const r = await db.execute(sql`SELECT row_key, source::text AS source FROM field_sources WHERE ipo_id = ${IPO}::uuid AND table_name = 'ipo_intermediaries' AND row_key LIKE 'BRLM:%' ORDER BY row_key`);
    return (r.rows as Array<{ row_key: string; source: string }>).map((x) => `${x.row_key}=${x.source}`);
  }

  it('the column write then its source record (the writer order) sources every BRLM row', async () => {
    await seedKeyedRegistrar();
    await new IPORepository(db as never, noRedis).update(IPO, { leadManagers: ['Sobhagya Capital Options Private Limited'] });
    await stampColumn('DRHP');
    expect(await brlmSources()).toEqual(['BRLM:sobhagya capital options=DRHP']);
  });

  it('a column already sourced gives a new BRLM row its source, and a later source takes it over', async () => {
    await seedKeyedRegistrar();
    await stampColumn('BSE');
    await new IPORepository(db as never, noRedis).update(IPO, { leadManagers: ['Sobhagya Capital Options Private Limited'] });
    expect(await brlmSources()).toEqual(['BRLM:sobhagya capital options=BSE']);
    await stampColumn('DRHP');
    expect(await brlmSources()).toEqual(['BRLM:sobhagya capital options=DRHP']);
  });

  it('files nothing while another row of the list has no key of its own (the pair is not row-keyed yet)', async () => {
    await db.insert(schema.ipoIntermediaries).values({ ipoId: IPO, role: 'REGISTRAR', name: 'Skyline Financial Services', normalizedName: 'skyline financial services' });
    await stampColumn('DRHP');
    expect(await brlmSources()).toEqual([]);
  });

  it('recordDiscoveredLeadManagers sources the BRLM rows it creates', async () => {
    await db.execute(sql`UPDATE ipos SET lead_managers = '[]'::jsonb WHERE id = ${IPO}::uuid`);
    await db.delete(schema.ipoIntermediaries).where(eq(schema.ipoIntermediaries.ipoId, IPO));
    await recordDiscoveredLeadManagers({ invalidateIpoCache: async () => undefined }, IPO, ['Axis Capital Limited'], 'BSE', db as unknown as TransactionalIposWriter);
    expect(await brlmSources()).toEqual(['BRLM:axis capital=BSE']);
  });

  it('IPORepository.update that does not touch lead managers leaves the rows alone', async () => {
    const repo = new IPORepository(db as never, noRedis);
    await repo.update(IPO, { sector: 'Banking' });
    expect(await names()).toEqual(['Axis Capital Limited', 'ICICI Securities Limited']);
  });

  it('recordDiscoveredLeadManagers (BSE/NSE fill of an empty column) files the BRLM rows', async () => {
    await db.execute(sql`UPDATE ipos SET lead_managers = '[]'::jsonb WHERE id = ${IPO}::uuid`);
    await db.delete(schema.ipoIntermediaries).where(eq(schema.ipoIntermediaries.ipoId, IPO));
    const r = await recordDiscoveredLeadManagers({ invalidateIpoCache: async () => undefined }, IPO, ['Axis Capital Limited'], 'BSE', db as unknown as TransactionalIposWriter);
    expect(r.written).toBe(true);
    expect(await names()).toEqual(['Axis Capital Limited']);
  });

  it('IPORepository.create with lead managers files the BRLM rows', async () => {
    const repo = new IPORepository(db as never, noRedis);
    await db.execute(sql`DELETE FROM ipos WHERE id = ${IPO}::uuid`);
    const created = await repo.create({ id: IPO, companyName: 'LMC Proof Limited', slug: SLUG, category: 'MAINBOARD', segment: 'MAINBOARD', offeringType: 'IPO', status: 'UPCOMING', leadManagers: ['Axis Capital Limited'] } as never);
    expect(created.id).toBe(IPO);
    expect(await names()).toEqual(['Axis Capital Limited']);
  });

  it('an admin list edit of lead managers (applyAdminCorrigendumValue) moves the rows with the column', async () => {
    const opened = await readAdminList(db as never, IPO, 'lead_managers');
    const add = await writeAdminListChange(db as never, { ipoId: IPO, list: 'lead_managers', op: { kind: 'add', row: { name: 'JM Financial Limited' } }, actor: { name: 'lmc-admin', adminId: 'admin-lmc' }, entryPoint: 'test', expectedVersion: opened.version });
    expect(add.kind, JSON.stringify(add)).toBe('OK');
    expect(await column()).toEqual(await names());
    expect(await names()).toContain('JM Financial Limited');
  });

  it('a dropped firm takes its source records to field_sources_retired (OD-157), a kept firm keeps them', async () => {
    for (const key of ['axis capital', 'icici securities']) {
      await db.execute(sql`INSERT INTO field_sources (ipo_id, table_name, row_key, field_name, source)
        VALUES (${IPO}::uuid, 'ipo_intermediaries', ${'BRLM:' + key}, 'name', 'DRHP')`);
    }
    const repo = new IPORepository(db as never, noRedis);
    await repo.update(IPO, { leadManagers: ['Axis Capital Limited'] });
    const live = await db.execute(sql`SELECT row_key FROM field_sources WHERE ipo_id = ${IPO}::uuid AND table_name = 'ipo_intermediaries'`);
    const retired = await db.execute(sql`SELECT row_key FROM field_sources_retired WHERE ipo_id = ${IPO}::uuid AND table_name = 'ipo_intermediaries'`);
    expect(live.rows.map((r: any) => r.row_key)).toEqual(['BRLM:axis capital']);
    expect(retired.rows.map((r: any) => r.row_key)).toEqual(['BRLM:icici securities']);
  });

  it('a re-read clear of the lead manager column (OD-153/158, OD-177) removes the BRLM rows too', async () => {
    const cleared = await clearIpoColumnsForRereadAnswer(db as never, IPO, ['leadManagers']);
    expect(cleared).toEqual(['leadManagers']);
    expect(await names()).toEqual([]);
  });

  it('an admin-owned intermediaries list is never rewritten by a writer', async () => {
    await db.execute(sql`INSERT INTO field_protection_metadata (ipo_id, table_name, field_name, is_protected, auto_protected, manually_edited_at, manually_edited_by, edit_note, created_at, updated_at)
      VALUES (${IPO}::uuid, 'ipo_intermediaries', '*', true, true, now(), 'lmc-admin', 'proof', now(), now())`);
    const repo = new IPORepository(db as never, noRedis);
    await repo.update(IPO, { leadManagers: ['Kotak Mahindra Capital Company Limited'] });
    expect(await names()).toEqual(['Axis Capital Limited', 'ICICI Securities Limited']);
  });

  const drift = async () => {
    await db.delete(schema.ipoIntermediaries).where(eq(schema.ipoIntermediaries.ipoId, IPO));
    await seedBrlm([
      { name: 'Axis Capital Limited', key: 'axis capital', reg: 'INM000012029' },
      { name: 'Old Firm Limited', key: 'old firm' },
    ]);
  };

  it('a write that keeps the column rebuilds child rows that differ from it (E-lead-manager-child-drift)', async () => {
    await drift();
    const repo = new IPORepository(db as never, noRedis);
    await repo.updateReportingHolds(IPO, { leadManagers: ['Axis Capital Limited', 'ICICI Securities Limited'] } as never, { omitKept: () => ({}) });
    expect(await names()).toEqual(['Axis Capital Limited', 'ICICI Securities Limited']);
    expect((await brlmRows()).find((r) => r.name === 'Axis Capital Limited')?.reg).toBe('INM000012029');
  });

  it('a write of another column also rebuilds drifted child rows', async () => {
    await drift();
    await new IPORepository(db as never, noRedis).update(IPO, { sector: 'Banking' });
    expect(await names()).toEqual(['Axis Capital Limited', 'ICICI Securities Limited']);
  });

  it('a spelling or letter-case correction reaches the kept child row, which keeps its SEBI number', async () => {
    const repo = new IPORepository(db as never, noRedis);
    await repo.update(IPO, { leadManagers: ['AXIS Capital Limited', 'ICICI Securities Limited'] });
    expect(await names()).toEqual(['AXIS Capital Limited', 'ICICI Securities Limited']);
    expect((await brlmRows()).find((r) => r.name === 'AXIS Capital Limited')?.reg).toBe('INM000012029');
  });

  it('a column with no list never deletes child rows on an unrelated write', async () => {
    await db.execute(sql`UPDATE ipos SET lead_managers = NULL WHERE id = ${IPO}::uuid`);
    await new IPORepository(db as never, noRedis).update(IPO, { sector: 'Banking' });
    expect(await names()).toEqual(['Axis Capital Limited', 'ICICI Securities Limited']);
  });

  it('syncLeadManagerRows rebuilds drifted rows without writing the ipos row (the no-change cycle)', async () => {
    await drift();
    const before = await db.execute(sql`SELECT updated_at FROM ipos WHERE id = ${IPO}::uuid`);
    await new IPORepository(db as never, noRedis).syncLeadManagerRows(IPO);
    expect(await names()).toEqual(['Axis Capital Limited', 'ICICI Securities Limited']);
    const after = await db.execute(sql`SELECT updated_at FROM ipos WHERE id = ${IPO}::uuid`);
    expect(after.rows).toEqual(before.rows);
  });
});
