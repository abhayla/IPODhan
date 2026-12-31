import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { db, getRedisClient } from '@ipodhan/shared';
import * as schema from '@ipodhan/shared/db/schema';
import { IpoFieldPlanRepository } from '../../../packages/shared/src/repositories/ipo-field-plan-repository';
import { IPORepository } from '@ipodhan/shared/repositories/ipo-repository';
import { writeAdminFieldValue, readAdminFieldVersion } from '@ipodhan/shared/services/admin-field-write';
import { writeAdminListChange, readAdminList, listRowKey } from '@ipodhan/shared/services/admin-list-write';
import { acceptCorrigendumSuggestion, dismissCorrigendumSuggestion } from '@ipodhan/shared/services/corrigendum-suggestions';
import { persistFilingExtraction } from '../../src/services/filing-persister.js';
import { buildFilingPersistDeps } from '../../src/services/filing-persist-deps.js';
import { buildAutoPersistDeps } from '../../src/services/filing-auto-persist.js';
import { plantFieldPlanForIpo, createIpoTypeShareLock } from '../../src/services/field-plan-planting.js';
import { walkFieldPlanForIPO } from '../../src/services/field-plan-walk.js';
import * as walkDepsModule from '../../src/services/field-plan-walk-deps.js';

/**
 * Requirement 8.4 (spec §9.2 item 9, OD-102, OD-295, OD-90): after an admin save, a document that prints
 * another value leaves the page unchanged and raises one suggestion naming the document and the page.
 * Every read goes through the production save path: `persistFilingExtraction`, then the document
 * cycle's own COMPLETED write (`setDocumentExtractionState`), then the field-plan walk.
 */
const redis = getRedisClient();
const tag = `w805-${Date.now().toString(36)}`;
const planRepo = new IpoFieldPlanRepository(db as never, redis as never);
const persisterDeps = buildFilingPersistDeps(redis);
const autoDeps = buildAutoPersistDeps(redis);
const actor = { name: 'w805-admin', adminId: 'w805-admin' };

const TYPES = [
  { label: 'mainboard', segment: 'MAINBOARD', exchanges: ['NSE', 'BSE'] as ('NSE' | 'BSE')[] },
  { label: 'NSE SME', segment: 'SME', exchanges: ['NSE'] as ('NSE' | 'BSE')[] },
  { label: 'BSE SME', segment: 'SME', exchanges: ['BSE'] as ('NSE' | 'BSE')[] },
] as const;

const OLD = 'Old Registrar Private Limited';
const ADMIN = 'Admin Registrar Private Limited';
const SECOND = 'Second Registrar Private Limited';
const THIRD = 'Third Registrar Private Limited';

const LINE: Record<string, (v: unknown) => string> = {
  registrar_name: (v) => `Registrar to the Offer: ${v}`,
  face_value: (v) => `Face value of Rs ${v} per equity share`,
  lead_managers: (v) => `Book Running Lead Managers: ${(v as string[]).join(', ')}`,
};

const made: string[] = [];
let seq = 0;

async function makeIpo(type: (typeof TYPES)[number]) {
  const n = ++seq;
  const [ipo] = await db
    .insert(schema.ipos)
    .values({
      companyName: `W805 ${tag} ${n} Limited`,
      slug: `${tag}-${n}`,
      status: 'UPCOMING',
      offeringType: 'IPO',
      segment: type.segment,
      category: type.segment,
      listingExchanges: type.exchanges,
      openDate: '2027-02-01',
      closeDate: '2027-02-03',
    } as never)
    .returning();
  made.push(ipo.id);
  await plantFieldPlanForIpo(
    { id: ipo.id, segment: type.segment, listingExchanges: type.exchanges },
    { fieldPlanRepository: planRepo as never, lockIpoType: createIpoTypeShareLock(db as never, (tx) => new IpoFieldPlanRepository(tx as never, redis as never)) }
  );
  return ipo.id;
}

