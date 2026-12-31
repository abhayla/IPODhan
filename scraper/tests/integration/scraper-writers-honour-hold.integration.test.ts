import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { sql, inArray, eq } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { IPORepository, FinancialDataRepository } from '@ipodhan/shared/repositories';
import { ListingPerformanceRepository } from '@ipodhan/shared/repositories/listing-performance-repository';
import {
  writeAdminFieldValue,
  readAdminFieldVersion,
  type AdminFieldWriteInput,
} from '@ipodhan/shared/services/admin-field-write';
import { FieldSourcesRepository } from '@ipodhan/shared';
import { writeAdminListChange, readAdminList, listRowKey } from '@ipodhan/shared/services/admin-list-write';
import { makeIpoDetailsWriter } from '../../src/services/filing-persist-deps';
import {
  recordDiscoveredLeadManagers,
  writeOpeningDayIpoFields,
  type TransactionalIposWriter,
} from '../../src/services/data-persister';
import { PeerCompanyRepository } from '../../src/repositories/peer-company-repository';
import { writeSegmentRepairRow } from '../../scripts/repair-segment-provenance';
import { loadPlanManifest } from '../../src/config/field-manifest-loader';

/**
 * Contract 2 item A2 part E — spec §9.2 item 19 (§2.7) for EVERY scraper writer shape, not only
 * consolidatedUpsertIPO: "the scraper re-checks the protection row inside the same transaction as its
 * write, so an admin save that lands in the middle of a cycle is never overwritten by that cycle."
 *
 * Each case: the writer's cycle has already decided its patch (its orchestrator-level protection
 * read saw no hold), then the admin saves through the REAL shared admin function
 * (`writeAdminFieldValue`), then the writer writes. Only an in-transaction re-read can keep the admin
 * value; remove it (field-hold.ts) and every case goes red on the stored value. The lock case holds
 * an admin transaction open and asserts the writer WAITS and then keeps the admin value (a blocking
 * loser looks like a skipping loser: the final stored value is what is asserted).
 *
 *   cd scraper && DATABASE_URL=postgresql://<app>:<pw>@127.0.0.1:15432/ipodhan_test REDIS_URL=redis://localhost:6379 \
 *     npx vitest run -c vitest.integration.config.ts tests/integration/scraper-writers-honour-hold.integration.test.ts
 */

const DATABASE_URL = process.env.DATABASE_URL;
const IPO = '00000000-0000-4000-8000-0000000a2e01';
const SLUG = 'a2e-writers-honour-hold-proof-ipo';
const noRedis = { get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async () => 0, keys: async () => [], scan: async () => ['0', []] } as never;

let pool: Pool;
let pool2: Pool;
let db: ReturnType<typeof drizzle<typeof schema>>;
let db2: ReturnType<typeof drizzle<typeof schema>>;

async function cleanup() {
  await db.delete(schema.auditLogs).where(inArray(schema.auditLogs.ipoId, [IPO]));
  await db.delete(schema.fieldSources).where(inArray(schema.fieldSources.ipoId, [IPO]));
  await db.delete(schema.fieldProtectionMetadata).where(inArray(schema.fieldProtectionMetadata.ipoId, [IPO]));
  await db.execute(sql`DELETE FROM ipos WHERE id = ${IPO}::uuid`); // cascades the child rows
}

async function adminSave(tableName: string, fieldName: string, value: unknown, empty = false) {
  const v = await readAdminFieldVersion(db as never, IPO, tableName, fieldName);
  const input: AdminFieldWriteInput = {
    ipoId: IPO,
    tableName,
    fieldName,
    ...(empty ? { empty: { reason: 'does not apply to this issue' } } : { value }),
    mode: { kind: 'typed', sourceNote: 'RHP page 7' },
    expectedVersion: v!.version,
    actor: { name: 'a2e-test-admin', adminId: 'admin-a2e-it' },
    entryPoint: 'test',
    overrideReason: 'proof fixture',
  };
  const r = await writeAdminFieldValue(db as never, input);
  expect(r.kind, JSON.stringify(r)).toBe('OK');
}

