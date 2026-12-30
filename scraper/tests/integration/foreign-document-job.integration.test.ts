// implements: W11-01 (requirement 11.3). The REAL daily step (foreign-document-job.ts) over the REAL repair on
// ipodhan_test: a document planted on the wrong IPO, one per IPO type (mainboard, NSE SME, BSE SME).
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { runForeignDocumentJob } from '../../src/scheduler/jobs/foreign-document-job.js';

const RUN = Boolean(process.env.DATABASE_URL || process.env.TEST_DB_NAME);
const NOW = new Date('2026-12-30T06:00:00Z');
const id = (n: string) => `00000000-0000-4000-8000-00000011${n}`;
const OTHER = id('0099');
const OTHER_CIN = 'U74999MH2010PLC207187';
const TYPES = [
  { key: 'mainboard', ipo: id('0001'), ad: id('1001'), own: id('2001'), segment: 'MAINBOARD', exchanges: '["NSE","BSE"]', cin: 'U31909UP1972PLC003635' },
  { key: 'nse-sme', ipo: id('0002'), ad: id('1002'), own: id('2002'), segment: 'SME', exchanges: '["NSE"]', cin: 'U24100GJ2011PLC065001' },
  { key: 'bse-sme', ipo: id('0003'), ad: id('1003'), own: id('2003'), segment: 'SME', exchanges: '["BSE"]', cin: 'U15400DL2014PLC270002' },
] as const;
const ALL_IPOS = [...TYPES.map((t) => t.ipo), OTHER];