/** A document we hold and have not read yet. */
async function file(ipoId: string, docType: string, filingDate: string) {
  const n = ++seq;
  const r = (await db.execute(sql`
    INSERT INTO documents (ipo_id, type, title, url, extraction_status, filing_date, sha256)
    VALUES (${ipoId}::uuid, ${docType}, ${`${tag} ${docType} ${n}`}, ${`https://example.invalid/${tag}-${n}.pdf`},
            'PENDING', ${filingDate}::date, ${`${tag}-${n}`})
    RETURNING id::text AS id`)) as unknown as { rows: { id: string }[] };
  return r.rows[0].id;
}

/** One read of a document, saved the way the document cycle saves it. `documentId` reads that one. */
async function read(ipoId: string, docType: string, filingDate: string, fields: Record<string, unknown>, documentId?: string) {
  const id = documentId ?? (await file(ipoId, docType, filingDate));
  const extraction = {
    doc_type: docType,
    unit: null,
    fields: Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, { value: v, check: { passed: true }, page: 6 }])),
    page_texts: [[6, Object.entries(fields).map(([k, v]) => LINE[k](v)).join('\n')]],
  };
  const summary = await persistFilingExtraction(ipoId, extraction as never, { docType: docType as never, apply: true, documentId: id } as never, persisterDeps);
  await autoDeps.setDocumentExtractionState({
    documentId: id,
    status: 'COMPLETED',
    receiptFields: summary.receipt_fields ?? [],
    refusedReceipts: summary.refused_receipts ?? [],
  } as never);
  return id;
}

/** The production walk; the exchange and Chittorgarh fetchers answer "not printed" (no network). */
async function walk(ipoId: string) {
  const nothing = async () => ({ outcome: 'NOT_PRINTED' }) as never;
  await walkFieldPlanForIPO(
    ipoId,
    {
      fieldPlanRepository: planRepo as never,
      orchestrator: walkDepsModule.buildFieldPlanWalkOrchestrator(),
      sourceFetchers: { DOC: walkDepsModule.buildFieldPlanWalkFetchers(redis as never).DOC, NSE: nothing, BSE: nothing, CHITTORGARH: nothing } as never,
      ipoRepository: new IPORepository(db as never, redis as never) as never,
      ...walkDepsModule.buildFieldPlanWalkReopenDeps(redis as never),
      ...walkDepsModule.buildFieldPlanWalkHoldDeps(redis as never),
    } as never,
    { deadlineMs: Number.MAX_SAFE_INTEGER, now: () => 0 } as never
  );
}

async function adminSave(ipoId: string, fieldName: string, value: string) {
  const v = await readAdminFieldVersion(db as never, ipoId, 'ipos', fieldName);
  const saved = await writeAdminFieldValue(db as never, {
    ipoId,
    tableName: 'ipos',
    fieldName,
    value,
    mode: { kind: 'typed', sourceNote: 'RHP page 7' },
    expectedVersion: v!.version,
    actor,
    entryPoint: 'test',
    overrideReason: 'requirement 8.4 proof',
  });
  expect(saved.kind, JSON.stringify(saved)).toBe('OK');
}

interface Suggestion {
  id: string;
  field: string;
  value: string;
  documentId: string | null;
  page: string | null;
  open: boolean;
}

async function suggestions(ipoId: string, field: string): Promise<Suggestion[]> {
  const r = (await db.execute(sql`
    SELECT id::text AS id, field_name AS field, value2 AS value, document_id::text AS "documentId",
           evidence->>'page' AS page, resolved_at IS NULL AS open
      FROM data_conflicts WHERE ipo_id = ${ipoId}::uuid AND field_name = ${field} ORDER BY detected_at, id`)) as unknown as { rows: Suggestion[] };
  return r.rows;
}

const open = async (ipoId: string, field: string) => (await suggestions(ipoId, field)).filter((s) => s.open);

async function page(ipoId: string) {
  const [i] = await db.select().from(schema.ipos).where(eq(schema.ipos.id, ipoId));
  return i;
}

describe('a newer document only suggests (requirement 8.4, real save path, ipodhan_test)', () => {
  beforeAll(async () => {
    const r = (await db.execute(sql`SELECT current_database() AS name`)) as unknown as { rows: { name: string }[] };
    if (!r.rows[0].name.includes('_test')) throw new Error(`Refusing to run against ${r.rows[0].name}`);
  });

  afterAll(async () => {
    for (const id of made) {
      for (const t of ['audit_logs', 'data_conflicts', 'field_sources', 'field_protection_metadata', 'ipo_field_plan', 'documents']) {
        await db.execute(sql`DELETE FROM ${sql.raw(t)} WHERE ipo_id = ${id}::uuid`);
      }
      await db.execute(sql`DELETE FROM ipos WHERE id = ${id}::uuid`);
    }
  }, 60000);

  it.each(TYPES)('$label: single values through every case', async (type) => {
    const ipoId = await makeIpo(type);
    await read(ipoId, 'DRHP', '2026-11-01', { registrar_name: OLD, face_value: 10 });
    await walk(ipoId);
    await adminSave(ipoId, 'registrar', ADMIN);
    await adminSave(ipoId, 'faceValue', '5');
    await walk(ipoId);
    expect(await suggestions(ipoId, 'registrar'), 'a document read before the save suggests nothing').toEqual([]);

    const second = await read(ipoId, 'RHP', '2026-12-01', { registrar_name: SECOND, face_value: 2 });
    for (const pass of ['after the read', 'after the walk']) {
      if (pass === 'after the walk') await walk(ipoId);
      expect((await page(ipoId)).registrar, pass).toBe(ADMIN);
      expect(Number((await page(ipoId)).faceValue), pass).toBe(5);
      for (const [field, value] of [['registrar', SECOND], ['faceValue', '2']]) {
        expect(await open(ipoId, field), `${field} ${pass}`).toMatchObject([{ value, documentId: second, page: '7' }]);
      }
    }

    await read(ipoId, 'RHP', '2026-12-01', { registrar_name: SECOND, face_value: 2 }, second);
    await walk(ipoId);
    expect(await suggestions(ipoId, 'registrar'), 'the same filing read again').toHaveLength(1);

    const [first] = await suggestions(ipoId, 'registrar');
    expect((await dismissCorrigendumSuggestion(db as never, first.id, actor.name, 'not relevant')).ok).toBe(true);
    await read(ipoId, 'RHP', '2026-12-01', { registrar_name: SECOND, face_value: 2 }, second);
    await db.execute(sql`UPDATE ipos SET status = 'OPEN' WHERE id = ${ipoId}::uuid`);
    await walk(ipoId);
    expect(await open(ipoId, 'registrar'), 'dismissed stays away on a re-read').toEqual([]);

    const third = await read(ipoId, 'PROSPECTUS', '2026-12-10', { registrar_name: THIRD });
    await walk(ipoId);
    expect(await open(ipoId, 'registrar')).toMatchObject([{ value: THIRD, documentId: third, page: '7' }]);

    const agreeing = await read(ipoId, 'PRICE_BAND_AD', '2026-12-11', { registrar_name: ADMIN });
    await walk(ipoId);
    expect((await suggestions(ipoId, 'registrar')).filter((s) => s.documentId === agreeing), 'agreement suggests nothing').toEqual([]);

    const [toAccept] = await open(ipoId, 'registrar');
    const version = (await readAdminFieldVersion(db as never, ipoId, 'ipos', 'registrar'))!.version;
    const accepted = await acceptCorrigendumSuggestion(db as never, toAccept.id, actor.name, 'the prospectus is right', version, actor.adminId);
    expect(accepted.ok, JSON.stringify(accepted)).toBe(true);
    expect((await page(ipoId)).registrar).toBe(THIRD);
    expect(await open(ipoId, 'registrar')).toEqual([]);
  }, 180000);

  // The walk asks a held field only while its plan row is claimable, so these three never got a suggestion.
  it.each([
    ['filled by an exchange', sql`UPDATE ipo_field_plan SET state = 'SUPPLIED', chosen_source = 'NSE', chosen_document_id = NULL, cause = NULL, last_attempt_at = now(), next_due_at = NULL`],
    ['settled as not printed', sql`UPDATE ipo_field_plan SET state = 'NOT_PRINTED', cause = NULL, last_attempt_at = now(), next_due_at = NULL`],
    ['missing', sql`DELETE FROM ipo_field_plan`],
  ] as const)('a held field whose plan row is %s still gets the suggestion', async (_label, change) => {
    const ipoId = await makeIpo(TYPES[0]);
    await read(ipoId, 'DRHP', '2026-11-01', { registrar_name: OLD });
    await walk(ipoId);
    await adminSave(ipoId, 'registrar', ADMIN);
    await db.execute(sql`${change} WHERE ipo_id = ${ipoId}::uuid AND table_name = 'ipos' AND field_name = 'registrar'`);

    const second = await read(ipoId, 'RHP', '2026-12-01', { registrar_name: SECOND });
    await walk(ipoId);

    expect((await page(ipoId)).registrar).toBe(ADMIN);
    expect(await open(ipoId, 'registrar')).toMatchObject([{ value: SECOND, documentId: second, page: '7' }]);
  }, 120000);

  it.each(TYPES)('$label: an admin-edited lead manager list gets one suggestion with document and page', async (type) => {
    const ipoId = await makeIpo(type);
    await read(ipoId, 'DRHP', '2026-11-01', { lead_managers: ['Alpha Capital Limited', 'Beta Securities Limited'] });
    const { version } = await readAdminList(db as never, ipoId, 'ipo_intermediaries');
    const changed = await writeAdminListChange(db as never, {
      ipoId,
      list: 'ipo_intermediaries',
      op: { kind: 'remove', rowKeys: [listRowKey('ipo_intermediaries', { role: 'BRLM', name: 'Beta Securities Limited' })], reason: 'not a lead manager' },
      actor,
      entryPoint: 'test',
      expectedVersion: version,
    } as never);
    expect(changed.kind, JSON.stringify(changed)).toBe('OK');

    const later = ['Alpha Capital Limited', 'Gamma Advisors Limited'];
    const second = await read(ipoId, 'RHP', '2026-12-01', { lead_managers: later });
    await walk(ipoId);
    await read(ipoId, 'RHP', '2026-12-01', { lead_managers: later }, second);
    await walk(ipoId);

    expect(await suggestions(ipoId, 'leadManagers')).toMatchObject([{ documentId: second, page: '7', open: true }]);
    const names = (await db.execute(sql`SELECT name FROM ipo_intermediaries WHERE ipo_id = ${ipoId}::uuid AND role = 'BRLM'`)) as unknown as { rows: { name: string }[] };
    expect(names.rows.map((r) => r.name)).toEqual(['Alpha Capital Limited']);
  }, 120000);

  it.each(TYPES)('$label: a document held before the save but first read after it suggests once', async (type) => {
    const ipoId = await makeIpo(type);
    await read(ipoId, 'DRHP', '2026-11-01', { registrar_name: OLD });
    const unread = await file(ipoId, 'RHP', '2026-12-01');
    await walk(ipoId);
    await adminSave(ipoId, 'registrar', ADMIN);

    await read(ipoId, 'RHP', '2026-12-01', { registrar_name: SECOND }, unread);
    await walk(ipoId);
    await read(ipoId, 'RHP', '2026-12-01', { registrar_name: SECOND }, unread);
    await walk(ipoId);

    expect((await page(ipoId)).registrar).toBe(ADMIN);
    expect(await suggestions(ipoId, 'registrar')).toMatchObject([{ value: SECOND, documentId: unread, page: '7', open: true }]);
  }, 120000);

  it.each(TYPES)('$label: a re-read of a document first read before the save suggests nothing', async (type) => {
    const ipoId = await makeIpo(type);
    const old = await read(ipoId, 'DRHP', '2026-11-01', { face_value: 10 });
    await walk(ipoId);
    await adminSave(ipoId, 'registrar', ADMIN);

    // A newer reader prints a field the first read did not: the document is still the one the admin knew.
    await read(ipoId, 'DRHP', '2026-11-01', { face_value: 10, registrar_name: OLD }, old);
    await walk(ipoId);

    expect(await suggestions(ipoId, 'registrar')).toEqual([]);
  }, 120000);

  it.each(TYPES)('$label: the same registrar spelled another way is not a difference', async (type) => {
    const ipoId = await makeIpo(type);
    await read(ipoId, 'DRHP', '2026-11-01', { registrar_name: OLD });
    await walk(ipoId);
    await adminSave(ipoId, 'registrar', ADMIN);

    for (const spelling of ['ADMIN REGISTRAR PRIVATE LIMITED', 'Admin   Registrar  Private Limited', 'Admin Registrar Pvt. Ltd.']) {
      await read(ipoId, 'RHP', '2026-12-01', { registrar_name: spelling });
      await walk(ipoId);
    }
    expect(await suggestions(ipoId, 'registrar')).toEqual([]);

    const other = await read(ipoId, 'PROSPECTUS', '2026-12-10', { registrar_name: 'SECOND REGISTRAR PVT. LTD.' });
    await walk(ipoId);
    expect(await open(ipoId, 'registrar')).toMatchObject([{ value: 'SECOND REGISTRAR PVT. LTD.', documentId: other }]);
  }, 180000);
});