const one = async <T>(q: Promise<T[]>) => (await q)[0];

describe.skipIf(!DATABASE_URL)('A2e: every scraper writer honours the admin hold inside its write transaction (ipodhan_test)', () => {
  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL, options: '-c timezone=UTC' });
    pool2 = new Pool({ connectionString: DATABASE_URL, options: '-c timezone=UTC' });
    db = drizzle(pool, { schema });
    db2 = drizzle(pool2, { schema });
    await cleanup();
  });
  afterAll(async () => {
    if (db) await cleanup();
    await pool?.end();
    await pool2?.end();
  });
  beforeEach(async () => {
    await cleanup();
    await db.execute(sql`
      INSERT INTO ipos (id, company_name, slug, category, status, registrar, sector)
      VALUES (${IPO}::uuid, 'A2E Proof Limited', ${SLUG}, 'MAINBOARD', 'UPCOMING', 'Scraper Registrar Ltd', 'Scraper Sector')`);
  });

  it('IPORepository.update WITHOUT any option (base orchestrator, data-persister, rating, hints) keeps the admin value; unprotected fields still land', async () => {
    const repo = new IPORepository(db2 as never, noRedis);
    await adminSave('ipos', 'registrar', 'Admin Registrar Pvt Ltd');
    await repo.update(IPO, { registrar: 'Scraper Overwrite', sector: 'New Scraped Sector' });
    const row = await one(db.select({ r: schema.ipos.registrar, s: schema.ipos.sector }).from(schema.ipos).where(eq(schema.ipos.id, IPO)));
    expect(row).toEqual({ r: 'Admin Registrar Pvt Ltd', s: 'New Scraped Sector' });

    await adminSave('ipos', 'companyWebsite', 'https://admin.example.in');
    await repo.updateDocumentSourceHints(IPO, { companyWebsite: 'https://scraped.example.in', verifierUrl: 'https://v.example.in' });
    const hints = await one(db.select({ w: schema.ipos.companyWebsite, v: schema.ipos.verifierUrl }).from(schema.ipos).where(eq(schema.ipos.id, IPO)));
    expect(hints).toEqual({ w: 'https://admin.example.in', v: 'https://v.example.in' });
  });

  it('recordDiscoveredLeadManagers (raw ipos transaction, write-once guard) does not refill a list the admin cleared (OD-121)', async () => {
    // §9.2 item 8 (OD-107, OD-121): lead managers are a list; the admin clears it through the list write
    // (add then remove every row), which leaves it admin-EMPTY and held.
    const opened = await readAdminList(db as never, IPO, 'lead_managers');
    const add = await writeAdminListChange(db as never, { ipoId: IPO, list: 'lead_managers', op: { kind: 'add', row: { name: 'Temp Capital Limited' } }, actor: { name: 'a2e-admin', adminId: 'admin-a2e' }, entryPoint: 'test', expectedVersion: opened.version });
    expect(add.kind, JSON.stringify(add)).toBe('OK');
    const cleared = await writeAdminListChange(db as never, {
      ipoId: IPO,
      list: 'lead_managers',
      op: { kind: 'remove', rowKeys: [listRowKey('lead_managers', { name: 'Temp Capital Limited' })], reason: 'no BRLM named yet' },
      actor: { name: 'a2e-admin', adminId: 'admin-a2e' },
      entryPoint: 'test',
      expectedVersion: add.kind === 'OK' ? add.version : '',
    });
    expect(cleared.kind, JSON.stringify(cleared)).toBe('OK');
    const r = await recordDiscoveredLeadManagers(
      { invalidateIpoCache: async () => undefined },
      IPO,
      ['Axis Capital Limited'],
      'BSE',
      db2 as unknown as TransactionalIposWriter
    );
    expect(r.written).toBe(false);
    const row = await one(db.select({ lm: schema.ipos.leadManagers }).from(schema.ipos).where(eq(schema.ipos.id, IPO)));
    expect(row.lm === null || (Array.isArray(row.lm) && row.lm.length === 0)).toBe(true);
  });

  it('ipo_details writer: upsert keeps the admin value, and fillIssueTypeIfNull does not refill a cleared issueType', async () => {
    await db.execute(sql`INSERT INTO ipo_details (ipo_id, designated_exchange, data_source) VALUES (${IPO}::uuid, 'BSE', 'NSE')`);
    const writer = makeIpoDetailsWriter();
    await adminSave('ipo_details', 'designatedExchange', 'NSE');
    await writer.upsert(IPO, { designatedExchange: 'BSE', issueType: 'BOOK_BUILDING', dataSource: 'NSE' } as never);
    const d = await one(db.select({ x: schema.ipoDetails.designatedExchange, t: schema.ipoDetails.issueType }).from(schema.ipoDetails).where(eq(schema.ipoDetails.ipoId, IPO)));
    expect(d).toEqual({ x: 'NSE', t: 'BOOK_BUILDING' });

    await adminSave('ipo_details', 'issueType', null, true);
    expect(await writer.fillIssueTypeIfNull(IPO, 'FIXED_PRICE')).toBe(false);
    const d2 = await one(db.select({ t: schema.ipoDetails.issueType }).from(schema.ipoDetails).where(eq(schema.ipoDetails.ipoId, IPO)));
    expect(d2.t).toBeNull();
  });

  it('ipo_details writer: fillFreshOfsIfNull fills NULL legs only (a stored leg must agree), and never over an admin hold', async () => {
    await db.execute(sql`INSERT INTO ipo_details (ipo_id, data_source) VALUES (${IPO}::uuid, 'CHITTORGARH')`);
    const writer = makeIpoDetailsWriter();
    const vals = { freshIssue: '6800000000', ofsIssue: '2870000000' };
    const read = () => one(db.select({ f: schema.ipoDetails.freshIssue, o: schema.ipoDetails.ofsIssue }).from(schema.ipoDetails).where(eq(schema.ipoDetails.ipoId, IPO)));

    // one leg stored by a filing and it DISAGREES with the report: left whole
    await db.execute(sql`UPDATE ipo_details SET ofs_issue = 1500000000 WHERE ipo_id = ${IPO}::uuid`);
    expect(await writer.fillFreshOfsIfNull!(IPO, vals)).toEqual({ fresh: false, ofs: false });
    expect(await read()).toEqual({ f: null, o: '1500000000.00' });

    // one leg stored and it AGREES with the report (Lalbaba: DRHP fresh 680 cr, report OFS 287 cr): the missing leg is filled
    await db.execute(sql`UPDATE ipo_details SET ofs_issue = NULL, fresh_issue = 6800000000 WHERE ipo_id = ${IPO}::uuid`);
    expect(await writer.fillFreshOfsIfNull!(IPO, vals)).toEqual({ fresh: false, ofs: true });
    expect(await read()).toEqual({ f: '6800000000.00', o: '2870000000.00' });
    // the mirror: only OFS stored and agreeing, fresh is filled
    await db.execute(sql`UPDATE ipo_details SET fresh_issue = NULL WHERE ipo_id = ${IPO}::uuid`);
    expect(await writer.fillFreshOfsIfNull!(IPO, vals)).toEqual({ fresh: true, ofs: false });
    // and a full pair is never touched
    expect(await writer.fillFreshOfsIfNull!(IPO, { freshIssue: '1', ofsIssue: '1' })).toEqual({ fresh: false, ofs: false });
    await db.execute(sql`UPDATE ipo_details SET ofs_issue = NULL, fresh_issue = NULL WHERE ipo_id = ${IPO}::uuid`);

    // both NULL: filled together
    await db.execute(sql`UPDATE ipo_details SET ofs_issue = NULL WHERE ipo_id = ${IPO}::uuid`);
    await adminSave('ipo_details', 'freshIssue', null, true); // admin cleared fresh: held
    expect(await writer.fillFreshOfsIfNull!(IPO, vals)).toEqual({ fresh: false, ofs: false });
    expect(await read()).toEqual({ f: null, o: null });
  });

  it('W8-03: a value the admin DELETED stays empty after every writer brings it again (registrar, sector, website, revenue, listing price)', async () => {
    await db.execute(sql`UPDATE ipos SET company_website = 'https://old.example.in' WHERE id = ${IPO}::uuid`);
    await db.execute(sql`INSERT INTO financial_data (ipo_id, revenue_fy2024, eps) VALUES (${IPO}::uuid, 100.00, 1.00)`);
    await db.execute(sql`INSERT INTO listing_performance (ipo_id, listing_price, issue_price) VALUES (${IPO}::uuid, 100, 90)`);
    await adminSave('ipos', 'registrar', null, true);
    await adminSave('ipos', 'sector', null, true);
    await adminSave('ipos', 'companyWebsite', null, true);
    await adminSave('financial_data', 'revenueFy2024', null, true);
    await adminSave('listing_performance', 'listingPrice', null, true);

    const repo = new IPORepository(db2 as never, noRedis);
    for (let cycle = 0; cycle < 2; cycle++) {
      await repo.update(IPO, { registrar: 'Read Registrar Ltd', sector: 'Read Sector' });
      await repo.updateDocumentSourceHints(IPO, { companyWebsite: 'https://scraped.example.in', verifierUrl: 'https://v.example.in' });
      await new FinancialDataRepository(db2 as never, noRedis).upsert({ ipoId: IPO, revenueFy2024: '999.99', eps: '2.50' } as never);
      await new ListingPerformanceRepository(db2 as never, noRedis).upsert({ ipoId: IPO, listingPrice: 150, issuePrice: 95 } as never);
    }

    const i = await one(db.select({ r: schema.ipos.registrar, s: schema.ipos.sector, w: schema.ipos.companyWebsite }).from(schema.ipos).where(eq(schema.ipos.id, IPO)));
    expect(i).toEqual({ r: null, s: null, w: null });
    const f = await one(db.select({ r: schema.financialData.revenueFy2024, e: schema.financialData.eps }).from(schema.financialData).where(eq(schema.financialData.ipoId, IPO)));
    expect(f).toEqual({ r: null, e: '2.50' });
    const lp = await one(db.select({ l: schema.listingPerformance.listingPrice, i: schema.listingPerformance.issuePrice }).from(schema.listingPerformance).where(eq(schema.listingPerformance.ipoId, IPO)));
    expect(lp).toEqual({ l: null, i: 95 });
  });

  it('FinancialDataRepository.upsert keeps the admin-held field; others update', async () => {
    await db.execute(sql`INSERT INTO financial_data (ipo_id, revenue_fy2024, eps) VALUES (${IPO}::uuid, 100.00, 1.00)`);
    await adminSave('financial_data', 'revenueFy2024', '250.50');
    await new FinancialDataRepository(db2 as never, noRedis).upsert({ ipoId: IPO, revenueFy2024: '999.99', eps: '2.50' } as never);
    const f = await one(db.select({ r: schema.financialData.revenueFy2024, e: schema.financialData.eps }).from(schema.financialData).where(eq(schema.financialData.ipoId, IPO)));
    expect(f).toEqual({ r: '250.50', e: '2.50' });
  });

  it('ListingPerformanceRepository.upsert waits on an OPEN admin transaction, then keeps the admin value', async () => {
    await db.execute(sql`INSERT INTO listing_performance (ipo_id, listing_price, issue_price) VALUES (${IPO}::uuid, 100, 90)`);
    // Admin transaction on connection 1 (the writeAdminFieldValue lock order), held open.
    const c1 = await pool.connect();
    await c1.query('BEGIN');
    await c1.query(`SELECT 1 FROM ipos WHERE id = $1 FOR NO KEY UPDATE`, [IPO]);
    await c1.query(`UPDATE listing_performance SET listing_price = 123 WHERE ipo_id = $1`, [IPO]);
    await c1.query(`INSERT INTO field_protection_metadata (table_name, field_name, ipo_id, is_protected) VALUES ('listing_performance','listingPrice',$1,true)`, [IPO]);
    let done = false;
    const writer = new ListingPerformanceRepository(db2 as never, noRedis)
      .upsert({ ipoId: IPO, listingPrice: 150, issuePrice: 95 } as never)
      .then(() => { done = true; });
    await new Promise((r) => setTimeout(r, 400));
    expect(done).toBe(false);
    await c1.query('COMMIT');
    c1.release();
    await writer;
    const lp = await one(db.select({ l: schema.listingPerformance.listingPrice, i: schema.listingPerformance.issuePrice }).from(schema.listingPerformance).where(eq(schema.listingPerformance.ipoId, IPO)));
    expect(lp).toEqual({ l: 123, i: 95 });
  });
  it('peer replace (nullNeverOverwrites) waits on an OPEN admin peer save, then writes the ADMIN value, not a pre-lock snapshot', async () => {
    await db.execute(sql`
      INSERT INTO peer_companies (ipo_id, company_name, normalized_name, pe_ratio, eps, is_listed)
      VALUES (${IPO}::uuid, 'Peer One Ltd', 'peer one', 10.00, 1.00, true)`);
    // Admin transaction on connection 1, in writeAdminFieldValue's order: ipos lock, value, hold. Held open.
    const c1 = await pool.connect();
    await c1.query('BEGIN');
    await c1.query(`SELECT 1 FROM ipos WHERE id = $1 FOR NO KEY UPDATE`, [IPO]);
    await c1.query(`UPDATE peer_companies SET pe_ratio = 42.42 WHERE ipo_id = $1 AND normalized_name = 'peer one'`, [IPO]);
    await c1.query(
      `INSERT INTO field_protection_metadata (table_name, field_name, ipo_id, is_protected) VALUES ('peer_companies:peer one','peRatio',$1,true)`,
      [IPO]
    );
    let done = false;
    const writer = new PeerCompanyRepository(db2 as never)
      .replaceForIpo(IPO, [{ ipoId: IPO, companyName: 'Peer One Ltd', normalizedName: 'peer one', peRatio: '15.00', eps: '2.00' } as never], {
        nullNeverOverwrites: true,
      })
      .then(() => { done = true; });
    await new Promise((r) => setTimeout(r, 400));
    expect(done).toBe(false);
    await c1.query('COMMIT');
    c1.release();
    await writer;
    const rows = await db.select({ pe: schema.peerCompanies.peRatio, eps: schema.peerCompanies.eps }).from(schema.peerCompanies).where(eq(schema.peerCompanies.ipoId, IPO));
    expect(rows).toEqual([{ pe: '42.42', eps: '2.00' }]);
  });

  it('peer fillGapsOnly never re-inserts under a key the admin holds with no stored row', async () => {
    await db.execute(sql`
      INSERT INTO field_protection_metadata (table_name, field_name, ipo_id, is_protected)
      VALUES ('peer_companies:gone peer', 'peRatio', ${IPO}::uuid, true)`);
    await new PeerCompanyRepository(db2 as never).replaceForIpo(
      IPO,
      [
        { ipoId: IPO, companyName: 'Gone Peer Ltd', normalizedName: 'gone peer', peRatio: '9.00' } as never,
        { ipoId: IPO, companyName: 'New Peer Ltd', normalizedName: 'new peer', peRatio: '8.00' } as never,
      ],
      { fillGapsOnly: true }
    );
    const rows = await db.select({ k: schema.peerCompanies.normalizedName }).from(schema.peerCompanies).where(eq(schema.peerCompanies.ipoId, IPO));
    expect(rows.map((r) => r.k)).toEqual(['new peer']);
  });

  it('OD-131: a scraper write that an admin hold dropped writes NO provenance; field_sources still says ADMIN with the admin value', async () => {
    await adminSave('ipos', 'registrar', 'Admin Registrar Pvt Ltd');
    const before = await db
      .select({ src: schema.fieldSources.source, v: schema.fieldSources.previousValue, l: schema.fieldSources.dataLineage, c: schema.fieldSources.confidence })
      .from(schema.fieldSources)
      .where(sql`${schema.fieldSources.ipoId} = ${IPO}::uuid AND ${schema.fieldSources.tableName} = 'ipos' AND ${schema.fieldSources.fieldName} = 'registrar'`);
    expect(before.map((r) => r.src)).toEqual(['ADMIN']);

    const repo = new IPORepository(db2 as never, noRedis);
    const existing = await one(db.select().from(schema.ipos).where(eq(schema.ipos.id, IPO)));
    const res = await writeOpeningDayIpoFields({
      ipoRepository: repo as never,
      fieldSources: new FieldSourcesRepository(db2 as never, noRedis) as never,
      sourceTrackingEnabled: true,
      source: 'NSE',
      existing: existing as never,
      set: { registrar: 'NSE Registrar Overwrite', sector: 'NSE Sector' },
      slug: SLUG,
      segment: 'MAINBOARD',
      sourceKeys: null,
      boundBy: 'scraper:NSE',
      confidence: 90,
      alreadyTracked: [],
    });
    expect(res.written).toEqual({ sector: 'NSE Sector' });
    expect(res.fieldSources).toEqual(['sector']);
    const after = await db
      .select({ f: schema.fieldSources.fieldName, src: schema.fieldSources.source, v: schema.fieldSources.previousValue, l: schema.fieldSources.dataLineage, c: schema.fieldSources.confidence })
      .from(schema.fieldSources)
      .where(sql`${schema.fieldSources.ipoId} = ${IPO}::uuid AND ${schema.fieldSources.tableName} = 'ipos' AND ${schema.fieldSources.fieldName} IN ('registrar','sector')`);
    const byField = Object.fromEntries(after.map((r) => [r.f, r]));
    expect(byField.registrar).toEqual({ f: 'registrar', ...before[0] });
    expect(byField.sector?.src).toBe('NSE');
    const row = await one(db.select({ r: schema.ipos.registrar }).from(schema.ipos).where(eq(schema.ipos.id, IPO)));
    expect(row.r).toBe('Admin Registrar Pvt Ltd');
  });

  it('OD-131 at the write point: a non-ADMIN provenance upsert on an admin-held field keeps source, value, lineage and author ADMIN, but still refreshes the witnesses', async () => {
    await adminSave('ipos', 'registrar', 'Admin Registrar Pvt Ltd');
    const sel = () =>
      db
        .select({
          src: schema.fieldSources.source,
          v: schema.fieldSources.previousValue,
          ps: schema.fieldSources.previousSource,
          l: schema.fieldSources.dataLineage,
          c: schema.fieldSources.confidence,
          by: schema.fieldSources.updatedBy,
          w: schema.fieldSources.witnesses,
          t: schema.fieldSources.updatedAt,
        })
        .from(schema.fieldSources)
        .where(sql`${schema.fieldSources.ipoId} = ${IPO}::uuid AND ${schema.fieldSources.tableName} = 'ipos' AND ${schema.fieldSources.fieldName} = 'registrar'`);
    const [before] = await sel();
    expect(before.src).toBe('ADMIN');

    // The opening-day decision call, a no-op consolidation commit and the issue-type fill all
    // reach provenance through this one upsert (A2-E round-2 review gaps 2, 3, 5).
    const witnesses = [{ source: 'NSE', status: 'SUPPLIED', value: 'NSE Registrar Overwrite', at: '2026-09-29T02:00:00.000Z' }];
    await new FieldSourcesRepository(db2 as never, noRedis).trackFieldUpdate({
      ipoId: IPO,
      tableName: 'ipos',
      fieldName: 'registrar',
      source: 'NSE',
      confidence: 90,
      previousValue: 'NSE Registrar Overwrite',
      previousSource: 'CHITTORGARH',
      dataLineage: { tool: 'a2e-proof', note: 'scraper provenance write' },
      updatedBy: 'scraper:NSE',
      witnesses: witnesses as never,
    } as never);

    const [after] = await sel();
    // The time too: it starts the editor's version token and is shown as when the admin set it.
    expect({ src: after.src, v: after.v, ps: after.ps, l: after.l, c: after.c, by: after.by, t: after.t }).toEqual({
      src: before.src,
      v: before.v,
      ps: before.ps,
      l: before.l,
      c: before.c,
      by: before.by,
      t: before.t,
    });
    expect(after.w).toEqual(witnesses);
  });

  it('applyIssueSizeRepair --undo (restoreUpdatedAt) does not put back a before-image over an admin-held issueSize, and reports it', async () => {
    await adminSave('ipos', 'issueSize', '5000000000');
    const r = await new IPORepository(db2 as never, noRedis).applyIssueSizeRepair(IPO, '1', '2026-09-01 00:00:00');
    expect(r.dropped).toEqual(['issueSize']);
    const row = await one(db.select({ s: schema.ipos.issueSize }).from(schema.ipos).where(eq(schema.ipos.id, IPO)));
    expect(Number(row.s)).toBe(5000000000);
  });

  it('#1272 repair-segment-provenance: a segment the admin holds is never overwritten or blanked, and no provenance is written; an unheld segment is', async () => {
    // segment is plan-invalidating (§2.8); a repair tool is not one of §2.7's two system releases.
    await db.execute(sql`UPDATE ipos SET segment = 'SME' WHERE id = ${IPO}::uuid`);
    await db.insert(schema.fieldProtectionMetadata).values({ ipoId: IPO, tableName: 'ipos', fieldName: 'segment', isProtected: true, manuallyEditedBy: 'a2e-test-admin' });
    const provenance = { ipoId: IPO, fieldName: 'segment', source: 'NSE' as const, confidence: 100, previousValue: 'SME', dataLineage: { tool: 'test' }, updatedBy: 'SYSTEM_TEST_1272' };
    expect(await writeSegmentRepairRow(db2 as never, { ipoId: IPO, newSegment: 'MAINBOARD', provenance, manifest: loadPlanManifest() })).toBe('held');
    expect(await writeSegmentRepairRow(db2 as never, { ipoId: IPO, newSegment: null, provenance: null, manifest: loadPlanManifest() })).toBe('held');
    const held = await one(db.select({ s: schema.ipos.segment }).from(schema.ipos).where(eq(schema.ipos.id, IPO)));
    expect(held.s).toBe('SME');
    const fs = await db.select({ id: schema.fieldSources.id }).from(schema.fieldSources).where(eq(schema.fieldSources.ipoId, IPO));
    expect(fs).toEqual([]);

    // Control: the same write on an unheld segment lands, value and provenance together.
    await db.delete(schema.fieldProtectionMetadata).where(eq(schema.fieldProtectionMetadata.ipoId, IPO));
    expect(await writeSegmentRepairRow(db2 as never, { ipoId: IPO, newSegment: 'MAINBOARD', provenance, manifest: loadPlanManifest() })).toBe('written');
    const written = await one(db.select({ s: schema.ipos.segment }).from(schema.ipos).where(eq(schema.ipos.id, IPO)));
    expect(written.s).toBe('MAINBOARD');
    const src = await one(db.select({ s: schema.fieldSources.source }).from(schema.fieldSources).where(eq(schema.fieldSources.ipoId, IPO)));
    expect(src.s).toBe('NSE');
  });
});