describe.skipIf(!RUN)('W11-01 daily clearing of another company\'s document (ipodhan_test)', () => {
  let db: any;
  const q = async (text: ReturnType<typeof sql>) => ((await db.execute(text)) as { rows: any[] }).rows;
  const notify = vi.fn();
  const invalidate = vi.fn(async () => undefined);
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const run = (apply = true) => runForeignDocumentJob({ db, apply, now: NOW, notify, invalidate, logger });
  const row = async (ipo: string) => (await q(sql`SELECT price_range_max, lot_size, face_value FROM ipos WHERE id = ${ipo}::uuid`))[0];
  const active = async (doc: string) => (await q(sql`SELECT is_active FROM documents WHERE id = ${doc}::uuid`))[0].is_active;
  const planStates = async (ipo: string) => (await q(sql`SELECT field_name, state FROM ipo_field_plan WHERE ipo_id = ${ipo}::uuid ORDER BY field_name`));
  const page = (doc: string, n: number, text: string) =>
    db.execute(sql`INSERT INTO document_pages (document_id, page_number, text) VALUES (${doc}::uuid, ${n}, ${text})`);

  async function wipe() {
    for (const ipo of ALL_IPOS) {
      for (const t of ['ipo_field_plan', 'field_extraction_failures', 'field_sources', 'field_sources_retired', 'field_protection_metadata', 'documents']) {
        await db.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE ipo_id = ${ipo}::uuid`);
      }
      await db.execute(sql`DELETE FROM ipos WHERE id = ${ipo}::uuid`);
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
    vi.clearAllMocks();
    await wipe();
    await db.execute(sql`
      INSERT INTO ipos (id, company_name, slug, segment, offering_type, status, sector, cin, open_date, close_date)
      VALUES (${OTHER}::uuid, 'Zzq11 Glass Wall Testco Limited', 'zzq11-glass-wall', 'MAINBOARD', 'IPO', 'OPEN', 'Technology', ${OTHER_CIN}, '2026-12-29', '2026-12-31')`);
    for (const t of TYPES) {
      await db.execute(sql`
        INSERT INTO ipos (id, company_name, slug, segment, offering_type, status, sector, price_range_max, lot_size, face_value, cin, open_date, close_date, listing_exchanges)
        VALUES (${t.ipo}::uuid, ${`Zzq11 ${t.key} Testco Limited`}, ${`zzq11-${t.key}`}, ${t.segment}, 'IPO', 'OPEN', 'Technology', 182, 82, 10, ${t.cin}, '2026-12-29', '2026-12-31', ${t.exchanges}::jsonb)`);
      await db.execute(sql`
        INSERT INTO documents (id, ipo_id, type, title, url, extraction_status, sha256)
        VALUES (${t.ad}::uuid, ${t.ipo}::uuid, 'PRICE_BAND_AD', 'Price Band Advertisement', ${`https://example.invalid/${t.key}-ad.zip`}, 'COMPLETED', ${`${t.key}-ad`.padEnd(64, '0')}),
               (${t.own}::uuid, ${t.ipo}::uuid, 'RHP', 'Own RHP', ${`https://example.invalid/${t.key}-rhp.pdf`}, 'COMPLETED', ${`${t.key}-rhp`.padEnd(64, '0')})`);
      await db.execute(sql`
        INSERT INTO document_field_receipts (document_id, table_name, row_key, field_name, value)
        VALUES (${t.ad}::uuid, 'ipos', '', 'cin', ${OTHER_CIN}), (${t.ad}::uuid, 'ipos', '', 'lotSize', '82'),
               (${t.own}::uuid, 'ipos', '', 'faceValue', '10')`);
      await page(t.ad, 1, `Glass Wall price band advertisement CIN: ${OTHER_CIN}`);
      for (const [column, sqlColumn] of [['priceRangeMax', 'price_range_max'], ['lotSize', 'lot_size']]) {
        await db.execute(sql`
          INSERT INTO field_sources (ipo_id, table_name, row_key, field_name, source, confidence, data_lineage, updated_by)
          VALUES (${t.ipo}::uuid, 'ipos', '', ${column}, 'DRHP', 100, ${JSON.stringify({ documentId: t.ad })}::jsonb, 'FILING_PERSISTER')`);
        await db.execute(sql`
          INSERT INTO ipo_field_plan (ipo_id, table_name, row_key, field_name, rank1_source, rank2_source, state, manifest_version, chosen_source, chosen_rank, chosen_document_id)
          VALUES (${t.ipo}::uuid, 'ipos', '', ${sqlColumn}, 'DOC', 'CHITTORGARH', 'SUPPLIED', 2, 'DOC', 1, ${t.ad}::uuid)`);
      }
    }
  });

  it('clears the planted document for each IPO type, reopens the plan row and sends one notice each', async () => {
    const summary = await run();
    expect(summary.failed).toEqual([]);
    for (const t of TYPES) {
      expect(await row(t.ipo)).toMatchObject({ price_range_max: null, lot_size: null, face_value: 10 });
      expect(await active(t.ad)).toBe(false);
      expect(await active(t.own)).toBe(true);
      expect(await planStates(t.ipo)).toEqual([
        { field_name: 'lot_size', state: 'PENDING' },
        { field_name: 'price_range_max', state: 'PENDING' },
      ]);
    }
    const keys = notify.mock.calls.map((c) => c[2]).filter((k) => TYPES.some((t) => String(k).includes(t.ad)));
    expect(keys.sort()).toEqual(TYPES.map((t) => `foreign-document:${t.ad}`).sort());
    expect((invalidate.mock.calls[0] as unknown as [string[]])[0]).toEqual(expect.arrayContaining(TYPES.map((t) => `zzq11-${t.key}`)));
  });

  it('a second run changes nothing and sends nothing', async () => {
    await run();
    vi.clearAllMocks();
    const summary = await run();
    expect(summary.cleared).toEqual([]);
    expect(notify).not.toHaveBeenCalled();
    expect(invalidate).not.toHaveBeenCalled();
  });

  it('switch off: lists what it would clear and writes nothing', async () => {
    const summary = await run(false);
    expect(summary.cleared.flatMap((r) => r.cleared)).toEqual(expect.arrayContaining(['ipos.lotSize', 'ipos.priceRangeMax']));
    for (const t of TYPES) {
      expect(await row(t.ipo)).toMatchObject({ price_range_max: 182, lot_size: 82 });
      expect(await active(t.ad)).toBe(true);
    }
    expect(notify).not.toHaveBeenCalled();
  });

  it("keeps the IPO's own newspaper page that also advertises another IPO (own CIN printed, badly read)", async () => {
    const [t] = TYPES;
    await page(t.ad, 2, 'issuer CIN: U3l9O9 UP1972 PLC0O3635');
    const summary = await run();
    expect(await row(t.ipo)).toMatchObject({ price_range_max: 182, lot_size: 82 });
    expect(await active(t.ad)).toBe(true);
    expect(summary.listed).toContainEqual({ documentId: t.ad, slug: `zzq11-${t.key}`, reason: "the document also prints this IPO's own CIN" });
  });

  it('keeps a document with no stored page text, and one on an IPO with no stored CIN', async () => {
    const [a, b] = TYPES;
    await db.execute(sql`DELETE FROM document_pages WHERE document_id = ${a.ad}::uuid`);
    await db.execute(sql`UPDATE ipos SET cin = NULL WHERE id = ${b.ipo}::uuid`);
    await run();
    expect(await row(a.ipo)).toMatchObject({ lot_size: 82 });
    expect(await row(b.ipo)).toMatchObject({ lot_size: 82 });
  });

  it('keeps an admin-held value and clears the rest', async () => {
    const [t] = TYPES;
    await db.execute(sql`
      INSERT INTO field_protection_metadata (ipo_id, table_name, field_name, is_protected) VALUES (${t.ipo}::uuid, 'ipos', 'lotSize', true)`);
    await run();
    expect(await row(t.ipo)).toMatchObject({ price_range_max: null, lot_size: 82 });
  });

  it('touches only open, upcoming and closed-within-7-days IPOs (D177)', async () => {
    const [a, b, c] = TYPES;
    await db.execute(sql`UPDATE ipos SET status = 'LISTED', close_date = '2026-12-22' WHERE id = ${a.ipo}::uuid`);
    await db.execute(sql`UPDATE ipos SET status = 'CLOSED', close_date = '2026-12-23', open_date = '2026-12-19' WHERE id = ${b.ipo}::uuid`);
    await db.execute(sql`UPDATE ipos SET status = 'UPCOMING', close_date = NULL WHERE id = ${c.ipo}::uuid`);
    await run();
    expect(await row(a.ipo)).toMatchObject({ lot_size: 82 });
    expect(await row(b.ipo)).toMatchObject({ lot_size: null });
    expect(await row(c.ipo)).toMatchObject({ lot_size: null });
  });
});
