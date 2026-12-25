// E-doc-draft-value-stays (W7): the stored draft value of a field the final document was refused, on ipodhan_test.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { sql } from 'drizzle-orm';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { clearDraftValuesFinalRefused, clearOwnRefusedAbout } from '../../src/services/final-refusal-clear.js';

const RUN = Boolean(process.env.DATABASE_URL || process.env.TEST_DB_NAME);
const IPO = '00000000-0000-4000-8000-000000063001';
const DRHP = '00000000-0000-4000-8000-000000063101';
const RHP = '00000000-0000-4000-8000-000000063102';

describe.skipIf(!RUN)('stored draft values of fields the final document was refused (ipodhan_test)', () => {
  let db: any;
  const q = async (text: ReturnType<typeof sql>) => ((await db.execute(text)) as { rows: any[] }).rows;
  const wipe = async () => {
    for (const t of ['ipo_field_plan', 'field_sources', 'field_sources_retired', 'field_extraction_failures', 'field_protection_metadata', 'ipo_details']) {
      await db.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE ipo_id = ${IPO}::uuid`);
    }
    await db.execute(sql`DELETE FROM ipos WHERE id = ${IPO}::uuid`);
  };
  const refused = (table: string, field: string) =>
    db.execute(sql`INSERT INTO field_extraction_failures (ipo_id, table_name, field_name, row_key, rule_id, rank_attempted, cause)
      VALUES (${IPO}::uuid, ${table}, ${field}, '', 'DOC_CHECK:x', 'DRHP', 'RHP: refused')`);
  const from = (table: string, field: string, source: string, docType: string | null, witnesses: unknown = null) =>
    db.execute(sql`INSERT INTO field_sources (ipo_id, table_name, row_key, field_name, source, confidence, data_lineage, witnesses, updated_by)
      VALUES (${IPO}::uuid, ${table}, '', ${field}, ${source}, 100,
        ${JSON.stringify(docType ? { docType, documentId: docType === 'DRHP' ? DRHP : docType === 'RHP' ? RHP : '00000000-0000-4000-8000-000000063103' } : {})}::jsonb,
        ${witnesses === null ? null : JSON.stringify(witnesses)}::jsonb, 'TEST')`);
  const clear = () => clearDraftValuesFinalRefused(db, { ipoId: IPO, documentId: RHP, written: new Set() });

  beforeAll(async () => {
    db = await getTestDb();
    if ((await q(sql`SELECT current_database() AS d`))[0].d !== 'ipodhan_test') throw new Error('refusing a database that is not ipodhan_test');
  });
  afterAll(async () => {
    if (db) await wipe();
    await cleanupTestDb();
  });
  beforeEach(async () => {
    await wipe();
    await db.execute(sql`INSERT INTO ipos (id, company_name, slug, segment, offering_type, status, face_value, issue_size, company_website, lead_managers)
      VALUES (${IPO}::uuid, 'Zzq063 Testco Limited', 'zzq063-testco', 'SME', 'IPO', 'UPCOMING', 10, 150000000, 'https://zzq063.example', '["Zzq Capital Limited"]'::jsonb)`);
    await db.execute(sql`INSERT INTO ipo_details (ipo_id, fresh_issue, ofs_issue, data_source) VALUES (${IPO}::uuid, 1000, 500, 'DRHP')`);
  });

  const values = async () =>
    (await q(sql`SELECT i.face_value, i.issue_size, i.company_website, i.lead_managers, d.fresh_issue, d.ofs_issue
                   FROM ipos i JOIN ipo_details d ON d.ipo_id = i.id WHERE i.id = ${IPO}::uuid`))[0];

  it('clears draft and same-document values, and keeps exchange, admin, other-document and unrecorded ones', async () => {
    for (const [t, f] of [['ipos', 'issueSize'], ['ipos', 'faceValue'], ['ipos', 'companyWebsite'], ['ipos', 'leadManagers'], ['ipo_details', 'freshIssue'], ['ipo_details', 'ofsIssue']]) {
      await refused(t, f);
    }
    await from('ipos', 'issueSize', 'DRHP', 'DRHP'); // draft: cleared
    await from('ipos', 'leadManagers', 'DRHP', 'RHP'); // the refused document's own earlier read: cleared
    await from('ipos', 'faceValue', 'DRHP', 'DRHP', [{ source: 'NSE', value: 10 }]); // exchange confirms: kept
    await from('ipos', 'companyWebsite', 'DRHP', 'PRICE_BAND_AD'); // another document: kept
    await from('ipo_details', 'freshIssue', 'DRHP', 'DRHP'); // admin hold below: kept
    await db.execute(sql`INSERT INTO field_protection_metadata (table_name, field_name, ipo_id, is_protected) VALUES ('ipo_details', 'freshIssue', ${IPO}::uuid, true)`);
    // ofsIssue has no record: kept

    const result = await clear();
    expect(result.cleared).toEqual(['ipos.issueSize', 'ipos.leadManagers']);
    expect(result.kept.map((k) => k.field)).toEqual(['ipo_details.freshIssue', 'ipo_details.ofsIssue', 'ipos.companyWebsite', 'ipos.faceValue']);
    const after = await values();
    expect([after.issue_size, after.lead_managers]).toEqual([null, null]);
    expect([Number(after.face_value), after.company_website, Number(after.fresh_issue), Number(after.ofs_issue)]).toEqual([10, 'https://zzq063.example', 1000, 500]);
    expect(await q(sql`SELECT 1 FROM field_sources_retired WHERE ipo_id = ${IPO}::uuid`)).toHaveLength(2);
    expect((await clear()).cleared).toEqual([]);
  });

  it('leaves a value the refusal of a draft names', async () => {
    await db.execute(sql`INSERT INTO field_extraction_failures (ipo_id, table_name, field_name, row_key, rule_id, rank_attempted, cause)
      VALUES (${IPO}::uuid, 'ipos', 'issueSize', '', 'DOC_CHECK:x', 'DRHP', 'DRHP: refused')`);
    await from('ipos', 'issueSize', 'DRHP', 'DRHP');
    expect((await clear()).cleared).toEqual([]);
  });

  // OD-345: a stored split is cleared only when a newer reader refuses what an older read of the same document wrote.
  const OLD = 'extract_filing.py@2026-12-20a';
  const NEW = 'extract_filing.py@2026-12-24a';
  const SPLIT = 'ipo_details.allocationPct';
  it.each([
    ['a draft wrote it', 'DRHP', DRHP, OLD, true, false],
    ['the same read version wrote it', 'RHP', RHP, NEW, true, false],
    ['this read was empty (no refusal of its own)', 'RHP', RHP, OLD, false, false],
    ['an older read of the same document wrote it', 'RHP', RHP, OLD, true, true],
  ])('refused split where %s', async (_name, docType, documentId, version, refusedThisRead, cleared) => {
    await db.execute(sql`UPDATE ipo_details SET allocation_pct = '{"qib":50,"nii":15,"retail":35}'::jsonb WHERE ipo_id = ${IPO}::uuid`);
    await db.execute(sql`INSERT INTO field_sources (ipo_id, table_name, row_key, field_name, source, confidence, data_lineage, updated_by)
      VALUES (${IPO}::uuid, 'ipo_details', '', 'allocationPct', 'DRHP', 100, ${JSON.stringify({ docType, documentId, extractorVersion: version })}::jsonb, 'TEST')`);
    await db.execute(sql`INSERT INTO field_extraction_failures (ipo_id, table_name, field_name, row_key, rule_id, rank_attempted, cause)
      VALUES (${IPO}::uuid, 'ipo_details', 'allocationPct', '', 'DOC_CHECK:allocation', 'DRHP', 'RHP: check_failed')`);
    const result = await clearDraftValuesFinalRefused(db, {
      ipoId: IPO, documentId: RHP, written: new Set(), extractorVersion: NEW, refusedNow: new Set(refusedThisRead ? [SPLIT] : []),
    });
    expect(result.cleared.includes(SPLIT)).toBe(cleared);
    const stored = (await q(sql`SELECT allocation_pct FROM ipo_details WHERE ipo_id = ${IPO}::uuid`))[0].allocation_pct;
    expect(stored === null).toBe(cleared);
  });

  it('takes back the About its own document now refuses, and keeps one another document wrote', async () => {
    const AD = '00000000-0000-4000-8000-000000063103';
    const about = async () =>
      (await q(sql`SELECT i.company_description AS a, d.company_description AS b FROM ipos i JOIN ipo_details d ON d.ipo_id = i.id WHERE i.id = ${IPO}::uuid`))[0];
    const run = (documentId: string) => clearOwnRefusedAbout(db, { ipoId: IPO, documentId, written: new Set() });
    await db.execute(sql`UPDATE ipos SET company_description = 'risk text' WHERE id = ${IPO}::uuid`);
    await db.execute(sql`UPDATE ipo_details SET company_description = 'risk text' WHERE ipo_id = ${IPO}::uuid`);
    await from('ipos', 'companyDescription', 'DRHP', 'PRICE_BAND_AD');
    await from('ipo_details', 'companyDescription', 'DRHP', 'PRICE_BAND_AD');

    expect((await run(RHP)).cleared).toEqual([]);
    expect(await about()).toEqual({ a: 'risk text', b: 'risk text' });
    expect((await run(AD)).cleared).toEqual(['ipo_details.companyDescription', 'ipos.companyDescription']);
    expect(await about()).toEqual({ a: null, b: null });
  });
});
