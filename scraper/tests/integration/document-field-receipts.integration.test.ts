/**
 * Item 6 (spec §2.5, OD-91) on the real database (ipodhan_test only):
 * the COMPLETED-transaction helper writes a document's receipt and reopens
 * SUPPLIED -> PENDING (superseded_by set) only the plan rows the document
 * outranks AND whose field is in its receipt. A row whose field is not in the
 * receipt, and a row chosen from a CORRIGENDUM-outranked prospectus, stay put.
 *
 *   DATABASE_URL=postgresql://ipodhan_app:<pw>@127.0.0.1:15432/ipodhan_test REDIS_HOST=127.0.0.1 \
 *     npx vitest run --config vitest.integration.config.ts tests/integration/document-field-receipts.integration.test.ts
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import * as schema from '../../../packages/shared/src/db/schema';
import { writeReceiptAndReopen } from '../../src/services/filing-auto-persist';

const DATABASE_URL = process.env.DATABASE_URL;
const IPO = '00000000-0000-4000-8000-0000000d6a01';
let pool: Pool;
let db: ReturnType<typeof drizzle<typeof schema>>;
const rows = (r: any) => (r.rows ?? r) as any[];

async function doc(type: string): Promise<string> {
  const r = await db.execute(sql`
    INSERT INTO documents (ipo_id, type, title, url, extraction_status, sequence_number)
    VALUES (${IPO}::uuid, ${type}, ${'item6 ' + type}, ${'https://example.test/item6-' + type + '-' + Math.random().toString(36).slice(2) + '.pdf'}, 'COMPLETED',
            (SELECT coalesce(max(sequence_number), 0) + 1 FROM documents WHERE ipo_id = ${IPO}::uuid))
    RETURNING id`);
  return rows(r)[0].id;
}
async function plan(table: string, field: string, chosen: string, type: string): Promise<string> {
  const r = await db.execute(sql`
    INSERT INTO ipo_field_plan (ipo_id, table_name, row_key, field_name, state, chosen_document_id, chosen_document_type, manifest_version)
    VALUES (${IPO}::uuid, ${table}, '', ${field}, 'SUPPLIED', ${chosen}::uuid, ${type}, 2) RETURNING id`);
  return rows(r)[0].id;
}
async function state(id: string) {
  return rows(await db.execute(sql`SELECT state::text AS state, superseded_by FROM ipo_field_plan WHERE id = ${id}::uuid`))[0];
}

describe.skipIf(!DATABASE_URL)('document_field_receipts + reopen on the COMPLETED path (ipodhan_test)', () => {
  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL, max: 2, options: '-c timezone=UTC' });
    db = drizzle(pool, { schema });
    const name = rows(await db.execute(sql`SELECT current_database() AS d`))[0].d;
    if (name !== 'ipodhan_test') throw new Error(`refusing to run against ${name}`);
    await db.execute(sql`DELETE FROM ipos WHERE id = ${IPO}::uuid`);
    await db.execute(sql`
      INSERT INTO ipos (id, company_name, slug, status, segment)
      VALUES (${IPO}::uuid, 'Item Six Receipts Ltd', 'item-six-receipts-ltd', 'UPCOMING', 'MAINBOARD')`);
  });
  afterAll(async () => {
    if (!pool) return;
    await db.execute(sql`DELETE FROM ipos WHERE id = ${IPO}::uuid`);
    await pool.end();
  });

  it('prospectus-reopens-only-receipted-fields, in one call; a corrigendum reopens nothing', async () => {
    const rhp = await doc('RHP');
    const pba = await doc('PRICE_BAND_AD');
    const desc = await plan('ipos', 'company_description', rhp, 'RHP');
    const face = await plan('ipo_details', 'face_value', pba, 'PRICE_BAND_AD');
    const fresh = await plan('ipo_details', 'fresh_issue', pba, 'PRICE_BAND_AD');

    const corr = await doc('CORRIGENDUM');
    const none = await writeReceiptAndReopen(
      db as never,
      { id: corr, ipoId: IPO, type: 'CORRIGENDUM', filingDate: '2026-09-20', sha256: null },
      [{ tableName: 'ipos', rowKey: '', fieldName: 'companyDescription' }]
    );
    expect(none.reopenedIds).toEqual([]);

    const pro = await doc('PROSPECTUS');
    const res = await writeReceiptAndReopen(
      db as never,
      { id: pro, ipoId: IPO, type: 'PROSPECTUS', filingDate: null, sha256: null },
      [
        { tableName: 'ipos', rowKey: '', fieldName: 'companyDescription' },
        { tableName: 'ipo_details', rowKey: '', fieldName: 'faceValue' },
      ]
    );
    expect(res.reopenedIds.sort()).toEqual([desc, face].sort());
    expect(await state(desc)).toEqual({ state: 'PENDING', superseded_by: pro });
    expect(await state(face)).toEqual({ state: 'PENDING', superseded_by: pro });
    expect(await state(fresh)).toEqual({ state: 'SUPPLIED', superseded_by: null });

    const receipt = rows(
      await db.execute(sql`SELECT table_name, field_name FROM document_field_receipts WHERE document_id = ${pro}::uuid ORDER BY 1, 2`)
    );
    expect(receipt).toEqual([
      { table_name: 'ipo_details', field_name: 'faceValue' },
      { table_name: 'ipos', field_name: 'companyDescription' },
    ]);
  });

  it('the REAL setDocumentExtractionState commits status + receipt + reopen together, and rolls all back together', async () => {
    const { buildAutoPersistDeps } = await import('../../src/services/filing-auto-persist');
    const deps = buildAutoPersistDeps({} as never);
    const rhp = await doc('RHP');
    const row = await plan('ipos', 'cin', rhp, 'RHP');
    const pro = rows(await db.execute(sql`
      INSERT INTO documents (ipo_id, type, title, url, extraction_status, sequence_number)
      VALUES (${IPO}::uuid, 'PROSPECTUS', 'item6 tx', 'https://example.test/item6-tx.pdf', 'IN_PROGRESS',
              (SELECT coalesce(max(sequence_number), 0) + 1 FROM documents WHERE ipo_id = ${IPO}::uuid))
      RETURNING id`))[0].id;

    // A receipt that cannot be written (field_name longer than varchar(100)) must roll back the
    // COMPLETED status and the reopen with it — they are one transaction.
    await expect(
      deps.setDocumentExtractionState({
        documentId: pro,
        status: 'COMPLETED',
        error: null,
        retryCount: 0,
        receiptFields: [
          { tableName: 'ipos', rowKey: '', fieldName: 'cin', value: 'L1' },
          { tableName: 'ipos', rowKey: '', fieldName: 'x'.repeat(150), value: null },
        ],
      })
    ).rejects.toThrow();
    const after = rows(await db.execute(sql`SELECT extraction_status FROM documents WHERE id = ${pro}::uuid`))[0];
    expect(after.extraction_status).toBe('IN_PROGRESS');
    expect(await state(row)).toEqual({ state: 'SUPPLIED', superseded_by: null });
    expect(rows(await db.execute(sql`SELECT 1 FROM document_field_receipts WHERE document_id = ${pro}::uuid`)).length).toBe(0);

    await deps.setDocumentExtractionState({
      documentId: pro,
      status: 'COMPLETED',
      error: null,
      retryCount: 0,
      receiptFields: [{ tableName: 'ipos', rowKey: '', fieldName: 'cin', value: 'L1' }],
    });
    const done = rows(await db.execute(sql`SELECT extraction_status FROM documents WHERE id = ${pro}::uuid`))[0];
    expect(done.extraction_status).toBe('COMPLETED');
    expect(await state(row)).toEqual({ state: 'PENDING', superseded_by: pro });
    expect(rows(await db.execute(sql`SELECT value FROM document_field_receipts WHERE document_id = ${pro}::uuid`))).toEqual([{ value: 'L1' }]);
  });

  // E-W12-doc-merge-evidence: the quote and page are kept on the document's record and read back for the merge write.
  it('a receipt keeps its quote, page and calculated inputs, a re-read replaces them, and the walk reads them back', async () => {
    const { makeReceiptProofReader } = await import('../../src/services/field-plan-walk-deps');
    const read = makeReceiptProofReader(db as never);
    const pro = await doc('PROSPECTUS');
    const target = { id: pro, ipoId: IPO, type: 'PROSPECTUS', filingDate: null, sha256: null };
    const inputs = [{ value: 1750.62, quote: '1,750.62 aggregating Qualified Institutional Bidders', page: 1 }];
    await writeReceiptAndReopen(db as never, target, [
      { tableName: 'ipos', rowKey: '', fieldName: 'cin', value: 'U45201DL2003PLC120995', quote: 'CORPORATE IDENTITY NUMBER: U45201DL2003PLC120995', page: 1 },
      { tableName: 'ipos', rowKey: '', fieldName: 'issueSize', value: '1750620000', derivedFrom: { inputs, scale: 1_000_000 } },
      { tableName: 'ipos', rowKey: '', fieldName: 'registrar', value: 'Bigshare' },
    ]);

    expect(await read(pro, 'ipos', '', 'cin')).toEqual({ value: 'U45201DL2003PLC120995', proof: { quote: 'CORPORATE IDENTITY NUMBER: U45201DL2003PLC120995', page: 1 } });
    expect(await read(pro, 'ipos', '', 'issueSize')).toEqual({ value: '1750620000', proof: { derivedFrom: inputs, scale: 1_000_000 } });
    expect(await read(pro, 'ipos', '', 'registrar')).toEqual({ value: 'Bigshare', proof: null });

    await writeReceiptAndReopen(db as never, target, [{ tableName: 'ipos', rowKey: '', fieldName: 'cin', value: 'L1' }]);
    expect(await read(pro, 'ipos', '', 'cin')).toEqual({ value: 'L1', proof: null });
  });

  it('reads the same RHP twice: the field the second read refuses loses its receipt and quote', async () => {
    const { buildAutoPersistDeps } = await import('../../src/services/filing-auto-persist');
    const rhp = await doc('RHP');
    const deps = buildAutoPersistDeps({} as never);
    const read = (receiptFields: unknown[], refusedReceipts: unknown[]) =>
      deps.setDocumentExtractionState({ documentId: rhp, status: 'COMPLETED', error: null, receiptFields, refusedReceipts } as never);
    const held = async () =>
      rows(await db.execute(sql`SELECT field_name FROM document_field_receipts WHERE document_id = ${rhp}::uuid ORDER BY 1`)).map((r) => r.field_name);
    const size = { tableName: 'ipos', rowKey: '', fieldName: 'issueSize', value: '1750620000.00', quote: 'aggregating to Rs 1,750.62 million', page: 1 };
    const face = { tableName: 'ipo_details', rowKey: '', fieldName: 'faceValue', value: '10', quote: 'face value of Rs 10 each', page: 1 };

    await read([size, face], []);
    expect(await held()).toEqual(['faceValue', 'issueSize']);
    await read([face], [{ tableName: 'ipos', rowKey: '', fieldName: 'issueSize' }]);
    expect(await held()).toEqual(['faceValue']);
  });

  // Group 11 (R-GROUP11 B1): every way a re-read can drop a value, against every reader of the receipt.
  it.each([
    ['a refusal the read names (write check, field rule, hold, reader REFUSED)', true],
    ['a drop it does not name (another company\'s table emptied, a value no longer read)', false],
  ])('%s leaves the walk no quote and the admin no page', async (_how, named) => {
    const { buildAutoPersistDeps } = await import('../../src/services/filing-auto-persist');
    const { makeReceiptProofReader } = await import('../../src/services/field-plan-walk-deps');
    const rhp = await doc('RHP');
    const deps = buildAutoPersistDeps({} as never);
    const proofOf = (table: string, field: string) => makeReceiptProofReader(db as never)(rhp, table, '', field);
    const size = { tableName: 'ipos', rowKey: '', fieldName: 'issueSize', value: '1750620000.00', quote: 'aggregating to Rs 1,750.62 million', page: 3 };
    const face = { tableName: 'ipo_details', rowKey: '', fieldName: 'faceValue', value: '10', quote: 'face value of Rs 10 each', page: 1 };
    const read = (receiptFields: unknown[], refusedReceipts: unknown[]) =>
      deps.setDocumentExtractionState({ documentId: rhp, status: 'COMPLETED', error: null, receiptFields, refusedReceipts } as never);

    await read([size, face], []);
    expect((await proofOf('ipos', 'issueSize'))?.proof).toEqual({ quote: size.quote, page: 3 });
    await read([face], named ? [{ tableName: 'ipos', rowKey: '', fieldName: 'issueSize' }] : []);
    expect((await proofOf('ipos', 'issueSize'))?.proof ?? null).toBeNull();
    const [suggestible] = rows(await db.execute(sql`SELECT count(*)::int AS n FROM document_field_receipts WHERE document_id = ${rhp}::uuid AND field_name = 'issueSize' AND page IS NOT NULL`));
    expect(suggestible.n).toBe(0);
    expect((await proofOf('ipo_details', 'faceValue'))?.proof).toEqual({ quote: face.quote, page: 1 });
  });

  it('jsonb round-trip: a receipt value equals the column read back, whatever key order Postgres returns', async () => {
    const { normalizeReceiptValue } = await import('../../config/plan-supersession-rule.mjs');
    const extracted = { qib: 50, nii: 15, retail: 35, nested: { z: [3, 1], a: 1 } };
    await db.execute(sql`DELETE FROM ipo_details WHERE ipo_id = ${IPO}::uuid`);
    await db.insert(schema.ipoDetails).values({ ipoId: IPO, dataSource: 'DRHP', allocationPct: extracted } as never);
    const [readBack] = await db
      .select({ allocationPct: schema.ipoDetails.allocationPct })
      .from(schema.ipoDetails)
      .where(sql`${schema.ipoDetails.ipoId} = ${IPO}::uuid`);
    // Postgres jsonb reorders keys (shorter first), so a plain JSON.stringify of each side differs.
    expect(JSON.stringify(readBack.allocationPct)).not.toBe(JSON.stringify(extracted));
    expect(normalizeReceiptValue(readBack.allocationPct)).toBe(normalizeReceiptValue(extracted));
    // Array order is data and still counts.
    expect(normalizeReceiptValue({ a: [1, 2] })).not.toBe(normalizeReceiptValue({ a: [2, 1] }));
  });
});
