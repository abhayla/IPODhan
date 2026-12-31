/**
 * Workflow requirement 8.6 (OD-120) for a mainboard, an NSE SME and a BSE SME IPO, through the live
 * filing save path (`processPendingFilings` with the deps the document cycle builds): a corrigendum
 * clears nothing; the relaunch RHP clears a held price band and a held empty value and sends one
 * notice; each cleared value re-applies; a value set again survives the next filing of the relaunch.
 * Only the PDF reader, the stored file and the notice transport are replaced.
 *
 *   DATABASE_URL=.../ipodhan_test REDIS_URL=redis://127.0.0.1:6379/15 \
 *     npx vitest run --config vitest.integration.config.ts tests/integration/relaunch-clears-admin-by-type.integration.test.ts
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import { writeAdminFieldValue, readAdminFieldVersion } from '../../../packages/shared/src/services/admin-field-write';
import { buildRelaunchReapplyInput, readRelaunchReapplyVersion } from '../../../packages/shared/src/services/relaunch-reapply';
import type { AutoPersistDeps } from '../../src/services/filing-auto-persist.js';
import type { FilingExtraction } from '../../src/services/filing-persister.js';

const { notices } = vi.hoisted(() => {
  process.env.ENABLE_FILING_AUTO_PERSIST = 'true';
  process.env.ENABLE_SME_FILING_AUTO_PERSIST = 'true';
  process.env.ENABLE_DATA_CONSOLIDATION = 'true';
  process.env.CONSOLIDATION_PERCENTAGE = '100';
  process.env.ENABLE_SOURCE_TRACKING = 'true';
  return { notices: [] as Array<{ title: string; body?: string }> };
});

vi.mock('../../src/services/admin-alerts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/services/admin-alerts')>();
  const claims = new Set<string>();
  return {
    ...real,
    sendRelaunchClearedAlert: (summary: Parameters<typeof real.sendRelaunchClearedAlert>[0]) =>
      real.sendRelaunchClearedAlert(summary, {
        env: 'test',
        isClaimed: async (k: string) => claims.has(k),
        claim: async (k: string) => void claims.add(k),
        send: async (_severity: 'P2', title: string, o: { body?: string }) => {
          notices.push({ title, ...o });
          return { sent: true } as never;
        },
        record: async () => undefined,
        baseUrl: 'https://admin.example.test',
      }),
  };
});

const DATABASE_URL = process.env.DATABASE_URL;
const actor = { name: 'W8-04 Admin', adminId: 'w8-04-admin' };
const TYPES = [
  { type: 'mainboard', id: '00000000-0000-4000-8000-0000000a8041', segment: 'MAINBOARD', exchanges: '["NSE","BSE"]', lot: 140 },
  { type: 'NSE SME', id: '00000000-0000-4000-8000-0000000a8042', segment: 'SME', exchanges: '["NSE"]', lot: 1200 },
  { type: 'BSE SME', id: '00000000-0000-4000-8000-0000000a8043', segment: 'SME', exchanges: '["BSE"]', lot: 1200 },
] as const;

const cell = (value: number) => ({ value, page: 1, check: { name: 'test_fixture', passed: true } });
const offer = (docType: 'RHP' | 'PRICE_BAND_AD', floor: number, cap: number, lot: number) =>
  ({
    doc_type: docType,
    unit: 'million',
    fields: { price_band_floor: cell(floor), price_band_cap: cell(cap), lot_size: cell(lot), face_value: cell(10) },
  }) as FilingExtraction;

let db: (typeof import('@ipodhan/shared'))['db'];
let fap: typeof import('../../src/services/filing-auto-persist.js');
let deps: AutoPersistDeps;
let documents: InstanceType<(typeof import('@ipodhan/shared'))['DocumentRepository']>;
const extractions = new Map<string, FilingExtraction>();
const rows = (r: any) => (r.rows ?? r) as any[];
const tick = () => new Promise((r) => setTimeout(r, 25));

const stored = async (ipoId: string) =>
  rows(await db.execute(sql`
    SELECT i.price_range_min::text AS min, i.price_range_max::text AS max, d.fresh_issue::text AS "freshIssue"
      FROM ipos i LEFT JOIN ipo_details d ON d.ipo_id = i.id WHERE i.id = ${ipoId}::uuid`))[0];
const holds = async (ipoId: string) =>
  rows(await db.execute(sql`
    SELECT table_name || '.' || field_name AS f FROM field_protection_metadata
     WHERE ipo_id = ${ipoId}::uuid AND is_protected ORDER BY 1`)).map((r) => r.f as string);
const clearedRows = async (ipoId: string) =>
  rows(await db.execute(sql`
    SELECT id, table_name || '.' || field_name AS f, old_value FROM audit_logs
     WHERE ipo_id = ${ipoId}::uuid AND action_type = 'Relaunch Cleared' ORDER BY 2`));

async function adminWrite(ipoId: string, tableName: string, fieldName: string, opts: { value?: string; empty?: string }) {
  const v = await readAdminFieldVersion(db as never, ipoId, tableName, fieldName);
  const res = await writeAdminFieldValue(db as never, {
    ipoId, tableName, fieldName, value: opts.value,
    empty: opts.empty ? { reason: opts.empty } : undefined,
    mode: { kind: 'typed', sourceNote: 'RHP p.12 (W8-04 test)' },
    overrideReason: 'W8-04 test value', expectedVersion: v!.version, actor, entryPoint: 'w8-04-test',
  });
  expect(res.kind, JSON.stringify(res)).toBe('OK');
}

/** A filing as discovery stores it, then one pass of the live filing save path over the IPO. */
async function saveFiling(ipoId: string, type: string, extraction?: FilingExtraction) {
  await tick();
  const sha = Math.random().toString(16).slice(2).padEnd(64, '0');
  const doc = rows(await db.execute(sql`
    INSERT INTO documents (ipo_id, type, title, url, sha256, extraction_status, sequence_number)
    VALUES (${ipoId}::uuid, ${type}, ${'w8-04 ' + type}, ${`https://example.test/w8-04-${sha.slice(0, 12)}.pdf`}, ${sha}, 'PENDING',
            (SELECT coalesce(max(sequence_number), 0) + 1 FROM documents WHERE ipo_id = ${ipoId}::uuid))
    RETURNING id`))[0].id as string;
  if (extraction) extractions.set(type, extraction);
  await documents.invalidateForIpo(ipoId);
  const segment = TYPES.find((t) => t.id === ipoId)!.segment;
  const result = await fap.processPendingFilings({ id: ipoId, companyName: `W8 ${ipoId.slice(-4)}`, segment }, deps);
  const status = rows(await db.execute(sql`SELECT extraction_status::text AS s, extraction_error AS e FROM documents WHERE id = ${doc}::uuid`))[0];
  return { doc, result, status };
}

async function reapply(auditId: string) {
  const version = await readRelaunchReapplyVersion(db as never, auditId);
  const built = await buildRelaunchReapplyInput(db as never, auditId, actor, version!);
  expect(built.ok, JSON.stringify(built)).toBe(true);
  if (!built.ok) return;
  const res = await writeAdminFieldValue(db as never, built.input);
  expect(res.kind, JSON.stringify(res)).toBe('OK');
}

async function cleanup() {
  for (const { id } of TYPES) {
    await db.execute(sql`DELETE FROM audit_logs WHERE ipo_id = ${id}::uuid`);
    await db.execute(sql`DELETE FROM ipos WHERE id = ${id}::uuid`);
  }
}

describe.skipIf(!DATABASE_URL)('8.6 relaunch clears admin values and re-applies them, by IPO type (ipodhan_test)', () => {
  beforeAll(async () => {
    const shared = await import('@ipodhan/shared');
    db = shared.db;
    const name = rows(await db.execute(sql`SELECT current_database() AS d`))[0].d;
    if (name !== 'ipodhan_test') throw new Error(`refusing to run against ${name}`);
    documents = new shared.DocumentRepository(db, shared.getRedisClient());
    fap = await import('../../src/services/filing-auto-persist.js');
    deps = {
      ...fap.buildAutoPersistDeps(shared.getRedisClient()),
      fileExists: () => true,
      runExtractor: ({ docType }) => ({ ok: true, extraction: extractions.get(docType)! }) as never,
      runCorrigendumSuggestions: undefined,
    };
    await cleanup();
  }, 60_000);
  afterAll(async () => {
    if (db) await cleanup();
  });

  it.each(TYPES)('$type: corrigendum clears nothing, relaunch RHP clears with one notice, re-apply restores', async (t) => {
    const { id, lot } = t;
    await db.execute(sql`
      INSERT INTO ipos (id, company_name, slug, status, segment, offering_type, listing_exchanges, lot_size, face_value,
                        open_date, close_date, price_range_min, price_range_max)
      VALUES (${id}::uuid, ${`Wexford ${id.slice(-4)} Looms Limited`}, ${`w8-04-${id.slice(-4)}`}, 'UPCOMING', ${t.segment}, 'IPO',
              ${t.exchanges}, ${lot}, 10, '2026-06-23', '2026-06-25', 95, 99)`);
    await adminWrite(id, 'ipos', 'priceRangeMin', { value: '96' });
    await adminWrite(id, 'ipos', 'priceRangeMax', { value: '98' });
    await adminWrite(id, 'ipo_details', 'freshIssue', { empty: 'the draft figure did not apply' });
    const held = ['ipo_details.freshIssue', 'ipos.priceRangeMax', 'ipos.priceRangeMin'];
    await db.execute(sql`UPDATE ipos SET status = 'POSTPONED' WHERE id = ${id}::uuid`);
    notices.length = 0;

    // A corrigendum of the old offer, even one that states a new band, clears nothing.
    const corrigendum = await saveFiling(id, 'CORRIGENDUM');
    await db.transaction((tx) =>
      fap.writeReceiptAndReopen(tx as never, { id: corrigendum.doc, ipoId: id, type: 'CORRIGENDUM', filingDate: '2026-08-09', sha256: null }, [
        { tableName: 'ipos', rowKey: '', fieldName: 'priceRangeMin', value: '100' },
        { tableName: 'ipos', rowKey: '', fieldName: 'priceRangeMax', value: '105' },
      ])
    );
    expect(await holds(id)).toEqual(held);
    expect(await stored(id)).toMatchObject({ min: '96', max: '98', freshIssue: null });
    expect(await clearedRows(id)).toEqual([]);
    expect(notices).toEqual([]);

    // The relaunch RHP, saved by the live path: held values released, its own band stored, one notice.
    const rhp = await saveFiling(id, 'RHP', offer('RHP', 100, 105, lot));
    expect(rhp.status, JSON.stringify(rhp)).toMatchObject({ s: 'COMPLETED' });
    expect(await holds(id)).toEqual([]);
    expect(await stored(id)).toMatchObject({ min: '100', max: '105' });
    const audit = await clearedRows(id);
    expect(audit.map((a) => [a.f, a.old_value])).toEqual([
      ['ipo_details.freshIssue', null],
      ['ipos.priceRangeMax', '98'],
      ['ipos.priceRangeMin', '96'],
    ]);
    expect(notices).toHaveLength(1);
    for (const a of audit) expect(notices[0].body).toContain(`https://admin.example.test/api/admin/relaunch-reapply?audit=${a.id}`);
    expect(notices[0].body).toContain('you had blanked ipo_details.freshIssue');

    for (const a of [...audit].reverse()) await reapply(a.id);
    expect(await holds(id)).toEqual(held);
    expect(await stored(id)).toMatchObject({ min: '96', max: '98', freshIssue: null });

    // Another filing of the same relaunch: what the admin set again stays, and nothing new is sent.
    const ad = await saveFiling(id, 'PRICE_BAND_AD', offer('PRICE_BAND_AD', 101, 106, lot));
    expect(ad.status, JSON.stringify(ad)).toMatchObject({ s: 'COMPLETED' });
    expect(await holds(id)).toEqual(held);
    expect(await stored(id)).toMatchObject({ min: '96', max: '98', freshIssue: null });
    expect(notices).toHaveLength(1);
  }, 180_000);
});
